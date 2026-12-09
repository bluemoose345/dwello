import { House } from "lucide-react";

export function Brand({ className = "dw-brand" }: { className?: string }) {
  return (
    <div className={className}>
      <span className="dw-brand__mark" aria-hidden="true">
        <House size={20} />
      </span>
      <span>Dwello</span>
    </div>
  );
}
