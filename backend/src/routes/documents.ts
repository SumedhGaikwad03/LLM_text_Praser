import crypto from 'crypto';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { NextFunction, Request, Response, Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../config';
import { pool, withTransaction } from '../db/client';
import {
  documentTypeSchema,
  EXPECTED_FIELDS_BY_TYPE,
} from '../schemas/documents';
import {
  clearAndEnqueueExtraction,
  enqueueExtraction,
  removeJobIfExists,
} from '../services/queue';

fs.mkdirSync(config.uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, config.uploadDir);
  },
  filename: (_req, file, cb) => {
    const safeName = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}-${crypto.randomUUID()}-${safeName}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const isPdf =
      file.mimetype === 'application/pdf' ||
      file.originalname.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      cb(new Error('Only PDF files are accepted'));
      return;
    }
    cb(null, true);
  },
});

const createDocumentBodySchema = z.object({
  type: documentTypeSchema,
  title: z.string().trim().min(1, 'title is required').max(200),
});

const uuidSchema = z.string().uuid('Invalid UUID');
const docIdSchema = z.string().min(1, 'Document ID is required');

interface DocumentListRow {
  id: string;
  type: string;
  title: string;
  current_version_id: string | null;
  created_at: Date;
  updated_at: Date;
  version_number: number | null;
  version_status: string | null;
  version_error: string | null;
  version_created_at: Date | null;
  version_completed_at: Date | null;
  total_count: string;
  pending_count: string;
  approved_count: string;
  corrected_count: string;
  carried_over_count: string;
  gaps_count: string;
}

interface VersionSummaryRow {
  id: string;
  version_number: number;
  original_filename: string;
  status: string;
  error_message: string | null;
  attempt_count: number;
  created_at: Date;
  completed_at: Date | null;
}

interface VersionDetailRow extends VersionSummaryRow {
  parsed_text: string | null;
  runs: unknown;
}

interface ExtractedValueJoinRow {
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
  prev_id: string | null;
  prev_version_number: number | null;
  prev_value: string | null;
  prev_evidence_quote: string | null;
  prev_is_gap: boolean | null;
  prev_gap_reason: string | null;
  prev_review_status: 'pending' | 'approved' | 'corrected' | null;
  prev_corrected_value: string | null;
  prev_reviewer_note: string | null;
}

async function cleanupUploadedFile(filePath: string | undefined): Promise<void> {
  if (!filePath) return;
  await fsp.unlink(filePath).catch(() => {});
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next);
  };
}

