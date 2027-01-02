import { randomUUID } from "crypto"
import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm"
import { getDb, schema } from "./index"
import { serializeRow, serializeRows } from "./serialize"
import type { TableName } from "./schema"
import type { CompendiumTable, ResolvableTable } from "./tables"
import { isCompendiumTable } from "./tables"
import { fillEmptySpellWriteup, fillEmptySpellWriteups } from "@/lib/compendium/fill-spell-writeup-from-srd"
import { unionSpellClassNames } from "@/lib/import/class-spell-lists"
import { mergeSpellRowForPersist } from "@/lib/import/merge-spell-persist"
import { prepareSubclassUpserts } from "@/lib/import/subclass-upsert"
import { prepareClassResourceUpserts } from "@/lib/import/class-resource-upsert"
import { prepareCustomAbilityUpserts, type SharedAbilityOwnerLookups } from "@/lib/import/merge-shared-ability-rows"
import { abilityOwnerTypes } from "@/lib/import/resolve-ability-attachment"

export type Filter =
  | { op: "eq"; column: string; value: unknown }
  | { op: "in"; column: string; values: unknown[] }

export type OrderBy = { column: string; ascending?: boolean }

function getTable(name: ResolvableTable) {
  return schema.tableMap[name as TableName]
}

function buildWhere(table: ReturnType<typeof getTable>, filters: Filter[]) {
  const conditions = filters.map((f) => {
    const col = (table as unknown as Record<string, unknown>)[f.column]
    if (!col) throw new Error(`Unknown column: ${f.column}`)
    if (f.op === "eq") return eq(col as never, f.value as never)
    return inArray(col as never, f.values as never[])
  })
  return conditions.length ? and(...conditions) : undefined
}

function buildOrder(table: ReturnType<typeof getTable>, orders: OrderBy[]) {
  return orders.map((o) => {
    const col = (table as unknown as Record<string, unknown>)[o.column]
    if (!col) throw new Error(`Unknown column: ${o.column}`)
    return o.ascending === false ? desc(col as never) : asc(col as never)
  })
}

function withIds<T extends Record<string, unknown>>(rows: T[]): (T & { id: string })[] {
  return rows.map((row) => ({
    ...row,
    id: typeof row.id === "string" ? row.id : randomUUID(),
  }))
}

function defaultOrders(table: ResolvableTable): OrderBy[] {
  if (table === "character_snapshots") return [{ column: "created_at", ascending: false }]
  return [{ column: "name", ascending: true }]
}

function touchUpdatedAt(table: ResolvableTable, rest: Record<string, unknown>) {
  if (
    table === "characters" ||
    table === "custom_abilities" ||
    table === "parties" ||
    table === "character_snapshots"
  ) {
    rest.updated_at = new Date()
  }
}

export async function countRows(table: ResolvableTable, filters: Filter[] = []) {
  const t = getTable(table)
  const db = getDb()
  const where = buildWhere(t, filters)
  const [row] = await db.select({ value: count() }).from(t).where(where)
  return Number(row?.value ?? 0)
}

export async function listCompendiumNames(table: CompendiumTable) {
  if (table === "custom_abilities") {
    const t = schema.tableMap.custom_abilities
    return getDb().select({ id: t.id, name: t.name, source: t.source, attached_to_type: t.attached_to_type,
      attached_to_id: t.attached_to_id, ability_role: t.ability_role }).from(t)
  }
  if (table === "subclasses") {
    const t = schema.tableMap.subclasses
    return getDb().select({ id: t.id, name: t.name, source: t.source, class_id: t.class_id }).from(t)
  }
  const t = schema.tableMap[table]
  return getDb().select({ id: t.id, name: t.name, source: t.source }).from(t)
}

export async function listRows(
  table: ResolvableTable,
  options: { filters?: Filter[]; orders?: OrderBy[]; limit?: number } = {},
) {
  const t = getTable(table)
  const db = getDb()
  let query = db.select().from(t).$dynamic()
  const where = buildWhere(t, options.filters ?? [])
  if (where) query = query.where(where)
  const orderBy = buildOrder(t, options.orders?.length ? options.orders : defaultOrders(table))
  if (orderBy.length) query = query.orderBy(...orderBy)
  if (options.limit) query = query.limit(options.limit)
  const rows = await query
  const serialized = serializeRows(rows as unknown as Record<string, unknown>[])
  return table === "spells" ? fillEmptySpellWriteups(serialized) : serialized
}

