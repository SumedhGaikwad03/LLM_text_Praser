import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DocumentDetail as DocumentDetailData,
  ExtractedValueItem,
  fetchDocumentDetail,
  retryVersionExtraction,
  submitValueReview,
  uploadNewVersion,
} from '../api/client';
import { DocumentTextViewer } from '../components/DocumentTextViewer';
import { ExtractionRunsPanel } from '../components/ExtractionRunsPanel';
import { FieldReviewCard } from '../components/FieldReviewCard';
import { StatusBadge } from '../components/StatusBadge';
import { SummaryStrip } from '../components/SummaryStrip';

interface DocumentDetailProps {
  documentId: string;
  onBack: () => void;
}

/**
 * Split-screen document review workspace with version switching, field triage,
 * inline approvals/corrections, and verbatim quote highlighting.
 */
export function DocumentDetail({ documentId, onBack }: DocumentDetailProps) {
  const [detail, setDetail] = useState<DocumentDetailData | null>(null);
  const [selectedVersionId, setSelectedVersionId] = useState<
    string | undefined
  >(undefined);
  const [selectedFieldKey, setSelectedFieldKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [editingValueId, setEditingValueId] = useState<string | null>(null);
  const [correctedInput, setCorrectedInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [savingId, setSavingId] = useState<string | null>(null);

  const versionFileRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(
    async (versionOverride?: string) => {
      try {
        const target = versionOverride ?? selectedVersionId;
        const data = await fetchDocumentDetail(documentId, target);
        setDetail(data);
        setError(null);
        setSelectedFieldKey((prev) => {
          if (prev) return prev;
          const firstWithQuote = data.selectedVersion?.extractedValues.find(
            (v) => v.evidenceQuote
          );
          return firstWithQuote?.fieldKey ?? null;
        });
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Failed to load document'
        );
      } finally {
        setLoading(false);
      }
    },
    [documentId, selectedVersionId]
  );

  useEffect(() => {
    setLoading(true);
    setSelectedVersionId(undefined);
    setSelectedFieldKey(null);
    void load(undefined);
  }, [documentId]);

  useEffect(() => {
    if (selectedVersionId) {
      void load(selectedVersionId);
    }
  }, [selectedVersionId]);

  const currentVerStatus = detail?.selectedVersion?.status;
  const shouldPoll =
    currentVerStatus === 'queued' || currentVerStatus === 'extracting';

  // Poll only while the selected version is still extracting so idle reviews stay quiet.
  useEffect(() => {
    if (!shouldPoll) return;
    const timer = setInterval(() => {
      void load(selectedVersionId);
    }, 2000);
    return () => clearInterval(timer);
  }, [shouldPoll, load, selectedVersionId]);

  async function handleUploadVersion(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const res = await uploadNewVersion(documentId, file);
      setSelectedFieldKey(null);
      setSelectedVersionId(res.versionId);
      await load(res.versionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Version upload failed');
    }
  }

  async function handleRetry() {
    if (!detail?.selectedVersion) return;
    setError(null);
    try {
      await retryVersionExtraction(documentId, detail.selectedVersion.id);
      await load(detail.selectedVersion.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Retry failed');
    }
  }

  async function handleApprove(item: ExtractedValueItem) {
    setSavingId(item.id);
    setError(null);
    try {
      await submitValueReview(item.id, { action: 'approve' });
      if (editingValueId === item.id) setEditingValueId(null);
      await load(selectedVersionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approve failed');
    } finally {
      setSavingId(null);
    }
  }

  function startCorrect(item: ExtractedValueItem) {
    setEditingValueId(item.id);
    setCorrectedInput(item.correctedValue ?? item.value ?? '');
    setNoteInput(item.reviewerNote ?? '');
    setSelectedFieldKey(item.fieldKey);
  }

  async function handleSaveCorrection(item: ExtractedValueItem) {
    if (!correctedInput.trim()) return;
    setSavingId(item.id);
    setError(null);
    try {
      await submitValueReview(item.id, {
        action: 'correct',
        correctedValue: correctedInput.trim(),
        note: noteInput.trim() || undefined,
      });
      setEditingValueId(null);
      await load(selectedVersionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save correction failed');
    } finally {
      setSavingId(null);
    }
  }

  if (loading && !detail) {
    return <div className="card muted">Loading document…</div>;
  }

  if (!detail) {
    return (
      <div className="card">
        <p className="alert-error">{error ?? 'Document not found'}</p>
        <button type="button" className="btn btn-secondary" onClick={onBack}>
          ← Back to Documents
        </button>
      </div>
    );
  }

  const version = detail.selectedVersion;
  const activeItem =
    version?.extractedValues.find((v) => v.fieldKey === selectedFieldKey) ??
    null;

  return (
    <section className="page-section">
      <div className="detail-header">
        <div>
          <button type="button" className="btn-link" onClick={onBack}>
            ← All Documents
          </button>
          <div className="doc-row-title-line">
            <h2>{detail.title}</h2>
            <span className="pill-type">{detail.type}</span>
            {version && <StatusBadge status={version.status} />}
          </div>
          {version && (
            <p className="muted">
              Viewing <strong>v{version.versionNumber}</strong> (
              {version.originalFilename})
              {version.id === detail.currentVersionId ? ' — Current' : ''}
            </p>
          )}
        </div>

        <div className="toolbar-actions">
          {detail.versions.length > 0 && (
            <label className="version-select-label">
              Version:
              <select
                value={version?.id ?? ''}
                onChange={(e) => {
                  setSelectedFieldKey(null);
                  setSelectedVersionId(e.target.value);
                }}
              >
                {detail.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.versionNumber} ({v.status})
                    {v.id === detail.currentVersionId ? ' *' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}

          {version?.status === 'failed' && (
            <button
              type="button"
              className="btn btn-warning"
              onClick={() => void handleRetry()}
            >
              Retry Extraction
            </button>
          )}

          <input
            ref={versionFileRef}
            type="file"
            accept="application/pdf,.pdf"
            style={{ display: 'none' }}
            onChange={handleUploadVersion}
          />
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              if (versionFileRef.current) {
                versionFileRef.current.value = '';
                versionFileRef.current.click();
              }
            }}
          >
            Upload New Version
          </button>
        </div>
      </div>

      {error && <div className="alert-error">{error}</div>}

      {version?.status === 'failed' && (
        <div className="alert-error">
          <strong>Extraction Failed:</strong>{' '}
          {version.errorMessage ?? 'Unknown error'} — click{' '}
          <strong>Retry Extraction</strong> to re-queue.
        </div>
      )}

      {(version?.status === 'queued' || version?.status === 'extracting') && (
        <div className="alert-info">
          Extraction is <strong>{version.status}</strong> (attempt{' '}
          {version.attemptCount || 1}). Auto-refreshing every 2s…
        </div>
      )}

      {version?.status === 'superseded' && (
        <div className="alert-info">
          This version was superseded by a newer upload. Switch versions above
          to review the current version.
        </div>
      )}

      {version && (
        <>
          <SummaryStrip counts={version.counts} />

          <div className="detail-grid">
            <div className="fields-column">
              {version.extractedValues.length === 0 ? (
                <div className="card muted">
                  No extracted values yet for this version.
                </div>
              ) : (
                version.extractedValues.map((item) => (
                  <FieldReviewCard
                    key={item.id}
                    item={item}
                    isSelected={selectedFieldKey === item.fieldKey}
                    isEditing={editingValueId === item.id}
                    isSaving={savingId === item.id}
                    correctedInput={correctedInput}
                    noteInput={noteInput}
                    onSelect={() => setSelectedFieldKey(item.fieldKey)}
                    onApprove={() => void handleApprove(item)}
                    onStartCorrect={() => startCorrect(item)}
                    onCancelCorrect={() => setEditingValueId(null)}
                    onSaveCorrection={() => void handleSaveCorrection(item)}
                    onCorrectedInputChange={setCorrectedInput}
                    onNoteInputChange={setNoteInput}
                  />
                ))
              )}

              <ExtractionRunsPanel runs={version.runs} />
            </div>

            <div className="viewer-column">
              <DocumentTextViewer
                parsedText={version.parsedText}
                highlightQuote={activeItem?.evidenceQuote ?? null}
                selectedFieldKey={selectedFieldKey}
              />
            </div>
          </div>
        </>
      )}
    </section>
  );
}
