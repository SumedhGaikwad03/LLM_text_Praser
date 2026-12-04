# Document Extraction & Human Review Workbench

End-to-end PDF ingestion, LLM-powered structured extraction with verbatim hallucination defense, human-in-the-loop review, and version-aware review carry-over.

Built with **Node.js + TypeScript + Express**, **PostgreSQL**, **Redis + BullMQ**, **`pdf-parse` v2**, **`openai` SDK**, and **React + Vite**.

---

## 1. Prerequisites

- **Node.js** 20+ (`v22` tested) and `npm`
- **Docker** & **Docker Compose** (for PostgreSQL 16 and Redis 7)
- An **OpenAI-compatible LLM API key** (OpenRouter, OpenAI, Groq, Gemini OpenAI-compat, or local Ollama)

---

## 2. How to Run It

### Step 1 — Configure Environment Variables
Copy `.env.example` to `.env` in the repository root and set your LLM credentials:

```bash
cp .env.example .env
```

Key variables in `.env`:

| Variable | Default | Notes |
| :--- | :--- | :--- |
| `PORT` | `3001` | Express API port |
| `DATABASE_URL` | `postgresql://postgres:postgres@localhost:5433/doc_extractor` | Docker Postgres mapped to host `5433` |
| `REDIS_URL` | `redis://localhost:6379` | Docker Redis on `6379` |
| `UPLOAD_DIR` | `./uploads` | Local directory for uploaded PDFs |
| `LLM_BASE_URL` | `https://openrouter.ai/api/v1` | Any OpenAI-compatible `/v1` base URL |
| `LLM_API_KEY` | *(required)* | Provider API key (use any non-empty placeholder for local Ollama) |
| `LLM_MODEL` | `openai/gpt-4o-mini` | Recommended fast model with reliable JSON & verbatim quotes |
| `LLM_TIMEOUT_MS` | `60000` | Request timeout per LLM call (ms) |
| `WORKER_CONCURRENCY` | `3` | Set to `1` if running a local CPU model |
| `MAX_EXTRACTION_ATTEMPTS` | `3` | Total attempts before marking a version `failed` |
| `VITE_API_URL` | `http://localhost:3001` | Backend URL used by the React app |

> **Tip:** Hosted models like `openai/gpt-4o-mini` (via OpenRouter or OpenAI) or `gemini-2.5-flash` complete all 3 sample documents in a few seconds with high verbatim-quote accuracy. Local CPU models (e.g., `qwen3:4b`) can easily hit timeouts unless `WORKER_CONCURRENCY=1` and `LLM_TIMEOUT_MS` is raised.

### Step 2 — Start PostgreSQL & Redis
```bash
docker compose up -d --wait
```
This starts:
- `doc-extractor-postgres` (`postgres:16-alpine`) on **`localhost:5433`** with a persistent `pgdata` Docker volume.
- `doc-extractor-redis` (`redis:7-alpine`) on **`localhost:6379`**.

### Step 3 — Install Dependencies
```bash
npm --prefix backend install
npm --prefix frontend install
```

### Step 4 — Migrate Schema & Seed Version 1 Sample Documents
```bash
npm --prefix backend run migrate
npm --prefix backend run seed
```
- `migrate` runs [`backend/src/db/schema.sql`](backend/src/db/schema.sql).
- `seed` reads [`seed-data/documents.json`](seed-data/documents.json) and seeds **version 1** of each document (`doc-invoice-001`, `doc-lease-001`, `doc-report-001`) as `'queued'` and pushes their extraction jobs to BullMQ. (`invoice-001.v2.pdf` is intentionally not seeded so you can upload it to test re-extraction.)

### Step 5 — Start the API, Worker, and Frontend
Run these three processes in separate terminals from the repo root:

```bash
# Terminal 1 — Express API (http://localhost:3001)
npm --prefix backend run dev:api

# Terminal 2 — BullMQ Extraction Worker
npm --prefix backend run dev:worker

# Terminal 3 — React Review UI (http://localhost:5173)
npm --prefix frontend run dev
```

Verify API health anytime at `GET http://localhost:3001/health` (`{"ok":true,"postgres":"up","redis":"up"}`).

---

## 3. What to Click First

1. Open **http://localhost:5173/**. You will see the 3 seeded v1 documents transition automatically from `queued` / `extracting` → `completed` (the UI polls every 2s while work is in flight).
2. Open **Market report excerpt — Eastport Rental Market, Q3** (`doc-report-001`):
   - `median_household_income` is absent from the PDF and appears clearly marked as a **`Gap`** with its reason.
   - Click any extracted field card to highlight and scroll to its verbatim `evidenceQuote` inside the right-hand document text panel.
