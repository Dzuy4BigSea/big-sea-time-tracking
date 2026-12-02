/**
 * Permissions v2, phase P1 (specs/29): the scope engine must reproduce today's access exactly.
 *
 *  - AC-PERM-001: each system role equals what its v1 profile derives to, and can() through the shim
 *    equals the v1 answer for every profile × capability.
 *  - The same holds under per-person overrides (every single grant/revoke and every pair of them), so
 *    no stored override changes meaning in P1. One combination is documented as different (see below).
 *  - Read access (time scope, rates, invoice money) is unchanged.
 *  - AC-PERM-003/004: invalid scope assignments are rejected.
 */
import { describe, it, expect } from 'vitest'
import {
  ALL_PERMISSION_KEYS,
  PERMISSIONS,
  SYSTEM_ROLES,
  atLeast,
  scopesError,
  type PermissionDef,
  type Scopes,
} from './access'
import {
  ALL_CAPABILITIES,
  ALL_PROFILES,
  can,
  effectiveScopes,
  hasCapabilityV1,
  isCapabilityScoped,
  projectManagementScoped,
  scopeOf,
  toV2Overrides,
  allows,
  isV2Overrides,
  type Actor,
  type Capability,
  type PermissionOverridesV1,
  type PermissionProfile,
} from './permissions'
import { canSeeInvoiceMoney, canSeeRates, timeReadScope } from './readAccess'

const actor = (permissionProfile: PermissionProfile, permissionOverrides?: PermissionOverridesV1): Actor => ({ permissionProfile, permissionOverrides })

/** Every profile with no overrides, each single grant/revoke, and every pair of them. */
function allActors(): Actor[] {
  const singles: PermissionOverridesV1[] = ALL_CAPABILITIES.flatMap((c) => [{ grant: [c] }, { revoke: [c] }])
  const out: Actor[] = []
  for (const p of ALL_PROFILES) {
    out.push(actor(p))
    for (const a of singles) {
      out.push(actor(p, a))
      for (const b of singles) {
        if (a === b) continue
        out.push(actor(p, { grant: [...(a.grant ?? []), ...(b.grant ?? [])], revoke: [...(a.revoke ?? []), ...(b.revoke ?? [])] }))
      }
    }
  }
  return out
}
const ACTORS = allActors()

/**
 * The one v1 combination a linear scope can't express: editing others' time while *not* tracking your
 * own. v2 treats "team/everyone" as including yourself, so can('track_own_time') becomes true there
 * (widening only the person's own time, never anyone else's). Documented in specs/29 §8.
 */
const ownTimeException = (a: Actor, c: Capability) =>
  c === 'track_own_time' && hasCapabilityV1(a, 'view_edit_others_time') && !hasCapabilityV1(a, 'track_own_time')

describe('AC-PERM-001: system roles reproduce today’s profiles', () => {
  for (const p of ALL_PROFILES) {
    it(`${p}: SYSTEM_ROLES equals the scopes its v1 profile derives to`, () => {
      expect(effectiveScopes(actor(p))).toEqual(SYSTEM_ROLES[p])
    })
    it(`${p}: can() through the shim equals v1 for all 13 capabilities`, () => {
      for (const c of ALL_CAPABILITIES) expect(can(actor(p), c), c).toBe(hasCapabilityV1(actor(p), c))
    })
  }
})

describe('overrides keep their meaning', () => {
  it(`can() equals v1 for ${ACTORS.length} profile/override combinations × 13 capabilities`, () => {
    const mismatches: string[] = []
    for (const a of ACTORS) {
      for (const c of ALL_CAPABILITIES) {
        if (ownTimeException(a, c)) continue
        if (can(a, c) !== hasCapabilityV1(a, c)) mismatches.push(`${a.permissionProfile} ${JSON.stringify(a.permissionOverrides)} ${c}`)
      }
    }
    expect(mismatches.slice(0, 10)).toEqual([])
  })

  it('the documented exception: holding others’ time implies your own', () => {
    const a = actor('administrator', { revoke: ['track_own_time'] })
    expect(hasCapabilityV1(a, 'track_own_time')).toBe(false)
    expect(can(a, 'track_own_time')).toBe(true)
    expect(scopeOf(a, 'time.edit')).toBe('everyone')
    // Without others' time, revoking own tracking still removes it.
    expect(can(actor('member', { revoke: ['track_own_time'] }), 'track_own_time')).toBe(false)
  })

  it('read access is unchanged (time scope, billable rates, invoice money)', () => {
    const v1TimeScope = (a: Actor) =>
      hasCapabilityV1(a, 'view_edit_others_time')
        ? isCapabilityScoped(a, 'view_edit_others_time') ? 'managed' : 'all'
        : hasCapabilityV1(a, 'run_account_reports') ? 'all' : 'self'
    for (const a of ACTORS) {
      expect(timeReadScope(a)).toBe(v1TimeScope(a))
      expect(canSeeRates(a)).toBe(hasCapabilityV1(a, 'view_billable_rates'))
      expect(canSeeInvoiceMoney(a)).toBe(hasCapabilityV1(a, 'manage_invoices'))
    }
  })

  it('project editing scope matches the v1 Project Manager rule', () => {
    for (const a of ACTORS) {
      if (!hasCapabilityV1(a, 'manage_projects')) {
        expect(scopeOf(a, 'projects.edit')).toBe('none')
        continue
      }
      expect(scopeOf(a, 'projects.edit')).toBe(projectManagementScoped(a) ? 'team' : 'everyone')
    }
  })

  it('every derived assignment is valid for the catalog', () => {
    for (const a of ACTORS) expect(scopesError(effectiveScopes(a))).toBeNull()
  })
})

