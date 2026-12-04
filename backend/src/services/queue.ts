import IORedis from 'ioredis';
import { Queue } from 'bullmq';
import { config } from '../config';

export interface ExtractionJobPayload {
  versionId: string;
}

export const EXTRACTION_QUEUE_NAME = 'document-extraction';

/**
 * BullMQ requires maxRetriesPerRequest: null so blocking worker commands do not time out.
 */
export function createRedisConnection(): IORedis {
  return new IORedis(config.redisUrl, {
    maxRetriesPerRequest: null,
  });
}

export const redisConnection = createRedisConnection();

export const extractionQueue = new Queue<ExtractionJobPayload>(
  EXTRACTION_QUEUE_NAME,
  {
    connection: redisConnection,
  }
);

export function extractionJobId(versionId: string): string {
  return `extract-${versionId}`;
}

/**
 * Enqueues a lightweight { versionId } trigger.
 * removeOnComplete/removeOnFail keep Redis ephemeral so Postgres remains the
 * single source of truth and manual retries are never blocked by stale jobIds.
 */
export async function enqueueExtraction(versionId: string): Promise<void> {
  await extractionQueue.add(
    'extract',
    { versionId },
    {
      jobId: extractionJobId(versionId),
      attempts: config.maxExtractionAttempts,
      backoff: {
        type: 'exponential',
        delay: 2000,
      },
      removeOnComplete: true,
      removeOnFail: true,
    }
  );
}

/**
 * Best-effort removal of a queued BullMQ job when a version is superseded or retried.
 */
export async function removeJobIfExists(versionId: string): Promise<void> {
  const existing = await extractionQueue.getJob(extractionJobId(versionId));
  if (existing) {
    try {
      await existing.remove();
    } catch {
      // Ignore if job is actively locked or already removed
    }
  }
}

/**
 * Clears any leftover BullMQ job before re-enqueueing so deterministic jobId never collides.
 */
export async function clearAndEnqueueExtraction(
  versionId: string
): Promise<void> {
  await removeJobIfExists(versionId);
  await enqueueExtraction(versionId);
}
