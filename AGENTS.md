# Project Coding Rules

Follow these rules across all backend, worker, and frontend changes in this repository.

## 1. Simplicity & Stack Lock
- Stick strictly to the agreed stack:
  - **Backend API & Worker:** Node.js + TypeScript + Express + `multer` + `zod` (`src/index.ts` and `src/worker.ts` sharing `src/services/`)
  - **Database:** PostgreSQL with raw `pg` (`node-postgres`) and plain SQL migrations (3-table schema: `documents`, `document_versions`, `extracted_values`)
  - **Queue:** Redis + BullMQ
  - **Extraction:** `pdf-parse` + `openai` SDK (configured via `.env` for OpenRouter or any OpenAI-compatible endpoint)
  - **Frontend:** React + Vite + TypeScript + plain CSS
- Do not introduce ORMs (Prisma, Drizzle, TypeORM), LangChain/LlamaIndex, Redux/TanStack Query, or extra frameworks unless explicitly requested.
- Keep modules small, flat, and readable (`routes/`, `services/`, `db/`, `schemas/`). Avoid premature abstractions.

## 2. Naming & TypeScript Standards
- Use simple **`camelCase`** for TypeScript variables, functions, object properties, and JSON API request/response fields. (Use standard `snake_case` for PostgreSQL table/column names and map cleanly at the DB boundary.)
- Enable `"strict": true` in `tsconfig.json`. Avoid `any`—use `unknown` + `zod` validation instead.
- Validate all HTTP inputs (`req.body`, `req.params`) and all LLM JSON outputs with `zod` before persisting to Postgres.

## 3. PostgreSQL & Immutability
- Use **parameterized SQL queries only** (`$1`, `$2`); never interpolate values into SQL strings.
- Wrap multi-step state changes (atomic extraction commit, creating a new version and superseding an active one) in explicit `BEGIN` / `COMMIT` / `ROLLBACK` transactions, always releasing pooled clients in `finally`.
- Never delete or overwrite historical `document_versions` (`parsed_text`, `extracted_values`, or reviews) once created—earlier versions must stay immutable and queryable.
- Enforce DB-level idempotency with `UNIQUE(version_id, field_key)` and `ON CONFLICT DO NOTHING` alongside `SELECT ... FOR UPDATE`.

## 4. Async Queue, Retries & Failure Handling
- Upload endpoints (`POST /documents`, `POST /documents/:id/versions`) must **never** run `pdf-parse` or LLM calls synchronously—save the PDF, insert `'queued'` in Postgres, enqueue BullMQ, and return `202 Accepted` immediately.
- Configure BullMQ jobs with deterministic `jobId: 'extract-' + versionId`, `removeOnComplete: true`, and `removeOnFail: true` so Postgres stays the single source of truth and manual retries are never blocked by stale Redis jobs.
- Keep an in-memory `activeVersions` `Set` in the worker so the startup and 15-second reconciler skips active jobs while recovering orphaned `'queued'` / `'extracting'` rows after a crash or `redis-cli FLUSHALL`.
- In the worker `catch` block, reset `status = 'queued'` and `lease_expires_at = NULL` if retries remain; mark `status = 'failed'` with `error_message` once attempts exhaust. Failures must always be visible and retryable.

## 5. LLM Extraction & Hallucination Guard
- Normalize `parsed_text` once per version before sending it to the LLM, and store that exact `parsed_text` on `document_versions`.
- Verify every extracted field's `evidence_quote` appears **verbatim** in `parsed_text`. If `found === false` or the quote is missing/non-verbatim, store the field as a gap (`is_gap = true`, `value = NULL`, with `gap_reason`)—never keep unverified values.
- Persist every attempt's `prompt`, `raw_response`, `model`, and `error_message` on `document_versions` (`runs` log) for debugging.

## 6. Hygiene & Verification
- Never commit `.env` or API keys; keep `.env.example` up to date.
- Run `npx tsc --noEmit` after code changes to verify there are no TypeScript errors before completing a step.
