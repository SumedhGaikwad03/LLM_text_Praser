# Document Extraction & Human Review Workbench

> **An evidence-verified PDF extraction pipeline:** extract structured fields with an LLM, reject ungrounded claims automatically, let humans review values beside their highlighted source quotes, and carry reviews forward across document revisions.

---

## 1. Overview & Tech Stack

### The Problem & How We Solve It
Clients send PDFs (invoices, leases, market reports) whose key fields need to be extracted into structured data—**without trusting an LLM blindly** and **without throwing away human review work whenever a PDF is revised**.

This system solves that across four guarantees:
1. **Non-blocking ingestion:** Uploads save the PDF, commit a `'queued'` record in PostgreSQL, push a lightweight trigger to Redis/BullMQ, and return `202 Accepted` immediately.
2. **Hallucination defense:** Every extracted field must carry a character-for-character verbatim `evidenceQuote` present in that version's normalized `parsed_text`. Missing fields or non-verbatim quotes are rejected and stored as explicit **gaps** (`is_gap = true`, `value = NULL`).
3. **Human-in-the-loop review:** Reviewers inspect values alongside highlighted source quotes in a split-screen React UI, approving accurate fields or saving corrections without overwriting the original LLM output.
4. **Shift-proof review carry-over:** When a new version arrives, prior versions remain immutable. Fields whose underlying evidence quote did not change carry over their prior approval or correction automatically; only changed or new fields return to `'pending'` with the previous version's value shown side-by-side.

### Tech Stack
| Layer | Technology | Role |
| :--- | :--- | :--- |
| **API Server** | **Node.js + TypeScript + Express + `multer` + `zod`** | Multipart PDF ingestion, request validation, and query/review endpoints |
| **System of Record** | **PostgreSQL 16 (`pg`, plain `schema.sql`)** | Durable state for documents, immutable versions, `parsed_text`, LLM run logs, extracted values, and reviews |
| **Job Queue** | **Redis 7 + BullMQ** | Ephemeral `{ versionId }` job triggers and exponential-backoff retries |
| **Extraction Engine** | **`pdf-parse` v2 + `openai` SDK** | Deterministic PDF text extraction and OpenAI-compatible JSON extraction (OpenRouter, OpenAI, Ollama, etc.) |
| **Review UI** | **React 19 + Vite + TypeScript + plain CSS** | Document list with adaptive polling, split-screen field review, version switcher, and quote highlighting |

---

## 2. Architecture & Data Pipeline

```mermaid
flowchart TD
    UI["React UI (Vite)"] -->|"POST PDF"| API["Express API + Multer (Save to ./uploads/)"]
    API -->|"1. Commit TX: status = queued"| PG[("PostgreSQL (System of Record)")]
    API -->|"2. Enqueue versionId after COMMIT"| REDIS["Redis + BullMQ (Ephemeral Trigger)"]
    API -->|"3. 202 Accepted"| UI

    REDIS -->|"Pop job"| WRK["Worker (extractor.ts)"]
    WRK -->|"Atomic Claim: extracting + 2m lease"| PG
    WRK --> PDF["pdf.ts (pdf-parse v2 -> normalized parsed_text)"]

    PDF -->|"Empty / scanned PDF"| FAIL["Fail Attempt -> Log in runs"]
    PDF -->|"Valid text"| LLM["llm.ts (temperature: 0 + Zod check)"]

    LLM -->|"Timeout / rate limit / bad JSON"| FAIL
    FAIL -->|"Retries remain"| RETRY["Reset status = queued -> BullMQ Backoff"]
    RETRY -.-> REDIS
    FAIL -->|"Max attempts reached"| FAILED["status = failed (Retryable in UI)"]

    LLM -->|"Valid JSON"| VER["verifier.ts (Strict parsedText.includes check)"]
    VER -->|"Quote missing or non-verbatim"| GAP["Mark is_gap = true (value = NULL)"]
    VER -->|"Exact verbatim quote"| OK["Verified Value + evidenceQuote"]

    GAP --> TX["Single-TX Commit (FOR UPDATE + carryover.ts)"]
    OK --> TX
    TX -->|"Already completed or superseded"| ABORT["Abort Commit (Keep history immutable)"]
    TX -->|"Active version"| DONE["Insert extracted_values -> status = completed"]
```

