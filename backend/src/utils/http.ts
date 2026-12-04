import { NextFunction, Request, Response } from 'express';
import { z } from 'zod';

export const uuidSchema = z.string().uuid('Invalid UUID');
export const docIdSchema = z.string().min(1, 'Document ID is required');

export interface ExtractedValueRow {
  id: string;
  version_id: string;
  field_key: string;
  value: string | null;
  evidence_quote: string | null;
  is_gap: boolean;
  gap_reason: string | null;
  review_status: 'pending' | 'approved' | 'corrected';
  corrected_value: string | null;
  reviewer_note: string | null;
  is_carried_over: boolean;
  previous_value_id: string | null;
  reviewed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

/**
 * Wraps async Express handlers so rejected promises forward to the error middleware.
 */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next);
  };
}

/**
 * Maps a snake_case extracted_values Postgres row into the camelCase API response shape.
 */
export function mapExtractedValueRow(row: ExtractedValueRow) {
  return {
    id: row.id,
    versionId: row.version_id,
    fieldKey: row.field_key,
    value: row.value,
    evidenceQuote: row.evidence_quote,
    isGap: row.is_gap,
    gapReason: row.gap_reason,
    reviewStatus: row.review_status,
    correctedValue: row.corrected_value,
    reviewerNote: row.reviewer_note,
    isCarriedOver: row.is_carried_over,
    previousValueId: row.previous_value_id,
    reviewedAt: row.reviewed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
