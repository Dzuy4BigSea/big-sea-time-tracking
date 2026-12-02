/**
 * Permissions v2 engine (specs/29-permissions-v2.md): permissions are `area.action` keys, each with a
 * scope `none < own < team < everyone`.
 *
 * Phase P1: the stored profile + v1 overrides are still the source of truth. `scopesFromCapabilities`
 * derives every v2 scope from a person's effective v1 capabilities, and `capabilityFromScopes` answers
 * the old 13 capabilities from those scopes, so `can()` (permissions.ts) runs through this engine with
 * no change in behavior (proved in access.test.ts). Later phases store roles and overrides in v2 form.
 *
 * Pure: no DB, no React. Type-only imports from permissions.ts keep the module graph acyclic at runtime.
 */
import type { Capability, PermissionProfile } from './permissions'

export type Scope = 'none' | 'own' | 'team' | 'everyone'

const RANK: Record<Scope, number> = { none: 0, own: 1, team: 2, everyone: 3 }

/** Does `have` reach at least `need`? */
export const atLeast = (have: Scope, need: Scope) => RANK[have] >= RANK[need]

export type PermissionArea = 'time' | 'projects' | 'rates' | 'billing' | 'reports' | 'people' | 'settings'

export interface PermissionDef {
  area: PermissionArea
  label: string
  /** Scopes this permission may take; boolean permissions are none / everyone. */
  scopes: readonly Scope[]
  /** Only meaningful when this account module is on. */
  module?: 'approvals' | 'estimates' | 'retainers' | 'recurring'
}

const BOOL = ['none', 'everyone'] as const
const TEAM = ['none', 'team', 'everyone'] as const

/** The catalog (specs/29 §4). Order is display order. */
export const PERMISSIONS = {
  'time.view': { area: 'time', label: 'See time and expenses', scopes: ['own', 'team', 'everyone'] },
  'time.edit': { area: 'time', label: 'Track and edit time and expenses', scopes: ['none', 'own', 'team', 'everyone'] },
  'time.approve': { area: 'time', label: 'Approve timesheets', scopes: TEAM, module: 'approvals' },

  'projects.view_progress': { area: 'projects', label: 'See whole-project hours and budgets', scopes: TEAM },
  'projects.create': { area: 'projects', label: 'Create projects', scopes: BOOL },
  'projects.edit': { area: 'projects', label: 'Edit projects, their teams and tasks', scopes: TEAM },
  'tasks.manage': { area: 'projects', label: 'Manage the task list', scopes: BOOL },
  'clients.manage': { area: 'projects', label: 'Manage clients and contacts', scopes: BOOL },

  'rates.billable.view': { area: 'rates', label: 'See billable rates and amounts', scopes: TEAM },
  'rates.billable.set': { area: 'rates', label: 'Set billable rates', scopes: TEAM },
  'rates.cost.view': { area: 'rates', label: 'See cost rates and margins', scopes: BOOL },
  'rates.cost.set': { area: 'rates', label: 'Set cost rates', scopes: BOOL },

  'invoices.view': { area: 'billing', label: 'See invoices, payments and A/R', scopes: BOOL },
  'invoices.edit': { area: 'billing', label: 'Create and edit invoices', scopes: BOOL },
  'invoices.send': { area: 'billing', label: 'Send invoices and reminders', scopes: BOOL },
  'invoices.payments': { area: 'billing', label: 'Record payments and write-offs', scopes: BOOL },
  'invoices.delete': { area: 'billing', label: 'Delete invoices', scopes: BOOL },
  'estimates.manage': { area: 'billing', label: 'Manage estimates', scopes: BOOL, module: 'estimates' },
  'retainers.manage': { area: 'billing', label: 'Manage retainers', scopes: BOOL, module: 'retainers' },
  'recurring.manage': { area: 'billing', label: 'Manage recurring invoices', scopes: BOOL, module: 'recurring' },

  'reports.export': { area: 'reports', label: 'Export reports', scopes: BOOL },
  'reports.profitability': { area: 'reports', label: 'Run the profitability report', scopes: BOOL },

  'people.view': { area: 'people', label: 'See the team overview', scopes: ['none', 'own', 'team', 'everyone'] },
  'people.edit_basic': { area: 'people', label: 'Edit people’s basic info', scopes: TEAM },
  'people.manage': { area: 'people', label: 'Add, archive and assign people', scopes: BOOL },
  'people.permissions': { area: 'people', label: 'Change people’s permissions', scopes: BOOL },
  'people.security': { area: 'people', label: 'Change people’s sign-in details', scopes: BOOL },
  'people.assign_managers': { area: 'people', label: 'Assign people to managers', scopes: BOOL },

  'settings.account': { area: 'settings', label: 'Account preferences, modules and appearance', scopes: BOOL },
  'settings.invoice_config': { area: 'settings', label: 'Invoice configuration', scopes: BOOL },
  'settings.companies': { area: 'settings', label: 'Companies', scopes: BOOL },
  'settings.integrations': { area: 'settings', label: 'Integrations', scopes: BOOL },
  'settings.data': { area: 'settings', label: 'Data export and migration', scopes: BOOL },
  'settings.activity_log': { area: 'settings', label: 'Activity log', scopes: BOOL },
  'settings.roles': { area: 'settings', label: 'Manage roles', scopes: BOOL },
} as const satisfies Record<string, PermissionDef>

