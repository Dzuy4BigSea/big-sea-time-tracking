/**
 * Server-action permission audit.
 *
 * 1. Coverage: every exported action in every `'use server'` file under app/ has an ACTION_POLICY
 *    entry (so a new feature can't ship without a declared guard), and no entry is stale.
 * 2. Enforcement: each action's source (including the local guard helpers it calls) authenticates
 *    and references the capability its policy declares. This is a static check: it proves the
 *    capability is wired in, and the matrix below proves what that capability means per role.
 * 3. Role × function matrix: for every guarded action, exactly the expected profiles get access,
 *    and per-user overrides (grant / revoke) move access the same way for every function.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ACTION_POLICY, type ActionGuard } from './actionPolicy'
import { ALL_CAPABILITIES, ALL_PROFILES, allows, scopeOf, type Actor, type PermissionOverrides, type PermissionProfile } from './permissions'
import { ALL_PERMISSION_KEYS, PERMISSIONS, type PermissionKey, type Scope } from './access'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const APP = join(ROOT, 'app')

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}

const isServerActionFile = (src: string) => /^\s*(\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*['"]use server['"]/.test(src)

/** Top-level functions in a file: name → { exported, body } (body runs to the next top-level function). */
function functionsOf(src: string): Map<string, { exported: boolean; body: string }> {
  const re = /^(export\s+)?async\s+function\s+(\w+)\s*\(/gm
  const hits = [...src.matchAll(re)]
  const out = new Map<string, { exported: boolean; body: string }>()
  hits.forEach((m, i) => {
    const end = i + 1 < hits.length ? hits[i + 1].index : src.length
    out.set(m[2], { exported: !!m[1], body: src.slice(m.index, end) })
  })
  return out
}

/** A function's body plus the bodies of every local helper it (transitively) calls. */
function evidence(fns: Map<string, { body: string }>, name: string, seen = new Set<string>()): string {
  if (seen.has(name)) return ''
  seen.add(name)
  const body = fns.get(name)?.body ?? ''
  let out = body
  for (const helper of fns.keys()) {
    if (helper !== name && new RegExp(`\\b${helper}\\(`).test(body)) out += '\n' + evidence(fns, helper, seen)
  }
  return out
}

interface Found {
  key: string
  file: string
  evidence: string
}

const found: Found[] = walk(APP)
  .filter((p) => /\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p))
  .flatMap((p) => {
    const src = readFileSync(p, 'utf8')
    if (!isServerActionFile(src)) return []
    const rel = relative(APP, p).split(sep).join('/')
    const fns = functionsOf(src)
    return [...fns.entries()].filter(([, f]) => f.exported).map(([name]) => ({ key: `${rel}#${name}`, file: rel, evidence: evidence(fns, name) }))
  })

