import OpenAI from 'openai';
import { config } from '../config';
import {
  DocumentType,
  EXPECTED_FIELDS_BY_TYPE,
  LlmExtractionOutput,
  llmExtractionOutputSchema,
} from '../schemas/documents';

export interface LlmCallResult {
  prompt: string;
  rawResponse: string;
  parsed: LlmExtractionOutput;
  model: string;
  durationMs: number;
}

/**
 * Preserves the prompt and raw response on parse/validation errors so failed
 * attempts can still be logged in document_versions.runs for debugging.
 */
export class LlmExtractionError extends Error {
  readonly prompt: string;
  readonly rawResponse: string | null;
  readonly model: string;
  readonly durationMs: number;

  constructor(
    message: string,
    meta: {
      prompt: string;
      rawResponse: string | null;
      model: string;
      durationMs: number;
    }
  ) {
    super(message);
    this.name = 'LlmExtractionError';
    this.prompt = meta.prompt;
    this.rawResponse = meta.rawResponse;
    this.model = meta.model;
    this.durationMs = meta.durationMs;
  }
}

function buildExtractionPrompt(
  docType: DocumentType,
  parsedText: string
): string {
  const fields = EXPECTED_FIELDS_BY_TYPE[docType];
  const fieldLines = fields
    .map((f) => `- "${f.field}" (${f.type})`)
    .join('\n');

  return [
    `You are a strict document extraction engine. Extract the requested fields from the ${docType} document text below.`,
    '',
    'Expected fields:',
    fieldLines,
    '',
    'Rules:',
    '1. Return ONLY a valid JSON object matching this exact structure:',
    '{',
    '  "fields": [',
    '    {',
    '      "fieldKey": "<exact field name from list above>",',
    '      "found": true | false,',
    '      "value": "<extracted value as string, or null if not found>",',
    '      "evidenceQuote": "<EXACT character-for-character verbatim substring from the document text supporting the value, or null if not found>",',
    '      "missingReason": "<short explanation if found is false, otherwise null>"',
    '    }',
    '  ]',
    '}',
    '2. Include EVERY expected field in the "fields" array.',
    '3. "evidenceQuote" MUST appear verbatim (character-for-character, preserving exact spacing and line breaks) inside the document text. Never paraphrase or alter it.',
    '4. If a field is missing or ambiguous, set "found": false, "value": null, "evidenceQuote": null, and provide "missingReason". Never guess.',
    '',
    'Document text:',
    '"""',
    parsedText,
    '"""',
  ].join('\n');
}

/**
 * Calls the configured OpenAI-compatible chat endpoint at temperature 0 using
 * json_object mode, then validates the response shape with Zod before returning.
 */
export async function extractFieldsWithLlm(
  docType: DocumentType,
  parsedText: string
): Promise<LlmCallResult> {
  const prompt = buildExtractionPrompt(docType, parsedText);
  const model = config.llm.model;
  const startedAt = Date.now();

  if (!config.llm.apiKey.trim()) {
    throw new LlmExtractionError('LLM_API_KEY is not configured', {
      prompt,
      rawResponse: null,
      model,
      durationMs: Date.now() - startedAt,
    });
  }

  const client = new OpenAI({
    baseURL: config.llm.baseUrl,
    apiKey: config.llm.apiKey,
    timeout: config.llm.timeoutMs,
  });

  let rawResponse: string | null = null;

  try {
    const completion = await client.chat.completions.create({
      model,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            'Extract structured fields with verbatim evidence quotes. Respond with valid JSON only.',
        },
        { role: 'user', content: prompt },
      ],
    });

    rawResponse = completion.choices[0]?.message?.content ?? null;
    if (!rawResponse) {
      throw new Error('LLM returned an empty response');
    }

    const jsonPayload: unknown = JSON.parse(rawResponse);
    const parsed = llmExtractionOutputSchema.parse(jsonPayload);

    return {
      prompt,
      rawResponse,
      parsed,
      model,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    throw new LlmExtractionError(
      err instanceof Error ? err.message : 'Unknown LLM extraction error',
      {
        prompt,
        rawResponse,
        model,
        durationMs: Date.now() - startedAt,
      }
    );
  }
}
