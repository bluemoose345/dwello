"use server";

import { refresh } from "next/cache";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AppError } from "@/server/http/errors";
import { addTenant, changeOwner, moveOut, type NewPartyInput, type PeopleChangeResult } from "@/modules/portfolio/people";

export interface PeopleState {
  error?: string;
  /** Places the chosen tenant already rents; the form offers Add Anyway. */
  overlap?: string[];
  /** Bumped on success so the form can clear. */
  done?: number;
}

function text(formData: FormData, name: string, max = 400): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** "new:person" / "new:company" adds a record from the name, email and phone fields; anything else is an existing record's id. */
function partyChoice(formData: FormData): { partyId: string | null; newParty: NewPartyInput | null } {
  const choice = text(formData, "party", 64);
  if (choice === "new:person" || choice === "new:company") {
    return {
      partyId: null,
      newParty: {
        partyType: choice === "new:person" ? "person" : "company",
        name: text(formData, "name", 200),
        email: text(formData, "email", 320),
        phone: text(formData, "phone", 40),
      },
    };
  }
  return { partyId: choice || null, newParty: null };
}

/**
 * An error keeps the previous done value: the forms remount when done changes,
 * which would clear what was typed before Add Anyway could resend it.
 */
async function change(
  previous: PeopleState,
  formData: FormData,
  run: (context: Awaited<ReturnType<typeof requirePortal>>["context"]) => Promise<PeopleChangeResult>,
): Promise<PeopleState> {
  const { context } = await requirePortal(text(formData, "orgSlug", 63), "manager");
  try {
    const result = await run(context);
    if (!result.ok) return { error: result.error.message, overlap: result.overlap, done: previous.done };
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message, done: previous.done };
    throw error;
  }
  refresh();
  return { done: Date.now() };
}

export async function changeOwnerAction(previous: PeopleState, formData: FormData): Promise<PeopleState> {
  return change(previous, formData, (context) =>
    inWorkspace(context, (tx) => changeOwner(tx, context, { propertyId: text(formData, "propertyId", 64), startsOn: text(formData, "startsOn", 10), ...partyChoice(formData) })),
  );
}

export async function addTenantAction(previous: PeopleState, formData: FormData): Promise<PeopleState> {
  return change(previous, formData, (context) =>
    inWorkspace(context, (tx) =>
      addTenant(tx, context, {
        propertyId: text(formData, "propertyId", 64),
        unitId: text(formData, "unitId", 64),
        startsOn: text(formData, "startsOn", 10),
        confirmOverlap: formData.get("confirmOverlap") === "yes",
        ...partyChoice(formData),
      }),
    ),
  );
}

export async function moveOutAction(previous: PeopleState, formData: FormData): Promise<PeopleState> {
  return change(previous, formData, (context) =>
    inWorkspace(context, (tx) => moveOut(tx, context, { propertyId: text(formData, "propertyId", 64), memberId: text(formData, "memberId", 64), endsOn: text(formData, "endsOn", 10) })),
  );
}
