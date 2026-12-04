export const API_URL =
  import.meta.env.VITE_API_URL ?? 'http://localhost:3001';

export type DocumentType = 'invoice' | 'lease' | 'market_report';
export type VersionStatus =
  | 'queued'
  | 'extracting'
  | 'completed'
  | 'failed'
  | 'superseded';
export type ReviewStatus = 'pending' | 'approved' | 'corrected';

export interface ReviewCounts {
  total: number;
  pending: number;
  approved: number;
  corrected: number;
  carriedOver: number;
  gaps: number;
}

export interface DocumentSummary {
  id: string;
  type: DocumentType;
  title: string;
  currentVersionId: string | null;
  currentVersionNumber: number | null;
  status: VersionStatus | null;
  errorMessage: string | null;
  versionCreatedAt: string | null;
  versionCompletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  counts: ReviewCounts;
}

export interface VersionSummary {
  id: string;
  versionNumber: number;
  originalFilename: string;
  status: VersionStatus;
  errorMessage: string | null;
  attemptCount: number;
  createdAt: string;
  completedAt: string | null;
}

export interface PreviousValueInfo {
  id: string;
  versionNumber: number | null;
  value: string | null;
  evidenceQuote: string | null;
  isGap: boolean | null;
  gapReason: string | null;
  reviewStatus: ReviewStatus | null;
  correctedValue: string | null;
  reviewerNote: string | null;
}

export interface ExtractedValueItem {
  id: string;
  versionId: string;
  fieldKey: string;
  value: string | null;
  evidenceQuote: string | null;
  isGap: boolean;
  gapReason: string | null;
  reviewStatus: ReviewStatus;
  correctedValue: string | null;
  reviewerNote: string | null;
  isCarriedOver: boolean;
  previousValueId: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  previousValue: PreviousValueInfo | null;
}

export interface ExtractionRunLog {
  attemptNumber: number;
  model: string;
  prompt: string | null;
  rawResponse: string | null;
  status: 'succeeded' | 'failed';
  errorMessage: string | null;
  durationMs: number;
  createdAt: string;
}

export interface SelectedVersionDetail extends VersionSummary {
  parsedText: string | null;
  runs: ExtractionRunLog[];
  counts: ReviewCounts;
  extractedValues: ExtractedValueItem[];
}

export interface DocumentDetail {
  id: string;
  type: DocumentType;
  title: string;
  currentVersionId: string | null;
  createdAt: string;
  updatedAt: string;
  versions: VersionSummary[];
  selectedVersion: SelectedVersionDetail | null;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, init);
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export async function fetchDocuments(): Promise<DocumentSummary[]> {
  const data = await requestJson<{ documents: DocumentSummary[] }>('/documents');
  return data.documents;
}

export async function fetchDocumentDetail(
  documentId: string,
  versionId?: string
): Promise<DocumentDetail> {
  const path = versionId
    ? `/documents/${encodeURIComponent(documentId)}/versions/${encodeURIComponent(versionId)}`
    : `/documents/${encodeURIComponent(documentId)}`;
  return requestJson<DocumentDetail>(path);
}

export async function createDocument(params: {
  type: DocumentType;
  title: string;
  file: File;
}): Promise<{ id: string }> {
  const form = new FormData();
  form.append('type', params.type);
  form.append('title', params.title);
  form.append('file', params.file);

  return requestJson<{ id: string }>('/documents', {
    method: 'POST',
    body: form,
  });
}

export async function uploadNewVersion(
  documentId: string,
  file: File
): Promise<{ versionId: string; versionNumber: number }> {
  const form = new FormData();
  form.append('file', file);

  return requestJson<{ versionId: string; versionNumber: number }>(
    `/documents/${encodeURIComponent(documentId)}/versions`,
    {
      method: 'POST',
      body: form,
    }
  );
}

export async function retryVersionExtraction(
  documentId: string,
  versionId: string
): Promise<void> {
  await requestJson(
    `/documents/${encodeURIComponent(documentId)}/versions/${encodeURIComponent(versionId)}/retry`,
    { method: 'POST' }
  );
}

export async function submitValueReview(
  valueId: string,
  body:
    | { action: 'approve' }
    | { action: 'correct'; correctedValue: string; note?: string }
): Promise<ExtractedValueItem> {
  return requestJson<ExtractedValueItem>(
    `/values/${encodeURIComponent(valueId)}/review`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }
  );
}
