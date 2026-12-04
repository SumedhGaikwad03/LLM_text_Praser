import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DocumentSummary,
  fetchDocuments,
  retryVersionExtraction,
  uploadNewVersion,
} from '../api/client';
import { StatusBadge } from '../components/StatusBadge';
import { UploadDocumentForm } from '../components/UploadDocumentForm';

interface DocumentListProps {
  onOpenDocument: (documentId: string) => void;
}

/**
 * Landing queue view listing documents with status, version, and review counts.
 * Polls every 2 seconds only while at least one document is queued or extracting.
 */
export function DocumentList({ onOpenDocument }: DocumentListProps) {
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showUpload, setShowUpload] = useState(false);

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

  // Adaptive polling: pause background requests once all documents reach a terminal state.
  useEffect(() => {
    if (!hasInFlight) return;
    const timer = setInterval(() => {
      void load();
    }, 2000);
    return () => clearInterval(timer);
  }, [hasInFlight, load]);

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
        <UploadDocumentForm
          onUploaded={async () => {
            setShowUpload(false);
            setError(null);
            await load();
          }}
          onError={(msg) => setError(msg)}
        />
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
