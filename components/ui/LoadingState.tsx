export function LoadingState({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="dw-empty" role="status" aria-live="polite">
      <span className="dw-empty__title">{label}</span>
    </div>
  );
}

export default LoadingState;