const isPerm = (g: ActionGuard): g is PermGuard => 'perm' in g
type PermGuard = Extract<ActionGuard, { perm: PermissionKey }>
const AUTH = /\b(requireUser|getCurrentUser)\(/

describe('server-action policy coverage', () => {
  it('finds the server actions (sanity)', () => {
    expect(found.length).toBeGreaterThan(100)
  })

  it('every exported server action has a declared policy (add new features to modules/shared/actionPolicy.ts)', () => {
    const missing = found.map((f) => f.key).filter((k) => !(k in ACTION_POLICY))
    expect(missing).toEqual([])
  })

  it('has no stale policy entries', () => {
    const keys = new Set(found.map((f) => f.key))
    expect(Object.keys(ACTION_POLICY).filter((k) => !keys.has(k))).toEqual([])
  })

  it('every declared permission exists in the catalog', () => {
    for (const g of Object.values(ACTION_POLICY).filter(isPerm)) {
      for (const k of [g.perm, ...(g.also ?? [])]) expect(PERMISSIONS, k).toHaveProperty([k])
    }
  })
})

describe('server-action enforcement (static, specs/29 AC-PERM-006)', () => {
  for (const f of found) {
    const g = ACTION_POLICY[f.key]
    if (!g) continue
    it(`${f.key} → ${isPerm(g) ? [g.perm, ...(g.also ?? [])].join(' + ') + (g.min ? ` (≥ ${g.min})` : '') : Object.keys(g)[0]}`, () => {
      if ('public' in g) return
      expect(f.evidence, 'must authenticate').toMatch(AUTH)
      if (isPerm(g)) {
        for (const k of [g.perm, ...(g.also ?? [])]) expect(f.evidence, `must check '${k}'`).toContain(`'${k}'`)
        // A team-scoped permission must be narrowed to the resource (e.g. a project they manage).
        if (g.min === 'team') expect(f.evidence, 'must handle the team scope').toContain(`'team'`)
      }
      if ('self' in g) expect(f.evidence, 'must re-authorize the subject').toMatch(/\b(mayActForOnProject|resolveSubjectUserId)\(/)
      if ('owner' in g) expect(f.evidence, 'must scope to the signed-in user').toMatch(/\buserId\b/)
    })
  }

  it('no server action compares profile names directly (overrides would be ignored); use allows()', () => {
    const offenders = found.filter((f) => /permissionProfile\s*[!=]==\s*'/.test(f.evidence)).map((f) => f.key)
    expect(offenders).toEqual([])
  })

  it('no server action checks a v1 capability any more (they check v2 permission keys)', () => {
    const offenders = found.filter((f) => ALL_CAPABILITIES.some((c) => f.evidence.includes(`'${c}'`))).map((f) => f.key)
    expect(offenders).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Who should be able to do what. Written in business terms, independently of the policy file:
// if either the policy or the built-in roles drift, this table catches it.
// ---------------------------------------------------------------------------

const P = (...ps: PermissionProfile[]) => ps
const ADMIN = P('administrator')
const MONEY = P('accounting', 'executive_manager', 'administrator')
const PROJECTS = P('project_manager', 'executive_manager', 'administrator')
const CLIENTS = P('project_manager', 'accounting', 'executive_manager', 'administrator')
const PEOPLE = P('people_admin', 'executive_manager', 'administrator')

/** First matching rule wins. */
const EXPECTED: [RegExp, PermissionProfile[], string][] = [
  [/^projects\/actions\.ts#(setProjectUserRate|setProjectTaskRate)Action$/, ADMIN, 'Rates are a money decision'],
  [/^(projects|tasks)\//, PROJECTS, 'Project setup'],
  [/^clients\//, CLIENTS, 'Clients'],
  [/^team\/actions\.ts#(addPersonRate|assignPeopleToManager|removeAssignedPerson)Action$/, ADMIN, 'Rates and manager assignments'],
  [/^team\//, PEOPLE, 'People'],
  [/^invoices\/configure\//, ADMIN, 'Invoice configuration is an account setting'],
  [/^(invoices|estimates|retainers|recurring)\//, MONEY, 'Billing'],
  [/^(settings|expenses)\//, ADMIN, 'Account settings'],
]

const permEntries = Object.entries(ACTION_POLICY).filter((e): e is [string, PermGuard] => isPerm(e[1]))
const actor = (permissionProfile: PermissionProfile, permissionOverrides?: PermissionOverrides): Actor => ({ permissionProfile, permissionOverrides })
const allowed = (g: PermGuard, a: Actor) => [g.perm, ...(g.also ?? [])].every((k) => allows(a, k, g.min ?? 'everyone'))

describe('role × function access matrix', () => {
  for (const [key, g] of permEntries) {
    const rule = EXPECTED.find(([re]) => re.test(key))
    it(`${g.feature} (${key})`, () => {
      expect(rule, `no expected-access rule matches ${key}`).toBeDefined()
      const got = ALL_PROFILES.filter((p) => allowed(g, actor(p)))
      expect(new Set(got)).toEqual(new Set(rule![1]))
    })
  }

  it('Project Managers edit only projects they manage; everyone else with the permission is account-wide', () => {
    expect(scopeOf(actor('project_manager'), 'projects.edit')).toBe('team')
    for (const p of ['executive_manager', 'administrator'] as PermissionProfile[]) expect(scopeOf(actor(p), 'projects.edit')).toBe('everyone')
  })

  it('every profile may track their own time and expenses (self actions)', () => {
    for (const p of ALL_PROFILES) expect(allows(actor(p), 'time.edit', 'own')).toBe(true)
  })
})

describe('overrides apply uniformly to every function', () => {
  for (const [key, g] of permEntries) {
    const needed = [g.perm, ...(g.also ?? [])]
    it(`${key}: a Member given ${needed.join(' + ')} gains it; an Administrator without ${g.perm} loses it`, () => {
      const grant = Object.fromEntries(needed.map((k) => [k, 'everyone' as Scope]))
      expect(allowed(g, actor('member'))).toBe(false)
      expect(allowed(g, actor('member', { v: 2, scopes: grant }))).toBe(true)
      expect(allowed(g, actor('administrator', { v: 2, scopes: { [g.perm]: 'none' } }))).toBe(false)
    })
  }
})

// ---------------------------------------------------------------------------
// Dead permissions: a setting that nothing enforces is a lie to the admin (specs/29 AC-PERM-005).
// ---------------------------------------------------------------------------

/**
 * Catalog permissions no code checks by key yet, with how they are enforced today. Remove an entry
 * when its key is checked directly (the test fails until you do, so the list can't go stale).
 */
const NOT_CHECKED_BY_KEY: Partial<Record<PermissionKey, string>> = {
  'time.approve': 'Timesheet approval module not built (P5)',
  'settings.roles': 'Custom roles arrive in P3',
  'projects.view_progress': 'Equals the time.view scope in readAccess (seesWholeProject) until P3 makes it separate',
  'people.view': 'Team overview hours follow the time.view scope until P3',
  'reports.export': 'Exports still check run_account_reports through the can() shim (maps 1:1)',
  'reports.profitability': 'Profitability still checks run_account_reports through the can() shim (maps 1:1)',
}

describe('every permission is enforced somewhere', () => {
  const sources = ['app', 'lib', 'modules', 'components']
    .flatMap((d) => walk(join(ROOT, d)))
    .filter((p) => /\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p) && !/[\\/]modules[\\/]shared[\\/](permissions|actionPolicy|access)\.ts$/.test(p))
    .map((p) => readFileSync(p, 'utf8'))
    .join('\n')

  it('lists exactly the permissions that no code checks by key', () => {
    const unchecked = ALL_PERMISSION_KEYS.filter((k) => !sources.includes(`'${k}'`))
    expect(new Set(unchecked)).toEqual(new Set(Object.keys(NOT_CHECKED_BY_KEY)))
  })
})
