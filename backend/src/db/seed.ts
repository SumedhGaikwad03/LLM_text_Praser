import fs from 'fs/promises';
import path from 'path';
import { z } from 'zod';
import { config } from '../config';
import { documentTypeSchema } from '../schemas/documents';
import { enqueueExtraction, redisConnection } from '../services/queue';
import { pool, withTransaction } from './client';
import { runMigrations } from './migrate';

const manifestEntrySchema = z.object({
  id: z.string().min(1),
  type: documentTypeSchema,
  title: z.string().min(1),
  versions: z.array(
    z.object({
      version: z.number().int().positive(),
      file: z.string().min(1),
      note: z.string().optional(),
    })
  ),
});

const manifestSchema = z.array(manifestEntrySchema);

async function resolveSeedFile(seedDir: string, relativeFile: string): Promise<string> {
  const direct = path.resolve(seedDir, relativeFile);
  try {
    await fs.access(direct);
    return direct;
  } catch {
    const basenameFallback = path.resolve(seedDir, path.basename(relativeFile));
    await fs.access(basenameFallback);
    return basenameFallback;
  }
}

/**
 * Idempotently seeds only version 1 of each manifest document and queues extraction,
 * leaving version 2 unseeded so reviewers can upload it to exercise carry-over.
 */
export async function seedManifestDocuments(): Promise<void> {
  await runMigrations();
  await fs.mkdir(config.uploadDir, { recursive: true });

  const seedDir = path.resolve(__dirname, '../../../seed-data');
  const manifestRaw = await fs.readFile(
    path.join(seedDir, 'documents.json'),
    'utf-8'
  );
  const manifest = manifestSchema.parse(JSON.parse(manifestRaw));

  for (const doc of manifest) {
    const v1 = doc.versions.find((v) => v.version === 1);
    if (!v1) {
      console.warn(`[seed] skipping ${doc.id}: no version 1 in manifest`);
      continue;
    }

    const srcPdfPath = await resolveSeedFile(seedDir, v1.file);
    const originalFilename = path.basename(srcPdfPath);
    const destPdfPath = path.join(
      config.uploadDir,
      `${doc.id}-v1-${originalFilename}`
    );

    const createdVersionId = await withTransaction(async (client) => {
      await client.query(
        `INSERT INTO documents (id, type, title)
         VALUES ($1, $2, $3)
         ON CONFLICT (id) DO NOTHING`,
        [doc.id, doc.type, doc.title]
      );

      const existingV1 = await client.query<{ id: string }>(
        `SELECT id FROM document_versions
         WHERE document_id = $1 AND version_number = 1`,
        [doc.id]
      );

      if (existingV1.rowCount && existingV1.rowCount > 0) {
        return null;
      }

      await fs.copyFile(srcPdfPath, destPdfPath);

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO document_versions (
           document_id, version_number, file_path, original_filename, status
         )
         VALUES ($1, 1, $2, $3, 'queued')
         RETURNING id`,
        [doc.id, destPdfPath, originalFilename]
      );

      const versionId = inserted.rows[0].id;

      await client.query(
        `UPDATE documents
         SET current_version_id = $2, updated_at = now()
         WHERE id = $1 AND current_version_id IS NULL`,
        [doc.id, versionId]
      );

      return versionId;
    });

    if (createdVersionId) {
      await enqueueExtraction(createdVersionId);
      console.log(`[seed] seeded ${doc.id} v1 (${createdVersionId}) and queued`);
    } else {
      console.log(`[seed] ${doc.id} v1 already exists; skipped`);
    }
  }
}

if (require.main === module) {
  seedManifestDocuments()
    .then(async () => {
      await redisConnection.quit();
      await pool.end();
    })
    .catch(async (err) => {
      console.error('[seed] failed:', err);
      await redisConnection.quit().catch(() => {});
      await pool.end().catch(() => {});
      process.exit(1);
    });
}
