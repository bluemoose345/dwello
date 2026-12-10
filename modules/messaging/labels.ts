import type { ContactChannel, ContactDirection, ConversationKind } from "@/modules/messaging/schema";

/** Who a conversation is with, as staff see it. */
export const CONVERSATION_KIND_LABELS: Record<ConversationKind, string> = { tenant: "Tenant", owner: "Landlord", internal: "Internal" };

export const CONTACT_CHANNEL_LABELS: Record<ContactChannel, string> = { phone: "Phone", email: "Email", sms: "Text", in_person: "In Person", other: "Other" };
export const CONTACT_DIRECTION_LABELS: Record<ContactDirection, string> = { inbound: "Incoming", outbound: "Outgoing" };