export async function getRowById(table: ResolvableTable, id: string) {
  const t = getTable(table)
  const db = getDb()
  const [row] = await db.select().from(t).where(eq(t.id, id)).limit(1)
  if (!row) return null
  const serialized = serializeRow(row as unknown as Record<string, unknown>)
  return table === "spells" ? fillEmptySpellWriteup(serialized) : serialized
}

export async function insertRows(table: ResolvableTable, rows: Record<string, unknown>[]) {
  const t = getTable(table)
  const db = getDb()
  const payload = withIds(rows)
  await db.insert(t).values(payload as never[])
  return payload.map(serializeRow)
}

export async function upsertClassResources(rows: Record<string, unknown>[], keepExistingForClasses?: ReadonlySet<string>) {
  if (!rows.length) return 0
  const parentIds = [...new Set(rows.map(row => String(row.class_id)))].sort()
  return getDb().transaction(async tx => {
    await tx.select({ id: schema.classes.id }).from(schema.classes)
      .where(inArray(schema.classes.id, parentIds)).orderBy(schema.classes.id).for("update")
    const stored = await tx.select().from(schema.classResources)
      .where(inArray(schema.classResources.class_id, parentIds)).for("update")
    const writes = prepareClassResourceUpserts(stored, rows, randomUUID, keepExistingForClasses)
    for (const { row, insert } of writes) {
      if (insert) {
        await tx.insert(schema.classResources).values(row as typeof schema.classResources.$inferInsert)
      } else {
        const { id, created_at: _created, ...fields } = row
        await tx.update(schema.classResources).set(fields).where(eq(schema.classResources.id, String(id)))
      }
    }
    return writes.length
  })
}

export async function upsertSubclasses(rows: Record<string, unknown>[], mergeClassIds?: ReadonlySet<string>) {
  if (!rows.length) return
  const parentIds = [...new Set(rows.map(row => String(row.class_id)))].sort()
  await getDb().transaction(async tx => {
    // Serialize imports for each parent even when no subclass exists yet.
    await tx.select({ id: schema.classes.id }).from(schema.classes)
      .where(inArray(schema.classes.id, parentIds)).orderBy(schema.classes.id).for("update")
    const stored = await tx.select().from(schema.subclasses)
      .where(inArray(schema.subclasses.class_id, parentIds)).for("update")
    for (const { row, insert } of prepareSubclassUpserts(stored, rows, randomUUID, mergeClassIds)) {
      if (insert) {
        await tx.insert(schema.subclasses).values(row as typeof schema.subclasses.$inferInsert)
      } else {
        const { id, created_at: _created, ...fields } = row
        await tx.update(schema.subclasses).set(fields).where(eq(schema.subclasses.id, String(id)))
      }
    }
  })
}

export async function updateRowById(
  table: ResolvableTable,
  id: string,
  data: Record<string, unknown>,
) {
  const t = getTable(table)
  const db = getDb()
  const { id: _id, created_at: _c, ...rest } = data
  touchUpdatedAt(table, rest as Record<string, unknown>)
  await db.update(t).set(rest as never).where(eq(t.id, id))
}

export async function deleteRowById(table: ResolvableTable, id: string) {
  const t = getTable(table)
  const db = getDb()
  await db.delete(t).where(eq(t.id, id))
}

export async function deleteWhere(table: ResolvableTable, filters: Filter[]) {
  const t = getTable(table)
  const db = getDb()
  const where = buildWhere(t, filters)
  if (!where) throw new Error("Refusing to delete without filters")
  await db.delete(t).where(where)
}

export async function clearTable(table: ResolvableTable) {
  const t = getTable(table)
  const db = getDb()
  await db.delete(t).where(sql`1=1`)
}

