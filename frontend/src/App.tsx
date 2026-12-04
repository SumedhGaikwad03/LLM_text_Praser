import { useEffect, useState } from 'react';
import { DocumentDetail } from './pages/DocumentDetail';
import { DocumentList } from './pages/DocumentList';

function readDocumentIdFromHash(): string | null {
  const match = window.location.hash.match(/^#\/documents\/(.+)$/);
  return match ? decodeURIComponent(match[1]) : null;
}

export function App() {
  const [activeDocId, setActiveDocId] = useState<string | null>(() =>
    readDocumentIdFromHash()
  );

  useEffect(() => {
    const onHashChange = () => {
      setActiveDocId(readDocumentIdFromHash());
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  function openDocument(id: string) {
    window.location.hash = `#/documents/${encodeURIComponent(id)}`;
    setActiveDocId(id);
  }

  function goHome() {
    window.location.hash = '';
    setActiveDocId(null);
  }

  return (
    <main className="app-shell">
      <header className="app-header">
        <button type="button" className="brand-btn" onClick={goHome}>
          PDF Extraction & Review
        </button>
        <span className="muted">Evidence-verified LLM extraction</span>
      </header>

      {activeDocId ? (
        <DocumentDetail documentId={activeDocId} onBack={goHome} />
      ) : (
        <DocumentList onOpenDocument={openDocument} />
      )}
    </main>
  );
}
