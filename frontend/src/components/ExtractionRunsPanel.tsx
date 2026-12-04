import { useState } from 'react';
import { ExtractionRunLog } from '../api/client';

/**
 * Collapsible debug drawer rendering prompt/response attempt logs from document_versions.runs.
 */
export function ExtractionRunsPanel({ runs }: { runs: ExtractionRunLog[] }) {
  const [open, setOpen] = useState(false);

  if (runs.length === 0) return null;

  return (
    <div className="card runs-box">
      <button
        type="button"
        className="btn-link"
        onClick={() => setOpen((s) => !s)}
      >
        {open ? '▾ Hide' : '▸ Show'} Extraction Runs Log ({runs.length})
      </button>
      {open && (
        <div className="runs-list">
          {runs.map((run, idx) => (
            <div key={idx} className="run-item">
              <div>
                <strong>Attempt #{run.attemptNumber}</strong> — {run.model} (
                {run.status}, {run.durationMs}ms)
              </div>
              {run.errorMessage && (
                <div className="inline-error">{run.errorMessage}</div>
              )}
              {run.rawResponse && (
                <pre className="run-raw">{run.rawResponse}</pre>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
