CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  current_version_id UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS document_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_number INT NOT NULL,
  file_path TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  parsed_text TEXT NULL,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'extracting', 'completed', 'failed', 'superseded')),
  error_message TEXT NULL,
  attempt_count INT NOT NULL DEFAULT 0,
  lease_expires_at TIMESTAMPTZ NULL,
  runs JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ NULL,
  UNIQUE (document_id, version_number)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_documents_current_version'
  ) THEN
    ALTER TABLE documents
      ADD CONSTRAINT fk_documents_current_version
      FOREIGN KEY (current_version_id)
      REFERENCES document_versions(id)
      ON DELETE SET NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS extracted_values (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id UUID NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  field_key TEXT NOT NULL,
  value TEXT NULL,
  evidence_quote TEXT NULL,
  is_gap BOOLEAN NOT NULL DEFAULT false,
  gap_reason TEXT NULL,
  review_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (review_status IN ('pending', 'approved', 'corrected')),
  corrected_value TEXT NULL,
  reviewer_note TEXT NULL,
  is_carried_over BOOLEAN NOT NULL DEFAULT false,
  previous_value_id UUID NULL REFERENCES extracted_values(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (version_id, field_key)
);

CREATE INDEX IF NOT EXISTS idx_document_versions_doc_ver
  ON document_versions (document_id, version_number DESC);

CREATE INDEX IF NOT EXISTS idx_document_versions_status
  ON document_versions (status);

CREATE INDEX IF NOT EXISTS idx_extracted_values_version_id
  ON extracted_values (version_id);