export type PermissionKey = keyof typeof PERMISSIONS
export const ALL_PERMISSION_KEYS = Object.keys(PERMISSIONS) as PermissionKey[]

/** A full assignment of scopes: a role, or a person's effective access. */
export type Scopes = Record<PermissionKey, Scope>

const E: Scope = 'everyone'
const T: Scope = 'team'
const O: Scope = 'own'
const N: Scope = 'none'

const BILLING: PermissionKey[] = [
  'invoices.view', 'invoices.edit', 'invoices.send', 'invoices.payments', 'invoices.delete',
  'estimates.manage', 'retainers.manage', 'recurring.manage',
]
const SETTINGS: PermissionKey[] = [
  'settings.account', 'settings.invoice_config', 'settings.companies', 'settings.integrations', 'settings.data', 'settings.roles',
]
const PEOPLE_ADMIN: PermissionKey[] = ['people.edit_basic', 'people.manage', 'people.permissions', 'people.security']

function role(spec: Partial<Scopes>, groups: [PermissionKey[], Scope][] = []): Scopes {
  const out = Object.fromEntries(ALL_PERMISSION_KEYS.map((k) => [k, N])) as Scopes
  for (const [keys, s] of groups) for (const k of keys) out[k] = s
  return { ...out, ...spec }
}

/**
 * The six system roles (specs/29 §5), written out by hand so the table in the spec and the code can be
 * compared line by line. access.test.ts proves each equals what today's profile derives to.
 */
export const SYSTEM_ROLES: Record<PermissionProfile, Scopes> = {
  member: role({ 'time.view': O, 'time.edit': O, 'people.view': O }),
  project_manager: role({
    'time.view': T, 'time.edit': T, 'time.approve': T,
    'projects.view_progress': T, 'projects.create': E, 'projects.edit': T, 'tasks.manage': E, 'clients.manage': E,
    'people.view': T,
  }),
  people_admin: role(
    { 'time.view': E, 'time.edit': E, 'time.approve': E, 'projects.view_progress': E, 'people.view': E },
    [[PEOPLE_ADMIN, E]],
  ),
  accounting: role(
    {
      'time.view': E, 'time.edit': O, 'projects.view_progress': E, 'clients.manage': E,
      'rates.billable.view': E, 'reports.export': E, 'reports.profitability': E,
      'people.view': E, 'settings.activity_log': E,
    },
    [[BILLING, E]],
  ),
  executive_manager: role(
    {
      'time.view': E, 'time.edit': E, 'time.approve': E,
      'projects.view_progress': E, 'projects.create': E, 'projects.edit': E, 'tasks.manage': E, 'clients.manage': E,
      'rates.billable.view': E, 'reports.export': E, 'reports.profitability': E,
      'people.view': E, 'settings.activity_log': E,
    },
    [[BILLING, E], [PEOPLE_ADMIN, E]],
  ),
  administrator: role({}, [[ALL_PERMISSION_KEYS, E]]),
}

/**
 * Every v2 scope from a person's effective v1 capabilities (specs/29 §8 mapping table).
 * `has` answers the v1 question (profile + grant/revoke overrides); `profile` decides the Project
 * Manager "team" scopes, exactly as SCOPED_FOR and projectManagementScoped do in permissions.ts.
 */
