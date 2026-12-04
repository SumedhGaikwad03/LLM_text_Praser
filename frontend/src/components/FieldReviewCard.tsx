import { ExtractedValueItem } from '../api/client';
import { StatusBadge } from './StatusBadge';

interface FieldReviewCardProps {
  item: ExtractedValueItem;
  isSelected: boolean;
  isEditing: boolean;
  isSaving: boolean;
  correctedInput: string;
  noteInput: string;
  onSelect: () => void;
  onApprove: () => void;
  onStartCorrect: () => void;
  onCancelCorrect: () => void;
  onSaveCorrection: () => void;
  onCorrectedInputChange: (val: string) => void;
  onNoteInputChange: (val: string) => void;
}

export function FieldReviewCard({
  item,
  isSelected,
  isEditing,
  isSaving,
  correctedInput,
  noteInput,
  onSelect,
  onApprove,
  onStartCorrect,
  onCancelCorrect,
  onSaveCorrection,
  onCorrectedInputChange,
  onNoteInputChange,
}: FieldReviewCardProps) {
  const needsAttention = item.reviewStatus === 'pending' || item.isGap;
  // Show prior-version diff only when evidence changed (carried-over fields already match vN).
  const showChangedBanner =
    item.previousValue !== null && !item.isCarriedOver;

  return (
    <div
      className={`card field-card ${
        isSelected ? 'field-card-selected' : ''
      } ${needsAttention ? 'field-card-attention' : ''} ${
        item.isGap ? 'field-card-gap' : ''
      }`}
      onClick={onSelect}
    >
      <div className="field-card-header">
        <span className="field-key">{item.fieldKey}</span>
        <div className="field-badges">
          {item.isGap && <StatusBadge status="gap" />}
          <StatusBadge status={item.reviewStatus} />
          {item.isCarriedOver && <StatusBadge status="carried_over" />}
        </div>
      </div>

      <div className="field-value-block">
        {item.isGap ? (
          <div className="gap-box">
            <strong>Missing / Unverified (Gap)</strong>
            <p>{item.gapReason ?? 'No reason recorded'}</p>
            {item.reviewStatus === 'corrected' && item.correctedValue && (
              <p className="corrected-display">
                Reviewer value: <strong>{item.correctedValue}</strong>
              </p>
            )}
          </div>
        ) : item.reviewStatus === 'corrected' ? (
          <div>
            <div className="corrected-display">
              <span className="label-small">Corrected value:</span>{' '}
              <strong>{item.correctedValue}</strong>
            </div>
            <div className="original-struck">
              <span className="label-small">Original LLM value:</span>{' '}
              <span>{item.value}</span>
            </div>
          </div>
        ) : (
          <div className="extracted-value">{item.value}</div>
        )}

        {item.reviewerNote && (
          <div className="reviewer-note">Note: {item.reviewerNote}</div>
        )}
      </div>

      {item.evidenceQuote && (
        <blockquote className="evidence-quote">“{item.evidenceQuote}”</blockquote>
      )}

      {showChangedBanner && item.previousValue && (
        <div className="changed-banner">
          <strong>
            Changed from v{item.previousValue.versionNumber ?? '?'}
          </strong>
          <div>
            Previous:{' '}
            {item.previousValue.isGap
              ? `GAP (${item.previousValue.gapReason ?? 'missing'})`
              : item.previousValue.correctedValue ?? item.previousValue.value}{' '}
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
        <div className="correct-form" onClick={(e) => e.stopPropagation()}>
          <input
            type="text"
            placeholder="Enter verified value"
            value={correctedInput}
            onChange={(e) => onCorrectedInputChange(e.target.value)}
          />
          <input
            type="text"
            placeholder="Optional note (e.g. reason for correction)"
            value={noteInput}
            onChange={(e) => onNoteInputChange(e.target.value)}
          />
          <div className="correct-form-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={isSaving || !correctedInput.trim()}
              onClick={onSaveCorrection}
            >
              {isSaving ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onCancelCorrect}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="field-actions" onClick={(e) => e.stopPropagation()}>
          {!item.isGap && (
            <button
              type="button"
              className="btn btn-approve"
              disabled={isSaving}
              onClick={onApprove}
            >
              {item.reviewStatus === 'approved' ? 'Approved ✓' : 'Approve'}
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary"
            disabled={isSaving}
            onClick={onStartCorrect}
          >
            {item.isGap ? 'Supply Value' : 'Correct'}
          </button>
        </div>
      )}
    </div>
  );
}
