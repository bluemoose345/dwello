"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { portalBase } from "@/components/shell/PortalLayout";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AppError } from "@/server/http/errors";
import {
  DuplicateContractorError,
  addComplianceItem,
  addContact,
  createContractor,
  retireComplianceItem,
  retireContact,
  updateContact,
  updateContractor,
  verifyComplianceItem,
} from "@/modules/contractors/service";

export interface ContractorActionState {
  error?: string;
  /** Set when the company looks like one already in the directory. */
  duplicate?: { id: string; name: string };
  values?: Record<string, string | string[]>;
}

function text(formData: FormData, name: string, max = 4000): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

const checked = (formData: FormData, name: string) => formData.get(name) === "on";

async function managerContext(formData: FormData) {
  const slug = text(formData, "orgSlug", 63);
  const { context } = await requirePortal(slug, "manager");
  return { context, slug };
}

function failure(error: unknown, values?: ContractorActionState["values"]): ContractorActionState {
  if (error instanceof DuplicateContractorError) return { error: error.message, duplicate: { id: error.duplicate.id, name: error.duplicate.name }, values };
  if (error instanceof AppError && error.status < 500) return { error: error.message, values };
  throw error;
}

function contractorValues(formData: FormData) {
  return {
    name: text(formData, "name", 200),
    trades: formData.getAll("trades").filter((value): value is string => typeof value === "string").slice(0, 20),
    status: text(formData, "status", 20) || "active",
    phone: text(formData, "phone", 40),
    email: text(formData, "email", 320),
    website: text(formData, "website", 300),
    addressLine1: text(formData, "addressLine1", 200),
    city: text(formData, "city", 100),
    region: text(formData, "region", 100),
    postalCode: text(formData, "postalCode", 20),
    emergencyService: checked(formData, "emergencyService") ? "on" : "",
    notes: text(formData, "notes", 4000),
  };
}

const toInput = (values: ReturnType<typeof contractorValues>) => ({ ...values, emergencyService: values.emergencyService === "on" });

export async function saveContractorAction(_previous: ContractorActionState, formData: FormData): Promise<ContractorActionState> {
  const { context, slug } = await managerContext(formData);
  const values = contractorValues(formData);
  const contractorId = text(formData, "contractorId", 64);
  let id: string;
  try {
    if (contractorId) {
      await inWorkspace(context, (tx) => updateContractor(tx, context, contractorId, toInput(values), Number(text(formData, "rowVersion", 12))));
      id = contractorId;
    } else {
      const created = await inWorkspace(context, (tx) => createContractor(tx, context, toInput(values), { allowDuplicate: checked(formData, "allowDuplicate") }));
      id = created.id;
    }
  } catch (error) {
    return failure(error, values);
  }
  redirect(`${portalBase(slug, "manager")}/contractors/${id}`);
}

type ManagerContext = Awaited<ReturnType<typeof managerContext>>["context"];

/** Runs a one-button action (remove, verify) and refreshes the page. */
async function simple(formData: FormData, run: (context: ManagerContext) => Promise<unknown>): Promise<ContractorActionState> {
  try {
    await run((await managerContext(formData)).context);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return {};
}

export async function addContactAction(_previous: ContractorActionState, formData: FormData): Promise<ContractorActionState> {
  const values = {
    contractorId: text(formData, "contractorId", 64),
    name: text(formData, "name", 200),
    role: text(formData, "role", 20),
    phone: text(formData, "phone", 40),
    email: text(formData, "email", 320),
  };
  try {
    const { context } = await managerContext(formData);
    await inWorkspace(context, (tx) => addContact(tx, context, { ...values, isPrimary: checked(formData, "isPrimary") }));
  } catch (error) {
    return failure(error, values);
  }
  refresh();
  return {};
}

export async function updateContactAction(_previous: ContractorActionState, formData: FormData): Promise<ContractorActionState> {
  const values = {
    contactId: text(formData, "contactId", 64),
    name: text(formData, "name", 200),
    role: text(formData, "role", 20),
    phone: text(formData, "phone", 40),
    email: text(formData, "email", 320),
  };
  let slug: string;
  let contractorId: string;
  try {
    const manager = await managerContext(formData);
    slug = manager.slug;
    contractorId = await inWorkspace(manager.context, (tx) => updateContact(tx, manager.context, { ...values, isPrimary: checked(formData, "isPrimary") }));
  } catch (error) {
    return failure(error, values);
  }
  redirect(`${portalBase(slug, "manager")}/contractors/${contractorId}`);
}

export async function removeContactAction(_previous: ContractorActionState, formData: FormData): Promise<ContractorActionState> {
  return simple(formData, (context) => inWorkspace(context, (tx) => retireContact(tx, context, text(formData, "contactId", 64))));
}

export async function addComplianceAction(_previous: ContractorActionState, formData: FormData): Promise<ContractorActionState> {
  const values = {
    contractorId: text(formData, "contractorId", 64),
    itemType: text(formData, "itemType", 20),
    identifier: text(formData, "identifier", 100),
    issuer: text(formData, "issuer", 200),
    expiresOn: text(formData, "expiresOn", 10),
  };
  try {
    const { context } = await managerContext(formData);
    await inWorkspace(context, (tx) => addComplianceItem(tx, context, { ...values, verified: checked(formData, "verified") }));
  } catch (error) {
    return failure(error, values);
  }
  refresh();
  return {};
}

export async function verifyComplianceAction(_previous: ContractorActionState, formData: FormData): Promise<ContractorActionState> {
  return simple(formData, (context) => inWorkspace(context, (tx) => verifyComplianceItem(tx, context, text(formData, "itemId", 64))));
}

export async function removeComplianceAction(_previous: ContractorActionState, formData: FormData): Promise<ContractorActionState> {
  return simple(formData, (context) => inWorkspace(context, (tx) => retireComplianceItem(tx, context, text(formData, "itemId", 64))));
}