export function scopesFromCapabilities(has: (c: Capability) => boolean, profile: PermissionProfile): Scopes {
  const pm = profile === 'project_manager'
  const b = (c: Capability): Scope => (has(c) ? E : N)
  const settings = has('edit_account_settings')
  // Others' time: Project Managers reach their managed projects, everyone else the whole account.
  const others: Scope | null = has('view_edit_others_time') ? (pm ? T : E) : null
  const timeView: Scope = others ?? (has('run_account_reports') ? E : O)
  const billing = b('manage_invoices')

  return {
    'time.view': timeView,
    // A linear scope can't say "others but not myself": holding others' time implies your own (§8 note).
    'time.edit': others ?? (has('track_own_time') ? O : N),
    'time.approve': has('approve_timesheets') ? (pm ? T : E) : N,

    'projects.view_progress': timeView === O ? N : timeView,
    'projects.create': b('manage_projects'),
    'projects.edit': has('manage_projects') ? (pm && !settings ? T : E) : N,
    'tasks.manage': b('manage_tasks'),
    'clients.manage': b('manage_clients'),

    'rates.billable.view': b('view_billable_rates'),
    'rates.billable.set': b('set_rates'),
    'rates.cost.view': b('view_cost_rates'),
    'rates.cost.set': has('set_rates') && has('view_cost_rates') ? E : N,

    'invoices.view': billing,
    'invoices.edit': billing,
    'invoices.send': billing,
    'invoices.payments': billing,
    'invoices.delete': billing,
    'estimates.manage': billing,
    'retainers.manage': billing,
    'recurring.manage': billing,

    'reports.export': b('run_account_reports'),
    'reports.profitability': b('run_account_reports'),

    'people.view': timeView,
    'people.edit_basic': b('manage_people'),
    'people.manage': b('manage_people'),
    'people.permissions': b('manage_people'),
    'people.security': b('manage_people'),
    'people.assign_managers': b('edit_account_settings'),

    'settings.account': b('edit_account_settings'),
    'settings.invoice_config': b('edit_account_settings'),
    'settings.companies': b('edit_account_settings'),
    'settings.integrations': b('edit_account_settings'),
    'settings.data': b('edit_account_settings'),
    'settings.activity_log': settings || has('manage_invoices') ? E : N,
    'settings.roles': b('edit_account_settings'),
  }
}

/** The old capability answered from v2 scopes — the compatibility shim behind `can()`. */
export function capabilityFromScopes(s: Scopes, capability: Capability): boolean {
  switch (capability) {
    case 'edit_account_settings': return atLeast(s['settings.account'], E)
    case 'manage_people': return atLeast(s['people.manage'], E)
    case 'view_billable_rates': return atLeast(s['rates.billable.view'], E)
    case 'view_cost_rates': return atLeast(s['rates.cost.view'], E)
    case 'set_rates': return atLeast(s['rates.billable.set'], E)
    case 'manage_clients': return atLeast(s['clients.manage'], E)
    case 'manage_projects': return atLeast(s['projects.create'], E)
    case 'manage_tasks': return atLeast(s['tasks.manage'], E)
    case 'track_own_time': return atLeast(s['time.edit'], O)
    case 'view_edit_others_time': return atLeast(s['time.edit'], T)
    case 'approve_timesheets': return atLeast(s['time.approve'], T)
    case 'manage_invoices': return atLeast(s['invoices.edit'], E)
    case 'run_account_reports': return atLeast(s['reports.export'], E)
  }
}

/** Why a stored scope assignment is invalid (specs/29 AC-PERM-003/004), or null. For roles/overrides in P2+. */
export function scopesError(s: Partial<Scopes>): string | null {
  for (const [k, v] of Object.entries(s) as [PermissionKey, Scope][]) {
    const def = PERMISSIONS[k] as PermissionDef | undefined
    if (!def) return `Unknown permission “${k}”.`
    if (!def.scopes.includes(v)) return `“${def.label}” can’t be set to ${v}.`
  }
  const view = s['time.view'], edit = s['time.edit']
  if (view && edit && RANK[edit] > RANK[view]) return 'Editing time can’t reach further than seeing it.'
  if (s['rates.cost.set'] === E && s['rates.cost.view'] !== undefined && s['rates.cost.view'] !== E) {
    return 'Setting cost rates needs seeing them.'
  }
  return null
}