async function upsertCustomAbilities(rows: Record<string, unknown>[], owners?: SharedAbilityOwnerLookups, updateExisting?: readonly string[]) {
  if (!rows.length) return
  for (let attempt = 0; ; attempt++) {
    try {
      return await getDb().transaction(async tx => {
        // This schema has no composite identity index. Lock the catalog once per batch, including its insertion gaps.
        const existing = await tx.select().from(schema.customAbilities).orderBy(schema.customAbilities.id).for("update")
        const types = abilityOwnerTypes(rows)
        const lookups = owners ?? {
          classes: await tx.select({id: schema.classes.id, name: schema.classes.name, source: schema.classes.source}).from(schema.classes),
          subclasses: await tx.select({id: schema.subclasses.id, class_id: schema.subclasses.class_id, name: schema.subclasses.name, source: schema.subclasses.source}).from(schema.subclasses),
          species: types.has("species") ? await tx.select({id: schema.species.id, name: schema.species.name, source: schema.species.source}).from(schema.species) : undefined,
          backgrounds: types.has("background") ? await tx.select({id: schema.backgrounds.id, name: schema.backgrounds.name, source: schema.backgrounds.source}).from(schema.backgrounds) : undefined,
          feats: types.has("feat") ? await tx.select({id: schema.feats.id, name: schema.feats.name, source: schema.feats.source}).from(schema.feats) : undefined,
          equipment: types.has("item") ? await tx.select({id: schema.equipment.id, name: schema.equipment.name, source: schema.equipment.source}).from(schema.equipment) : undefined,
          spells: types.has("spell") ? await tx.select({id: schema.spells.id, name: schema.spells.name, source: schema.spells.source}).from(schema.spells) : undefined,
          abilities: types.has("ability") ? existing : undefined,
        }
        const writes = prepareCustomAbilityUpserts(serializeRows(existing), rows, lookups, randomUUID, updateExisting)
        for (const {row, insert} of writes) {
          const {id, created_at: _created, updated_at: _updated, ...fields} = row
          if (insert) await tx.insert(schema.customAbilities).values({ ...fields, id } as typeof schema.customAbilities.$inferInsert)
          else await tx.update(schema.customAbilities).set({...fields, updated_at: new Date()}).where(eq(schema.customAbilities.id, String(id)))
        }
      }, {isolationLevel: "repeatable read"})
    } catch (error) {
      // Concurrent first inserts can both obtain an empty InnoDB gap lock. Replay the rolled-back transaction.
      const mysqlError = (error as {cause?: {code?: string}})?.cause ?? error as {code?: string}
      if (attempt >= 2 || mysqlError?.code !== "ER_LOCK_DEADLOCK") throw error
    }
  }
}

export async function upsertByName(table: CompendiumTable, rows: Record<string, unknown>[],
  abilityOwners?: SharedAbilityOwnerLookups, updateExistingAbilities?: readonly string[]) {
  if (!isCompendiumTable(table)) throw new Error(`Upsert by name not supported for ${table}`)
  if (table === "subclasses") return upsertSubclasses(rows)
  if (table === "custom_abilities") return upsertCustomAbilities(rows, abilityOwners, updateExistingAbilities)
  const t = getTable(table) as (typeof schema.tableMap)[CompendiumTable]
  const db = getDb()
  for (const row of rows) {
    const name = row.name as string
    if (!name) continue
    const [existing] = await db.select().from(t).where(eq(t.name, name)).limit(1)
    const existingRow = existing
      ? serializeRow(existing as unknown as Record<string, unknown>)
      : null
    const payload: Record<string, unknown> =
      existingRow && table === "spells"
        ? mergeSpellRowForPersist(existingRow, row)
        : {
            ...row,
            id: existingRow?.id ?? randomUUID(),
          }
    if (existingRow) {
      // Keep the user's enable/disable toggle across SRD reseeds.
      if ("enabled" in existingRow) {
        payload.enabled = existingRow.enabled
      }
      if (table === "spells") {
        payload.classes = unionSpellClassNames(
          Array.isArray(existingRow.classes) ? (existingRow.classes as string[]) : null,
          Array.isArray(payload.classes) ? (payload.classes as string[]) : null,
        )
      } else {
        payload.id = existingRow.id
      }
      const { id: _id, created_at: _c, ...rest } = payload
      await db.update(t).set(rest as never).where(eq(t.id, existingRow.id as string))
    } else {
      if (!payload.id) payload.id = randomUUID()
      await db.insert(t).values(payload as never)
    }
  }
}

export async function listRowsIn(
  table: CompendiumTable,
  column: string,
  values: string[],
) {
  if (!values.length) return []
  return listRows(table, { filters: [{ op: "in", column, values }] })
}
