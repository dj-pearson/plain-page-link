export function TabLoading({ name }: { name: string }) {
  return (
    <div className="h-64 animate-pulse rounded-xl bg-muted" role="status">
      <span className="sr-only">Loading the {name}…</span>
    </div>
  );
}
