/**
 * Convert stored per-person permission overrides from v1 ({ grant, revoke } capabilities) to v2
 * ({ v: 2, scopes }) — specs/29 P2, AC-PERM-002.
 *
 * Optional: the app reads both shapes and every save from the Permissions tab already writes v2. This
 * just converts the rows nobody has re-saved, so P3 can drop the v1 reader. Each row is converted with
 * toV2Overrides, which access.test.ts proves gives identical access, and is re-checked here before
 * writing: a row whose access would change is reported and skipped.
 *
 * Usage:
 *   npx tsx --tsconfig scripts/tsconfig.scripts.json scripts/convert-permission-overrides.ts [--apply]
 *   (default is a DRY RUN that prints what would change; pass --apply to write.)
 */
import '../test/load-env'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import {
  ALL_CAPABILITIES,
  can,
  effectiveScopes,
  isV2Overrides,
  toV2Overrides,
  type Actor,
  type PermissionOverrides,
  type PermissionProfile,
} from '@/modules/shared/permissions'

async function main() {
  const apply = process.argv.includes('--apply')
  const rows = await prisma.user.findMany({
    where: { NOT: { permissionOverrides: { equals: Prisma.DbNull } } },
    select: { id: true, accountId: true, firstName: true, lastName: true, permissionProfile: true, permissionOverrides: true },
  })
  let converted = 0
  let alreadyV2 = 0
  let skipped = 0
  for (const r of rows) {
    const ov = r.permissionOverrides as PermissionOverrides | null
    if (!ov || isV2Overrides(ov)) {
      alreadyV2++
      continue
    }
    const before: Actor = { permissionProfile: r.permissionProfile as PermissionProfile, permissionOverrides: ov }
    const v2 = toV2Overrides(before)
    const after: Actor = { permissionProfile: before.permissionProfile, permissionOverrides: v2 }
    const same =
      JSON.stringify(effectiveScopes(before)) === JSON.stringify(effectiveScopes(after)) &&
      ALL_CAPABILITIES.every((c) => can(before, c) === can(after, c))
    const who = `${r.firstName} ${r.lastName} (${r.id}, ${r.permissionProfile})`
    if (!same) {
      skipped++
      console.log(`SKIP  ${who}: access would change — leave as v1 and review by hand`)
      continue
    }
    console.log(`${apply ? 'WRITE' : 'would'} ${who}: ${JSON.stringify(ov)} → ${JSON.stringify(v2)}`)
    if (apply) {
      await prisma.user.updateMany({
        where: { id: r.id, accountId: r.accountId },
        data: { permissionOverrides: v2 ? (v2 as unknown as Prisma.InputJsonValue) : Prisma.JsonNull },
      })
    }
    converted++
  }
  console.log(
    `\n${rows.length} rows with overrides: ${converted} ${apply ? 'converted' : 'to convert'}, ${alreadyV2} already v2, ${skipped} skipped.` +
      (apply ? '' : '\nDry run only. Re-run with --apply to write.'),
  )
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
