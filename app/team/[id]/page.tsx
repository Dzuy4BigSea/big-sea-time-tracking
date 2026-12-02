import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { prisma } from '@/lib/prisma'
import { requireUser } from '@/lib/session'
import { getAccountClock } from '@/lib/accountClock'
import { todayYmdIn } from '@/lib/tz'
import { requireModule } from '@/lib/modules'
import { allows, can, baseHas, baseScoped, ALL_PROFILES, ALL_CAPABILITIES, CAPABILITY_GROUPS, CAPABILITY_LABELS, PROFILE_LABELS, PROFILE_DESCRIPTIONS, type PermissionProfile, type PermissionOverrides, type Capability } from '@/modules/shared/permissions'
import { listEntities } from '@/lib/entities'
import { formatCents, formatDate } from '@/lib/format'
import { PersonBasicForm } from '@/components/PersonBasicForm'
import { PermissionsForm } from '@/components/PermissionsForm'
import { PersonSecurityForm } from '@/components/PersonSecurityForm'
import { AddRateForm } from '@/components/AddRateForm'
import {
  setAssignedToAllAction,
  assignProjectToPersonAction,
  unassignProjectFromPersonAction,
  toggleManagesProjectAction,
  assignPeopleToManagerAction,
  removeAssignedPersonAction,
} from '@/app/team/actions'
import { MultiCombobox } from '@/components/MultiCombobox'
import { assignableToManager, canHoldAssignedPeople } from '@/modules/team/teamOverview'
import { timezoneOptions } from '@/modules/team/personBasic'

export const dynamic = 'force-dynamic'

const TABS = [
  { key: 'basic', label: 'Basic info' },
  { key: 'rates', label: 'Rates' },
  { key: 'projects', label: 'Assigned projects' },
  { key: 'people', label: 'Assigned people' },
  { key: 'permissions', label: 'Permissions' },
  { key: 'security', label: 'Security' },
] as const

type StatusFilter = 'active' | 'archived' | 'all'
const STATUS_OPTIONS: { key: StatusFilter; label: string }[] = [
  { key: 'active', label: 'Active' },
  { key: 'archived', label: 'Archived' },
  { key: 'all', label: 'All' },
]

/** Active / Archived / All pills, driven by `?status=` (default active), like the Projects list filter. */
function StatusPills({ base, status, counts }: { base: string; status: StatusFilter; counts: Record<StatusFilter, number> }) {
  return (
    <div className="inline-flex overflow-hidden rounded-md border border-gray-300 text-xs">
      {STATUS_OPTIONS.map((o) => (
        <Link
          key={o.key}
          href={o.key === 'active' ? base : `${base}&status=${o.key}`}
          className={`border-l border-gray-300 px-3 py-1.5 first:border-l-0 ${status === o.key ? 'bg-brand-teal-50 font-medium text-brand-teal' : 'bg-white text-gray-600 hover:bg-gray-50'}`}
        >
          {o.label} <span className="text-gray-400">({counts[o.key]})</span>
        </Link>
      ))}
    </div>
  )
}

