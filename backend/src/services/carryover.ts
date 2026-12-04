import { PoolClient } from 'pg';
import { VerifiedField } from './verifier';

interface PriorExtractedRow {
  id: string;
  field_key: string;
  value: string | null;
  evidence_quote: string | null;
  is_gap: boolean;
  review_status: 'pending' | 'approved' | 'corrected';
  corrected_value: string | null;
  reviewer_note: string | null;
  reviewed_at: Date | null;
}

export interface CarryOverResolvedField extends VerifiedField {
  reviewStatus: 'pending' | 'approved' | 'corrected';
  correctedValue: string | null;
  reviewerNote: string | null;
  isCarriedOver: boolean;
  previousValueId: string | null;
  reviewedAt: Date | null;
}

/**
 * Canonicalize whitespace only for cross-version evidence comparison so minor
 * PDF line-wrap shifts don't force re-review while any real text/value change does.
 */
export function canonicalQuote(quote: string): string {
  return quote.replace(/\s+/g, ' ').trim();
}

/**
 * Compares each extracted field against the latest completed prior version so
 * unchanged evidence preserves human reviews while changed fields reset to pending.
 */
export async function resolveCarryOver(
  client: PoolClient,
  documentId: string,
  versionNumber: number,
  verifiedFields: VerifiedField[]
): Promise<CarryOverResolvedField[]> {
  const priorVersionRes = await client.query<{ id: string }>(
    `SELECT id
     FROM document_versions
     WHERE document_id = $1
       AND version_number < $2
       AND status = 'completed'
     ORDER BY version_number DESC
     LIMIT 1`,
    [documentId, versionNumber]
  );

  if (priorVersionRes.rowCount === 0) {
    return verifiedFields.map((field) => ({
      ...field,
      reviewStatus: 'pending',
      correctedValue: null,
      reviewerNote: null,
      isCarriedOver: false,
      previousValueId: null,
      reviewedAt: null,
    }));
  }

  const priorVersionId = priorVersionRes.rows[0].id;
  const priorValuesRes = await client.query<PriorExtractedRow>(
    `SELECT id, field_key, value, evidence_quote, is_gap,
            review_status, corrected_value, reviewer_note, reviewed_at
     FROM extracted_values
     WHERE version_id = $1`,
    [priorVersionId]
  );

  const priorByKey = new Map(
    priorValuesRes.rows.map((row) => [row.field_key, row])
  );

  return verifiedFields.map((field) => {
    const prev = priorByKey.get(field.fieldKey);
    if (!prev) {
      return {
        ...field,
        reviewStatus: 'pending',
        correctedValue: null,
        reviewerNote: null,
        isCarriedOver: false,
        previousValueId: null,
        reviewedAt: null,
      };
    }

    const bothNonGap =
      !prev.is_gap &&
      !field.isGap &&
      Boolean(prev.evidence_quote) &&
      Boolean(field.evidenceQuote);

    const evidenceUnchanged =
      bothNonGap &&
      canonicalQuote(prev.evidence_quote!) ===
        canonicalQuote(field.evidenceQuote!);

    if (evidenceUnchanged && prev.review_status !== 'pending') {
      return {
        ...field,
        reviewStatus: prev.review_status,
        correctedValue: prev.corrected_value,
        reviewerNote: prev.reviewer_note,
        isCarriedOver: true,
        previousValueId: prev.id,
        reviewedAt: prev.reviewed_at,
      };
    }

    return {
      ...field,
      reviewStatus: 'pending',
      correctedValue: null,
      reviewerNote: null,
      isCarriedOver: false,
      previousValueId: prev.id,
      reviewedAt: null,
    };
  });
}
