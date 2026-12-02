import Link from 'next/link'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { formatCents } from '@/lib/format'
import { startOfWeek, addDays } from '@/lib/week'
import { requireUser } from '@/lib/session'
import { actorOf, timeReadFilterFor } from '@/lib/timesheetSubject'
import { canSeeInvoiceMoney, canSeeRates, seesWholeProject, timeReadSql, timeReadWhere, type TimeReadFilter } from '@/modules/shared/readAccess'
import { getAccountClock } from '@/lib/accountClock'
import { todayIn } from '@/lib/tz'
import { fixedFeeStatus } from '@/modules/invoicing/fixedFee'

export const dynamic = 'force-dynamic'

const utcMidnight = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
/** "Recently active projects" looks at time logged in this window (bounded scan, not all 388k rows). */
const RECENT_PROJECT_DAYS = 60
const startOfMonth = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1))
const hrs = (minutes: number) => (minutes / 60).toLocaleString(undefined, { maximumFractionDigits: 2 })

async function sumHours(accountId: string, gte: Date, lte: Date, f: TimeReadFilter): Promise<number> {
  const r = await prisma.timeEntry.aggregate({
    where: { accountId, spentDate: { gte, lte }, ...timeReadWhere(f) },
    _sum: { minutes: true },
  })
  return r._sum.minutes ?? 0
}

const none = <T,>(v: T) => Promise.resolve(v)

