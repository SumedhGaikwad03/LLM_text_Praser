import { FormEvent, useState } from 'react';
import { createDocument, DocumentType } from '../api/client';

interface UploadDocumentFormProps {
  onUploaded: () => Promise<void>;
  onError: (message: string) => void;
}

/**
 * Multipart PDF upload form that queues a new v1 document asynchronously.
 */
export function UploadDocumentForm({
  onUploaded,
  onError,
}: UploadDocumentFormProps) {
  const [docType, setDocType] = useState<DocumentType>('invoice');
  const [title, setTitle] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!file || !title.trim()) return;
    setSubmitting(true);
    try {
      await createDocument({ type: docType, title: title.trim(), file });
      setTitle('');
      setFile(null);
      await onUploaded();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="card upload-form" onSubmit={handleSubmit}>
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
  );
}
