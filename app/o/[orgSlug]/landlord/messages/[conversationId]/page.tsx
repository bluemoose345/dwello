import type { Metadata } from "next";
import { ConversationScreen } from "@/components/messaging/ConversationScreen";

export const metadata: Metadata = { title: "Conversation" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; conversationId: string }> }) {
  const { orgSlug, conversationId } = await params;
  return <ConversationScreen slug={orgSlug} portal="landlord" conversationId={conversationId} />;
}
