# 29 — Permissions v2: roles, areas and scopes

Status: **P1 and P2 built** (2026-12-01 / 2026-12-02, `modules/shared/access.ts`); P3–P5 not started. Replaces the capability model in
[02 §Permission model](02-auth-accounts.md) once phase P1 lands; until then 02 stays authoritative.
Builds on the permissions audit of 2026-11-05 / 2026-12-01 (PROGRESS.md), which added
[`actionPolicy.ts`](../modules/shared/actionPolicy.ts) (who may *do* what) and
[`readAccess.ts`](../modules/shared/readAccess.ts) (who may *see* what). It folds in the "assigned people"
manager scope from [28 §3.3](28-team-parity.md) and the custom profiles Harvest offers (28 §2, PERM).

**Decided 2026-12-01 (Q1, Q5): custom roles work exactly as Harvest's do**, per Harvest's
[Permissions article](https://support.getharvest.com/hc/en-us/articles/44171549176077-Permissions) (§"Creating a custom role", updated 2026-10-20). Built-in roles are
fixed; custom roles are templates saved from a person's permissions; Administrators only; no limit.

## 1. Why

Today a person has one of 6 base profiles plus grant/revoke overrides over **13 on/off capabilities**.
That can't express what admins ask for:

- **Too coarse.** `manage_invoices` covers invoices, sending, payments, write-offs, deletes, estimates,
  retainers and recurring invoices. You can't let someone draft invoices without letting them delete them.
- **No reading rules of their own.** What a person can *see* is inferred from write capabilities (the
  read leaks fixed on 2026-12-01 came from this). "See others' hours" and "edit others' hours" are the
  same switch.
- **Scope is fixed by profile.** Only the Project Manager profile is limited to "their" projects, and that
  limit can't be applied to anyone else or to any other area.
- **No custom roles.** Every special case becomes a per-person override that nobody can see at a glance.
- **One placeholder toggle.** `approve_timesheets` has no feature behind it.

## 2. Goals and non-goals

Goals
1. Every permission is an **area + action** with a **scope**, so viewing and editing are separate.
2. The 6 **built-in roles** are fixed starting points. **Custom roles** are named, account-level
   **templates** saved from a person's permissions, exactly as in Harvest (§6.1).
3. A person has a built-in role plus per-permission changes. When a custom role was applied, the
   differences from it show as a badge ("+2 permissions").
4. One engine answers every check: server actions, pages, exports, nav and the MCP API. The tests prove
   that each permission is enforced and each role gets exactly the expected access.
5. **Phase P1 changes nothing for users.** The new engine reproduces today's 6 profiles exactly before
   any new granularity is switched on.

Non-goals (this spec)
- "View as" impersonation (signing in as someone else). The Effective access panel (§6.3) covers the need
  without the security cost.
- Per-record permissions (this one client, that one invoice). Scope stops at own / team / everyone.
- Account billing / ownership transfer. The Account Owner stays an Administrator and can't be lowered.

## 3. Concepts

| Term | Meaning |
|---|---|
| **Permission** | A key `area.action`, e.g. `invoices.send`. The catalog is fixed in code (§4). |
| **Scope** | How far a permission reaches: `none` < `own` < `team` < `everyone`. Boolean permissions use only `none` / `everyone`. |
| `own` | Rows the person created or that belong to them (their time, their expenses, their saved reports). |
| `team` | Their **managed projects** (active PM assignment) **plus their assigned people** (`ManagerAssignment`, spec 28 §3). One definition everywhere. |
| **Built-in role** | One of the 6 system roles (§5). Never edited or deleted. Every person and every custom role starts from one. |
| **Custom role** | A named template: a built-in base plus a full set of scopes. Applying it **copies** its permissions onto the person; it is not a live link, so deleting it changes nobody's access. |
| **Override** | A per-person `permission → scope` that differs from their built-in role. |
| **Effective scope** | Override if present, else the built-in role. Computed by `scopeOf(actor, key)`. |

Not to be confused with Harvest's descriptive **Roles** (labels like "Designer", `User.roleTags`,
[Assigning, editing, and deleting roles](https://support.getharvest.com/hc/en-us/articles/360048687411-Assigning-editing-and-deleting-roles)),
which grant nothing.

Scope is a strict order, so "at least team" is a comparison and escalation checks (§7) are simple.

## 4. Permission catalog

Each row lists the allowed scopes and what it unlocks. "Feature" names match the `feature` labels in
`actionPolicy.ts`, so the Effective access panel and the tests use the same words.

### 4.1 Time and expenses
| Key | Scopes | Unlocks |
|---|---|---|
| `time.view` | own · team · everyone | Timesheets, expenses, hours on the dashboard, reports, project and team pages, exports, MCP reads (`readAccess.ts` time scope). |
| `time.edit` | none · own · team · everyone | Log / edit / delete time and expenses, timers, for whoever is in scope. `own` replaces `track_own_time`. Can't exceed `time.view`. |
| `time.approve` | none · team · everyone | Approve / reopen timesheets. Only with the Timesheet approval module on (off at Big Sea). Replaces `approve_timesheets`. |

### 4.2 Projects, tasks, clients
| Key | Scopes | Unlocks |
|---|---|---|
| `projects.view_progress` | none · team · everyone | Whole-project hours, budget burn and team breakdowns (`seesWholeProject`). Without it a person sees only their own hours on a project. |
| `projects.create` | none · everyone | Create a project (the creator becomes its PM). |
| `projects.edit` | none · team · everyone | Edit setup, team, tasks, archive. `team` = projects they manage (today's PM rule). |
| `tasks.manage` | none · everyone | The global task list. |
| `clients.manage` | none · everyone | Create / edit / archive clients and contacts. |

### 4.3 Rates
| Key | Scopes | Unlocks |
|---|---|---|
| `rates.billable.view` | none · team · everyone | Billable rates and every amount derived from them (billable $, uninvoiced, fees, revenue). `team` = Harvest's "special permission" for managers on their projects and people. |
| `rates.billable.set` | none · team · everyone | Person and project billable rates. |
| `rates.cost.view` | none · everyone | Cost rates, internal costs, margins. |
| `rates.cost.set` | none · everyone | Person cost rates. Requires `rates.cost.view`. |

### 4.4 Billing (today all `manage_invoices`)
| Key | Scopes | Unlocks |
|---|---|---|
| `invoices.view` | none · everyone | Invoices list and detail, A/R, receivables report, client balances, dashboard invoice widgets. |
| `invoices.edit` | none · everyone | Create blank, generate from time, edit drafts, duplicate. |
| `invoices.send` | none · everyone | Send, resend, reminders, mark draft, copy to Xero. |
| `invoices.payments` | none · everyone | Record / delete payments, write off, reopen. |
| `invoices.delete` | none · everyone | Delete invoices. |
| `estimates.manage` | none · everyone | Estimates (create, send, status, convert, delete). |
| `retainers.manage` | none · everyone | Retainers, deposits, drawdowns. |
| `recurring.manage` | none · everyone | Recurring invoice profiles and "generate due". |

### 4.5 Reports
| Key | Scopes | Unlocks |
|---|---|---|
| `reports.export` | none · everyone | CSV and Google Drive exports (rows still follow `time.view`, money still follows rates). |
| `reports.profitability` | none · everyone | Profitability report and export. Also needs `rates.billable.view = everyone`. |

The time, detailed and expense reports have no key of their own: their rows follow `time.view`.

### 4.6 People
| Key | Scopes | Unlocks |
|---|---|---|
| `people.view` | none · own · team · everyone | Team overview with others' hours and utilization (AC-TEAM-011). |
| `people.edit_basic` | none · team · everyone | Name, timezone, employee ID, roles tags, capacity. `team` = assigned people (28 §3.3 #10). |
| `people.manage` | none · everyone | Add, archive / restore, assign projects, "manages this project". |
| `people.permissions` | none · everyone | Change someone's role and overrides (§7 escalation rules apply). |
| `people.security` | none · everyone | Reset sign-in details, resend invitations. |
| `people.assign_managers` | none · everyone | Assigned people for managers (Harvest: Administrators only). |

### 4.7 Account
| Key | Scopes | Unlocks |
|---|---|---|
| `settings.account` | none · everyone | Preferences, modules, appearance, expense categories. |
| `settings.invoice_config` | none · everyone | Invoice labels, messages, item types, senders. |
| `settings.companies` | none · everyone | Business entities. |
| `settings.integrations` | none · everyone | Integrations, Asana import, Google Drive, health checks. |
| `settings.data` | none · everyone | Data export, Harvest migration, backups. |
| `settings.activity_log` | none · everyone | Activity log and its export. |
| `settings.roles` | none · everyone | Save, apply and delete custom roles (§6.1). Administrator role only. |

Self-service actions (own API tokens, OAuth grants, pins, own saved reports) need no permission.

## 5. System roles

Today's behavior, re-expressed. P1 must reproduce this table exactly (AC-PERM-001).
`E` = everyone, `T` = team, `O` = own, `–` = none.

| Key | Member | Project Mgr | People Admin | Accounting | Exec Mgr | Admin |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| time.view | O | T | E | E | E | E |
| time.edit | O | T | E | O | E | E |
| time.approve | – | T | E | – | E | E |
| projects.view_progress | – | T | E | E | E | E |
| projects.create | – | E | – | – | E | E |
| projects.edit | – | T | – | – | E | E |
| tasks.manage | – | E | – | – | E | E |
| clients.manage | – | E | – | E | E | E |
| rates.billable.view | – | – | – | E | E | E |
| rates.billable.set | – | – | – | – | – | E |
| rates.cost.view | – | – | – | – | – | E |
| rates.cost.set | – | – | – | – | – | E |
| invoices.* (5 keys), estimates, retainers, recurring | – | – | – | E | E | E |
| reports.export | – | – | – | E | E | E |
| reports.profitability | – | – | – | E | E | E |
| people.view | O¹ | T | E | E | E | E |
| people.edit_basic | – | – | E | – | E | E |
| people.manage / permissions / security | – | – | E | – | E | E |
| people.assign_managers | – | – | – | – | – | E |
| settings.* (except activity log) | – | – | – | – | – | E |
| settings.activity_log | – | – | – | E | E | E |
| settings.roles | – | – | – | – | – | E |

¹ `O` for `people.view` means the roster with only their own hours (today's behavior after 2026-12-01).
Changing it to `–` (Harvest: Team overview hidden from Members) is open question Q2.

Differences from today that P1 introduces: **one edge case**. A linear scope can't say "edit others'
time but not my own", so a person who holds `view_edit_others_time` with `track_own_time` revoked
can track their own time again. That only widens their own time, never anyone else's
(`access.test.ts` pins it). Every other profile/override combination answers exactly as before.
`team` for a Project Manager means managed projects only until P4 adds assigned people.

## 6. Screens

### 6.1 Custom roles (exactly as Harvest)
Source: Harvest [Permissions](https://support.getharvest.com/hc/en-us/articles/44171549176077-Permissions), §"Creating a custom role" (2026-10-20). There is no separate
roles page: everything happens on a person's Permissions tab.
- **Who:** only Administrators create, apply and delete custom roles.
- **Create:** pick a built-in role as the starting point, adjust permissions. Whenever the set differs from
  the built-in role's defaults, a **Save as custom role** button appears. Give it a descriptive name
  ("Marketing Lead", "Finance Reviewer") and click **Save custom role**.
- **Apply:** saved custom roles appear in a **Custom Roles** section below the built-in roles on every
  person's Permissions tab. Selecting one loads its permissions into the panel; they can be adjusted before
  **Update permissions** (or **Save permissions and continue** for a new person).
- **After applying:** permissions can still be changed for that person. A badge shows the difference from
  the custom role ("+2 permissions"), and the adjusted set can be saved as a new custom role or applied to
  that person only.
- **Delete:** the trash icon next to the role in the Custom Roles section. Deleting doesn't change any
  person's current permissions; it only removes the template so it can't be applied again.
- **Edit:** Harvest documents no way to change a saved custom role. To change one, adjust a person, save as
  a new custom role, and delete the old one. Track2 does the same. UNVERIFIED in the live account:
  whether a custom role can be renamed.
- **Limits:** none on the number of custom roles. Harvest's "up to 45 different permissions" is the size
  of its permission catalog, not a cap ([Creating & Assigning Permissions Profiles](https://support.getharvest.com/hc/en-us/articles/45402906166413-Creating-Assigning-Permissions-Profiles));
  Track2's catalog has 35 (§4). Names are unique within the account.
- UNVERIFIED: that older article also describes a Team → **Roles & Profiles** page (New profile, and an
  Assign Users tab for bulk assignment). Not built until we confirm it still exists in the live account.

### 6.2 Team → person → Permissions (replaces today's profile radios + 13 checkboxes)
- **Built-in roles** (the 6, each with its one-line description), then the **Custom Roles** section
  (§6.1; apply and delete for Administrators only).
- **Grid**: one row per permission, grouped by §4 area, each with a scope dropdown limited to the
  allowed scopes. Rows that only make sense with a module (time.approve, estimates, retainers,
  recurring) are hidden when the module is off.
- A cell that differs from the built-in role shows a marker. When a custom role was applied, the panel
  shows the difference from it as a badge ("+2 permissions"). Selecting a role again reloads its defaults.
- Prerequisites follow Harvest: adding a permission turns on what it depends on, and removing one turns
  off what depends on it (`time.edit` ≤ `time.view`, `rates.cost.set` needs `rates.cost.view`,
  `reports.profitability` needs billable rates for everyone). The server still rejects an invalid set
  (`scopesError`).
- Cells above the editor's own access are read-only with the reason ("You can't grant this because you
  don't have it") (§7).
- Saving shows a diff summary ("Invoices: send → none; Time: view team → everyone") before it applies.

### 6.3 Effective access panel
On the person's Permissions tab: a plain-language list of what they can do, generated from
`ACTION_POLICY` feature labels plus the read surfaces in `readAccess.test.ts`, grouped by area, e.g.
"Send an invoice", "See hours for: projects they manage". It is computed by the same engine as the
checks, so it can't drift from enforcement (AC-PERM-020).

## 7. Rules

- **Escalation.** An editor without `people.permissions = everyone` can't change access. An editor who
  isn't an Administrator can only set cells at or below their own effective scope, can't assign a role
  that exceeds them anywhere, and can't edit someone who exceeds them anywhere (today's `outranks`,
  generalised to scopes).
- **Custom roles** are created, applied and deleted by Administrators only (`settings.roles`, which only
  the Administrator built-in role holds). The Administrator built-in role is assignable by Administrators only.
- **Account Owner** always holds the Administrator role with no overrides. Changing it is refused.
- **Last administrator.** The account can never have zero active Administrators.
- **Freshness.** Access is re-read from the DB on every request (as today), so a change applies on the
  next click, never at JWT expiry.
- **Audit.** Saving or deleting a custom role, applying one, and every permission change write an
  activity-log entry with the before/after diff, the actor and the subject.
- **Tenancy.** Custom roles are per account. A custom role id from another account is not found (INV-5).

## 8. Engine and data

**Built in P1** (no schema change):
- `modules/shared/access.ts`: `PERMISSIONS` catalog (§4, allowed scopes, module flags), `SYSTEM_ROLES`
  (§5, written out by hand), `scopesFromCapabilities` (the table below), `capabilityFromScopes` (the
  reverse, for the shim), `atLeast`, `scopesError` (AC-PERM-003/004). Pure and unit-tested.
- `modules/shared/permissions.ts`: `effectiveScopes(actor)` and `scopeOf(actor, key)`. `can(actor, capability)`
  is now answered through the scopes (the compatibility shim); the v1 rule is kept as `hasCapabilityV1`,
  which is what the scopes are derived from while profile + v1 overrides remain the stored truth.
- `readAccess.ts` reads `time.view`, `rates.billable.view` and `invoices.view` directly.
- `access.test.ts`: each system role equals what its profile derives to, and `can()`, read access and
  project-editing scope equal v1 for every profile with every single and paired grant/revoke (4,062
  combinations), apart from the edge case in §5.

**Built in P2** (2026-12-02, no schema change):
- `User.permissionOverrides` holds either shape. v2 is `{ v: 2, scopes: { "invoices.send": "none", ... } }`
  (only the cells that differ from the built-in role); `effectiveScopes` layers it on `SYSTEM_ROLES`. A v1
  `{ grant, revoke }` row is still read through the table below. Every save from today's Permissions tab
  writes v2 (`computeOverrides`); `toV2Overrides` converts any row with identical access (AC-PERM-002,
  proved for all 4,062 combinations in `access.test.ts`). `scripts/convert-permission-overrides.ts`
  converts the remaining v1 rows (dry run by default) so P3 can drop the v1 reader.
- `allows(actor, key, min)` (permissions.ts), `userAllows` / `requirePermission` (lib/session.ts) and
  `hasPermission` / `requirePermission` (lib/mcp/context.ts) check keys directly.
- Every server action checks its own key: billing split into `invoices.view/edit/send/payments/delete`,
  `estimates.manage`, `retainers.manage`, `recurring.manage`; people into `people.manage/edit_basic/
  permissions/security/assign_managers`; settings into `settings.account/invoice_config/companies/
  integrations/data`; rates into billable/cost set. `projects.edit` is `team` for Project Managers.
  `actionPolicy.ts` declares `perm` + `min` (+ `also`); `actionPolicy.test.ts` checks each action's source
  and that no action checks a v1 capability any more.
- Pages, routes, nav and MCP tools for billing, people and settings check their key; no code outside the
  engine checks `manage_invoices`, `manage_people` or `edit_account_settings` any more. The 1:1
  capabilities (clients, tasks, projects, rates, reports) still pass through the `can()` shim on pages.
- Not checked by key yet (listed in `actionPolicy.test.ts`, which fails if the list goes stale):
  `time.approve` (P5), `settings.roles` (P3), `projects.view_progress` and `people.view` (equal the
  `time.view` scope until P3), `reports.export` / `reports.profitability` (via `run_account_reports`).
- Known limit until P3: today's Permissions tab only shows the 13 coarse capabilities and rewrites the whole
  set on save, so a finer v2 override (none can be made in the UI yet) would be flattened by a re-save.

**P3** (custom roles are templates, so access never reads this table):
```
CustomRole(id, accountId, name, baseProfile PermissionProfile, scopes Json, createdById, createdAt)
  unique (accountId, name)                  -- built-in roles are not rows; they are SYSTEM_ROLES
User.appliedCustomRoleId → CustomRole?      -- onDelete SetNull; only drives the "+N permissions" badge
```
Applying custom role R to a person writes `permissionProfile = R.baseProfile`, overrides = R's
differences from that base, and `appliedCustomRoleId = R.id`. Access is always built-in role + overrides,
so deleting R changes nobody's permissions (AC-PERM-022).

| Old capability | New keys (scope) |
|---|---|
| `edit_account_settings` | all `settings.*`, `people.assign_managers` (E) |
| `manage_people` | `people.edit_basic`, `people.manage`, `people.permissions`, `people.security` (E) |
| `view_billable_rates` | `rates.billable.view` (E) |
| `view_cost_rates` | `rates.cost.view` (E) |
| `set_rates` | `rates.billable.set`, `rates.cost.set` (E) |
| `manage_clients` | `clients.manage` (E) |
| `manage_projects` | `projects.create` (E), `projects.edit` (T for Project Manager, else E) |
| `manage_tasks` | `tasks.manage` (E) |
| `track_own_time` | `time.edit` ≥ O |
| `view_edit_others_time` | `time.view` and `time.edit` (T for Project Manager, else E) |
| `approve_timesheets` | `time.approve` (T for Project Manager, else E) |
| `manage_invoices` | `invoices.*`, `estimates.manage`, `retainers.manage`, `recurring.manage` (E) |
| `run_account_reports` | `time.view` (E), `reports.export`, `reports.profitability` (E) |

## 9. Phases

| Phase | Scope | User-visible change |
|---|---|---|
| **P1 Engine** ✅ | Catalog, system roles, `scopeOf`, `can()` shim, `readAccess` on new keys. | None except the §5 edge case (AC-PERM-001 proves it). |
| **P2 Split** ✅ | v2 override storage + migration; action policy on new keys; billing, people and settings split per §4. | None (overrides keep their meaning, AC-PERM-002). |
| **P3 Permissions tab + custom roles** | New Permissions tab (§6.2), custom roles as in Harvest (§6.1, `CustomRole`), Effective access panel (§6.3), audit entries. | Per-person scopes; Administrators save and apply custom roles. |
| **P4 Team scope** | `team` includes assigned people (28 §3.3 items 1–8, 10–11); `rates.billable.view = team`. | Managers see / edit / report on their assigned people. |
| **P5 Approvals** | Timesheet approval module using `time.approve` (28 §3.3 #9). | Pending approval screen. |

Each phase ships behind passing tests and is deployable on its own.

## 10. Acceptance criteria

Engine
- **AC-PERM-001** Given each of the 6 system roles with no overrides, when every old capability is checked through the P1 shim, then the answers equal today's `PROFILE_CAPABILITIES` exactly (6 × 13 table test), and `timeReadScope` / `canSeeRates` / `canSeeInvoiceMoney` are unchanged.
- **AC-PERM-002** (P2) Given a v1 override `{ grant: [manage_invoices] }` on a Member, when migrated, then the person's effective scopes equal the mapping table's, and `can()` returns the same answer for all 13 capabilities before and after.
- **AC-PERM-003** Given a permission whose allowed scopes exclude `team`, when a role or override stores `team`, then it is rejected at write time (never silently widened or narrowed).
- **AC-PERM-004** Given `time.edit = everyone` and `time.view = team` on a custom role, when saved, then it is rejected: an edit scope can't exceed its view scope.
- **AC-PERM-005** Given any permission in the catalog, then at least one server action or read surface checks it, or it is listed as module-gated and not yet built (the `NOT_YET_ENFORCED` test, extended to keys).
- **AC-PERM-006** Given any exported server action, then `actionPolicy.ts` declares a permission and minimum scope for it, and the action's source checks that permission (today's static test, on keys).

Scopes
- **AC-PERM-010** Given a Project Manager of project P (no assigned people), then `time.view = team` covers their own rows plus all rows on P, and no rows of other projects by other people.
- **AC-PERM-011** (P4) Given a manager with assigned person A, then `team` also covers A's rows on any project, and the Team overview, timesheet switcher, reports and exports all show A.
- **AC-PERM-012** Given `rates.billable.view = team`, when the person opens a project they don't manage, then no amounts appear on the page, its exports or the MCP API.

Roles and editing
- **AC-PERM-020** Given a person's Permissions tab, then the Effective access panel lists exactly the features `actionPolicy.ts` and the read rules allow for them (a test renders it for each system role and compares to the policy).
- **AC-PERM-021** Given an Administrator on a person's Permissions tab whose permissions differ from the built-in role's defaults, then **Save as custom role** appears; saving it with a name adds it to the Custom Roles section on every person's Permissions tab.
- **AC-PERM-022** Given a custom role applied to 3 people, when an Administrator deletes it, then all 3 keep exactly their current permissions, and the role can no longer be applied.
- **AC-PERM-023** Given a built-in role, then it can't be edited or deleted. Given a saved custom role, then its permissions can't be edited in place (save a new one instead).
- **AC-PERM-024** Given a person with custom role R applied plus 2 extra permissions, then the panel shows "+2 permissions", and saving offers **Save as custom role** or applying to that person only.
- **AC-PERM-025** Given any number of existing custom roles, when an Administrator saves another with a new name, then it succeeds (no cap); a name already used in the account is refused.
- **AC-PERM-026** Given a non-Administrator (even with `people.permissions`), then Save as custom role, applying a custom role and deleting one aren't offered, and crafted requests are refused.
- **AC-PERM-027** Given custom role R applied to a person and then deleted, then their permissions are unchanged and the badge compares against their built-in role.

Escalation and safety
- **AC-PERM-030** Given a People Admin (no `invoices.send`), when they try to give someone `invoices.send`, then the server refuses with "You can't grant this because you don't have it", even if the request is crafted by hand.
- **AC-PERM-031** Given a non-Administrator with `people.permissions`, when they open someone who exceeds them in any permission, then the grid is read-only and a crafted save is refused.
- **AC-PERM-032** Given the Account Owner, when anyone changes their role or adds an override, then it is refused.
- **AC-PERM-033** Given the only active Administrator, when they change their own role or are archived, then it is refused.
- **AC-PERM-034** Given any role edit, assignment or override change, then the activity log records actor, subject, and a before/after diff.
- **AC-PERM-035** Given a role id from another account in a request, then it is not found (INV-5).

## 11. Open questions (Dzuy / Chasity)

- ~~**Q1**~~ Answered 2026-12-01: exactly as Harvest. Built-in roles are fixed; custom roles are templates saved from a person's permissions (§6.1).
- **Q2** Should Members see the Team overview at all (Harvest: no, AC-TEAM-011), or keep today's roster with only their own hours? And should Accounting keep seeing everyone's weekly hours there (today: yes, via account-wide reports)?
- **Q3** Does Accounting need to edit others' expenses (Harvest's Accounting "manages expenses")? Today they can't; §5 keeps that.
- **Q4** Should managers get billable rates for their team by default (`rates.billable.view = team` on Project Manager), or only by override (Harvest's "special permission")? §5 keeps today's `none`.
- ~~**Q5**~~ Answered 2026-12-01: exactly as Harvest. No limit on custom roles; names unique per account (§6.1).
- **Q6** When should the Timesheet approval module (P5) be built, given it's off at Big Sea?