### End-to-End Flow
1. **Ingestion:** `POST /documents` (or `POST /documents/:id/versions`) streams the PDF to disk, writes metadata in Postgres inside `withTransaction`, and only *after* `COMMIT` enqueues `{ versionId }` into BullMQ.
2. **Extraction & Verification:** The worker claims the version in Postgres, parses the PDF once into `parsed_text`, queries the LLM, appends the prompt/raw response to `runs`, and filters every field through the verbatim quote check.
3. **Human Review:** React polls `GET /documents` every 2 seconds only while work is `'queued'` or `'extracting'`. Reviewers click a field card to highlight its quote in `parsed_text`, then click **Approve** or **Correct** (`POST /values/:valueId/review`).
4. **Re-Extraction (`v2+`):** Uploading a revised PDF creates a new immutable version (`v2`). Unchanged evidence quotes automatically inherit `v1`'s `approved`/`corrected` review (`is_carried_over = true`); changed evidence resets to `'pending'` with `v1`'s value and review displayed beside it.

---

## 3. Core Services & Codebase Structure

```text
├── backend/src/
│   ├── index.ts                     # Express entrypoint & /health check
│   ├── worker.ts                    # BullMQ worker loop, activeVersions Set & 15s reconciler timer
│   ├── config.ts                    # Typed .env config (resolves UPLOAD_DIR from repo root)
│   ├── schemas/documents.ts         # Allowed types (invoice, lease, market_report) & expected fields
│   ├── middleware/upload.ts         # multer PDF filter (≤ 20 MB) & failed-request file cleanup
│   ├── utils/http.ts                # asyncHandler, UUID/docId Zod schemas & row DTO mapper
│   ├── db/
│   │   ├── client.ts                # pg Pool & explicit withTransaction helper
│   │   ├── schema.sql               # 3-table PostgreSQL schema & indexes
│   │   ├── migrate.ts               # Applies schema.sql
│   │   └── seed.ts                  # Idempotent v1 seeding from seed-data/documents.json
│   ├── routes/
│   │   ├── documents.ts             # Upload, version upload, retry, list, and detail endpoints
│   │   └── reviews.ts               # Approve / correct review endpoint
│   └── services/
│       ├── extractor.ts             # Claim lease, parse, LLM call, verify, and atomic commit/catch
│       ├── pdf.ts                   # pdf-parse v2 extraction & deterministic text normalization
│       ├── llm.ts                   # OpenAI-compatible JSON client & Zod output validation
│       ├── verifier.ts              # Strict verbatim evidenceQuote hallucination guard
│       ├── carryover.ts             # Cross-version canonicalQuote comparison & review propagation
│       ├── documentQueries.ts       # List aggregation & versioned detail query builders
│       ├── queue.ts                 # BullMQ queue & deterministic jobId (extract-<versionId>)
│       └── reconciler.ts            # Startup + 15s recovery for FLUSHALL / crashed workers
└── frontend/src/
    ├── api/client.ts                # Typed fetch client
    ├── pages/
    │   ├── DocumentList.tsx         # Queue overview, adaptive 2s polling & upload triggers
    │   └── DocumentDetail.tsx       # Version switcher, review triage & split-screen workspace
    └── components/
        ├── UploadDocumentForm.tsx   # New document upload form
        ├── SummaryStrip.tsx         # Needs Review / Gaps / Approved / Corrected / Carried Over strip
        ├── FieldReviewCard.tsx      # Field card, gap display, vN diff banner & Approve/Correct form
        ├── DocumentTextViewer.tsx   # Immutable parsed_text viewer with verbatim quote highlighting
        ├── ExtractionRunsPanel.tsx  # Collapsible LLM prompt/response audit log
        └── StatusBadge.tsx          # Status pill component
```

---

## 4. Database Schema & Relationships (3 Tables)

Defined in [`backend/src/db/schema.sql`](backend/src/db/schema.sql):

