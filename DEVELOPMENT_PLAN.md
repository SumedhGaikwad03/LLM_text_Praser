# Development & Architecture Plan

End-to-end PDF document extraction, human review, and version-aware re-extraction application built with **Node.js + TypeScript**, **PostgreSQL**, **Redis + BullMQ**, and **React (Vite)**.

---

## 1. Tech Stack & Rationale (Keep It Simple)

| Layer | Choice | Why (and what we skipped) |
| :--- | :--- | :--- |
| **Backend API** | **Express + TypeScript + `multer` + `zod`** | Minimal boilerplate for ~7 routes and multipart PDF uploads; `zod` validates both HTTP inputs and LLM outputs. Skips NestJS DI/module overhead. |
| **System of Record** | **PostgreSQL (Docker `pgdata` volume) + raw `pg` + plain `schema.sql`** | Relational/transactional guarantees (`UNIQUE`, `FOR UPDATE`, version FKs). Raw `pg` avoids ORM codegen/sync quirks and keeps Redis/Postgres consistency transactions explicit. Exposed on `5432` (or `5433:5432` if `5432` is busy). |
| **Background Queue** | **Redis (Docker `6379`) + BullMQ** | Required by the assignment for instant uploads and restart-safe async jobs. Exposed on `6379` so `redis-cli FLUSHALL` can be tested directly. |
| **PDF & LLM Extraction** | **`pdf-parse` + official `openai` SDK** | `pdf-parse` extracts PDF text in one call. Official `openai` SDK configured via `.env` (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`) supports OpenRouter (`https://openrouter.ai/api/v1`) or any OpenAI-compatible provider with zero code changes. Target JSON schema is embedded in the prompt; `response_format` (`json_object` safe default, or `json_schema`) + `zod` validation run before verbatim quote verification. `temperature: 0`, generous timeouts, and BullMQ exponential backoff retries handle transient failures; prompt + raw response are logged per attempt in Postgres. |
| **Frontend** | **React + Vite + TypeScript + plain CSS** | Lightweight SPA for a 2-screen review workflow using standard `fetch` + React hooks. Skips Next.js SSR, Redux, and TanStack Query. |
| **Local Infra** | **`docker-compose.yml` (Postgres + Redis)** | One-command dependency startup with persistent `pgdata` volume for Postgres and clean Redis exposure for failure drills. |

---

## 2. Core Requirements & Guarantees

1. **Instant Upload:** Uploading a new document or a new version returns `202 Accepted` immediately; extraction runs asynchronously in a background worker.
2. **LLM-Based Extraction + Hallucination Defense:**
   - Parse PDF text deterministically per version and store `parsed_text` immutably on that version.
   - Extract each expected field with an LLM using structured JSON output.
   - Every extracted value must include a verbatim `evidence_quote` present in that version's `parsed_text`.
   - Any missing field or any value whose `evidence_quote` does not appear verbatim in `parsed_text` is stored as a **gap** (`is_gap = true`) with a reason—never guessed or kept unverified.
   - Store prompt + raw LLM response per attempt for debuggability.
3. **Resilience & Strict Postgres / Redis Boundary:**
   - **Redis + BullMQ (Ephemeral Trigger Only):** Strictly holds `{ versionId }` job triggers with `removeOnComplete: true` and `removeOnFail: true` (plus clearing any stale job on manual retry) so deterministic `jobId: extract-<versionId>` never blocks re-enqueueing after a failure.
   - **PostgreSQL (System of Record):** Stores all durable state (`documents`, `document_versions` including `parsed_text`, `status`, `attempt_count`, `lease_expires_at`, and `runs` JSONB, plus `extracted_values` with merged review fields).
   - **Lease, Retries & `FLUSHALL` Safety:** Worker claims a job atomically in Postgres with a 2-minute `lease_expires_at`. In the worker's `catch` block, if retries remain, it resets `status = 'queued'` and `lease_expires_at = NULL` so BullMQ exponential backoff retries aren't blocked by the lease (or marks `status = 'failed'` once `MAX_ATTEMPTS` is reached). An in-memory `activeVersions` `Set` in `worker.ts` lets the startup and 15-second reconciler skip in-flight jobs while immediately recovering any orphaned `'queued'` or `'extracting'` rows missing from Redis after a crash or `FLUSHALL`.
   - **Idempotency:** BullMQ `jobId: extract-<versionId>` deduplicates queued jobs, while the final commit runs inside a single Postgres transaction guarded by `SELECT ... FOR UPDATE` and `UNIQUE(version_id, field_key)` (`ON CONFLICT DO NOTHING`) so duplicate runs never duplicate rows.
4. **Versioned Re-extraction & Review Carry-Over:**
   - Earlier versions and their `parsed_text`, values, and reviews remain immutable and queryable.
   - When version $N+1$ finishes extracting, each `field_key` is compared against the latest completed prior version:
     - **Unchanged evidence quote** (canonical whitespace match, independent of line/offset shifts) → carries over prior `approved` or `corrected` review and marks `is_carried_over = true`.
     - **Changed evidence quote** (or transition to/from gap) → resets review to `pending` and links `previous_value_id` so the UI displays the previous value and review beside the new value.
5. **Concurrent Version Policy (`Supersede`):**
   - If version $N+1$ arrives while version $N$ is still `queued` or `extracting`, $N+1$ is accepted immediately, `documents.current_version_id` moves to $N+1$, and version $N$ is marked `superseded` (remaining visible in version history without blocking $N+1$).

---

## 3. Proposed Repository Layout

```text
.
├── docker-compose.yml          # PostgreSQL (pgdata volume) + Redis (6379)
├── .env.example                # DB, Redis, LLM_BASE_URL/KEY/MODEL, upload dir
├── DEVELOPMENT_PLAN.md         # This document
├── README.md                   # Final engineer onboarding & design notes
├── seed-data/                  # Sample PDFs, manifest, and field schemas
├── backend/
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts            # Express API entrypoint
│       ├── worker.ts           # BullMQ worker + startup/lease reconciler
│       ├── config.ts           # Env & typed config
│       ├── db/
│       │   ├── client.ts       # Raw pg Pool + transaction helper
│       │   ├── schema.sql      # Plain SQL tables, constraints & indexes
│       │   ├── migrate.ts      # Runs schema.sql on startup/CLI
│       │   └── seed.ts         # Manifest + v1 PDF seeding script
│       ├── schemas/            # Field definitions per document type (Zod)
│       ├── services/
│       │   ├── pdf.ts          # pdf-parse extraction & text normalization
│       │   ├── llm.ts          # OpenAI-compatible structured extraction client
│       │   ├── verifier.ts     # Verbatim quote hallucination guard
│       │   ├── carryover.ts    # Cross-version evidence comparison & carry-over
│       │   ├── queue.ts        # BullMQ queue & deterministic job enqueueing
│       │   └── reconciler.ts   # FLUSHALL & crash recovery loop
│       └── routes/
│           ├── documents.ts    # Upload, list, detail, version upload, retry
│           └── reviews.ts      # Approve / correct extracted values
└── frontend/
    ├── package.json
    ├── tsconfig.json
    └── src/
        ├── App.tsx
        ├── api/                # Typed fetch API client
        ├── pages/
        │   ├── DocumentList.tsx
        │   └── DocumentDetail.tsx
        └── components/         # Status badges, field review cards, text viewer
```

---

## 4. PostgreSQL Schema (3 Tables)

### `documents`
- `id` (`TEXT PRIMARY KEY` — matches manifest IDs or generated UUID)
- `type` (`TEXT NOT NULL` — e.g. `invoice`, `lease`, `report`)
- `title` (`TEXT NOT NULL`)
- `current_version_id` (`UUID NULL`)
- `created_at` (`TIMESTAMPTZ NOT NULL DEFAULT now()`)
- `updated_at` (`TIMESTAMPTZ NOT NULL DEFAULT now()`)

### `document_versions`
- `id` (`UUID PRIMARY KEY`)
- `document_id` (`TEXT NOT NULL REFERENCES documents(id)`)
- `version_number` (`INT NOT NULL`, `UNIQUE(document_id, version_number)`)
- `file_path` (`TEXT NOT NULL`)
- `original_filename` (`TEXT NOT NULL`)
- `parsed_text` (`TEXT NULL` — normalized text captured once per version, immutable)
- `status` (`TEXT NOT NULL` — `queued | extracting | completed | failed | superseded`)
- `error_message` (`TEXT NULL`)
- `attempt_count` (`INT NOT NULL DEFAULT 0`)
- `lease_expires_at` (`TIMESTAMPTZ NULL`)
- `runs` (`JSONB NOT NULL DEFAULT '[]'::jsonb` — array of `{ attempt_number, model, prompt, raw_response, status, error_message, duration_ms, created_at }` per LLM attempt)
- `created_at` (`TIMESTAMPTZ NOT NULL DEFAULT now()`)
- `completed_at` (`TIMESTAMPTZ NULL`)

### `extracted_values` (includes merged review state)
- `id` (`UUID PRIMARY KEY`)
- `version_id` (`UUID NOT NULL REFERENCES document_versions(id)`)
- `field_key` (`TEXT NOT NULL`, `UNIQUE(version_id, field_key)`)
- `value` (`TEXT NULL` — original LLM output; `NULL` when `is_gap = true`)
- `evidence_quote` (`TEXT NULL`)
- `is_gap` (`BOOLEAN NOT NULL DEFAULT false`)
- `gap_reason` (`TEXT NULL`)
- `review_status` (`TEXT NOT NULL DEFAULT 'pending'` — `pending | approved | corrected`)
- `corrected_value` (`TEXT NULL` — lives beside `value` so original LLM output stays untouched)
- `reviewer_note` (`TEXT NULL`)
- `is_carried_over` (`BOOLEAN NOT NULL DEFAULT false`)
- `previous_value_id` (`UUID NULL REFERENCES extracted_values(id)` — links prior version's row for carry-over & diff display)
- `reviewed_at` (`TIMESTAMPTZ NULL`)
- `created_at` (`TIMESTAMPTZ NOT NULL DEFAULT now()`)
- `updated_at` (`TIMESTAMPTZ NOT NULL DEFAULT now()`)

---

## 5. API Endpoints

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `POST` | `/documents` | Upload a new PDF (`type`, `title`, `file`), create v1 (`queued`), enqueue BullMQ job, return `202` |
| `POST` | `/documents/:id/versions` | Upload new PDF for existing doc, supersede in-flight prior version if active, enqueue job, return `202` |
| `POST` | `/documents/:id/versions/:versionId/retry` | Clear stale BullMQ job if any and re-queue a `failed` version |
| `GET` | `/documents` | List all documents with current version, status, and review counts (`pending`, `approved`, `corrected`, `carried_over`, `gaps`) |
| `GET` | `/documents/:id` | Get document metadata, version list, selected/current version's `parsed_text`, `extracted_values` (with review state & previous value comparison), and `runs` debug log |
| `GET` | `/documents/:id/versions/:versionId` | Query any specific historical version cleanly |
| `POST` | `/values/:valueId/review` | Submit review: `{ action: "approve" }` or `{ action: "correct", corrected_value, note? }` |
| `GET` | `/health` | Postgres + Redis connectivity check |

---

## 6. Review UI Design (React + Vite)

1. **Document List View:**
   - Displays title, document type, current version (`v1`, `v2`, ...), extraction status badge (`queued`, `extracting`, `completed`, `failed`), and progress counts (`Pending`, `Approved`, `Corrected`, `Carried Over`, `Gaps`).
   - Polls every ~2s only while at least one document is `queued` or `extracting`.
   - Quick actions: **Upload New Document** and **Upload New Version** on any existing document.
2. **Document Detail View:**
   - **Header:** Title, type, version selector (inspect v1 vs v2), status badge, and **Retry Extraction** button if `failed`.
   - **Attention Summary Strip:** Counts of `Pending`, `Gaps`, `Approved`, `Corrected`, `Carried Over` so a reviewer knows what needs attention within 5 seconds.
   - **Left/Main Column (Extracted Field Cards):**
     - Needs-attention fields (`pending`, `gap`) visually prioritized.
     - Displays extracted value (or `GAP` + reason), verbatim source quote, `Carried Over` badge when unchanged, and a **Changed from vN** comparison box showing the previous value and review when evidence changed.
     - Inline `Approve` and `Correct` (value + optional note) actions.
   - **Right Column (Document Text Viewer):**
     - Displays the selected version's immutable `parsed_text`.
     - Clicking any field card scrolls to and highlights its `evidence_quote` inside the document text.

---

## 7. Step-by-Step Build Roadmap

- [x] **Step 1 — Workspace, Docker & Database Setup:**
  - Create `docker-compose.yml` (Postgres with `pgdata` volume on `5433:5432` + Redis on `6379`), `.env.example`, backend & frontend project skeletons, plain SQL `schema.sql` + migration runner, and manifest/v1 seeding script.
- [x] **Step 2 — PDF Parsing, LLM Extraction & BullMQ Worker:**
  - Implement `pdf-parse` (`v2.4.5`) text extraction + normalization, OpenAI-compatible structured extraction (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`, `temperature: 0`, `response_format`, `zod` validation), strict verbatim `evidence_quote` hallucination guard, `runs` JSONB audit logging on `document_versions`, cross-version `carryover` resolution, idempotent DB transaction commit, startup/lease `FLUSHALL` reconciler, and idempotent `seed.ts`.
- [x] **Step 3 — API Routes, Review Actions & Carry-Over Engine:**
  - Implement Express endpoints (`POST /documents`, `POST /documents/:id/versions`, `POST /documents/:id/versions/:versionId/retry`, `GET /documents`, `GET /documents/:id`, `GET /documents/:id/versions/:versionId`, `POST /values/:valueId/review`, `GET /health`), `approve` / `correct` review logic, cross-version evidence matching & carry-over, and `supersede` handling for concurrent uploads.
- [x] **Step 4 — React Review UI:**
  - Build Document List, Upload modals/forms, adaptive 2s polling, and Document Detail view with inline review controls, gap display, version switcher, carry-over badges, previous-version diff, and source quote highlighting.
- [ ] **Step 5 — End-to-End Verification & Failure Drills:**
  - Test instant upload, duplicate job idempotency, hallucination rejection (`gap`), Redis `FLUSHALL` + server restart recovery, concurrent v2 upload, and v1 → v2 carry-over on the sample PDFs.
- [ ] **Step 6 — Final `README.md`:**
  - Document setup, schema relationships, Postgres vs Redis boundary, open design decisions, trade-offs cut for time, and 10,000-document scaling changes.

---

## 8. Inputs Needed Before Step 1 Implementation

1. **Sample PDFs:** Place the 4 sample PDFs (invoice v1, invoice v2, lease excerpt, market report excerpt) in `seed-data/`.
2. **Manifest & Field Schemas:** Provide the manifest JSON (document IDs, types, titles, versions) and the expected field list per document type.
3. **Concurrent Upload Preference:** Confirm `Supersede` (recommended) vs `Queue` or `Reject`.
