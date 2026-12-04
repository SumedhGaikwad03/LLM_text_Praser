import {
  DocumentType,
  EXPECTED_FIELDS_BY_TYPE,
  LlmExtractionOutput,
} from '../schemas/documents';

export interface VerifiedField {
  fieldKey: string;
  value: string | null;
  evidenceQuote: string | null;
  isGap: boolean;
  gapReason: string | null;
}

/**
 * Hallucination guard: every non-gap value must carry a non-empty evidenceQuote
 * that appears verbatim in the exact normalized parsedText for this version.
 */
export function verifyExtractedFields(
  docType: DocumentType,
  parsedText: string,
  llmOutput: LlmExtractionOutput
): VerifiedField[] {
  const expected = EXPECTED_FIELDS_BY_TYPE[docType];
  const byKey = new Map(llmOutput.fields.map((f) => [f.fieldKey, f]));

  return expected.map(({ field }) => {
    const item = byKey.get(field);

    if (!item) {
      return {
        fieldKey: field,
        value: null,
        evidenceQuote: null,
        isGap: true,
        gapReason: 'Field omitted from LLM extraction output',
      };
    }

    const cleanValue = item.value?.trim() ?? '';
    if (!item.found || !cleanValue) {
      return {
        fieldKey: field,
        value: null,
        evidenceQuote: null,
        isGap: true,
        gapReason: item.missingReason?.trim() || 'Field not found in document',
      };
    }

    const quote = item.evidenceQuote ?? '';
    if (!quote.trim() || !parsedText.includes(quote)) {
      return {
        fieldKey: field,
        value: null,
        evidenceQuote: null,
        isGap: true,
        gapReason:
          'Hallucination guard: quoted evidence does not appear verbatim in parsed text',
      };
    }

    return {
      fieldKey: field,
      value: cleanValue,
      evidenceQuote: quote,
      isGap: false,
      gapReason: null,
    };
  });
}
