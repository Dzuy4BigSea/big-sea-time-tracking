# 29 — Permissions v2: roles, areas and scopes

Status: **P1 built** (2026-12-01, `modules/shared/access.ts`); P2–P5 not started. Replaces the capability model in
[02 §Permission model](02-auth-accounts.md) once phase P1 lands; until then 02 stays authoritative.
Builds on the permissions audit of 2026-11-05 / 2026-12-01 (PROGRESS.md), which added
[`actionPolicy.ts`](../modules/shared/actionPolicy.ts) (who may *do* what) and
[`readAccess.ts`](../modules/shared/readAccess.ts) (who may *see* what). It folds in the "assigned people"
manager scope from [28 §3.3](28-team-parity.md) and the custom profiles Harvest offers (28 §2, PERM).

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
2. **Roles** are named, account-level templates: the 6 system roles plus custom roles built from them.
3. A person has one role plus **per-cell overrides**, shown as differences from the role.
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
| **Role** | A named map `permission → scope`. Six system roles (read-only) plus custom roles. |
| **Override** | A per-person `permission → scope` that differs from their role. |
| **Effective scope** | Override if present, else role. Computed by `scopeOf(actor, key)`. |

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
| `settings.roles` | none · everyone | Create / edit / delete custom roles (§6.1). |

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

### 6.1 Settings → Roles (new)
- Lists the 6 system roles and any custom roles, with a member count each.
- System roles open read-only with **Duplicate**. A custom role is created by duplicating any role, then
  editing its grid (§6.2 layout, without per-person markers).
- Deleting a custom role is refused while anyone holds it; the dialog lists them with a link to reassign.
- Editing a custom role shows "This changes access for N people" before saving.

### 6.2 Team → person → Permissions (replaces today's profile radios + 13 checkboxes)
- **Role** dropdown (system + custom roles), with the role's one-line description under it.
- **Grid**: one row per permission, grouped by §4 area, each with a scope dropdown limited to the
  allowed scopes. Rows that only make sense with a module (time.approve, estimates, retainers,
  recurring) are hidden when the module is off.
- A cell that differs from the role shows a marker and a "Reset to role" link; the header shows
  "N overrides" and **Reset all to role**.
- Dependent cells are constrained in the dropdown, not rejected on save: `time.edit` ≤ `time.view`,
  `rates.cost.set` needs `rates.cost.view`, `reports.profitability` needs billable rates for everyone.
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
- **Administrator role** and `settings.roles` are assignable by Administrators only.
- **Account Owner** always holds the Administrator role with no overrides. Changing it is refused.
- **Last administrator.** The account can never have zero active Administrators.
- **Freshness.** Access is re-read from the DB on every request (as today), so a change applies on the
  next click, never at JWT expiry.
- **Audit.** Every role edit, role assignment and override change writes an activity-log entry with the
  before/after diff, the actor and the subject.
- **Tenancy.** Roles are per account. A role id from another account is not found (INV-5).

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

**Moved to P2** (where custom roles first use it), so no table holds unused data in the meantime:
```
Role(id, accountId, name, description, systemKey PermissionProfile?, grants Json?, createdAt, updatedAt)
  unique (accountId, name); system roles have systemKey set, grants null (they come from SYSTEM_ROLES)
User.roleId → Role            (User.permissionProfile kept until every reader uses roleId)
```
**Moved to P3** (when the Permissions tab writes v2): `User.permissionOverrides` in v2 shape
`{ "invoices.send": "none", ... }`, translated from v1 grant/revoke with the table below. Until then the
v1 shape is stored and the table below is applied on read.
- `actionPolicy.ts` moves from `cap` to `permission + minimum scope` in P2, with the split keys.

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
| **P2 Split + Roles** | `Role` table + seed; action policy on new keys; billing, people and settings split per §4; Settings → Roles; custom roles. | Admins can build custom roles. |
| **P3 Person grid** | v2 overrides storage + migration; new Permissions tab (§6.2), Effective access panel (§6.3), audit entries. | Per-person scope dropdowns. |
| **P4 Team scope** | `team` includes assigned people (28 §3.3 items 1–8, 10–11); `rates.billable.view = team`. | Managers see / edit / report on their assigned people. |
| **P5 Approvals** | Timesheet approval module using `time.approve` (28 §3.3 #9). | Pending approval screen. |

Each phase ships behind passing tests and is deployable on its own.

## 10. Acceptance criteria

Engine
- **AC-PERM-001** Given each of the 6 system roles with no overrides, when every old capability is checked through the P1 shim, then the answers equal today's `PROFILE_CAPABILITIES` exactly (6 × 13 table test), and `timeReadScope` / `canSeeRates` / `canSeeInvoiceMoney` are unchanged.
- **AC-PERM-002** (P3) Given a v1 override `{ grant: [manage_invoices] }` on a Member, when migrated, then the person's effective scopes equal the mapping table's, and `can()` returns the same answer for all 13 capabilities before and after.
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
- **AC-PERM-021** Given a custom role held by 3 people, when an Administrator edits it, then the save dialog says it affects 3 people, and after saving all 3 have the new access on their next request.
- **AC-PERM-022** Given a custom role held by anyone, when someone tries to delete it, then it is refused and the dialog lists the holders.
- **AC-PERM-023** Given a system role, then it can't be edited or deleted, only duplicated.
- **AC-PERM-024** Given a person with 2 overrides, then the grid marks those 2 cells, the header says "2 overrides", and "Reset all to role" removes both.

Escalation and safety
- **AC-PERM-030** Given a People Admin (no `invoices.send`), when they try to give someone `invoices.send`, then the server refuses with "You can't grant this because you don't have it", even if the request is crafted by hand.
- **AC-PERM-031** Given a non-Administrator with `people.permissions`, when they open someone who exceeds them in any permission, then the grid is read-only and a crafted save is refused.
- **AC-PERM-032** Given the Account Owner, when anyone changes their role or adds an override, then it is refused.
- **AC-PERM-033** Given the only active Administrator, when they change their own role or are archived, then it is refused.
- **AC-PERM-034** Given any role edit, assignment or override change, then the activity log records actor, subject, and a before/after diff.
- **AC-PERM-035** Given a role id from another account in a request, then it is not found (INV-5).

## 11. Open questions (Dzuy / Chasity)

- **Q1** Should system roles be editable for the account (Harvest: base profiles are fixed; custom ones are built from them)? This spec says read-only plus Duplicate.
- **Q2** Should Members see the Team overview at all (Harvest: no, AC-TEAM-011), or keep today's roster with only their own hours? And should Accounting keep seeing everyone's weekly hours there (today: yes, via account-wide reports)?
- **Q3** Does Accounting need to edit others' expenses (Harvest's Accounting "manages expenses")? Today they can't; §5 keeps that.
- **Q4** Should managers get billable rates for their team by default (`rates.billable.view = team` on Project Manager), or only by override (Harvest's "special permission")? §5 keeps today's `none`.
- **Q5** Is there a cap on custom roles (Harvest documents up to 45 permissions per profile, no role count)?
- **Q6** When should the Timesheet approval module (P5) be built, given it's off at Big Sea?
