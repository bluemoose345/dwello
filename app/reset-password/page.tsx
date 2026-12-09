import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AuthPanel } from "@/components/auth/AuthPanel";
import { NewPasswordForm } from "@/components/auth/NewPasswordForm";
import { Alert } from "@/components/ui/Alert";
import { getAuthMode } from "@/server/auth/provider";
import { getRecoverySession } from "@/server/auth/recovery";
import { PASSWORD_MIN_LENGTH } from "@/server/auth/password";

export const metadata: Metadata = { title: "New Password" };
export const dynamic = "force-dynamic";

export default async function ResetPasswordPage() {
  if (getAuthMode() !== "supabase") notFound();
  const recovery = await getRecoverySession();
  return (
    <AuthPanel title="New Password" titleId="reset-password-title">
      {recovery ? (
        <NewPasswordForm email={recovery.email} minLength={PASSWORD_MIN_LENGTH} />
      ) : (
        <div className="dw-stack">
          <Alert tone="danger">This reset link has expired.</Alert>
          <Link href="/forgot-password" className="dw-button dw-auth__submit">
            Request New Link
          </Link>
        </div>
      )}
    </AuthPanel>
  );
}
