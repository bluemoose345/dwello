"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { portalBase } from "@/components/shell/PortalLayout";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AppError } from "@/server/http/errors";
import { DocumentRejected, documentFromForm } from "@/server/storage/documents";
import { addDocumentVersion, createDocument, moveDocument, setDocumentArchived, setDocumentSharing, type DocumentTargetKind } from "@/modules/documents/service";

/**
 * Document actions (manager portal). requirePortal checks the user may open
 * the manager portal; the service checks their scope on the property again.
 */

export interface DocumentActionState {
  error?: string;
  values?: Record<string, string>;
  /** Set on success so an inline form starts empty again. */
  done?: number;
}

const TARGET_KINDS: readonly DocumentTargetKind[] = ["work_order", "quote", "invoice", "contractor", "asset", "inspection", "model"];

function text(formData: FormData, name: string, max = 2000): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

async function managerContext(formData: FormData) {
  const slug = text(formData, "orgSlug", 63);
  const { context } = await requirePortal(slug, "manager");
  return { slug, context };
}

function failure(error: unknown, values?: Record<string, string>): DocumentActionState {
  if (error instanceof DocumentRejected) return { error: error.message, values };
  if (error instanceof AppError && error.status < 500) return { error: error.message, values };
  throw error;
}

export async function createDocumentAction(_previous: DocumentActionState, formData: FormData): Promise<DocumentActionState> {
  const values = {
    title: text(formData, "title", 160),
    category: text(formData, "category", 40),
    location: text(formData, "location", 80),
    shareWithOwners: formData.get("shareWithOwners") === "on" ? "on" : "",
    shareWithTenants: formData.get("shareWithTenants") === "on" ? "on" : "",
  };
  const targetKind = text(formData, "targetKind", 20);
  const target = (TARGET_KINDS as readonly string[]).includes(targetKind) ? { kind: targetKind as DocumentTargetKind, id: text(formData, "targetId", 64) } : undefined;
  let destination: string | null = null;
  try {
    const { slug, context } = await managerContext(formData);
    const file = await documentFromForm(formData);
    const { id } = await inWorkspace(context, (tx) =>
      createDocument(
        tx,
        context,
        {
          title: values.title,
          category: values.category,
          location: target ? undefined : values.location,
          target,
          shareWithOwners: values.shareWithOwners === "on",
          shareWithTenants: values.shareWithTenants === "on",
        },
        file,
      ),
    );
    if (!target) destination = `${portalBase(slug, "manager")}/documents/${id}`;
  } catch (error) {
    return failure(error, values);
  }
  if (destination) redirect(destination);
  refresh();
  return { done: Date.now() };
}

export async function addDocumentVersionAction(_previous: DocumentActionState, formData: FormData): Promise<DocumentActionState> {
  const values = { note: text(formData, "note", 500) };
  try {
    const { context } = await managerContext(formData);
    const file = await documentFromForm(formData);
    await inWorkspace(context, (tx) =>
      addDocumentVersion(tx, context, { documentId: text(formData, "documentId", 64), rowVersion: Number(text(formData, "rowVersion", 12)), note: values.note }, file),
    );
  } catch (error) {
    return failure(error, values);
  }
  refresh();
  return { done: Date.now() };
}

export async function setDocumentSharingAction(_previous: DocumentActionState, formData: FormData): Promise<DocumentActionState> {
  try {
    const { context } = await managerContext(formData);
    await inWorkspace(context, (tx) =>
      setDocumentSharing(tx, context, { documentId: text(formData, "documentId", 64), audience: text(formData, "audience", 20), shared: text(formData, "shared", 5) === "true" }),
    );
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { done: Date.now() };
}

export async function moveDocumentAction(_previous: DocumentActionState, formData: FormData): Promise<DocumentActionState> {
  const values = { location: text(formData, "location", 80) };
  try {
    const { context } = await managerContext(formData);
    await inWorkspace(context, (tx) =>
      moveDocument(tx, context, { documentId: text(formData, "documentId", 64), rowVersion: Number(text(formData, "rowVersion", 12)), location: values.location }),
    );
  } catch (error) {
    return failure(error, values);
  }
  refresh();
  return { done: Date.now() };
}

export async function setDocumentArchivedAction(_previous: DocumentActionState, formData: FormData): Promise<DocumentActionState> {
  try {
    const { context } = await managerContext(formData);
    await inWorkspace(context, (tx) =>
      setDocumentArchived(tx, context, {
        documentId: text(formData, "documentId", 64),
        rowVersion: Number(text(formData, "rowVersion", 12)),
        archived: text(formData, "archived", 5) === "true",
      }),
    );
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { done: Date.now() };
}
