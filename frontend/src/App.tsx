import { DocumentList } from './pages/DocumentList';

export function App() {
  return (
    <main className="app-shell">
      <header className="app-header">
        <h1>PDF Extraction & Review</h1>
      </header>
      <DocumentList />
    </main>
  );
}
