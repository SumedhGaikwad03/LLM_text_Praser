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
import { StatusBadge } from '../components/StatusBadge';

interface DocumentDetailProps {
  documentId: string;
  onBack: () => void;
}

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
  const [showRuns, setShowRuns] = useState(false);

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
          <button
            type="button"
            className="btn-link"
            onClick={onBack}
          >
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
          <div className="summary-strip">
            <div className="summary-metric metric-attention">
              <span className="metric-num">{version.counts.pending}</span>
              <span className="metric-label">Needs Review</span>
            </div>
            <div className="summary-metric metric-gap">
              <span className="metric-num">{version.counts.gaps}</span>
              <span className="metric-label">Gaps</span>
            </div>
            <div className="summary-metric metric-approved">
              <span className="metric-num">{version.counts.approved}</span>
              <span className="metric-label">Approved</span>
            </div>
            <div className="summary-metric metric-corrected">
              <span className="metric-num">{version.counts.corrected}</span>
              <span className="metric-label">Corrected</span>
            </div>
            <div className="summary-metric metric-carried">
              <span className="metric-num">{version.counts.carriedOver}</span>
              <span className="metric-label">Carried Over</span>
            </div>
          </div>

          <div className="detail-grid">
            <div className="fields-column">
              {version.extractedValues.length === 0 ? (
                <div className="card muted">
                  No extracted values yet for this version.
                </div>
              ) : (
                version.extractedValues.map((item) => {
                  const isSelected = selectedFieldKey === item.fieldKey;
                  const isEditing = editingValueId === item.id;
                  const needsAttention =
                    item.reviewStatus === 'pending' || item.isGap;
                  const showChangedBanner =
                    item.previousValue !== null && !item.isCarriedOver;

                  return (
                    <div
                      key={item.id}
                      className={`card field-card ${
                        isSelected ? 'field-card-selected' : ''
                      } ${needsAttention ? 'field-card-attention' : ''} ${
                        item.isGap ? 'field-card-gap' : ''
                      }`}
                      onClick={() => setSelectedFieldKey(item.fieldKey)}
                    >
                      <div className="field-card-header">
                        <span className="field-key">{item.fieldKey}</span>
                        <div className="field-badges">
                          {item.isGap && <StatusBadge status="gap" />}
                          <StatusBadge status={item.reviewStatus} />
                          {item.isCarriedOver && (
                            <StatusBadge status="carried_over" />
                          )}
                        </div>
                      </div>

                      <div className="field-value-block">
                        {item.isGap ? (
                          <div className="gap-box">
                            <strong>Missing / Unverified (Gap)</strong>
                            <p>{item.gapReason ?? 'No reason recorded'}</p>
                            {item.reviewStatus === 'corrected' &&
                              item.correctedValue && (
                                <p className="corrected-display">
                                  Reviewer value:{' '}
                                  <strong>{item.correctedValue}</strong>
                                </p>
                              )}
                          </div>
                        ) : item.reviewStatus === 'corrected' ? (
                          <div>
                            <div className="corrected-display">
                              <span className="label-small">
                                Corrected value:
                              </span>{' '}
                              <strong>{item.correctedValue}</strong>
                            </div>
                            <div className="original-struck">
                              <span className="label-small">
                                Original LLM value:
                              </span>{' '}
                              <span>{item.value}</span>
                            </div>
                          </div>
                        ) : (
                          <div className="extracted-value">{item.value}</div>
                        )}

                        {item.reviewerNote && (
                          <div className="reviewer-note">
                            Note: {item.reviewerNote}
                          </div>
                        )}
                      </div>

                      {item.evidenceQuote && (
                        <blockquote className="evidence-quote">
                          “{item.evidenceQuote}”
                        </blockquote>
                      )}

                      {showChangedBanner && item.previousValue && (
                        <div className="changed-banner">
                          <strong>
                            Changed from v
                            {item.previousValue.versionNumber ?? '?'}
                          </strong>
                          <div>
                            Previous:{' '}
                            {item.previousValue.isGap
                              ? `GAP (${item.previousValue.gapReason ?? 'missing'})`
                              : item.previousValue.correctedValue ??
                                item.previousValue.value}{' '}
                            {item.previousValue.reviewStatus && (
                              <span className="prev-review-tag">
                                [{item.previousValue.reviewStatus}]
                              </span>
                            )}
                          </div>
                          {item.previousValue.reviewerNote && (
                            <div className="muted">
                              Prev note: {item.previousValue.reviewerNote}
                            </div>
                          )}
                        </div>
                      )}

                      {isEditing ? (
                        <div
                          className="correct-form"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="text"
                            placeholder="Enter verified value"
                            value={correctedInput}
                            onChange={(e) => setCorrectedInput(e.target.value)}
                          />
                          <input
                            type="text"
                            placeholder="Optional note (e.g. reason for correction)"
                            value={noteInput}
                            onChange={(e) => setNoteInput(e.target.value)}
                          />
                          <div className="correct-form-actions">
                            <button
                              type="button"
                              className="btn btn-primary"
                              disabled={
                                savingId === item.id || !correctedInput.trim()
                              }
                              onClick={() => void handleSaveCorrection(item)}
                            >
                              {savingId === item.id ? 'Saving…' : 'Save'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary"
                              onClick={() => setEditingValueId(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div
                          className="field-actions"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {!item.isGap && (
                            <button
                              type="button"
                              className="btn btn-approve"
                              disabled={savingId === item.id}
                              onClick={() => void handleApprove(item)}
                            >
                              {item.reviewStatus === 'approved'
                                ? 'Approved ✓'
                                : 'Approve'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-secondary"
                            disabled={savingId === item.id}
                            onClick={() => startCorrect(item)}
                          >
                            {item.isGap ? 'Supply Value' : 'Correct'}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {version.runs.length > 0 && (
                <div className="card runs-box">
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => setShowRuns((s) => !s)}
                  >
                    {showRuns ? '▾ Hide' : '▸ Show'} Extraction Runs Log (
                    {version.runs.length})
                  </button>
                  {showRuns && (
                    <div className="runs-list">
                      {version.runs.map((run, idx) => (
                        <div key={idx} className="run-item">
                          <div>
                            <strong>Attempt #{run.attemptNumber}</strong> —{' '}
                            {run.model} ({run.status}, {run.durationMs}ms)
                          </div>
                          {run.errorMessage && (
                            <div className="inline-error">
                              {run.errorMessage}
                            </div>
                          )}
                          {run.rawResponse && (
                            <pre className="run-raw">{run.rawResponse}</pre>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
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
