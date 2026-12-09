"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { endDevSession, startDevSession } from "@/server/auth/dev-provider";
import { DEV_SUBJECTS } from "@/server/auth/dev-users";
import { getAuthMode, isDevAuthEnabled } from "@/server/auth/provider";
import { createSupabaseServerClient, SUPABASE_PROVIDER_ID } from "@/server/auth/supabase";
import { findDwelloAccount, recordSignIn } from "@/server/auth/accounts";
import { safeNextPath } from "@/server/auth/redirects";

/** Local development only: sign in as a seeded demo user. */
export async function devSignIn(formData: FormData): Promise<void> {
  if (!isDevAuthEnabled()) throw new Error("Development sign-in is disabled.");
  const subject = String(formData.get("subject") ?? "");
  if (!DEV_SUBJECTS.has(subject)) throw new Error("Unknown demo user.");
  await startDevSession(subject);
  redirect("/workspaces");
}

export interface SignInState {
  error?: string;
  email?: string;
}

const signInInput = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  password: z.string().min(1).max(1024),
});

const WRONG_CREDENTIALS = "That email and password don't match an account. Check them and try again.";

/** Email and password sign-in through Supabase Auth. */
export async function passwordSignIn(_previous: SignInState, formData: FormData): Promise<SignInState> {
  if (getAuthMode() !== "supabase") return { error: "Sign-in isn't available yet." };
  const rawEmail = String(formData.get("email") ?? "").slice(0, 320);
  const parsed = signInInput.safeParse({ email: rawEmail, password: formData.get("password") });
  if (!parsed.success) return { error: "Enter your email address and password.", email: rawEmail };

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error || !data.user) {
    if (error?.status === 429) {
      return { error: "Too many sign-in attempts. Wait a few minutes, then try again.", email: rawEmail };
    }
    return { error: WRONG_CREDENTIALS, email: rawEmail };
  }

  // Supabase proved who this is; Dwello decides whether they may come in.
  const account = await findDwelloAccount(SUPABASE_PROVIDER_ID, data.user.id);
  const next = safeNextPath(formData.get("next"));
  if (!account && next.startsWith("/invite/")) {
    // A login that exists in Supabase but not yet in Dwello, signing in to
    // accept an invitation. The session proves who they are and nothing more:
    // with no Dwello account, every page still treats them as signed out.
    redirect(next);
  }
  if (!account || account.status !== "active") {
    await supabase.auth.signOut({ scope: "local" });
    return {
      error: "This account doesn't have access to Dwello. If you were expecting access, contact your property manager.",
      email: rawEmail,
    };
  }

  await recordSignIn(SUPABASE_PROVIDER_ID, data.user.id);
  redirect(next);
}

/** Ends this browser's session only; other devices stay signed in. */
export async function signOut(): Promise<void> {
  const mode = getAuthMode();
  if (mode === "dev") await endDevSession();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    await supabase.auth.signOut({ scope: "local" });
  }
  redirect("/sign-in?notice=signed-out");
}
