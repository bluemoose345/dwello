"use server";

import { redirect } from "next/navigation";
import { getAuthMode } from "@/server/auth/provider";
import { createSupabaseServerClient, SUPABASE_PROVIDER_ID } from "@/server/auth/supabase";
import { getRecoverySession } from "@/server/auth/recovery";
import { passwordProblem } from "@/server/auth/password";
import { findDwelloAccount, recordSignIn } from "@/server/auth/accounts";

export interface NewPasswordState {
  error?: string;
}

const EXPIRED = "This reset link has expired. Request a new one from the sign-in page.";

/** Sets a new password from a recent reset link, then signs out every other session. */
export async function updatePassword(_previous: NewPasswordState, formData: FormData): Promise<NewPasswordState> {
  if (getAuthMode() !== "supabase") return { error: "Password reset isn't available yet." };
  const recovery = await getRecoverySession();
  if (!recovery) return { error: EXPIRED };

  const password = String(formData.get("password") ?? "");
  const confirmation = String(formData.get("confirmPassword") ?? "");
  const problem = passwordProblem(password, recovery.email);
  if (problem) return { error: problem };
  if (password !== confirmation) return { error: "The two passwords don't match." };

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.updateUser({ password });
  if (error) {
    if (error.code === "same_password") return { error: "Choose a password that's different from your old one." };
    if (error.code === "weak_password") return { error: "That password is too easy to guess. Try a longer one." };
    if (error.status === 429) return { error: "Too many attempts. Wait a few minutes, then try again." };
    return { error: "Your password couldn't be changed. Request a new reset link and try again." };
  }

  // Anyone who knew the old password loses their session on other devices.
  await supabase.auth.signOut({ scope: "others" });

  const account = await findDwelloAccount(SUPABASE_PROVIDER_ID, recovery.subject);
  if (!account || account.status !== "active") {
    await supabase.auth.signOut({ scope: "local" });
    redirect("/sign-in");
  }
  await recordSignIn(SUPABASE_PROVIDER_ID, recovery.subject);
  redirect("/workspaces");
}
