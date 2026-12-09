import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AuthPanel } from "@/components/auth/AuthPanel";
import { ForgotPasswordForm } from "@/components/auth/ForgotPasswordForm";
import { getAuthMode } from "@/server/auth/provider";

export const metadata: Metadata = { title: "Reset your password" };
export const dynamic = "force-dynamic";

export default function ForgotPasswordPage() {
  if (getAuthMode() !== "supabase") notFound();
  return (
    <AuthPanel title="Reset your password" titleId="forgot-password-title">
      <ForgotPasswordForm />
    </AuthPanel>
  );
}
