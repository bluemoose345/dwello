import { House } from "lucide-react";
import { APP_NAME } from "@/server/config/brand";

export function Brand({ className = "dw-brand" }: { className?: string }) {
  return (
    <div className={className}>
      <span className="dw-brand__mark" aria-hidden="true">
        <House size={20} />
      </span>
      <span>{APP_NAME}</span>
    </div>
  );
}
