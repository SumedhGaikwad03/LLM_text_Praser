import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/client';

const uuidSchema = z.string().uuid('Invalid valueId UUID');

const reviewBodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('approve'),
  }),
  z.object({
    action: z.literal('correct'),
    correctedValue: z.string().trim().min(1, 'correctedValue is required'),
    note: z
      .string()
      .trim()
      .max(1000)
      .optional()
      .transform((v) => (v && v.length > 0 ? v : null)),
  }),
]);

interface ExtractedValueRow {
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

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next);
  };
}

export const reviewsRouter = Router();

reviewsRouter.post(
  '/:valueId/review',
  asyncHandler(async (req, res) => {
    const idParsed = uuidSchema.safeParse(req.params.valueId);
    if (!idParsed.success) {
      res.status(400).json({ error: 'Invalid valueId UUID' });
      return;
    }
    const valueId = idParsed.data;

    const bodyParsed = reviewBodySchema.safeParse(req.body);
    if (!bodyParsed.success) {
      res.status(400).json({
        error: 'Validation failed',
        details: bodyParsed.error.flatten(),
      });
      return;
    }

    const existingRes = await pool.query<{ is_gap: boolean }>(
      `SELECT is_gap FROM extracted_values WHERE id = $1`,
      [valueId]
    );

    if (existingRes.rowCount === 0) {
      res.status(404).json({ error: 'Extracted value not found' });
      return;
    }

    const payload = bodyParsed.data;
    if (payload.action === 'approve' && existingRes.rows[0].is_gap) {
      res.status(400).json({
        error:
          'Cannot approve a gap value; submit a correction with the verified value instead',
      });
      return;
    }

    const updateRes =
      payload.action === 'approve'
        ? await pool.query<ExtractedValueRow>(
            `UPDATE extracted_values
             SET review_status = 'approved',
                 corrected_value = NULL,
                 reviewer_note = NULL,
                 is_carried_over = false,
                 reviewed_at = now(),
                 updated_at = now()
             WHERE id = $1
             RETURNING *`,
            [valueId]
          )
        : await pool.query<ExtractedValueRow>(
            `UPDATE extracted_values
             SET review_status = 'corrected',
                 corrected_value = $2,
                 reviewer_note = $3,
                 is_carried_over = false,
                 reviewed_at = now(),
                 updated_at = now()
             WHERE id = $1
             RETURNING *`,
            [valueId, payload.correctedValue, payload.note ?? null]
          );

    const row = updateRes.rows[0];
    res.json({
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
    });
  })
);
