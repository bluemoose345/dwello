import type { ConversationKind } from "@/modules/messaging/schema";

/** Who a conversation is with, as staff see it. */
export const CONVERSATION_KIND_LABELS: Record<ConversationKind, string> = { tenant: "Tenant", owner: "Landlord", internal: "Internal" };
