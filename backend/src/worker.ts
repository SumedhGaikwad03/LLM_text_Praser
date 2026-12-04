import { Job, Worker } from 'bullmq';
import { config } from './config';
import { pool, withTransaction } from './db/client';
import { runMigrations } from './db/migrate';
import { documentTypeSchema } from './schemas/documents';
import { resolveCarryOver } from './services/carryover';
import { extractFieldsWithLlm, LlmExtractionError } from './services/llm';
import { extractNormalizedTextFromPdf } from './services/pdf';
import {
  createRedisConnection,
  EXTRACTION_QUEUE_NAME,
  ExtractionJobPayload,
} from './services/queue';
import { reconcilePendingVersions } from './services/reconciler';
import { verifyExtractedFields } from './services/verifier';

interface ClaimedVersionRow {
  id: string;
  document_id: string;
  version_number: number;
  file_path: string;
  parsed_text: string | null;
  attempt_count: number;
  doc_type: string;
}

interface ExtractionRunEntry {
  attemptNumber: number;
  model: string;
  prompt: string | null;
  rawResponse: string | null;
  status: 'succeeded' | 'failed';
  errorMessage: string | null;
  durationMs: number;
  createdAt: string;
}

const activeVersions = new Set<string>();

async function processExtractionJob(
  job: Job<ExtractionJobPayload>
): Promise<void> {
  const { versionId } = job.data;
  activeVersions.add(versionId);

  let claimed: ClaimedVersionRow | null = null;
  const startedAt = Date.now();

  try {
    const claimRes = await pool.query<ClaimedVersionRow>(
      `UPDATE document_versions dv
       SET status = 'extracting',
           attempt_count = dv.attempt_count + 1,
           lease_expires_at = now() + interval '2 minutes',
           error_message = NULL
       FROM documents d
       WHERE dv.id = $1
         AND d.id = dv.document_id
         AND (
           dv.status = 'queued'
           OR (dv.status = 'extracting' AND dv.lease_expires_at < now())
         )
       RETURNING dv.id, dv.document_id, dv.version_number, dv.file_path,
                 dv.parsed_text, dv.attempt_count, d.type AS doc_type`,
      [versionId]
    );

    if (claimRes.rowCount === 0) {
      console.log(`[worker] skipping version ${versionId} (not claimable)`);
      return;
    }

    claimed = claimRes.rows[0];
    const docType = documentTypeSchema.parse(claimed.doc_type);

    let parsedText = claimed.parsed_text;
    if (!parsedText) {
      parsedText = await extractNormalizedTextFromPdf(claimed.file_path);
      await pool.query(
        `UPDATE document_versions SET parsed_text = $2 WHERE id = $1`,
        [claimed.id, parsedText]
      );
    }

    const llmResult = await extractFieldsWithLlm(docType, parsedText);
    const verifiedFields = verifyExtractedFields(
      docType,
      parsedText,
      llmResult.parsed
    );

    const runEntry: ExtractionRunEntry = {
      attemptNumber: claimed.attempt_count,
      model: llmResult.model,
      prompt: llmResult.prompt,
      rawResponse: llmResult.rawResponse,
      status: 'succeeded',
      errorMessage: null,
      durationMs: llmResult.durationMs,
      createdAt: new Date().toISOString(),
    };

    await withTransaction(async (client) => {
      const lockRes = await client.query<{ status: string }>(
        `SELECT status FROM document_versions WHERE id = $1 FOR UPDATE`,
        [claimed!.id]
      );

      const currentStatus = lockRes.rows[0]?.status;
      if (
        !currentStatus ||
        currentStatus === 'completed' ||
        currentStatus === 'superseded'
      ) {
        console.log(
          `[worker] aborting commit for ${claimed!.id} (status=${currentStatus})`
        );
        return;
      }

      const resolvedFields = await resolveCarryOver(
        client,
        claimed!.document_id,
        claimed!.version_number,
        verifiedFields
      );

      for (const field of resolvedFields) {
        await client.query(
          `INSERT INTO extracted_values (
             version_id, field_key, value, evidence_quote, is_gap, gap_reason,
             review_status, corrected_value, reviewer_note, is_carried_over,
             previous_value_id, reviewed_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (version_id, field_key) DO NOTHING`,
          [
            claimed!.id,
            field.fieldKey,
            field.value,
            field.evidenceQuote,
            field.isGap,
            field.gapReason,
            field.reviewStatus,
            field.correctedValue,
            field.reviewerNote,
            field.isCarriedOver,
            field.previousValueId,
            field.reviewedAt,
          ]
        );
      }

      await client.query(
        `UPDATE document_versions
         SET status = 'completed',
             lease_expires_at = NULL,
             error_message = NULL,
             completed_at = now(),
             runs = runs || $2::jsonb
         WHERE id = $1`,
        [claimed!.id, JSON.stringify([runEntry])]
      );
    });

    console.log(
      `[worker] completed version ${claimed.id} (attempt ${claimed.attempt_count})`
    );
  } catch (err) {
    const errorMessage =
      err instanceof Error ? err.message : 'Unknown extraction failure';
    console.error(`[worker] failed version ${versionId}:`, errorMessage);

    if (claimed) {
      const llmErr = err instanceof LlmExtractionError ? err : null;
      const runEntry: ExtractionRunEntry = {
        attemptNumber: claimed.attempt_count,
        model: llmErr?.model ?? config.llm.model,
        prompt: llmErr?.prompt ?? null,
        rawResponse: llmErr?.rawResponse ?? null,
        status: 'failed',
        errorMessage,
        durationMs: llmErr?.durationMs ?? Date.now() - startedAt,
        createdAt: new Date().toISOString(),
      };

      const retriesRemain =
        claimed.attempt_count < config.maxExtractionAttempts;
      const nextStatus = retriesRemain ? 'queued' : 'failed';

      await pool.query(
        `UPDATE document_versions
         SET status = CASE WHEN status = 'superseded' THEN status ELSE $2 END,
             lease_expires_at = NULL,
             error_message = $3,
             runs = runs || $4::jsonb
         WHERE id = $1`,
        [claimed.id, nextStatus, errorMessage, JSON.stringify([runEntry])]
      );

      if (retriesRemain) {
        throw err;
      }
    }
  } finally {
    activeVersions.delete(versionId);
  }
}

async function startWorker(): Promise<void> {
  await runMigrations();

  const workerConnection = createRedisConnection();
  const worker = new Worker<ExtractionJobPayload>(
    EXTRACTION_QUEUE_NAME,
    processExtractionJob,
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