describe('catalog', () => {
  it('system roles only use scopes each permission allows', () => {
    for (const p of ALL_PROFILES) expect(scopesError(SYSTEM_ROLES[p]), p).toBeNull()
  })

  it('every role assigns every permission', () => {
    for (const p of ALL_PROFILES) expect(Object.keys(SYSTEM_ROLES[p]).sort()).toEqual([...ALL_PERMISSION_KEYS].sort())
  })

  it('module-only permissions are flagged', () => {
    const moduleKeys = ALL_PERMISSION_KEYS.filter((k) => (PERMISSIONS[k] as PermissionDef).module)
    expect(moduleKeys.sort()).toEqual(['estimates.manage', 'recurring.manage', 'retainers.manage', 'time.approve'])
  })

  it('scope order', () => {
    expect(atLeast('everyone', 'team')).toBe(true)
    expect(atLeast('team', 'own')).toBe(true)
    expect(atLeast('own', 'team')).toBe(false)
    expect(atLeast('none', 'own')).toBe(false)
  })
})

describe('AC-PERM-003/004: invalid assignments are rejected', () => {
  const with_ = (over: Partial<Scopes>): Scopes => ({ ...SYSTEM_ROLES.member, ...over })

  it('a scope the permission doesn’t allow', () => {
    expect(scopesError(with_({ 'invoices.send': 'team' }))).toMatch(/can’t be set to team/)
    expect(scopesError(with_({ 'time.view': 'none' }))).toMatch(/can’t be set to none/)
  })

  it('editing time further than seeing it', () => {
    expect(scopesError(with_({ 'time.view': 'team', 'time.edit': 'everyone' }))).toMatch(/further than seeing/)
  })

  it('setting cost rates without seeing them', () => {
    expect(scopesError(with_({ 'rates.cost.set': 'everyone', 'rates.cost.view': 'none' }))).toMatch(/needs seeing/)
  })

  it('an unknown key', () => {
    expect(scopesError({ 'invoices.burn': 'everyone' } as unknown as Partial<Scopes>)).toMatch(/Unknown permission/)
  })
})

describe('AC-PERM-002 (P2): v2 override storage keeps every person’s access', () => {
  it(`converting each of the ${ACTORS.length} v1 combinations to v2 changes no scope and no can() answer`, () => {
    const mismatches: string[] = []
    for (const a of ACTORS) {
      const b: Actor = { permissionProfile: a.permissionProfile, permissionOverrides: toV2Overrides(a) }
      const sa = effectiveScopes(a), sb = effectiveScopes(b)
      if (JSON.stringify(sa) !== JSON.stringify(sb)) mismatches.push(`scopes ${a.permissionProfile} ${JSON.stringify(a.permissionOverrides)}`)
      for (const c of ALL_CAPABILITIES) {
        if (can(a, c) !== can(b, c)) mismatches.push(`can ${c} ${a.permissionProfile} ${JSON.stringify(a.permissionOverrides)}`)
        if (can(a, c) && isCapabilityScoped(a, c) !== isCapabilityScoped(b, c)) mismatches.push(`scoped ${c} ${a.permissionProfile}`)
      }
    }
    expect(mismatches.slice(0, 10)).toEqual([])
  })

  it('no overrides convert to null, and a built-in role with no changes stores nothing', () => {
    for (const p of ALL_PROFILES) expect(toV2Overrides(actor(p))).toBeNull()
  })

  it('v2 overrides store only the cells that differ from the built-in role', () => {
    expect(toV2Overrides(actor('member', { grant: ['manage_clients'] }))).toEqual({ v: 2, scopes: { 'clients.manage': 'everyone' } })
  })

  it('a v2 override can split what v1 couldn’t: invoices.delete off, the rest of billing on', () => {
    const a: Actor = { permissionProfile: 'accounting', permissionOverrides: { v: 2, scopes: { 'invoices.delete': 'none' } } }
    expect(allows(a, 'invoices.delete')).toBe(false)
    expect(allows(a, 'invoices.send')).toBe(true)
    expect(can(a, 'manage_invoices')).toBe(true) // the shim reads invoices.edit
    expect(isV2Overrides(a.permissionOverrides)).toBe(true)
    expect(hasCapabilityV1(a, 'manage_invoices')).toBe(true) // v2 rows are ignored by the v1 rule (profile default)
  })

  it('isCapabilityScoped follows the v2 scope once the capability is held', () => {
    const pmEverywhere: Actor = { permissionProfile: 'project_manager', permissionOverrides: { v: 2, scopes: { 'time.view': 'everyone', 'time.edit': 'everyone' } } }
    expect(isCapabilityScoped(pmEverywhere, 'view_edit_others_time')).toBe(false)
    expect(isCapabilityScoped(actor('project_manager'), 'view_edit_others_time')).toBe(true)
  })
})
