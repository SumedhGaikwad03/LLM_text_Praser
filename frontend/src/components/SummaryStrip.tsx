import { ReviewCounts } from '../api/client';

export function SummaryStrip({ counts }: { counts: ReviewCounts }) {
  return (
    <div className="summary-strip">
      <div className="summary-metric metric-attention">
        <span className="metric-num">{counts.pending}</span>
        <span className="metric-label">Needs Review</span>
      </div>
      <div className="summary-metric metric-gap">
        <span className="metric-num">{counts.gaps}</span>
        <span className="metric-label">Gaps</span>
      </div>
      <div className="summary-metric metric-approved">
        <span className="metric-num">{counts.approved}</span>
        <span className="metric-label">Approved</span>
      </div>
      <div className="summary-metric metric-corrected">
        <span className="metric-num">{counts.corrected}</span>
        <span className="metric-label">Corrected</span>
      </div>
      <div className="summary-metric metric-carried">
        <span className="metric-num">{counts.carriedOver}</span>
        <span className="metric-label">Carried Over</span>
      </div>
    </div>
  );
}