3. Open **Invoice — Meridian Office Supplies** (`doc-invoice-001`):
   - **Approve** fields that look accurate and **Correct** at least one field (supplying a corrected value and optional note).
4. Click **Upload New Version** on `doc-invoice-001` and select [`seed-data/invoice-001.v2.pdf`](seed-data/invoice-001.v2.pdf):
   - Once v2 finishes extracting, `invoice_number`, `issue_date`, and `vendor_name` (unchanged evidence) show **`Carried Over`** with your v1 approvals/corrections intact.
   - `due_date` and `total_amount` (changed evidence) reset to **`Pending`** and display v1's previous value and review right beside the new v2 value.
   - Use the version dropdown in the header to switch back to **`v1`** and confirm its text, values, and reviews remain completely immutable.

---

## 4. Database Schema & Why (3 Tables)

Defined in [`backend/src/db/schema.sql`](backend/src/db/schema.sql):

```text
documents (1) ────────< (N) document_versions (1) ────────< (N) extracted_values
   │                            │                                      │
   └─ current_version_id ───────┘                                      └─ previous_value_id (self-FK)
```

1. **`documents`** — Logical document identity (`id`, `type`, `title`, `current_version_id`).
2. **`document_versions`** — Each uploaded PDF (`version_number` with `UNIQUE(document_id, version_number)`), `file_path`, `original_filename`, immutable normalized `parsed_text`, job state (`status`, `attempt_count`, `lease_expires_at`, `error_message`), and `runs` (`JSONB` array storing every LLM attempt's `prompt`, `rawResponse`, `model`, `durationMs`, and `errorMessage` for debugging).
3. **`extracted_values`** — One row per `(version_id, field_key)` enforced by `UNIQUE(version_id, field_key)`. Stores both the immutable LLM output (`value`, `evidence_quote`, `is_gap`, `gap_reason`) and the human review state (`review_status`, `corrected_value`, `reviewer_note`, `is_carried_over`, `previous_value_id`, `reviewed_at`).

**Why this structure:**
- Storing `parsed_text` per version guarantees version $N$'s review UI and verbatim quote verification always run against version $N$'s exact text even after version $N+1$ exists.
- Merging review columns into `extracted_values` keeps the original LLM `value` untouched beside `corrected_value` and avoids extra joins while keeping `UNIQUE(version_id, field_key)` idempotent.
- Keeping `is_carried_over` (`boolean`) separate from `review_status` (`pending | approved | corrected`) lets carried-over corrections retain both their `"corrected"` decision and `"carried over"` badge, while making the 4 progress counts exact.

---

## 5. Redis vs. PostgreSQL Coordination & Failure Recovery

- **Redis + BullMQ (Ephemeral Trigger Only):** Stores only `{ versionId }` notifications, exponential backoff timers, and transient worker locks (`jobId: extract-<versionId>`, `removeOnComplete: true`, `removeOnFail: true`).
- **PostgreSQL (System of Record):** Owns all durable state (`status`, `attempt_count`, `lease_expires_at`, `parsed_text`, `runs`, `extracted_values`).

**How they stay consistent when one fails:**
1. **Postgres-first upload:** `POST /documents` and `POST /documents/:id/versions` commit the PDF path and `'queued'` row to Postgres *before* calling `enqueueExtraction(versionId)`, then return `202 Accepted` immediately.
2. **Atomic claim + lease:** `worker.ts` atomically flips `'queued'` (or expired `'extracting'`) → `'extracting'` with a 2-minute `lease_expires_at` and increments `attempt_count`.
3. **Retry vs. visible failure:** On error, the `catch` block logs the attempt into `runs`. If `attempt_count < MAX_EXTRACTION_ATTEMPTS`, it resets `status = 'queued'` and `lease_expires_at = NULL` and rethrows so BullMQ runs exponential backoff. Once attempts exhaust, it sets `status = 'failed'` with `error_message` so the UI displays a **Retry** button (`POST /documents/:id/versions/:versionId/retry` clears any stale BullMQ job and re-enqueues).
4. **Idempotent commit:** Inside a single Postgres transaction, `SELECT status ... FOR UPDATE` aborts if already `'completed'` or `'superseded'`, and values insert with `ON CONFLICT (version_id, field_key) DO NOTHING`. Running the same version twice never duplicates values.
5. **Startup & 15s Reconciler (`FLUSHALL` recovery):** `worker.ts` tracks locally running jobs in an in-memory `activeVersions` `Set`. On boot and every 15 seconds, [`reconcilePendingVersions`](backend/src/services/reconciler.ts) queries Postgres for `'queued'` or `'extracting'` rows not in `activeVersions` and checks `extractionQueue.getJob(...)`. Any row missing from Redis (e.g., after `redis-cli FLUSHALL` + restart) or with an expired lease is recovered back to `'queued'` and re-enqueued (or marked `'failed'` if attempts are exhausted)—never stuck.

---

## 6. Open Design Decisions & Choices

| Decision | Choice | Why |
| :--- | :--- | :--- |
| **Correction storage** | `corrected_value` + `reviewer_note` live beside `value` | Preserves raw LLM output for auditability and v1 → v2 diffing. |
| **Hallucination defense** | Normalize PDF text once (`parsed_text`), require strict `parsedText.includes(evidenceQuote)` | Any missing field or non-verbatim/paraphrased quote is stored as `is_gap = true` (`value = NULL`), never kept unverified. |
| **What "unchanged evidence" means** | `canonicalQuote(q) = q.replace(/\s+/g, ' ').trim()` matched per `field_key` against latest `completed` prior version | Immune to character/line-offset shifts when paragraphs or line items are added/removed elsewhere in the PDF. |
| **Concurrent upload while extracting** | **Supersede** (`status = 'superseded'`) | Upload returns `202` immediately, `current_version_id` moves to the new version, waiting BullMQ jobs for the older version are removed, and any in-flight worker aborts before committing. |
| **UI updates** | Adaptive 2s polling (only while any item is `queued` or `extracting`) | Stateless, requires zero SSE/WebSocket reconnect logic on server restarts, and costs nothing once idle. |
| **PDF library** | `pdf-parse` v2 (`PDFParse`) | `pdf-parse` v1 failed with `bad XRef entry` on the sample ReportLab PDFs; v2 parses all 4 cleanly. |

---

## 7. API Endpoints

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/health` | Postgres + Redis connectivity check |
| `POST` | `/documents` | Multipart PDF upload (`type`, `title`, `file`) → creates v1 `'queued'`, returns `202` |
| `POST` | `/documents/:id/versions` | Multipart PDF upload (`file`) → supersedes in-flight version, creates v(N+1), returns `202` |
| `POST` | `/documents/:id/versions/:versionId/retry` | Clears stale BullMQ job and re-queues a `'failed'` version (`202`) |
| `GET` | `/documents` | Lists documents with current version, status, and review counts (`pending`, `approved`, `corrected`, `carriedOver`, `gaps`) |
| `GET` | `/documents/:id` | Returns document metadata, version list, current version's `parsedText`, `extractedValues` (with `previousValue`), and `runs` |
| `GET` | `/documents/:id/versions/:versionId` | Returns a specific historical version cleanly |
| `POST` | `/values/:valueId/review` | Submits `{ action: "approve" }` or `{ action: "correct", correctedValue, note? }` |

---

## 8. Failure Drills & Verification Commands

- **Typecheck & Production Build:**
  ```bash
  npm --prefix backend run build
  npm --prefix frontend run build
  ```
- **Redis `FLUSHALL` Recovery Test:**
  While a document is `'queued'` or `'extracting'`, wipe Redis and restart the worker:
  ```bash
  docker exec doc-extractor-redis redis-cli FLUSHALL
  ```
  Restart `npm --prefix backend run dev:worker` (or wait up to 15s for the reconciler sweep). Postgres retains all state and the reconciler re-enqueues orphaned jobs automatically.

---

## 9. What Was Cut for Time & What's Next

- **Cut for time:** Automated integration test suite (Vitest/Supertest), user authentication/multi-reviewer attribution, dynamic schema management UI (document types & expected fields are defined in [`backend/src/schemas/documents.ts`](backend/src/schemas/documents.ts)), and OCR fallback for scanned/image-only PDFs.
- **Next steps:** Add automated tests covering `FLUSHALL` recovery, duplicate-run idempotency, and v1 → v2 carry-over; surface inline diff highlighting inside `runs` debugging; add bulk-approve for high-confidence fields.

---

## 10. What Would Change at 10,000 Documents

1. **Blob Storage:** Move PDFs out of local `./uploads/` into S3/GCS so multiple stateless API and worker containers share access without sticky local disks.
2. **Pagination & Indexing:** Add cursor/limit pagination, search, and status filters to `GET /documents`, and avoid loading full `parsed_text` / `runs` payloads unless viewing a specific version.
3. **Worker Throughput & Queue Tuning:** Run horizontally scaled worker replicas with BullMQ rate limiters tuned to LLM RPM/TPM quotas, and set BullMQ `lockDuration` above `LLM_TIMEOUT_MS` (or renew locks periodically) so slow extractions never lose locks.
4. **Separate `runs` / `review_events` Audit Table:** Move `runs` JSONB out of `document_versions` into an append-only table so large prompt/response logs don't bloat version rows, and record a multi-user review audit trail.
5. **Document Chunking & OCR:** Support multi-page PDFs (OCR fallback via Tesseract/Vision APIs and page-indexed `parsed_text`) rather than single-prompt full-text extraction.
