import Link from "next/link";
import { Wrench } from "lucide-react";
import { RequestTable } from "@/components/maintenance/RequestTable";
import { Alert } from "@/components/ui/Alert";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import type { RequestListItem } from "@/modules/maintenance/requests";

/** Dashboard card with the newest open requests, shared by every portal. */
export function OpenRequestsCard({
  requests,
  total,
  requestsPath,
  timezone,
  showProperty = true,
}: {
  requests: RequestListItem[];
  total: number;
  requestsPath: string;
  timezone: string;
  showProperty?: boolean;
}) {
  return (
    <Card
      title={`Open Requests (${total})`}
      icon={<Wrench size={16} aria-hidden="true" />}
      padded={requests.length === 0}
      actions={
        <ButtonLink href={requestsPath} variant="quiet" size="small">
          View All
        </ButtonLink>
      }
    >
      {requests.length === 0 ? (
        <EmptyState title="No Open Requests" />
      ) : (
        <RequestTable requests={requests} basePath={requestsPath} timezone={timezone} showProperty={showProperty} showReference={false} />
      )}
    </Card>
  );
}

/** Open emergencies, at the top of a dashboard until someone handles them. */
export function EmergencyAlert({ count, requestsPath }: { count: number; requestsPath: string }) {
  if (count === 0) return null;
  return (
    <Alert tone="danger">
      <Link href={requestsPath}>{count === 1 ? "1 Open Emergency" : `${count} Open Emergencies`}</Link>
    </Alert>
  );
}