export default async function HomePage() {
  const me = await requireUser()
  const { accountId } = me
  // Hours follow the person's read scope (all / managed projects / own); invoice money needs
  // manage_invoices, and the uninvoiced total (billable rates × hours) also view_billable_rates.
  const actor = actorOf(me)
  const f = await timeReadFilterFor(me)
  const showMoney = canSeeInvoiceMoney(actor)
  const showUninvoiced = showMoney && canSeeRates(actor)
  const ownCapacity = f.scope !== 'all'
  // "Today" is the account's calendar day (Account.timezone), not the server's UTC day.
  const { timezone, weekStartsOn } = await getAccountClock(accountId)
  const today = todayIn(timezone)
  const yesterday = addDays(today, -1)
  const weekStart = startOfWeek(today, weekStartsOn)
  const lastWeekStart = addDays(weekStart, -7)
  const lastWeekEnd = addDays(weekStart, -1)
  const monthStart = startOfMonth(today)
  const lastMonthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1))
  const recentCutoff = addDays(today, -RECENT_PROJECT_DAYS)
  const lastMonthEnd = addDays(monthStart, -1)
  const farFuture = new Date(Date.UTC(9999, 0, 1))

  // Everything below aggregates in the DB — the dashboard must never load raw rows (388k time
  // entries / 7.8k invoices). One scalar/row per widget instead of pulling + reducing in JS.
  const [minToday, minYesterday, minWeek, minLastWeek, minMonth, minLastMonth, invAgg, uninvTimeAgg, uninvExpenses, recurring, retainers, capacityAgg, activeRaw] =
    await Promise.all([
      sumHours(accountId, today, today, f),
      sumHours(accountId, yesterday, yesterday, f),
      sumHours(accountId, weekStart, farFuture, f),
      sumHours(accountId, lastWeekStart, lastWeekEnd, f),
      sumHours(accountId, monthStart, farFuture, f),
      sumHours(accountId, lastMonthStart, lastMonthEnd, f),
      !showMoney ? none([]) : prisma.$queryRaw<{ outstanding: bigint; paid: bigint; month: bigint; overdue: bigint }[]>`
        SELECT
          COALESCE(SUM(CASE WHEN status::text = 'open' THEN "totalCents" - "paidCents" ELSE 0 END),0)::bigint AS outstanding,
          COALESCE(SUM("paidCents"),0)::bigint AS paid,
          COALESCE(SUM(CASE WHEN "issueDate" >= ${monthStart} THEN "totalCents" ELSE 0 END),0)::bigint AS month,
          COALESCE(SUM(CASE WHEN status::text = 'open' AND "dueDate" < ${today} THEN "totalCents" - "paidCents" ELSE 0 END),0)::bigint AS overdue
        FROM "Invoice" WHERE "accountId" = ${accountId}`,
      // Unbilled billable time: `"invoiceLineItemId" IS NULL` is served by TimeEntry_invoiceLineItemId_idx
      // (Postgres b-trees index NULLs), so this reads only the not-yet-invoiced rows, not the history.
      // Fixed Fee projects are not billed by hours × rate (Harvest): their time is left out here and
      // their remaining fee (fee − invoiced, active projects) is added below.
      !showUninvoiced ? none([]) : prisma.$queryRaw<{ c: number }[]>`
        SELECT COALESCE(SUM(te.minutes/60.0 * COALESCE(te."billableRateCents",0)),0)::float8 AS c
        FROM "TimeEntry" te JOIN "Project" p ON p.id = te."projectId"
        WHERE te."accountId" = ${accountId} AND te."isBillable" AND NOT te."isRunning" AND te."invoiceLineItemId" IS NULL
          AND te."lockState"::text <> 'invoiced' AND p."projectType"::text <> 'fixed_fee'`,
      !showUninvoiced
        ? none([])
        : prisma.expense.findMany({
            where: { accountId, isBillable: true, invoiceLineItemId: null, lockState: { not: 'invoiced' } },
            select: { totalCents: true, markupPercent: true },
          }),
      !showMoney ? none([]) : prisma.recurringInvoiceProfile.findMany({ where: { accountId, status: 'active' }, select: { nextIssueDate: true } }),
      !showMoney ? none([]) : prisma.retainer.findMany({ where: { accountId, status: 'ongoing' }, select: { balanceCents: true } }),
      // Utilization: the whole team's capacity for account-wide readers, otherwise the person's own.
      prisma.user.aggregate({ where: { accountId, isActive: true, ...(ownCapacity ? { id: me.userId } : {}) }, _sum: { capacityHoursPerWeek: true } }),
      prisma.$queryRaw<{ id: string; name: string; code: string | null; client: string; budgetMethod: string; budgetValue: number | null; spent: number; last: Date }[]>`
        WITH recent AS (
          -- The 5 projects with the latest time, from a bounded (accountId, spentDate) index range.
          SELECT te."projectId", MAX(te."spentDate") AS last
          FROM "TimeEntry" te
          WHERE te."accountId" = ${accountId} AND te."spentDate" >= ${recentCutoff} ${timeReadSql(f, 'te')}
          GROUP BY te."projectId"
          ORDER BY MAX(te."spentDate") DESC LIMIT 5
        )
        SELECT p.id, p.name, p.code, c.name AS client, p."budgetMethod" AS "budgetMethod", p."budgetValue" AS "budgetValue",
          -- All-time spent for just those 5 projects (TimeEntry_projectId_spentDate_idx), limited to
          -- the rows the viewer may read (whole project for admins / its PM, else their own hours).
          COALESCE((SELECT SUM(t.minutes) FROM "TimeEntry" t WHERE t."projectId" = p.id ${timeReadSql(f, 't')}), 0)::int AS spent, r.last
        FROM recent r JOIN "Project" p ON p.id = r."projectId" JOIN "Client" c ON c.id = p."clientId"
        ORDER BY r.last DESC`,
    ])

  const inv = invAgg[0]
  const outstanding = Number(inv?.outstanding ?? 0)
  const totalPaid = Number(inv?.paid ?? 0)
  const invoicedThisMonth = Number(inv?.month ?? 0)
  const overdueCents = Number(inv?.overdue ?? 0)

  const recurringDue = recurring.filter((r) => r.nextIssueDate && utcMidnight(r.nextIssueDate) <= today).length
  const retainerBalance = retainers.reduce((s, r) => s + r.balanceCents, 0)

  const fixedFees = showUninvoiced ? await fixedFeeStatus(prisma, accountId, { activeOnly: true }) : []
  const uninvoicedCents =
    Math.round(Number(uninvTimeAgg[0]?.c ?? 0)) +
    fixedFees.reduce((s, f) => s + f.remainingCents, 0) +
    uninvExpenses.reduce((s, e) => s + Math.round(e.totalCents * (1 + (e.markupPercent ? Number(e.markupPercent) : 0) / 100)), 0)
  const capacityHours = Number(capacityAgg._sum.capacityHoursPerWeek ?? 0)
  // Own capacity is compared with own hours (a PM's week total also includes their projects' time).
  const ownWeekMinutes =
    f.scope === 'managed' ? await sumHours(accountId, weekStart, farFuture, { ...f, scope: 'self' }) : minWeek
  const utilization = capacityHours > 0 ? Math.round(((ownCapacity ? ownWeekMinutes : minWeek) / 60 / capacityHours) * 100) : null

  const activeProjects = activeRaw.map((p) => ({ ...p, spent: Number(p.spent) }))

  return (
    <div>
      <h1 className="mb-6 text-2xl font-semibold">Dashboard</h1>

      {/* KPI widgets */}
      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {showUninvoiced && (
          <Link href="/invoices?view=all" className="rounded-lg border border-gray-200 bg-white p-4 hover:border-brand-teal">
            <div className="text-xs uppercase tracking-wide text-gray-400">Uninvoiced</div>
            <div className="mt-1 text-2xl font-semibold text-brand-green">{formatCents(uninvoicedCents)}</div>
            <div className="mt-0.5 text-xs text-gray-400">billable time, fixed fees + expenses waiting</div>
          </Link>
        )}
        {showMoney && (
          <>
            <Link href="/reports/receivables" className="rounded-lg border border-gray-200 bg-white p-4 hover:border-brand-teal">
              <div className="text-xs uppercase tracking-wide text-gray-400">Overdue</div>
              <div className={`mt-1 text-2xl font-semibold ${overdueCents > 0 ? 'text-red-600' : 'text-gray-900'}`}>{formatCents(overdueCents)}</div>
              <div className="mt-0.5 text-xs text-gray-400">past due, unpaid</div>
            </Link>
            <div className="rounded-lg border border-gray-200 bg-white p-4">
              <div className="text-xs uppercase tracking-wide text-gray-400">Outstanding A/R</div>
              <div className="mt-1 text-2xl font-semibold">{formatCents(outstanding)}</div>
              <div className="mt-0.5 text-xs text-gray-400">all open invoices</div>
            </div>
          </>
        )}
        <div className="rounded-lg border border-gray-200 bg-white p-4">
          <div className="text-xs uppercase tracking-wide text-gray-400">{ownCapacity ? 'Your utilization this week' : 'Utilization this week'}</div>
          <div className="mt-1 text-2xl font-semibold">{utilization != null ? `${utilization}%` : '—'}</div>
          <div className="mt-0.5 text-xs text-gray-400">{hrs(ownCapacity ? ownWeekMinutes : minWeek)}h of {capacityHours || '—'}h capacity</div>
        </div>
      </div>

      <div className="mb-6 grid gap-4 md:grid-cols-2">
        <Card title="Time summary">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3">
            <Stat label="Hours today" value={`${hrs(minToday)}`} />
            <Stat label="Hours yesterday" value={`${hrs(minYesterday)}`} />
            <Stat label="Hours this week" value={`${hrs(minWeek)}`} />
            <Stat label="Hours last week" value={`${hrs(minLastWeek)}`} />
            <Stat label="Hours this month" value={`${hrs(minMonth)}`} />
            <Stat label="Hours last month" value={`${hrs(minLastMonth)}`} />
          </dl>
          <Link href="/timesheet" className="mt-3 inline-block text-sm text-blue-600 hover:underline">
            Go to timesheet →
          </Link>
        </Card>

        {showMoney && (
        <Card title="Invoice summary">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3">
            <Stat label="Amount outstanding" value={formatCents(outstanding)} accent="text-red-600" />
            <Stat label="Invoiced this month" value={formatCents(invoicedThisMonth)} />
            <Stat label="Total paid" value={formatCents(totalPaid)} />
          </dl>
          <Link href="/invoices" className="mt-3 inline-block text-sm text-blue-600 hover:underline">
            Go to invoices →
          </Link>
        </Card>
        )}

        {showMoney && (
        <Card title="Recurring & retainers">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3">
            <Stat label="Active recurring" value={String(recurring.length)} />
            <Stat label="Due to generate" value={String(recurringDue)} accent={recurringDue > 0 ? 'text-brand-teal' : undefined} />
            <Stat label="Ongoing retainers" value={String(retainers.length)} />
            <Stat label="Retainer balance" value={formatCents(retainerBalance)} accent="text-brand-green" />
          </dl>
          <div className="mt-3 flex gap-4 text-sm">
            <Link href="/recurring" className="text-blue-600 hover:underline">Recurring →</Link>
            <Link href="/retainers" className="text-blue-600 hover:underline">Retainers →</Link>
          </div>
        </Card>
        )}
      </div>

      <div className="mb-2 flex items-baseline justify-between">
        <h2 className="text-sm font-semibold text-gray-700">Recently active projects</h2>
        <Link href="/projects" className="text-sm text-blue-600 hover:underline">
          View projects report →
        </Link>
      </div>
      <div className="overflow-hidden rounded-lg border border-gray-200 bg-white">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-gray-200 text-left text-xs uppercase tracking-wide text-gray-400">
              <th className="px-4 py-3 font-medium">Project</th>
              <th className="px-4 py-3 text-right font-medium">Budget</th>
              <th className="px-4 py-3 text-right font-medium">Spent</th>
              <th className="px-4 py-3 font-medium">Remaining</th>
            </tr>
          </thead>
          <tbody>
            {activeProjects.map((p) => {
              // Budget burn only for people who see the whole project; others get their own hours.
              const whole = seesWholeProject(f, p.id)
              const hoursBudget = whole && p.budgetMethod.startsWith('hours') && p.budgetValue ? p.budgetValue : null
              const remaining = hoursBudget != null ? hoursBudget - p.spent : null
              const pct = hoursBudget ? Math.min(100, Math.round((p.spent / hoursBudget) * 100)) : null
              const over = remaining != null && remaining < 0
              return (
                <tr key={p.id} className="border-b border-gray-100 last:border-0 hover:bg-gray-50">
                  <td className="px-4 py-3">
                    <div className="text-xs text-gray-400">{p.client}</div>
                    <Link href={`/projects/${p.id}`} className="font-medium text-gray-900 hover:text-brand-teal">
                      {p.code ? `[${p.code}] ` : ''}
                      {p.name}
                    </Link>
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-gray-500">{hoursBudget ? `${hrs(hoursBudget)}h` : '—'}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-gray-700">
                    {hrs(p.spent)}h{!whole && <span className="ml-1 text-xs text-gray-400">(yours)</span>}
                  </td>
                  <td className="px-4 py-3">
                    {hoursBudget != null ? (
                      <div className="flex items-center justify-end gap-2">
                        <div className="h-1.5 w-24 overflow-hidden rounded-full bg-gray-100">
                          <div
                            className={`h-full ${over ? 'bg-red-500' : 'bg-blue-500'}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span className={`w-24 text-right tabular-nums ${over ? 'text-red-600' : 'text-gray-600'}`}>
                          {hrs(remaining!)}h ({pct}%)
                        </span>
                      </div>
                    ) : (
                      <div className="text-right text-gray-400">—</div>
                    )}
                  </td>
                </tr>
              )
            })}
            {activeProjects.length === 0 && (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-gray-400">
                  No tracked time yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-5">
      <h2 className="mb-4 font-semibold text-gray-800">{title}</h2>
      {children}
    </div>
  )
}

function Stat({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div>
      <dt className="text-xs text-gray-400">{label}</dt>
      <dd className={`text-lg font-semibold ${accent ?? 'text-gray-900'}`}>{value}</dd>
    </div>
  )
}
