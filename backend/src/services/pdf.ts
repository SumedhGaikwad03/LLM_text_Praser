import fs from 'fs/promises';
import { PDFParse } from 'pdf-parse';

/**
 * Normalize extracted PDF text deterministically once per version so the
 * LLM prompt, verbatim hallucination guard, and review UI share one string.
 */
export function normalizeParsedText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Extracts and normalizes PDF text without page-separator banners so
 * pdf-parse markers don't pollute verbatim quote matching or the UI viewer.
 */
export async function extractNormalizedTextFromPdf(
  filePath: string
): Promise<string> {
  const buffer = await fs.readFile(filePath);
  const parser = new PDFParse({ data: buffer });

  try {
    const result = await parser.getText({ pageJoiner: '' });
    const normalized = normalizeParsedText(result.text ?? '');
    if (!normalized) {
      throw new Error('PDF contains no extractable text');
    }
    return normalized;
  } finally {
    // Release pdf.js worker/document memory regardless of parse outcome.
    await parser.destroy();
  }
}
