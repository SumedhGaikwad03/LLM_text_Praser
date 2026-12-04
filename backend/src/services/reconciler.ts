import { config } from '../config';
import { pool } from '../db/client';
import {
  enqueueExtraction,
  extractionJobId,
  extractionQueue,
} from './queue';

interface PendingVersionRow {
  id: string;
  status: 'queued' | 'extracting';
  attempt_count: number;
  lease_expires_at: Date | null;
}

/**
 * Recovers orphaned 'queued' and 'extracting' versions whose BullMQ jobs
 * disappeared (e.g. after a server crash or redis-cli FLUSHALL) or whose lease expired.
 */
export async function reconcilePendingVersions(
  activeVersions: Set<string>
): Promise<void> {
  const { rows } = await pool.query<PendingVersionRow>(
    `SELECT id, status, attempt_count, lease_expires_at
     FROM document_versions
     WHERE status IN ('queued', 'extracting')
     ORDER BY created_at ASC`
  );

  const now = Date.now();

  for (const row of rows) {
    if (activeVersions.has(row.id)) {
      continue;
    }

    const job = await extractionQueue.getJob(extractionJobId(row.id));

    if (row.status === 'queued') {
      if (!job) {
        console.log(`[reconciler] re-enqueueing queued version ${row.id}`);
        await enqueueExtraction(row.id);
      }
      continue;
    }

    const leaseExpired =
      row.lease_expires_at !== null &&
      row.lease_expires_at.getTime() < now;

    if (!job || leaseExpired) {
      if (row.attempt_count < config.maxExtractionAttempts) {
        const updated = await pool.query(
          `UPDATE document_versions
           SET status = 'queued',
               lease_expires_at = NULL
           WHERE id = $1 AND status = 'extracting'`,
          [row.id]
        );
        if (updated.rowCount && updated.rowCount > 0) {
          console.log(
            `[reconciler] recovered orphaned extracting version ${row.id}`
          );
          await enqueueExtraction(row.id);
        }
      } else {
        await pool.query(
          `UPDATE document_versions
           SET status = 'failed',
               lease_expires_at = NULL,
               error_message = COALESCE(error_message, 'Extraction interrupted after max attempts; retry available')
           WHERE id = $1 AND status = 'extracting'`,
          [row.id]
        );
        console.log(
          `[reconciler] marked exhausted version ${row.id} as failed`
        );
      }
    }
  }
}