async function buildDocumentDetailPayload(
  documentId: string,
  requestedVersionId?: string
) {
  const docRes = await pool.query<{
    id: string;
    type: string;
    title: string;
    current_version_id: string | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT id, type, title, current_version_id, created_at, updated_at
     FROM documents
     WHERE id = $1`,
    [documentId]
  );

  if (docRes.rowCount === 0) {
    return null;
  }

  const doc = docRes.rows[0];
  const versionsRes = await pool.query<VersionSummaryRow>(
    `SELECT id, version_number, original_filename, status, error_message,
            attempt_count, created_at, completed_at
     FROM document_versions
     WHERE document_id = $1
     ORDER BY version_number DESC`,
    [documentId]
  );

  const targetVersionId = requestedVersionId ?? doc.current_version_id;
  let selectedVersion: VersionDetailRow | null = null;
  let values: ExtractedValueJoinRow[] = [];

  if (targetVersionId) {
    const versionRes = await pool.query<VersionDetailRow>(
      `SELECT id, version_number, original_filename, status, error_message,
              attempt_count, parsed_text, runs, created_at, completed_at
       FROM document_versions
       WHERE id = $1 AND document_id = $2`,
      [targetVersionId, documentId]
    );

    if (versionRes.rowCount === 0) {
      return { notFoundVersion: true as const };
    }

    selectedVersion = versionRes.rows[0];

    const valuesRes = await pool.query<ExtractedValueJoinRow>(
      `SELECT ev.id, ev.version_id, ev.field_key, ev.value, ev.evidence_quote,
              ev.is_gap, ev.gap_reason, ev.review_status, ev.corrected_value,
              ev.reviewer_note, ev.is_carried_over, ev.previous_value_id,
              ev.reviewed_at, ev.created_at, ev.updated_at,
              prev.id AS prev_id,
              pv.version_number AS prev_version_number,
              prev.value AS prev_value,
              prev.evidence_quote AS prev_evidence_quote,
              prev.is_gap AS prev_is_gap,
              prev.gap_reason AS prev_gap_reason,
              prev.review_status AS prev_review_status,
              prev.corrected_value AS prev_corrected_value,
              prev.reviewer_note AS prev_reviewer_note
       FROM extracted_values ev
       LEFT JOIN extracted_values prev ON prev.id = ev.previous_value_id
       LEFT JOIN document_versions pv ON pv.id = prev.version_id
       WHERE ev.version_id = $1`,
      [targetVersionId]
    );

    const parsedType = documentTypeSchema.safeParse(doc.type);
    const fieldOrder = parsedType.success
      ? new Map(
          EXPECTED_FIELDS_BY_TYPE[parsedType.data].map((f, idx) => [
            f.field,
            idx,
          ])
        )
      : new Map<string, number>();

    values = [...valuesRes.rows].sort((a, b) => {
      const idxA = fieldOrder.get(a.field_key) ?? Number.MAX_SAFE_INTEGER;
      const idxB = fieldOrder.get(b.field_key) ?? Number.MAX_SAFE_INTEGER;
      return idxA - idxB;
    });
  }

  const counts = {
    total: values.length,
    pending: values.filter((v) => v.review_status === 'pending').length,
    approved: values.filter((v) => v.review_status === 'approved').length,
    corrected: values.filter((v) => v.review_status === 'corrected').length,
    carriedOver: values.filter((v) => v.is_carried_over).length,
    gaps: values.filter((v) => v.is_gap).length,
  };

  return {
    notFoundVersion: false as const,
    document: {
      id: doc.id,
      type: doc.type,
      title: doc.title,
      currentVersionId: doc.current_version_id,
      createdAt: doc.created_at,
      updatedAt: doc.updated_at,
      versions: versionsRes.rows.map((v) => ({
        id: v.id,
        versionNumber: v.version_number,
        originalFilename: v.original_filename,
        status: v.status,
        errorMessage: v.error_message,
        attemptCount: v.attempt_count,
        createdAt: v.created_at,
        completedAt: v.completed_at,
      })),
      selectedVersion: selectedVersion
        ? {
            id: selectedVersion.id,
            versionNumber: selectedVersion.version_number,
            originalFilename: selectedVersion.original_filename,
            status: selectedVersion.status,
            errorMessage: selectedVersion.error_message,
            attemptCount: selectedVersion.attempt_count,
            parsedText: selectedVersion.parsed_text,
            runs: Array.isArray(selectedVersion.runs)
              ? selectedVersion.runs
              : [],
            createdAt: selectedVersion.created_at,
            completedAt: selectedVersion.completed_at,
            counts,
            extractedValues: values.map((ev) => ({
              id: ev.id,
              versionId: ev.version_id,
              fieldKey: ev.field_key,
              value: ev.value,
              evidenceQuote: ev.evidence_quote,
              isGap: ev.is_gap,
              gapReason: ev.gap_reason,
              reviewStatus: ev.review_status,
              correctedValue: ev.corrected_value,
              reviewerNote: ev.reviewer_note,
              isCarriedOver: ev.is_carried_over,
              previousValueId: ev.previous_value_id,
              reviewedAt: ev.reviewed_at,
              createdAt: ev.created_at,
              updatedAt: ev.updated_at,
              previousValue: ev.prev_id
                ? {
                    id: ev.prev_id,
                    versionNumber: ev.prev_version_number,
                    value: ev.prev_value,
                    evidenceQuote: ev.prev_evidence_quote,
                    isGap: ev.prev_is_gap,
                    gapReason: ev.prev_gap_reason,
                    reviewStatus: ev.prev_review_status,
                    correctedValue: ev.prev_corrected_value,
                    reviewerNote: ev.prev_reviewer_note,
                  }
                : null,
            })),
          }
        : null,
    },
  };
}

export const documentsRouter = Router();

documentsRouter.post(
  '/',
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'PDF file is required under field "file"' });
      return;
    }

    const parsedBody = createDocumentBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      await cleanupUploadedFile(file.path);
      res.status(400).json({
        error: 'Validation failed',
        details: parsedBody.error.flatten(),
      });
      return;
    }

    const { type, title } = parsedBody.data;
    const documentId = `doc-${crypto.randomUUID()}`;

    try {
      const created = await withTransaction(async (client) => {
        await client.query(
          `INSERT INTO documents (id, type, title)
           VALUES ($1, $2, $3)`,
          [documentId, type, title]
        );

        const versionRes = await client.query<{ id: string }>(
          `INSERT INTO document_versions (
             document_id, version_number, file_path, original_filename, status
           )
           VALUES ($1, 1, $2, $3, 'queued')
           RETURNING id`,
          [documentId, file.path, file.originalname]
        );

        const versionId = versionRes.rows[0].id;

        await client.query(
          `UPDATE documents
           SET current_version_id = $2, updated_at = now()
           WHERE id = $1`,
          [documentId, versionId]
        );

        return { versionId };
      });

      await enqueueExtraction(created.versionId);

      res.status(202).json({
        id: documentId,
        type,
        title,
        currentVersionId: created.versionId,
        versionNumber: 1,
        status: 'queued',
      });
    } catch (err) {
      await cleanupUploadedFile(file.path);
      throw err;
    }
  })
);

documentsRouter.post(
  '/:id/versions',
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'PDF file is required under field "file"' });
      return;
    }

    const docIdParsed = docIdSchema.safeParse(req.params.id);
    if (!docIdParsed.success) {
      await cleanupUploadedFile(file.path);
      res.status(400).json({ error: 'Document ID is required' });
      return;
    }
    const documentId = docIdParsed.data;

    try {
      const result = await withTransaction(async (client) => {
        const docRes = await client.query<{ id: string }>(
          `SELECT id FROM documents WHERE id = $1 FOR UPDATE`,
          [documentId]
        );

        if (docRes.rowCount === 0) {
          return null;
        }

        const supersededRes = await client.query<{ id: string }>(
          `UPDATE document_versions
           SET status = 'superseded',
               lease_expires_at = NULL
           WHERE document_id = $1
             AND status IN ('queued', 'extracting')
           RETURNING id`,
          [documentId]
        );

        const nextNumRes = await client.query<{ next_num: number }>(
          `SELECT COALESCE(MAX(version_number), 0) + 1 AS next_num
           FROM document_versions
           WHERE document_id = $1`,
          [documentId]
        );
        const nextVersionNumber = nextNumRes.rows[0].next_num;

        const insertedRes = await client.query<{ id: string }>(
          `INSERT INTO document_versions (
             document_id, version_number, file_path, original_filename, status
           )
           VALUES ($1, $2, $3, $4, 'queued')
           RETURNING id`,
          [documentId, nextVersionNumber, file.path, file.originalname]
        );
        const newVersionId = insertedRes.rows[0].id;

        await client.query(
          `UPDATE documents
           SET current_version_id = $2, updated_at = now()
           WHERE id = $1`,
          [documentId, newVersionId]
        );

        return {
          newVersionId,
          versionNumber: nextVersionNumber,
          supersededVersionIds: supersededRes.rows.map((r) => r.id),
        };
      });

      if (!result) {
        await cleanupUploadedFile(file.path);
        res.status(404).json({ error: 'Document not found' });
        return;
      }

      for (const oldId of result.supersededVersionIds) {
        await removeJobIfExists(oldId);
      }
      await enqueueExtraction(result.newVersionId);

      res.status(202).json({
        documentId,
        versionId: result.newVersionId,
        versionNumber: result.versionNumber,
        status: 'queued',
        supersededVersionIds: result.supersededVersionIds,
      });
    } catch (err) {
      await cleanupUploadedFile(file.path);
      throw err;
    }
  })
);

documentsRouter.post(
  '/:id/versions/:versionId/retry',
  asyncHandler(async (req, res) => {
    const docIdParsed = docIdSchema.safeParse(req.params.id);
    if (!docIdParsed.success) {
      res.status(400).json({ error: 'Document ID is required' });
      return;
    }
    const documentId = docIdParsed.data;
    const versionParsed = uuidSchema.safeParse(req.params.versionId);
    if (!versionParsed.success) {
      res.status(400).json({ error: 'Invalid versionId UUID' });
      return;
    }
    const versionId = versionParsed.data;

    const updated = await pool.query<{ id: string }>(
      `UPDATE document_versions
       SET status = 'queued',
           attempt_count = 0,
           lease_expires_at = NULL,
           error_message = NULL
       WHERE id = $1 AND document_id = $2 AND status = 'failed'
       RETURNING id`,
      [versionId, documentId]
    );

    if (updated.rowCount === 0) {
      const existing = await pool.query<{ status: string }>(
        `SELECT status FROM document_versions WHERE id = $1 AND document_id = $2`,
        [versionId, documentId]
      );
      if (existing.rowCount === 0) {
        res.status(404).json({ error: 'Document version not found' });
        return;
      }
      res.status(409).json({
        error: `Cannot retry version in status "${existing.rows[0].status}"`,
      });
      return;
    }

    await clearAndEnqueueExtraction(versionId);

    res.status(202).json({
      documentId,
      versionId,
      status: 'queued',
    });
  })
);

documentsRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const { rows } = await pool.query<DocumentListRow>(
      `SELECT d.id, d.type, d.title, d.current_version_id, d.created_at, d.updated_at,
              dv.version_number,
              dv.status AS version_status,
              dv.error_message AS version_error,
              dv.created_at AS version_created_at,
              dv.completed_at AS version_completed_at,
              COUNT(ev.id)::text AS total_count,
              COUNT(ev.id) FILTER (WHERE ev.review_status = 'pending')::text AS pending_count,
              COUNT(ev.id) FILTER (WHERE ev.review_status = 'approved')::text AS approved_count,
              COUNT(ev.id) FILTER (WHERE ev.review_status = 'corrected')::text AS corrected_count,
              COUNT(ev.id) FILTER (WHERE ev.is_carried_over = true)::text AS carried_over_count,
              COUNT(ev.id) FILTER (WHERE ev.is_gap = true)::text AS gaps_count
       FROM documents d
       LEFT JOIN document_versions dv ON dv.id = d.current_version_id
       LEFT JOIN extracted_values ev ON ev.version_id = dv.id
       GROUP BY d.id, dv.id
       ORDER BY d.updated_at DESC, d.created_at DESC`
    );

    res.json({
      documents: rows.map((r) => ({
        id: r.id,
        type: r.type,
        title: r.title,
        currentVersionId: r.current_version_id,
        currentVersionNumber: r.version_number,
        status: r.version_status,
        errorMessage: r.version_error,
        versionCreatedAt: r.version_created_at,
        versionCompletedAt: r.version_completed_at,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        counts: {
          total: Number(r.total_count),
          pending: Number(r.pending_count),
          approved: Number(r.approved_count),
          corrected: Number(r.corrected_count),
          carriedOver: Number(r.carried_over_count),
          gaps: Number(r.gaps_count),
        },
      })),
    });
  })
);

documentsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const docIdParsed = docIdSchema.safeParse(req.params.id);
    if (!docIdParsed.success) {
      res.status(400).json({ error: 'Document ID is required' });
      return;
    }

    const payload = await buildDocumentDetailPayload(docIdParsed.data);
    if (!payload) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    if (payload.notFoundVersion) {
      res.status(404).json({ error: 'Version not found' });
      return;
    }
    res.json(payload.document);
  })
);

documentsRouter.get(
  '/:id/versions/:versionId',
  asyncHandler(async (req, res) => {
    const docIdParsed = docIdSchema.safeParse(req.params.id);
    if (!docIdParsed.success) {
      res.status(400).json({ error: 'Document ID is required' });
      return;
    }
    const versionParsed = uuidSchema.safeParse(req.params.versionId);
    if (!versionParsed.success) {
      res.status(400).json({ error: 'Invalid versionId UUID' });
      return;
    }

    const payload = await buildDocumentDetailPayload(
      docIdParsed.data,
      versionParsed.data
    );
    if (!payload || payload.notFoundVersion) {
      res.status(404).json({ error: 'Document version not found' });
      return;
    }
    res.json(payload.document);
  })
);
