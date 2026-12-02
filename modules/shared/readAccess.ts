/**
 * Read-side access: whose time a person may see, and which money they may see.
 *
 * Write access is enforced per server action (actionPolicy.ts); this is the matching rule set for
 * pages, reports, exports and the API. One model everywhere (the MCP tools use it too):
 *
 *  - time `all`     — account-wide: `view_edit_others_time` unscoped (Admin, Exec Manager, People
 *                     Admin, or a per-user grant) or `run_account_reports` (Accounting).
 *  - time `managed` — Project Manager: their own rows plus rows on projects they actively manage.
 *  - time `self`    — everyone else (Member): only their own rows.
 *  - billable rates and amounts need `view_billable_rates`; invoice, A/R and retainer totals need
 *    `manage_invoices`.
 */
import { Prisma } from '@prisma/client'
import { scopeOf, type Actor } from './permissions'

export type ReadScope = 'all' | 'managed' | 'self'

/** Whose time and expenses: the v2 `time.view` scope (specs/29) in the names the queries use. */
export function timeReadScope(actor: Actor): ReadScope {
  const s = scopeOf(actor, 'time.view')
  return s === 'everyone' ? 'all' : s === 'team' ? 'managed' : 'self'
}

/** Billable rates and amounts on time, projects, tasks and reports (`rates.billable.view` = everyone). */
export const canSeeRates = (actor: Actor) => scopeOf(actor, 'rates.billable.view') === 'everyone'

/** Invoice, payment, A/R, uninvoiced and retainer totals (`invoices.view`). */
export const canSeeInvoiceMoney = (actor: Actor) => scopeOf(actor, 'invoices.view') === 'everyone'

/** A resolved time-read filter: the scope plus the facts it needs (who, and which managed projects). */
export interface TimeReadFilter {
  scope: ReadScope
  userId: string
  /** Projects the user actively manages (only used for `managed`). */
  managedProjectIds: string[]
}

/** Prisma `where` fragment for TimeEntry / Expense rows the filter allows (spread into the query). */
export function timeReadWhere(f: TimeReadFilter): { userId?: string; OR?: ({ userId: string } | { projectId: { in: string[] } })[] } {
  if (f.scope === 'all') return {}
  if (f.scope === 'self') return { userId: f.userId }
  return { OR: [{ userId: f.userId }, { projectId: { in: f.managedProjectIds } }] }
}

/** Raw-SQL `AND …` clause for the same rows; `alias` is the TimeEntry/Expense table alias. */
export function timeReadSql(f: TimeReadFilter, alias = 'te'): Prisma.Sql {
  const a = Prisma.raw(`"${alias.replace(/"/g, '')}"`)
  if (f.scope === 'all') return Prisma.empty
  if (f.scope === 'self') return Prisma.sql`AND ${a}."userId" = ${f.userId}`
  if (f.managedProjectIds.length === 0) return Prisma.sql`AND ${a}."userId" = ${f.userId}`
  return Prisma.sql`AND (${a}."userId" = ${f.userId} OR ${a}."projectId" IN (${Prisma.join(f.managedProjectIds)}))`
}

/** May the filter see every row on this project (budget totals, team breakdowns)? */
export function seesWholeProject(f: TimeReadFilter, projectId: string): boolean {
  return f.scope === 'all' || (f.scope === 'managed' && f.managedProjectIds.includes(projectId))
}
