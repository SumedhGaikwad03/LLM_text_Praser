import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/client';
import {
  asyncHandler,
  ExtractedValueRow,
  mapExtractedValueRow,
  uuidSchema,
} from '../utils/http';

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
    // Gaps have no verified LLM value, so reviewers must supply a corrected value instead of approving.
    if (payload.action === 'approve' && existingRes.rows[0].is_gap) {
      res.status(400).json({
        error:
          'Cannot approve a gap value; submit a correction with the verified value instead',
      });
      return;
    }

    // Any explicit reviewer decision clears is_carried_over so progress reflects fresh human sign-off.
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

    res.json(mapExtractedValueRow(updateRes.rows[0]));
  })
);