```mermaid
erDiagram
    documents ||--o{ document_versions : "has versions"
    documents |o--o| document_versions : "current_version_id"
    document_versions ||--o{ extracted_values : "contains fields"
    extracted_values |o--o| extracted_values : "previous_value_id"

    documents {
        text id PK
        text type
        text title
        uuid current_version_id FK
    }

    document_versions {
        uuid id PK
        text document_id FK
        int version_number
        text file_path
        text parsed_text
        text status
        int attempt_count
        timestamptz lease_expires_at
        jsonb runs
    }

    extracted_values {
        uuid id PK
        uuid version_id FK
        text field_key
        text value
        text evidence_quote
        boolean is_gap
        text gap_reason
        text review_status
        text corrected_value
        text reviewer_note
        boolean is_carried_over
        uuid previous_value_id FK
    }
```

1. **`documents`** — Logical document identity (`id`, `type`, `title`, `current_version_id`).
2. **`document_versions`** — One immutable row per uploaded PDF (`version_number` with `UNIQUE(document_id, version_number)`), `file_path`, `original_filename`, normalized `parsed_text`, job state (`status`, `attempt_count`, `lease_expires_at`, `error_message`), and `runs` (`JSONB` array storing every LLM attempt's `prompt`, `rawResponse`, `model`, `durationMs`, and `errorMessage`).
3. **`extracted_values`** — One row per `(version_id, field_key)` enforced by `UNIQUE(version_id, field_key)`. Holds both the immutable LLM output (`value`, `evidence_quote`, `is_gap`, `gap_reason`) and the human review state (`review_status`, `corrected_value`, `reviewer_note`, `is_carried_over`, `previous_value_id`, `reviewed_at`).

**Why this design:**
- Freezing `parsed_text` on `document_versions` guarantees version $N$'s review UI and verbatim quote checks stay deterministic even after version $N+1$ is uploaded.
- Merging review columns into `extracted_values` keeps the raw LLM `value` untouched beside `corrected_value` without extra table joins, while `UNIQUE(version_id, field_key)` enforces DB-level idempotency.
- Keeping `is_carried_over` orthogonal to `review_status` (`pending | approved | corrected`) lets carried-over corrections preserve both their `"corrected"` status and `"carried over"` badge, making all 4 progress counts exact.

---

## 5. Redis vs. PostgreSQL Coordination & Failure Recovery

```mermaid
flowchart LR
    U["Upload PDF"] --> Q["queued"]
    Q -->|"Worker Claim (2m lease)"| E["extracting"]
    E -->|"Verified + Committed"| C["completed"]
    E -->|"Retries exhausted"| F["failed"]
    F -->|"Manual Retry API"| Q
    Q -->|"Newer v(N+1) uploaded"| S["superseded"]
    E -->|"Newer v(N+1) uploaded"| S
    E -->|"Crash / Redis FLUSHALL"| R["15s Reconciler (reconciler.ts)"]
    Q -->|"Missing from Redis"| R
    R -->|"Re-enqueue if attempts left"| Q
    R -->|"Attempts exhausted"| F
```

- **Redis + BullMQ (Ephemeral Trigger Only):** Stores only `{ versionId }` triggers, exponential-backoff timers, and transient worker locks (`jobId: extract-<versionId>`, `removeOnComplete: true`, `removeOnFail: true`).
- **PostgreSQL (System of Record):** Owns all durable state (`status`, `attempt_count`, `lease_expires_at`, `parsed_text`, `runs`, `extracted_values`).

**Consistency & Recovery Guarantees:**
1. **Postgres-first uploads:** API endpoints commit the PDF path and `'queued'` row to Postgres *before* calling `enqueueExtraction(versionId)`.
2. **Atomic claim & lease:** [`extractor.ts`](backend/src/services/extractor.ts) atomically flips `'queued'` (or expired `'extracting'`) → `'extracting'` with a 2-minute `lease_expires_at` and increments `attempt_count`.
3. **Retries vs. visible failures:** On error, `extractor.ts` logs the failed run into `runs`. If `attempt_count < MAX_EXTRACTION_ATTEMPTS`, it resets `status = 'queued'` and `lease_expires_at = NULL` and rethrows so BullMQ schedules exponential backoff. Once attempts exhaust, it sets `status = 'failed'` with `error_message` (retryable via `POST /documents/:id/versions/:versionId/retry`, which clears any stale BullMQ job and re-enqueues).
4. **Idempotent commit:** Inside `withTransaction`, `SELECT status ... FOR UPDATE` aborts if already `'completed'` or `'superseded'`, and values insert via `ON CONFLICT (version_id, field_key) DO NOTHING`.
5. **Startup & 15s Reconciler (`FLUSHALL` recovery):** [`worker.ts`](backend/src/worker.ts) tracks in-flight jobs in an in-memory `activeVersions` `Set`. On boot and every 15 seconds, [`reconcilePendingVersions`](backend/src/services/reconciler.ts) scans Postgres for `'queued'` or `'extracting'` rows not in `activeVersions` and checks `extractionQueue.getJob(...)`. Any row missing from Redis (e.g., after `redis-cli FLUSHALL`) or with an expired lease is reset to `'queued'` and re-enqueued (or marked `'failed'` if attempts are exhausted)—never stuck.

---

## 6. Open Design Decisions & Trade-Offs

| Decision | Choice | Why |
| :--- | :--- | :--- |
| **Correction model** | `corrected_value` + `reviewer_note` live beside `value` | Keeps the raw LLM output intact for auditability and v1 → v2 diffs. |
| **Hallucination defense** | Normalize PDF text once (`parsed_text`); require strict `parsedText.includes(evidenceQuote)` | Missing fields or paraphrased/invented quotes become `is_gap = true` (`value = NULL`), never kept unverified. |
| **What "unchanged evidence" means** | `canonicalQuote(q) = q.replace(/\s+/g, ' ').trim()` matched per `field_key` against latest `completed` prior version | Immune to character/line-offset shifts when paragraphs or line items are added/removed elsewhere in the PDF. |
| **Concurrent upload while extracting** | **Supersede** (`status = 'superseded'`) | Upload returns `202` immediately, `current_version_id` moves to the new version, queued BullMQ jobs for the older version are removed, and any late in-flight worker aborts before committing. |
| **UI updates** | Adaptive 2s polling (only while any item is `queued` or `extracting`) | Stateless across API restarts, needs zero SSE/WebSocket reconnect plumbing, and stops polling once idle. |
| **PDF parser** | `pdf-parse` v2 (`PDFParse`) | `pdf-parse` v1 threw `bad XRef entry` on the sample ReportLab PDFs; v2 parses all 4 cleanly. |

---

## 7. API Reference

| Method | Path | Behavior & Validation |
| :--- | :--- | :--- |
| `GET` | `/health` | Verifies PostgreSQL (`SELECT 1`) and Redis (`PING`) connectivity. |
| `POST` | `/documents` | Multipart PDF upload (`type`: `invoice \| lease \| market_report`, `title`, `file` `.pdf` ≤ 20 MB). Creates v1 `'queued'`, enqueues job, returns `202`. |
| `POST` | `/documents/:id/versions` | Multipart PDF upload (`file` `.pdf` ≤ 20 MB). Supersedes active prior versions, creates `v(N+1)` `'queued'`, enqueues job, returns `202`. |
| `POST` | `/documents/:id/versions/:versionId/retry` | Clears any stale BullMQ job and re-queues a `'failed'` version (`202`, or `409` if not `'failed'`). |
| `GET` | `/documents` | Lists documents with current version, status, and review counts (`pending`, `approved`, `corrected`, `carriedOver`, `gaps`). |
| `GET` | `/documents/:id` | Returns document metadata, version list, current version's `parsedText`, `extractedValues` (with `previousValue`), and `runs`. |
| `GET` | `/documents/:id/versions/:versionId` | Returns a specific historical version cleanly. |
| `POST` | `/values/:valueId/review` | Submits `{ action: "approve" }` (returns `400` on gaps) or `{ action: "correct", correctedValue, note? }` (`note` max 1,000 chars). |

---

## 8. Trade-Offs & Scaling to 10,000 Documents

### Cut for Time / Next Steps
- **Cut for time:** Automated integration test suite (Vitest/Supertest), user auth & multi-reviewer attribution, dynamic schema UI (expected fields live in [`backend/src/schemas/documents.ts`](backend/src/schemas/documents.ts)), and OCR for scanned/image-only PDFs.
- **Next:** Automated drills for `FLUSHALL` recovery, duplicate execution idempotency, and v1 → v2 carry-over; aligning `openai` `maxRetries: 0` with dynamic BullMQ `lockDuration` > `LLM_TIMEOUT_MS` for slow local models.

### What Would Change at 10,000 Documents
1. **Object Storage:** Move PDFs from local `./uploads/` to S3/R2/GCS so stateless API and worker containers scale horizontally without a shared disk.
2. **Pagination & Query Optimization:** Add cursor/limit pagination, search, and status filters to `GET /documents` instead of aggregating all `extracted_values` on every poll.
3. **Separate `extraction_runs` & `review_events` Tables:** Move `runs` JSONB out of `document_versions` into an append-only table so large prompt/response logs don't bloat version rows, and track reviewer audit events.
4. **Worker Rate Limiting & Lock Renewal:** Run multiple worker pods with BullMQ rate limiters matched to LLM quotas, plus `lockDuration` / renewal above `LLM_TIMEOUT_MS`.
5. **OCR & Multi-Page Chunking:** Add OCR fallback for image-only PDFs and page-indexed chunking for large documents.

---

## 9. Edge Cases & How We Handle Them

| Edge Case | How the System Handles It |
| :--- | :--- |
| **Redis wiped (`FLUSHALL`) or worker crashes mid-job** | Postgres holds all durable state. On boot and every 15s, [`reconcilePendingVersions`](backend/src/services/reconciler.ts) skips in-memory `activeVersions`, detects `'queued'` or `'extracting'` rows missing from Redis (or with an expired 2-minute `lease_expires_at`), resets `'extracting'` → `'queued'`, and re-enqueues them—or marks `'failed'` once `MAX_EXTRACTION_ATTEMPTS` is reached. |
| **Duplicate extraction / retry / crash recovery** | BullMQ deduplicates jobs via deterministic `jobId: extract-<versionId>`. Inside `withTransaction`, `SELECT status ... FOR UPDATE` aborts if `'completed'` or `'superseded'`, and `UNIQUE(version_id, field_key)` with `ON CONFLICT DO NOTHING` guarantees zero duplicate rows. |
| **LLM hallucinates, paraphrases, or skips a field** | [`verifyExtractedFields`](backend/src/services/verifier.ts) checks strict `parsedText.includes(evidenceQuote)` against the version's frozen `parsed_text`. Missing, empty, or non-verbatim quotes are rejected and stored as gaps (`is_gap = true`, `value = NULL`) with a `gapReason`. `POST /values/:valueId/review` returns `400` if anyone attempts to `approve` a gap directly. |
| **New version uploaded while previous version is still extracting** | `POST /documents/:id/versions` locks the `documents` row (`FOR UPDATE`), marks prior `'queued'`/`'extracting'` versions `'superseded'`, moves `current_version_id` to `v(N+1)`, removes queued BullMQ jobs via `removeJobIfExists`, and returns `202` immediately. If the older worker finishes late, its commit transaction sees `status = 'superseded'` and aborts. |
| **Document text shifts across revisions (`v1` → `v2`)** | [`carryover.ts`](backend/src/services/carryover.ts) matches by `field_key` against the latest `'completed'` prior version using whitespace-normalized `canonicalQuote` strings rather than character/line offsets, so inserting paragraphs elsewhere doesn't force re-review of unchanged fields. |
| **Bad JSON, rate limits, timeouts, or corrupt/scanned PDFs** | [`pdf.ts`](backend/src/services/pdf.ts) throws explicitly if `parsed_text` is empty; [`llm.ts`](backend/src/services/llm.ts) attaches the `prompt` and `rawResponse` onto `LlmExtractionError` even on Zod/JSON errors; [`extractor.ts`](backend/src/services/extractor.ts) logs every attempt into `runs`, resets `'queued'` while retries remain for BullMQ exponential backoff, and marks `'failed'` once exhausted so the UI **Retry** action can re-queue cleanly. |
| **Failed upload validation or DB error after Multer writes file** | `cleanupUploadedFile` in [`upload.ts`](backend/src/middleware/upload.ts) unlinks the temporary PDF in `./uploads/` whenever body validation, `404` lookup, or the Postgres transaction fails. |

---

## 10. Running Locally & What to Click First

### Prerequisites
- **Node.js** 20+ (`v22` tested) and `npm`
- **Docker** & **Docker Compose**
- An **OpenAI-compatible LLM endpoint** (OpenRouter, OpenAI, Groq, Gemini OpenAI-compat, or local Ollama)

### Setup Steps
1. **Configure `.env`** (copy `.env.example` to `.env` in the repo root):
   ```bash
   cp .env.example .env
   ```
   Key variables:
   - `DATABASE_URL=postgresql://postgres:postgres@localhost:5433/doc_extractor` *(Docker exposes host port `5433` → container `5432` to avoid colliding with any local Postgres on `5432`)*
   - `REDIS_URL=redis://localhost:6379`
   - `UPLOAD_DIR=./uploads` *(resolved relative to the **repo root** by `backend/src/config.ts`)*
   - `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`, `LLM_TIMEOUT_MS`, `WORKER_CONCURRENCY`, `MAX_EXTRACTION_ATTEMPTS`
   > **Model tip:** Hosted models (`openai/gpt-4o-mini`, `gemini-2.5-flash`) finish in seconds with strong verbatim-quote accuracy. For local CPU Ollama, use a lighter non-thinking model (e.g., `llama3.2:3b` or `qwen2.5:3b`) with `WORKER_CONCURRENCY=1`.

2. **Start Postgres & Redis:**
   ```bash
   docker compose up -d --wait
   ```

3. **Install dependencies, migrate, and seed v1 documents:**
   ```bash
   npm --prefix backend install
   npm --prefix frontend install
   npm --prefix backend run migrate
   npm --prefix backend run seed
   ```
   `seed` inserts version 1 of `doc-invoice-001`, `doc-lease-001`, and `doc-report-001` from [`seed-data/documents.json`](seed-data/documents.json) (`invoice-001.v2.pdf` is left unseeded for testing re-extraction).

4. **Start the 3 processes** (in separate terminals from the repo root):
   ```bash
   npm --prefix backend run dev:api      # Express API on http://localhost:3001 (/health)
   npm --prefix backend run dev:worker   # BullMQ extraction worker + 15s reconciler
   npm --prefix frontend run dev         # React UI on http://localhost:5173
   ```

### What to Click First
1. Open **http://localhost:5173/** and watch the 3 seeded v1 documents move from `queued` / `extracting` → `completed`.
2. Open **Market report excerpt** (`doc-report-001`) to see `median_household_income` flagged as a **`Gap`**, and click any extracted field card to scroll to and highlight its verbatim quote in the right-hand text viewer.
3. Open **Invoice — Meridian Office Supplies** (`doc-invoice-001`), **Approve** accurate fields and **Correct** at least one field.
4. Click **Upload New Version** on `doc-invoice-001` and upload [`seed-data/invoice-001.v2.pdf`](seed-data/invoice-001.v2.pdf):
   - Unchanged fields (`invoice_number`, `issue_date`, `vendor_name`) show **`Carried Over`** with v1's review preserved.
   - Changed fields (`due_date`, `total_amount`) reset to **`Pending`** with v1's previous value and review shown beside v2's new value.
   - Switch back to **`v1`** in the header dropdown to verify historical immutability.

### Verification & Failure Drills
```bash
# Typecheck & production builds
npm --prefix backend run build
npm --prefix frontend run build

# Wipe Redis mid-run to test FLUSHALL recovery
docker exec doc-extractor-redis redis-cli FLUSHALL
```
Restart `dev:worker` (or wait up to 15s for the reconciler sweep)—Postgres retains all state and orphaned jobs are automatically re-queued.
