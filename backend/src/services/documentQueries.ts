import { pool } from '../db/client';
import {
  documentTypeSchema,
  EXPECTED_FIELDS_BY_TYPE,
} from '../schemas/documents';
import { ExtractedValueRow, mapExtractedValueRow } from '../utils/http';

interface DocumentListRow {
  id: string;
  type: string;
  title: string;
  current_version_id: string | null;
  created_at: Date;
  updated_at: Date;
  version_number: number | null;
  version_status: string | null;
  version_error: string | null;
  version_created_at: Date | null;
  version_completed_at: Date | null;
  total_count: string;
  pending_count: string;
  approved_count: string;
  corrected_count: string;
  carried_over_count: string;
  gaps_count: string;
}

interface VersionSummaryRow {
  id: string;
  version_number: number;
  original_filename: string;
  status: string;
  error_message: string | null;
  attempt_count: number;
  created_at: Date;
  completed_at: Date | null;
}

interface VersionDetailRow extends VersionSummaryRow {
  parsed_text: string | null;
  runs: unknown;
}

interface ExtractedValueJoinRow extends ExtractedValueRow {
  prev_id: string | null;
  prev_version_number: number | null;
  prev_value: string | null;
  prev_evidence_quote: string | null;
  prev_is_gap: boolean | null;
  prev_gap_reason: string | null;
  prev_review_status: 'pending' | 'approved' | 'corrected' | null;
  prev_corrected_value: string | null;
  prev_reviewer_note: string | null;
}

/**
 * Lists all documents joined to their current version and review progress counts.
 */
export async function listDocumentsWithCounts() {
  const { rows } = await pool.query<DocumentListRow>(
    `SELECT d.id, d.type, d.title, d.current_version_id, d.created_at, d.updated_at,
            dv.version_number,
            dv.status AS version_status,
            dv.error_message AS version_error,
            dv.created_at AS version_created_at,
            dv.completed_at AS version_completed_at,
            COUNT(ev.id)::text AS total_count,
            COUNT(ev.id) FILTER (WHERE ev.review_status = 'pending')::text AS pending_count,
            COUNT(ev.id) FILTER (WHERE ev.review_status = 'approved')::text AS approved_count,
            COUNT(ev.id) FILTER (WHERE ev.review_status = 'corrected')::text AS corrected_count,
            COUNT(ev.id) FILTER (WHERE ev.is_carried_over = true)::text AS carried_over_count,
            COUNT(ev.id) FILTER (WHERE ev.is_gap = true)::text AS gaps_count
     FROM documents d
     LEFT JOIN document_versions dv ON dv.id = d.current_version_id
     LEFT JOIN extracted_values ev ON ev.version_id = dv.id
     GROUP BY d.id, dv.id
     ORDER BY d.updated_at DESC, d.created_at DESC`
  );

  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    title: r.title,
    currentVersionId: r.current_version_id,
    currentVersionNumber: r.version_number,
    status: r.version_status,
    errorMessage: r.version_error,
    versionCreatedAt: r.version_created_at,
    versionCompletedAt: r.version_completed_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    counts: {
      total: Number(r.total_count),
      pending: Number(r.pending_count),
      approved: Number(r.approved_count),
      corrected: Number(r.corrected_count),
      carriedOver: Number(r.carried_over_count),
      gaps: Number(r.gaps_count),
    },
  }));
}

/**
 * Builds the full detail payload for a document and selected (or current) version,
 * sorting extracted fields in schema definition order and attaching prior-version diffs.
 */
