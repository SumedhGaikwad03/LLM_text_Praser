import { useEffect, useRef } from 'react';

interface DocumentTextViewerProps {
  parsedText: string | null;
  highlightQuote: string | null;
  selectedFieldKey: string | null;
}

/**
 * Renders the immutable normalized parsed_text for the selected version and
 * highlights the active field's verbatim evidenceQuote in place.
 */
export function DocumentTextViewer({
  parsedText,
  highlightQuote,
  selectedFieldKey,
}: DocumentTextViewerProps) {
  const markRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (markRef.current) {
      markRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [highlightQuote, selectedFieldKey]);

  if (!parsedText) {
    return (
      <div className="text-viewer-card">
        <div className="text-viewer-header">
          <h3>Document Text</h3>
        </div>
        <div className="text-viewer-empty">
          Parsed text will appear here once PDF extraction finishes.
        </div>
      </div>
    );
  }

  let before = parsedText;
  let match = '';
  let after = '';

  if (highlightQuote && highlightQuote.trim().length > 0) {
    const idx = parsedText.indexOf(highlightQuote);
    if (idx !== -1) {
      before = parsedText.slice(0, idx);
      match = parsedText.slice(idx, idx + highlightQuote.length);
      after = parsedText.slice(idx + highlightQuote.length);
    }
  }

  return (
    <div className="text-viewer-card">
      <div className="text-viewer-header">
        <h3>Source Document Text</h3>
        {selectedFieldKey && (
          <span className="text-viewer-hint">
            {match
              ? `Highlighting quote for "${selectedFieldKey}"`
              : `No quote highlight for "${selectedFieldKey}"`}
          </span>
        )}
      </div>
      <pre className="text-viewer-body">
        {match ? (
          <>
            {before}
            <mark ref={markRef} className="quote-highlight">
              {match}
            </mark>
            {after}
          </>
        ) : (
          parsedText
        )}
      </pre>
    </div>
  );
}
