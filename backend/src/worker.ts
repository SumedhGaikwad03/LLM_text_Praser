import { Worker } from 'bullmq';
import { config } from './config';
import { pool } from './db/client';
import { runMigrations } from './db/migrate';
import { runVersionExtraction } from './services/extractor';
import {
  createRedisConnection,
  EXTRACTION_QUEUE_NAME,
  ExtractionJobPayload,
} from './services/queue';
import { reconcilePendingVersions } from './services/reconciler';

// Tracks versionIds currently executing in this process so the 15s reconciler never steals active jobs.
const activeVersions = new Set<string>();

/**
 * Boots the BullMQ extraction worker and runs startup + 15-second reconciliation
 * to recover any Postgres jobs orphaned by crashes or Redis FLUSHALL.
 */
async function startWorker(): Promise<void> {
  await runMigrations();

  const workerConnection = createRedisConnection();
  const worker = new Worker<ExtractionJobPayload>(
    EXTRACTION_QUEUE_NAME,
    async (job) => {
      const { versionId } = job.data;
      activeVersions.add(versionId);
      try {
        await runVersionExtraction(versionId);
      } finally {
        activeVersions.delete(versionId);
      }
    },
    {
      connection: workerConnection,
      concurrency: config.workerConcurrency,
    }
  );

  worker.on('error', (err) => {
    console.error('[worker] BullMQ error:', err.message);
  });

  await reconcilePendingVersions(activeVersions);
  const timer = setInterval(() => {
    reconcilePendingVersions(activeVersions).catch((err) => {
      console.error('[reconciler] sweep failed:', err);
    });
  }, 15000);

  const shutdown = async () => {
    clearInterval(timer);
    await worker.close();
    await workerConnection.quit();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  console.log('[worker] listening for extraction jobs');
}

if (require.main === module) {
  startWorker().catch((err) => {
    console.error('[worker] startup failed:', err);
    process.exit(1);
  });
}
