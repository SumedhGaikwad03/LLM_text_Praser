import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { pool, withTransaction } from '../db/client';
import { cleanupUploadedFile, pdfUpload } from '../middleware/upload';
import { documentTypeSchema } from '../schemas/documents';
import {
  getDocumentDetailPayload,
  listDocumentsWithCounts,
} from '../services/documentQueries';
import {
  clearAndEnqueueExtraction,
  enqueueExtraction,
  removeJobIfExists,
} from '../services/queue';
import { asyncHandler, docIdSchema, uuidSchema } from '../utils/http';

const createDocumentBodySchema = z.object({
  type: documentTypeSchema,
  title: z.string().trim().min(1, 'title is required').max(200),
});

export const documentsRouter = Router();

documentsRouter.post(
  '/',
  pdfUpload.single('file'),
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
          `INSERT INTO documents (id, type, title) VALUES ($1, $2, $3)`,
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

      // Commit Postgres first so the worker always finds the queued version row on wakeup.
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
  pdfUpload.single('file'),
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
        // Lock parent document row so concurrent uploads serialize version numbering and supersede checks.
        const docRes = await client.query<{ id: string }>(
          `SELECT id FROM documents WHERE id = $1 FOR UPDATE`,
          [documentId]
        );
        if (docRes.rowCount === 0) return null;

        // Supersede any in-flight version so the newer upload becomes active immediately without waiting.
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
    const versionParsed = uuidSchema.safeParse(req.params.versionId);
    if (!versionParsed.success) {
      res.status(400).json({ error: 'Invalid versionId UUID' });
      return;
    }

    const documentId = docIdParsed.data;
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
    res.status(202).json({ documentId, versionId, status: 'queued' });
  })
);

documentsRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const documents = await listDocumentsWithCounts();
    res.json({ documents });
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

    const payload = await getDocumentDetailPayload(docIdParsed.data);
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

    const payload = await getDocumentDetailPayload(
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