export async function getDocumentDetailPayload(
  documentId: string,
  requestedVersionId?: string
) {
  const docRes = await pool.query<{
    id: string;
    type: string;
    title: string;
    current_version_id: string | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT id, type, title, current_version_id, created_at, updated_at
     FROM documents
     WHERE id = $1`,
    [documentId]
  );

  if (docRes.rowCount === 0) {
    return null;
  }

  const doc = docRes.rows[0];
  const versionsRes = await pool.query<VersionSummaryRow>(
    `SELECT id, version_number, original_filename, status, error_message,
            attempt_count, created_at, completed_at
     FROM document_versions
     WHERE document_id = $1
     ORDER BY version_number DESC`,
    [documentId]
  );

  const targetVersionId = requestedVersionId ?? doc.current_version_id;
  let selectedVersion: VersionDetailRow | null = null;
  let values: ExtractedValueJoinRow[] = [];

  if (targetVersionId) {
    const versionRes = await pool.query<VersionDetailRow>(
      `SELECT id, version_number, original_filename, status, error_message,
              attempt_count, parsed_text, runs, created_at, completed_at
       FROM document_versions
       WHERE id = $1 AND document_id = $2`,
      [targetVersionId, documentId]
    );

    if (versionRes.rowCount === 0) {
      return { notFoundVersion: true as const };
    }

    selectedVersion = versionRes.rows[0];

    const valuesRes = await pool.query<ExtractedValueJoinRow>(
      `SELECT ev.id, ev.version_id, ev.field_key, ev.value, ev.evidence_quote,
              ev.is_gap, ev.gap_reason, ev.review_status, ev.corrected_value,
              ev.reviewer_note, ev.is_carried_over, ev.previous_value_id,
              ev.reviewed_at, ev.created_at, ev.updated_at,
              prev.id AS prev_id,
              pv.version_number AS prev_version_number,
              prev.value AS prev_value,
              prev.evidence_quote AS prev_evidence_quote,
              prev.is_gap AS prev_is_gap,
              prev.gap_reason AS prev_gap_reason,
              prev.review_status AS prev_review_status,
              prev.corrected_value AS prev_corrected_value,
              prev.reviewer_note AS prev_reviewer_note
       FROM extracted_values ev
       LEFT JOIN extracted_values prev ON prev.id = ev.previous_value_id
       LEFT JOIN document_versions pv ON pv.id = prev.version_id
       WHERE ev.version_id = $1`,
      [targetVersionId]
    );

    const parsedType = documentTypeSchema.safeParse(doc.type);
    const fieldOrder = parsedType.success
      ? new Map(
          EXPECTED_FIELDS_BY_TYPE[parsedType.data].map((f, idx) => [
            f.field,
            idx,
          ])
        )
      : new Map<string, number>();

    values = [...valuesRes.rows].sort((a, b) => {
      const idxA = fieldOrder.get(a.field_key) ?? Number.MAX_SAFE_INTEGER;
      const idxB = fieldOrder.get(b.field_key) ?? Number.MAX_SAFE_INTEGER;
      return idxA - idxB;
    });
  }

  const counts = {
    total: values.length,
    pending: values.filter((v) => v.review_status === 'pending').length,
    approved: values.filter((v) => v.review_status === 'approved').length,
    corrected: values.filter((v) => v.review_status === 'corrected').length,
    carriedOver: values.filter((v) => v.is_carried_over).length,
    gaps: values.filter((v) => v.is_gap).length,
  };

  return {
    notFoundVersion: false as const,
    document: {
      id: doc.id,
      type: doc.type,
      title: doc.title,
      currentVersionId: doc.current_version_id,
      createdAt: doc.created_at,
      updatedAt: doc.updated_at,
      versions: versionsRes.rows.map((v) => ({
        id: v.id,
        versionNumber: v.version_number,
        originalFilename: v.original_filename,
        status: v.status,
        errorMessage: v.error_message,
        attemptCount: v.attempt_count,
        createdAt: v.created_at,
        completedAt: v.completed_at,
      })),
      selectedVersion: selectedVersion
        ? {
            id: selectedVersion.id,
            versionNumber: selectedVersion.version_number,
            originalFilename: selectedVersion.original_filename,
            status: selectedVersion.status,
            errorMessage: selectedVersion.error_message,
            attemptCount: selectedVersion.attempt_count,
            parsedText: selectedVersion.parsed_text,
            runs: Array.isArray(selectedVersion.runs)
              ? selectedVersion.runs
              : [],
            createdAt: selectedVersion.created_at,
            completedAt: selectedVersion.completed_at,
            counts,
            extractedValues: values.map((ev) => ({
              ...mapExtractedValueRow(ev),
              previousValue: ev.prev_id
                ? {
                    id: ev.prev_id,
                    versionNumber: ev.prev_version_number,
                    value: ev.prev_value,
                    evidenceQuote: ev.prev_evidence_quote,
                    isGap: ev.prev_is_gap,
                    gapReason: ev.prev_gap_reason,
                    reviewStatus: ev.prev_review_status,
                    correctedValue: ev.prev_corrected_value,
                    reviewerNote: ev.prev_reviewer_note,
                  }
                : null,
            })),
          }
        : null,
    },
  };
}
