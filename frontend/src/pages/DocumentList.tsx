import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  createDocument,
  DocumentSummary,
  DocumentType,
  fetchDocuments,
  retryVersionExtraction,
  uploadNewVersion,
} from '../api/client';
import { StatusBadge } from '../components/StatusBadge';

interface DocumentListProps {
  onOpenDocument: (documentId: string) => void;
}

export function DocumentList({ onOpenDocument }: DocumentListProps) {
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [showUpload, setShowUpload] = useState(false);
  const [docType, setDocType] = useState<DocumentType>('invoice');
  const [title, setTitle] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [uploadingVersionDocId, setUploadingVersionDocId] = useState<
    string | null
  >(null);
  const versionFileInputRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await fetchDocuments();
      setDocuments(list);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load documents');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const hasInFlight = documents.some(
    (d) => d.status === 'queued' || d.status === 'extracting'
  );

  useEffect(() => {
    if (!hasInFlight) return;
    const timer = setInterval(() => {
      void load();
    }, 2000);
    return () => clearInterval(timer);
  }, [hasInFlight, load]);

  async function handleCreateDocument(e: FormEvent) {
    e.preventDefault();
    if (!file || !title.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await createDocument({ type: docType, title: title.trim(), file });
      setTitle('');
      setFile(null);
      setShowUpload(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setSubmitting(false);
    }
  }

  function triggerNewVersionPicker(docId: string) {
    setUploadingVersionDocId(docId);
    if (versionFileInputRef.current) {
      versionFileInputRef.current.value = '';
      versionFileInputRef.current.click();
    }
  }

  async function handleVersionFileSelected(
    e: React.ChangeEvent<HTMLInputElement>
  ) {
    const selectedFile = e.target.files?.[0];
    const targetDocId = uploadingVersionDocId;
    if (!selectedFile || !targetDocId) return;
    setError(null);
    try {
      await uploadNewVersion(targetDocId, selectedFile);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Version upload failed');
    } finally {
      setUploadingVersionDocId(null);
    }
  }

  async function handleRetry(doc: DocumentSummary) {
    if (!doc.currentVersionId) return;
    setError(null);
    try {
      await retryVersionExtraction(doc.id, doc.currentVersionId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Retry failed');
    }
  }

  return (
    <section className="page-section">
      <div className="toolbar">
        <div>
          <h2>Documents</h2>
          <p className="muted">
            {hasInFlight
              ? 'Extraction in progress — auto-refreshing every 2s'
              : 'Select a document to review extracted values against verbatim source quotes.'}
          </p>
        </div>
        <div className="toolbar-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void load()}
          >
            Refresh
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setShowUpload((v) => !v)}
          >
            {showUpload ? 'Cancel' : '+ Upload Document'}
          </button>
        </div>
      </div>

      <input
        ref={versionFileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        style={{ display: 'none' }}
        onChange={handleVersionFileSelected}
      />

      {error && <div className="alert-error">{error}</div>}

      {showUpload && (
        <form className="card upload-form" onSubmit={handleCreateDocument}>
          <h3>Upload New PDF Document</h3>
          <div className="form-grid">
            <label className="field-label">
              Document Type
              <select
                value={docType}
                onChange={(e) => setDocType(e.target.value as DocumentType)}
              >
                <option value="invoice">Invoice</option>
                <option value="lease">Lease</option>
                <option value="market_report">Market Report</option>
              </select>
            </label>
            <label className="field-label">
              Title
              <input
                type="text"
                placeholder="e.g. Invoice — Meridian Office Supplies"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
              />
            </label>
            <label className="field-label">
              PDF File
              <input
                type="file"
                accept="application/pdf,.pdf"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                required
              />
            </label>
          </div>
          <div className="form-actions">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={submitting || !file || !title.trim()}
            >
              {submitting ? 'Uploading…' : 'Upload & Queue Extraction'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="card muted">Loading documents…</div>
      ) : documents.length === 0 ? (
        <div className="card muted">
          No documents yet. Upload a PDF or run the seed script to populate
          sample documents.
        </div>
      ) : (
        <div className="doc-list">
          {documents.map((doc) => {
            const { counts } = doc;
            return (
              <div key={doc.id} className="card doc-row">
                <div className="doc-row-main">
                  <div className="doc-row-title-line">
                    <button
                      type="button"
                      className="doc-title-link"
                      onClick={() => onOpenDocument(doc.id)}
                    >
                      {doc.title}
                    </button>
                    <span className="pill-type">{doc.type}</span>
                    {doc.currentVersionNumber !== null && (
                      <span className="pill-version">
                        v{doc.currentVersionNumber}
                      </span>
                    )}
                    {doc.status && <StatusBadge status={doc.status} />}
                  </div>

                  {doc.status === 'failed' && doc.errorMessage && (
                    <p className="inline-error">Error: {doc.errorMessage}</p>
                  )}

                  <div className="counts-row">
                    <span className="count-chip count-pending">
                      Pending: {counts.pending}
                    </span>
                    <span className="count-chip count-gaps">
                      Gaps: {counts.gaps}
                    </span>
                    <span className="count-chip count-approved">
                      Approved: {counts.approved}
                    </span>
                    <span className="count-chip count-corrected">
                      Corrected: {counts.corrected}
                    </span>
                    <span className="count-chip count-carried">
                      Carried over: {counts.carriedOver}
                    </span>
                  </div>
                </div>

                <div className="doc-row-actions">
                  {doc.status === 'failed' && (
                    <button
                      type="button"
                      className="btn btn-warning"
                      onClick={() => void handleRetry(doc)}
                    >
                      Retry
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => triggerNewVersionPicker(doc.id)}
                  >
                    Upload New Version
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => onOpenDocument(doc.id)}
                  >
                    Review
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
