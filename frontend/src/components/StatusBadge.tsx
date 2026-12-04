export function StatusBadge({ status }: { status: string }) {
  const normalized = status.toLowerCase().replace(/\s+/g, '_');
  return <span className={`badge badge-${normalized}`}>{status}</span>;
}
