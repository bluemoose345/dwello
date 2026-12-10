import { sql, type SQL } from "drizzle-orm";
import type { Transaction } from "@/server/db/scope";
import { decimalToCents } from "@/modules/finance/money";

/**
 * Invoice balances (spec 6): outstanding = total - allocated payments that
 * aren't reversed - allocated credits that aren't void. Shared SQL so every
 * screen and check counts the same way and nothing is counted twice.
 */

/** Paid on the invoice whose id is the given column, net of reversals. */
export function paidSql(invoiceId: SQL): SQL {
  return sql`(select coalesce(sum(pa.amount), 0) from finance.payment_allocations pa
    where pa.invoice_id = ${invoiceId}
      and not exists (select 1 from finance.payments r where r.reverses_payment_id = pa.payment_id))`;
}

/** Credited on the invoice whose id is the given column, ignoring void credit notes. */
export function creditedSql(invoiceId: SQL): SQL {
  return sql`(select coalesce(sum(ca.amount), 0) from finance.credit_allocations ca
    join finance.credit_notes cn on cn.id = ca.credit_note_id
    where ca.invoice_id = ${invoiceId} and cn.voided_at is null)`;
}

export interface InvoiceBalance {
  paid: number;
  credited: number;
  outstanding: number;
}

export async function invoiceBalance(tx: Transaction, invoiceId: string): Promise<InvoiceBalance> {
  const id = sql`${invoiceId}::uuid`;
  const result = await tx.execute<{ total: string; status: string; paid: string; credited: string }>(sql`
    select i.total::text as total, i.status, ${paidSql(id)}::text as paid, ${creditedSql(id)}::text as credited
    from finance.invoices i where i.id = ${id}`);
  const row = result.rows[0];
  if (!row) return { paid: 0, credited: 0, outstanding: 0 };
  const paid = decimalToCents(row.paid);
  const credited = decimalToCents(row.credited);
  return { paid, credited, outstanding: row.status === "voided" ? 0 : decimalToCents(row.total) - paid - credited };
}
