/**
 * Read-side access (who sees whose time, and which money), per role. The write side is covered by
 * actionPolicy.test.ts; this file pins the read rules and checks the pages/exports still apply them.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Prisma } from '@prisma/client'
import { ALL_PROFILES, type Actor, type Capability, type PermissionProfile } from './permissions'
import { canSeeInvoiceMoney, canSeeRates, seesWholeProject, timeReadScope, timeReadSql, timeReadWhere, type ReadScope, type TimeReadFilter } from './readAccess'

const actor = (permissionProfile: PermissionProfile, permissionOverrides?: { grant?: Capability[]; revoke?: Capability[] }): Actor => ({
  permissionProfile,
  permissionOverrides,
})

describe('role × read access matrix', () => {
  const EXPECTED: Record<PermissionProfile, { time: ReadScope; rates: boolean; invoices: boolean }> = {
    member: { time: 'self', rates: false, invoices: false },
    project_manager: { time: 'managed', rates: false, invoices: false },
    people_admin: { time: 'all', rates: false, invoices: false },
    accounting: { time: 'all', rates: true, invoices: true },
    executive_manager: { time: 'all', rates: true, invoices: true },
    administrator: { time: 'all', rates: true, invoices: true },
  }
  for (const p of ALL_PROFILES) {
    it(`${p}: time ${EXPECTED[p].time}, rates ${EXPECTED[p].rates}, invoice money ${EXPECTED[p].invoices}`, () => {
      expect(timeReadScope(actor(p))).toBe(EXPECTED[p].time)
      expect(canSeeRates(actor(p))).toBe(EXPECTED[p].rates)
      expect(canSeeInvoiceMoney(actor(p))).toBe(EXPECTED[p].invoices)
    })
  }

  it('overrides move read access too', () => {
    expect(timeReadScope(actor('member', { grant: ['run_account_reports'] }))).toBe('all')
    expect(timeReadScope(actor('administrator', { revoke: ['view_edit_others_time', 'run_account_reports'] }))).toBe('self')
    expect(canSeeRates(actor('member', { grant: ['view_billable_rates'] }))).toBe(true)
    expect(canSeeInvoiceMoney(actor('accounting', { revoke: ['manage_invoices'] }))).toBe(false)
  })
})

const filter = (scope: ReadScope, managedProjectIds: string[] = []): TimeReadFilter => ({ scope, userId: 'me', managedProjectIds })
const sqlOf = (s: Prisma.Sql) => ({ text: s.sql, values: s.values })

describe('timeReadWhere / timeReadSql', () => {
  it('all: no restriction', () => {
    expect(timeReadWhere(filter('all'))).toEqual({})
    expect(sqlOf(timeReadSql(filter('all')))).toEqual({ text: '', values: [] })
  })

  it('self: own rows only', () => {
    expect(timeReadWhere(filter('self'))).toEqual({ userId: 'me' })
    expect(sqlOf(timeReadSql(filter('self'), 'te'))).toEqual({ text: 'AND "te"."userId" = ?', values: ['me'] })
  })

  it('managed: own rows plus rows on managed projects (bound parameters, never inlined)', () => {
    expect(timeReadWhere(filter('managed', ['p1', 'p2']))).toEqual({ OR: [{ userId: 'me' }, { projectId: { in: ['p1', 'p2'] } }] })
    expect(sqlOf(timeReadSql(filter('managed', ['p1', 'p2']), 't'))).toEqual({
      text: 'AND ("t"."userId" = ? OR "t"."projectId" IN (?,?))',
      values: ['me', 'p1', 'p2'],
    })
  })

  it('managed with no managed projects falls back to own rows (no empty IN ())', () => {
    expect(sqlOf(timeReadSql(filter('managed', []), 'te'))).toEqual({ text: 'AND "te"."userId" = ?', values: ['me'] })
  })

  it('the table alias cannot break out of its quotes', () => {
    expect(timeReadSql(filter('self'), 'te"; DROP TABLE x; --').sql).toBe('AND "te; DROP TABLE x; --"."userId" = ?')
  })

  it('seesWholeProject: everyone for "all", only managed projects for a PM, never for "self"', () => {
    expect(seesWholeProject(filter('all'), 'p9')).toBe(true)
    expect(seesWholeProject(filter('managed', ['p1']), 'p1')).toBe(true)
    expect(seesWholeProject(filter('managed', ['p1']), 'p9')).toBe(false)
    expect(seesWholeProject(filter('self'), 'p1')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Static guard: the read surfaces that leaked money / others' time keep applying the read rules.
// (Rendering pages needs a DB; this pins the wiring so a refactor can't silently drop it.)
// ---------------------------------------------------------------------------

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const src = (p: string) => readFileSync(ROOT + p, 'utf8')

const READ_GATES: { file: string; must: (string | RegExp)[]; why: string }[] = [
  { file: 'app/page.tsx', must: ['timeReadFilterFor(', 'canSeeInvoiceMoney(', 'canSeeRates(', 'timeReadWhere(f)', "timeReadSql(f, 'te')"], why: 'dashboard money + hours' },
  { file: 'app/reports/page.tsx', must: ['timeReadSql(await timeReadFilterFor(me)'], why: 'time report rows' },
  { file: 'app/reports/detailed/page.tsx', must: ["'view_billable_rates'", '{rates && <th'], why: 'detailed amounts' },
  { file: 'app/reports/profitability/page.tsx', must: ["requireCapability('view_billable_rates')"], why: 'revenue report' },
  { file: 'app/reports/receivables/page.tsx', must: ["requireCapability('manage_invoices')"], why: 'A/R report' },
  { file: 'app/projects/page.tsx', must: ['timeReadWhere(f)', 'seesWholeProject(f, p.id)', 'canSeeRates('], why: 'project list spend + money' },
  { file: 'app/projects/[id]/page.tsx', must: ['seesWholeProject(f, pid)', '${readable}', 'showAmounts={showMoney}', 'showInvoices &&'], why: 'project page' },
  { file: 'app/clients/page.tsx', must: ['canSeeInvoiceMoney('], why: 'clients A/R' },
  { file: 'app/clients/[id]/page.tsx', must: ['canSeeInvoiceMoney(', 'timeReadWhere(f)', 'showUninvoiced &&'], why: 'client money + hours' },
  { file: 'app/team/page.tsx', must: ['timeReadWhere(f)'], why: 'team hours / utilization' },
  { file: 'app/tasks/page.tsx', must: ['canSeeRates(', 'timeReadWhere(f)'], why: 'task rates + hours' },
  { file: 'app/layout.tsx', must: ["userCan(me, 'edit_account_settings')", "userCan(me, 'manage_invoices')"], why: 'nav honours overrides' },
  { file: 'modules/reports/exports.ts', must: ['moneyCell(rates', "timeReadSql(await timeReadFilterFor(me), 'te')", '!canSeeRates(actorOf(me))'], why: 'CSV / Drive exports' },
  { file: 'lib/mcp/tools/projects.ts', must: ['seesWholeProject(readFilter, p.id)', 'scope_limited'], why: 'MCP project budget' },
]

describe('read surfaces keep their gates', () => {
  for (const g of READ_GATES) {
    it(`${g.file} (${g.why})`, () => {
      const s = src(g.file)
      for (const m of g.must) expect(s, `${g.file} must contain ${m}`).toContain(m)
    })
  }

  it('nav never reads the JWT profile for gating (it ignores per-user overrides)', () => {
    expect(src('app/layout.tsx')).not.toMatch(/can\(\{\s*permissionProfile:\s*profile\s*\}/)
  })
})