export default async function TeamMemberPage({
  params,
  searchParams,
}: {
  params: { id: string }
  searchParams: { tab?: string; status?: string }
}) {
  const { accountId, userId, permissionProfile, permissionOverrides } = await requireUser()
  await requireModule(accountId, 'team')
  if (!allows({ permissionProfile: permissionProfile as PermissionProfile, permissionOverrides }, 'people.edit_basic')) redirect('/team')

  const [person, entities, clock] = await Promise.all([
    prisma.user.findFirst({
      where: { id: params.id, accountId },
      select: {
        id: true, firstName: true, lastName: true, email: true, type: true,
        capacityHoursPerWeek: true, homeEntityId: true, isActive: true, assignedToAllProjects: true,
        employeeId: true, roleTags: true, timezone: true,
        permissionProfile: true, permissionOverrides: true,
        homeEntity: { select: { code: true, name: true } },
      },
    }),
    listEntities(accountId),
    getAccountClock(accountId),
  ])
  if (!person) notFound()
  const todayYmd = todayYmdIn(clock.timezone) // rate start date default: the account's today

  const tab = TABS.some((t) => t.key === searchParams.tab) ? searchParams.tab! : 'basic'
  const status: StatusFilter = searchParams.status === 'archived' || searchParams.status === 'all' ? searchParams.status : 'active'
  const matchesStatus = (active: boolean) => status === 'all' || (status === 'active' ? active : !active)
  const fullName = `${person.firstName} ${person.lastName}`.trim()
  const initials = `${person.firstName[0] ?? ''}${person.lastName[0] ?? ''}`.toUpperCase()
  const entityOpts = entities.map((e) => ({ id: e.id, name: e.name, code: e.code }))
  const actor = { permissionProfile: permissionProfile as PermissionProfile, permissionOverrides }
  const canSetRates = allows(actor, 'rates.billable.set')
  const canViewCost = allows(actor, 'rates.cost.view')

  // Per-tab data (fetched only for the active tab).
  const projectsData =
    tab === 'projects'
      ? await Promise.all([
          prisma.projectUserAssignment.findMany({
            where: { userId: person.id, isActive: true },
            include: { project: { select: { id: true, name: true, isActive: true, client: { select: { name: true } } } } },
            orderBy: [{ project: { client: { name: 'asc' } } }, { project: { name: 'asc' } }],
          }),
          // Only active projects can be newly assigned.
          prisma.project.findMany({
            where: { accountId, isActive: true, userAssignments: { none: { userId: person.id, isActive: true } } },
            select: { id: true, name: true, client: { select: { name: true } } },
            orderBy: [{ client: { name: 'asc' } }, { name: 'asc' }],
            take: 500,
          }),
        ]).then(([all, addable]) => {
          const activeN = all.filter((a) => a.project.isActive).length
          return {
            assignments: all.filter((a) => matchesStatus(a.project.isActive)),
            addable,
            counts: { active: activeN, archived: all.length - activeN, all: all.length } as Record<StatusFilter, number>,
          }
        })
      : null

  const ratesData =
    tab === 'rates'
      ? await Promise.all([
          prisma.personBillableRate.findMany({ where: { userId: person.id }, orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }] }),
          canViewCost
            ? prisma.personCostRate.findMany({ where: { userId: person.id }, orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }] })
            : Promise.resolve([]),
        ]).then(([billable, cost]) => ({ billable, cost }))
      : null

  const peopleData =
    tab === 'people'
      ? await (async () => {
          const mine = await prisma.projectUserAssignment.findMany({ where: { userId: person.id, isActive: true }, select: { projectId: true } })
          const ids = mine.map((m) => m.projectId)
          type P = { id: string; name: string; active: boolean }
          if (ids.length === 0) return { people: [] as P[], counts: { active: 0, archived: 0, all: 0 } as Record<StatusFilter, number> }
          const others = await prisma.projectUserAssignment.findMany({
            where: { projectId: { in: ids }, userId: { not: person.id }, isActive: true, user: { accountId } },
            select: { user: { select: { id: true, firstName: true, lastName: true, isActive: true, archivedAt: true } } },
          })
          const seen = new Map<string, P>()
          for (const o of others) {
            seen.set(o.user.id, { id: o.user.id, name: `${o.user.firstName} ${o.user.lastName}`.trim(), active: o.user.isActive && !o.user.archivedAt })
          }
          const all = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name))
          const activeN = all.filter((p) => p.active).length
          return {
            people: all.filter((p) => matchesStatus(p.active)),
            counts: { active: activeN, archived: all.length - activeN, all: all.length } as Record<StatusFilter, number>,
          }
        })()
      : null

  // Harvest "Assigned people": who this manager oversees, and which managers oversee this person.
  const canAssignPeople = allows(actor, 'people.assign_managers')
  const holdsAssigned = canHoldAssignedPeople(person.permissionProfile)
  const assignedData =
    tab === 'people'
      ? await Promise.all([
          prisma.managerAssignment.findMany({
            where: { accountId, managerId: person.id },
            select: { user: { select: { id: true, firstName: true, lastName: true, isActive: true, type: true } } },
          }),
          prisma.managerAssignment.findMany({
            where: { accountId, userId: person.id },
            select: { manager: { select: { id: true, firstName: true, lastName: true } } },
          }),
          canAssignPeople && holdsAssigned
            ? prisma.user.findMany({
                where: { accountId, isActive: true, archivedAt: null },
                select: { id: true, firstName: true, lastName: true, isActive: true, type: true },
                orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
              })
            : Promise.resolve([]),
        ]).then(([mine, managers, everyone]) => {
          const toLite = (u: { id: string; firstName: string; lastName: string; isActive: boolean; type: 'employee' | 'contractor' }) => ({
            id: u.id, name: `${u.firstName} ${u.lastName}`.trim(), isActive: u.isActive, type: u.type,
          })
          const assigned = mine.map((m) => toLite(m.user)).sort((a, b) => a.name.localeCompare(b.name))
          const assignedSet = new Set(assigned.map((a) => a.id))
          return {
            assigned,
            managers: managers.map((m) => ({ id: m.manager.id, name: `${m.manager.firstName} ${m.manager.lastName}`.trim() })),
            options: assignableToManager(everyone.map(toLite), person.id, assignedSet).map((p) => ({
              value: p.id, label: p.name, group: p.type === 'contractor' ? 'Contractors' : 'Employees',
            })),
          }
        })
      : null

  return (
    <div>
      <Link href="/team" className="text-sm text-gray-500 hover:text-brand-teal">← Back to Team</Link>

      <div className="mb-6 mt-2 flex items-center gap-3">
        <span className="flex h-11 w-11 flex-none items-center justify-center rounded-full bg-brand-teal-50 text-sm font-bold text-brand-teal">{initials}</span>
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold">
            {fullName}
            {!person.isActive && <span className="text-sm font-normal text-gray-400">(inactive)</span>}
          </h1>
          <div className="text-sm text-gray-500">
            {person.email} · {PROFILE_LABELS[person.permissionProfile as PermissionProfile]}
            {person.homeEntity ? ` · ${person.homeEntity.name}` : ''}
          </div>
        </div>
      </div>

      <div className="flex gap-8">
        {/* Sub-nav */}
        <nav className="w-48 flex-none">
          <ul className="space-y-0.5 text-sm">
            {TABS.map((t) => (
              <li key={t.key}>
                <Link
                  href={`/team/${person.id}?tab=${t.key}`}
                  className={`block rounded-md px-3 py-2 ${tab === t.key ? 'bg-brand-teal-50 font-medium text-brand-teal' : 'text-gray-600 hover:bg-gray-50'}`}
                >
                  {t.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        {/* Tab content */}
        <div className="min-w-0 flex-1">
          {tab === 'basic' && (
            <PersonBasicForm
              person={{
                id: person.id, firstName: person.firstName, lastName: person.lastName, email: person.email,
                type: person.type, capacityHoursPerWeek: person.capacityHoursPerWeek ? Number(person.capacityHoursPerWeek) : null,
                homeEntityId: person.homeEntityId,
                employeeId: person.employeeId, roleTags: person.roleTags, timezone: person.timezone,
              }}
              entities={entityOpts}
              timezones={timezoneOptions()}
              accountTimezone={clock.timezone}
            />
          )}

          {tab === 'permissions' && (
            <PermissionsForm
              personId={person.id}
              initialProfile={person.permissionProfile}
              initialChecked={ALL_CAPABILITIES.filter((c) =>
                can({ permissionProfile: person.permissionProfile as PermissionProfile, permissionOverrides: person.permissionOverrides as PermissionOverrides | null }, c),
              )}
              profiles={ALL_PROFILES.map((p) => ({ value: p, label: PROFILE_LABELS[p], description: PROFILE_DESCRIPTIONS[p] }))}
              profileBase={Object.fromEntries(ALL_PROFILES.map((p) => [p, ALL_CAPABILITIES.filter((c) => baseHas(p, c))])) as Record<string, string[]>}
              scoped={Object.fromEntries(ALL_PROFILES.map((p) => [p, ALL_CAPABILITIES.filter((c) => baseScoped(p, c))])) as Record<string, string[]>}
              groups={CAPABILITY_GROUPS.map((g) => ({ heading: g.heading, capabilities: g.capabilities.map((c: Capability) => ({ key: c, label: CAPABILITY_LABELS[c] })) }))}
              selfEditingLocked={person.id === userId}
            />
          )}

          {tab === 'security' && (
            <PersonSecurityForm person={{ id: person.id, email: person.email, isActive: person.isActive }} />
          )}

          {tab === 'rates' && ratesData && (
            <div className="space-y-6">
              <div className="rounded-lg border border-gray-200 bg-white p-5">
                <h2 className="mb-1 text-sm font-semibold text-gray-800">Billable rate</h2>
                <p className="mb-3 text-xs text-gray-500">The hourly rate used when this person’s time is billed at the person level.</p>
                <RateHistory rows={ratesData.billable} />
                {canSetRates && <div className="mt-3 border-t border-gray-100 pt-3"><AddRateForm personId={person.id} kind="billable" todayYmd={todayYmd} /></div>}
              </div>
              {canViewCost ? (
                <div className="rounded-lg border border-gray-200 bg-white p-5">
                  <h2 className="mb-1 text-sm font-semibold text-gray-800">Internal cost rate</h2>
                  <p className="mb-3 text-xs text-gray-500">What this person costs the business per hour (used for profitability). Admin-only.</p>
                  <RateHistory rows={ratesData.cost} />
                  {canSetRates && <div className="mt-3 border-t border-gray-100 pt-3"><AddRateForm personId={person.id} kind="cost" todayYmd={todayYmd} /></div>}
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-gray-300 bg-gray-50 p-4 text-sm text-gray-500">Internal cost rates are visible to administrators only.</div>
              )}
            </div>
          )}

          {tab === 'projects' && projectsData && (
            <div className="space-y-4">
              {person.assignedToAllProjects ? (
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-brand-teal-50 bg-brand-teal-50 p-4 text-sm text-brand-teal">
                  <span><strong>{person.firstName}</strong> is assigned to all projects — and all future ones.</span>
                  <form action={setAssignedToAllAction}>
                    <input type="hidden" name="id" value={person.id} />
                    <input type="hidden" name="value" value="off" />
                    <button className="rounded border border-brand-teal px-3 py-1 text-xs font-medium text-brand-teal hover:bg-white">Disable</button>
                  </form>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm text-gray-500">Assign this person to the projects they can track time to.</p>
                  <form action={setAssignedToAllAction}>
                    <input type="hidden" name="id" value={person.id} />
                    <input type="hidden" name="value" value="on" />
                    <button className="rounded border border-brand-green px-3 py-1.5 text-sm font-medium text-brand-green hover:bg-green-50">Assign to all projects</button>
                  </form>
                </div>
              )}

              {/* Assigned list */}
              <StatusPills base={`/team/${person.id}?tab=projects`} status={status} counts={projectsData.counts} />
              <div className="overflow-hidden rounded-lg border border-gray-200 bg-white">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-200 text-left text-xs uppercase tracking-wide text-gray-400">
                      <th className="px-4 py-2 font-medium">Project</th>
                      <th className="px-4 py-2 text-center font-medium">Manages</th>
                      <th className="px-4 py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {projectsData.assignments.map((a) => (
                      <tr key={a.id} className="border-b border-gray-100 last:border-0">
                        <td className="px-4 py-2">
                          <span className="text-gray-400">{a.project.client.name} · </span>
                          <Link href={`/projects/${a.project.id}`} className="text-gray-800 hover:text-brand-teal">{a.project.name}</Link>
                          {!a.project.isActive && <span className="ml-2 text-xs text-gray-400">(archived)</span>}
                        </td>
                        <td className="px-4 py-2 text-center">
                          <form action={toggleManagesProjectAction}>
                            <input type="hidden" name="id" value={person.id} />
                            <input type="hidden" name="projectId" value={a.project.id} />
                            <button className={`rounded px-2 py-0.5 text-xs font-medium ${a.isProjectManager ? 'bg-brand-teal-50 text-brand-teal' : 'border border-gray-300 text-gray-500 hover:bg-gray-50'}`}>
                              {a.isProjectManager ? 'Manager ✓' : 'Make manager'}
                            </button>
                          </form>
                        </td>
                        <td className="px-4 py-2 text-right">
                          <form action={unassignProjectFromPersonAction}>
                            <input type="hidden" name="id" value={person.id} />
                            <input type="hidden" name="projectId" value={a.project.id} />
                            <button className="rounded border border-gray-300 px-2 py-1 text-xs text-gray-500 hover:bg-red-50 hover:text-red-600">Remove</button>
                          </form>
                        </td>
                      </tr>
                    ))}
                    {projectsData.assignments.length === 0 && (
                      <tr><td colSpan={3} className="px-4 py-4 text-center text-gray-400">{projectsData.counts.all === 0 ? 'Not assigned to any projects yet.' : `No ${status === 'archived' ? 'archived' : 'active'} projects.`}</td></tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* Add a project */}
              {!person.assignedToAllProjects && projectsData.addable.length > 0 && (
                <form action={assignProjectToPersonAction} className="flex flex-wrap items-start gap-2">
                  <input type="hidden" name="id" value={person.id} />
                  {/* Harvest: "Find and select projects to assign" type-ahead, grouped by client, then "Assign projects". */}
                  <div className="min-w-72 flex-1">
                    <MultiCombobox
                      key={projectsData.addable.length}
                      name="projectIds"
                      options={projectsData.addable.map((p) => ({ value: p.id, label: p.name, group: p.client.name }))}
                      placeholder="Find and select projects to assign…"
                      emptyText="No matching active projects"
                      aria-label="Projects to assign"
                    />
                  </div>
                  <button className="rounded bg-brand-green px-4 py-1.5 text-sm font-medium text-white hover:opacity-90">Assign projects</button>
                </form>
              )}
            </div>
          )}

          {tab === 'people' && assignedData && (
            <div className="mb-6 rounded-lg border border-gray-200 bg-white p-5">
              <h2 className="mb-1 text-sm font-semibold text-gray-800">Assigned people</h2>
              {holdsAssigned ? (
                <p className="mb-3 text-xs text-gray-500">
                  People {person.firstName} manages. In Harvest a manager approves, reports on and sees their assigned people on the Team overview.
                  In Track2 the Team overview already defaults to them; approvals, reports and time editing follow in phase 2 (specs/28).
                </p>
              ) : (
                <p className="mb-3 text-xs text-gray-500">
                  Only people with Manager access (Project Manager) can have assigned people. Administrators, Executive Managers and People Admins already see everyone.
                </p>
              )}

              {canAssignPeople && holdsAssigned && (
                <form action={assignPeopleToManagerAction} className="mb-4 flex flex-wrap items-start gap-2">
                  <input type="hidden" name="id" value={person.id} />
                  <div className="min-w-72 flex-1">
                    <MultiCombobox
                      key={assignedData.assigned.map((a) => a.id).join(',')}
                      name="userIds"
                      options={assignedData.options}
                      placeholder="Find and select people to assign…"
                      emptyText="No one left to assign"
                      aria-label="People to assign"
                    />
                  </div>
                  <button className="rounded bg-brand-green px-4 py-1.5 text-sm font-medium text-white hover:opacity-90">Assign people</button>
                </form>
              )}

              {assignedData.assigned.length === 0 ? (
                holdsAssigned && <p className="text-sm text-gray-400">No assigned people yet.</p>
              ) : (
                <ul className="divide-y divide-gray-100 rounded border border-gray-100">
                  {assignedData.assigned.map((p) => (
                    <li key={p.id} className="flex items-center justify-between px-3 py-2 text-sm">
                      <span>
                        <Link href={`/team/${p.id}`} className="text-gray-800 hover:text-brand-teal">{p.name}</Link>
                        {p.type === 'contractor' && <span className="ml-2 text-xs text-gray-400">Contractor</span>}
                        {!p.isActive && <span className="ml-2 text-xs text-gray-400">(archived)</span>}
                      </span>
                      {canAssignPeople && (
                        <form action={removeAssignedPersonAction}>
                          <input type="hidden" name="id" value={person.id} />
                          <input type="hidden" name="userId" value={p.id} />
                          <button aria-label={`Remove ${p.name}`} title="Remove" className="rounded px-2 py-0.5 text-gray-400 hover:bg-red-50 hover:text-red-600">✕</button>
                        </form>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {!canAssignPeople && holdsAssigned && <p className="mt-3 text-xs text-gray-400">Only administrators can change assigned people.</p>}

              {assignedData.managers.length > 0 && (
                <p className="mt-4 border-t border-gray-100 pt-3 text-xs text-gray-500">
                  Assigned to {assignedData.managers.map((m, i) => (
                    <span key={m.id}>{i > 0 && ', '}<Link href={`/team/${m.id}?tab=people`} className="text-gray-700 hover:text-brand-teal">{m.name}</Link></span>
                  ))}
                </p>
              )}
            </div>
          )}

          {tab === 'people' && peopleData && (
            <div className="rounded-lg border border-gray-200 bg-white p-5">
              <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="mb-1 text-sm font-semibold text-gray-800">People they work with</h2>
                  <p className="text-xs text-gray-500">Teammates assigned to the same projects.</p>
                </div>
                <StatusPills base={`/team/${person.id}?tab=people`} status={status} counts={peopleData.counts} />
              </div>
              {peopleData.people.length === 0 ? (
                <p className="text-sm text-gray-400">{peopleData.counts.all === 0 ? 'No shared projects yet.' : `No ${status === 'archived' ? 'archived' : 'active'} teammates.`}</p>
              ) : (
                <ul className="flex flex-wrap gap-2">
                  {peopleData.people.map((p) => (
                    <li key={p.id}>
                      <Link href={`/team/${p.id}`} className="rounded-full bg-gray-100 px-3 py-1 text-sm text-gray-700 hover:bg-brand-teal-50 hover:text-brand-teal">
                        {p.name}
                        {!p.active && <span className="ml-1 text-xs text-gray-400">(inactive)</span>}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function RateHistory({ rows }: { rows: { id: string; hourlyRateCents: number; startDate: Date | null }[] }) {
  if (rows.length === 0) return <p className="text-sm text-gray-400">No rate set yet.</p>
  return (
    <ul className="divide-y divide-gray-100 text-sm">
      {rows.map((r, i) => (
        <li key={r.id} className="flex items-center justify-between py-1.5">
          <span className={i === 0 ? 'font-medium text-gray-800' : 'text-gray-500'}>
            {formatCents(r.hourlyRateCents)}/h
            {i === 0 && <span className="ml-2 text-[11px] uppercase tracking-wide text-brand-teal">current</span>}
          </span>
          <span className="text-xs text-gray-400">{r.startDate ? `from ${formatDate(r.startDate)}` : 'all time'}</span>
        </li>
      ))}
    </ul>
  )
}
