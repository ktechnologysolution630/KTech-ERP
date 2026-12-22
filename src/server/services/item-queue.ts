import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Db } from '@/db/client';
import { items, prLines, prs, stockItems, units, type SessionUser } from '@/db/schema';
import { DomainError } from '@/domain/errors';
import { UNSORTED_CATEGORY, confidentGroup, isUnsortedPlace } from '@/domain/item-classify';
import { normalizeForDuplicate } from '@/domain/item-duplicates';
import { ITEM_GROUPS, nextItemCodeInGroup } from '@/domain/item-groups';
import { assertCan } from '@/server/policy';
import { logActivity } from './activity';
import { ensureUnit } from './master';

type ItemGroup = (typeof ITEM_GROUPS)[number];

/** PRs whose lines are still wanted; a draft, rejected or cancelled one keeps nothing waiting */
const LIVE_PR = ['SUBMITTED', 'OWNER_REVIEW', 'APPROVED', 'CLOSED'] as const;

/** How long an item the system filed stays listed for purchasing to look over */
const RECENT_DAYS = 30;

/** One at a time, so two PRs sent together do not take the same code or register the same thing twice */
const lockRegister = (tx: Db) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('item-register'))`);

/** Next free code of a group, clear of the stock SKUs too, which are written the same way */
async function nextCode(tx: Db, group: ItemGroup): Promise<string> {
  const [codes, skus] = await Promise.all([
    tx.select({ code: items.code }).from(items),
    tx.select({ code: stockItems.sku }).from(stockItems),
  ]);
  return nextItemCodeInGroup([...codes, ...skus].map((c) => c.code), group.code);
}

const groupByCode = (code: string): ItemGroup => {
  const group = ITEM_GROUPS.find((g) => g.code === code);
  if (!group) throw new DomainError('INVALID_ITEM', 'กรุณาเลือกหมวดและกลุ่ม');
  return group;
};

/** Points every waiting line of the same material at its register item and takes it off the queue */
async function linkWaiting(tx: Db, name: string, itemId: string) {
  const key = normalizeForDuplicate(name);
  const waiting = await tx.select({ id: prLines.id, description: prLines.description }).from(prLines).where(eq(prLines.itemQueue, 'WAITING'));
  const same = waiting.filter((l) => normalizeForDuplicate(l.description) === key).map((l) => l.id);
  if (same.length > 0) {
    await tx.update(prLines).set({ itemId, itemQueue: null, updatedAt: new Date() }).where(inArray(prLines.id, same));
  }
}

/**
 * Registers the new materials a sent PR asks for under group อื่นๆ of any category. When the name says
 * which group it belongs to, the item is filed there with the next code; otherwise the line waits for
 * purchasing. So does one whose name points outside the work category the requester chose.
 * The PR line keeps the category it was written with, so its BOQ check does not change.
 * Runs as part of sending the PR, so the requester needs no right to edit the register.
 */
export async function fileNewItems(tx: Db, actor: SessionUser, pr: { id: string; number: string }): Promise<void> {
  const lines = await tx
    .select()
    .from(prLines)
    .where(and(eq(prLines.prId, pr.id), eq(prLines.lineKind, 'GOODS')))
    .orderBy(asc(prLines.createdAt), asc(prLines.id));
  const setQueue = (id: string, itemQueue: 'WAITING' | null) =>
    tx.update(prLines).set({ itemQueue, updatedAt: new Date() }).where(eq(prLines.id, id));

  // A line that was given an item or a real category since is no longer anyone's to sort
  for (const l of lines) {
    if (l.itemQueue && (l.itemId || !isUnsortedPlace(l.category, l.itemGroup))) await setQueue(l.id, null);
  }
  const unsorted = lines.filter((l) => !l.itemId && l.itemQueue !== 'SKIPPED' && isUnsortedPlace(l.category, l.itemGroup));
  if (unsorted.length === 0) return;

  await lockRegister(tx);
  const register = await tx.select({ id: items.id, code: items.code, name: items.name, category: items.category, active: items.active }).from(items);
  const known = new Map<string, { id: string; active: boolean }>();
  for (const i of register) {
    const key = normalizeForDuplicate(i.name);
    if (!known.get(key)?.active) known.set(key, i);
  }

  for (const l of unsorted) {
    const key = normalizeForDuplicate(l.description);
    if (!key) continue;
    const existing = known.get(key);
    if (existing) {
      // Already in the register, so not new. A switched-off item was taken out on purpose: leave the line as typed
      await tx
        .update(prLines)
        .set({ itemQueue: null, ...(existing.active ? { itemId: existing.id } : {}), updatedAt: new Date() })
        .where(eq(prLines.id, l.id));
      continue;
    }
    const group = confidentGroup(l.description, register.filter((i) => i.active));
    const elsewhere = group && l.category !== UNSORTED_CATEGORY && l.category !== group.category;
    if (!group || elsewhere) {
      if (l.itemQueue !== 'WAITING') await setQueue(l.id, 'WAITING');
      continue;
    }
    const [item] = await tx
      .insert(items)
      .values({
        code: await nextCode(tx, group),
        name: l.description,
        unitId: await ensureUnit(tx, l.unitName),
        category: group.category,
        autoFiledFrom: pr.number,
      })
      .returning();
    known.set(key, item);
    await tx.update(prLines).set({ itemId: item.id, itemQueue: null, updatedAt: new Date() }).where(eq(prLines.id, l.id));
    await linkWaiting(tx, l.description, item.id);
    await logActivity(tx, {
      entityType: 'ITEM',
      entityId: item.id,
      action: 'create',
      userId: actor.id, actor,
      note: `ระบบจัดเข้าทะเบียนอัตโนมัติจาก ${pr.number}: ${item.code} ${item.name} (${group.category} › ${group.name})`,
    });
  }
}

export interface QueuedItem {
  /** The first line that asked for it; the others follow it when it is filed */
  lineId: string;
  name: string;
  unitName: string;
  /** Work category the requester put it under */
  category: string | null;
  prNumbers: string[];
  prId: string;
  createdAt: Date;
}

/** New materials waiting for a group, oldest first; the same material on several PRs is one entry */
export async function listItemQueue(db: Db): Promise<QueuedItem[]> {
  const rows = await db
    .select({
      lineId: prLines.id,
      name: prLines.description,
      unitName: prLines.unitName,
      category: prLines.category,
      prNumber: prs.number,
      prId: prs.id,
      createdAt: prs.createdAt,
    })
    .from(prLines)
    .innerJoin(prs, eq(prs.id, prLines.prId))
    .where(and(eq(prLines.itemQueue, 'WAITING'), isNull(prLines.itemId), inArray(prs.status, [...LIVE_PR])))
    .orderBy(asc(prs.createdAt), asc(prLines.createdAt), asc(prLines.id));
  const byName = new Map<string, QueuedItem>();
  for (const { prNumber, ...r } of rows) {
    const key = normalizeForDuplicate(r.name);
    const seen = byName.get(key);
    if (!seen) byName.set(key, { ...r, prNumbers: [prNumber] });
    else if (!seen.prNumbers.includes(prNumber)) seen.prNumbers.push(prNumber);
  }
  return [...byName.values()];
}

/** Items the system registered from PRs lately, newest first, for purchasing to look over */
export async function listAutoFiledItems(db: Db) {
  const since = new Date(Date.now() - RECENT_DAYS * 24 * 60 * 60 * 1000);
  return db
    .select({ id: items.id, code: items.code, name: items.name, unitName: units.name, prNumber: items.autoFiledFrom })
    .from(items)
    .innerJoin(units, eq(units.id, items.unitId))
    .where(and(isNotNull(items.autoFiledFrom), eq(items.active, true), gte(items.createdAt, since)))
    .orderBy(desc(items.createdAt), desc(items.code));
}

async function waitingLine(tx: Db, lineId: string) {
  const id = z.string().uuid().safeParse(lineId);
  const [line] = id.success ? await tx.select().from(prLines).where(eq(prLines.id, id.data)).limit(1) : [];
  if (!line || line.itemQueue !== 'WAITING') throw new DomainError('INVALID_STATE', 'รายการนี้ไม่ได้รอจัดหมวดแล้ว อาจมีคนจัดไปแล้ว', 409);
  return line;
}

const fileSchema = z.object({
  name: z.string().trim().min(1, 'กรุณาระบุชื่อสินค้า'),
  unitName: z.string().trim().min(1, 'กรุณาระบุหน่วยสินค้า'),
  groupCode: z.string(),
});

/**
 * Purchasing puts a waiting material in a group: it gets the group's next code and leaves the queue.
 * Given the name of an item already in the register, the PR line is pointed at that one instead.
 */
export async function fileQueuedItem(
  db: Db,
  actor: SessionUser,
  lineId: string,
  input: z.input<typeof fileSchema>,
): Promise<{ code: string; existing?: true }> {
  assertCan(actor, 'master.manage');
  const parsed = fileSchema.safeParse(input);
  if (!parsed.success) throw new DomainError('INVALID_ITEM', parsed.error.issues[0]!.message);
  const { name, unitName, groupCode } = parsed.data;
  const group = groupByCode(groupCode);
  return db.transaction(async (tx) => {
    await lockRegister(tx);
    const line = await waitingLine(tx, lineId);
    const register = await tx.select({ id: items.id, code: items.code, name: items.name, active: items.active }).from(items);
    const same = register.filter((i) => normalizeForDuplicate(i.name) === normalizeForDuplicate(name));
    const taken = same.find((i) => i.active) ?? same[0];
    if (taken && !taken.active) throw new DomainError('DUPLICATE_ITEM', `"${taken.name}" (${taken.code}) มีในทะเบียนแล้วแต่ปิดใช้งานอยู่`, 409);
    if (taken) {
      await linkWaiting(tx, line.description, taken.id);
      return { code: taken.code, existing: true as const };
    }
    const [item] = await tx
      .insert(items)
      .values({ code: await nextCode(tx, group), name, unitId: await ensureUnit(tx, unitName), category: group.category })
      .returning();
    await linkWaiting(tx, line.description, item.id);
    await logActivity(tx, {
      entityType: 'ITEM',
      entityId: item.id,
      action: 'create',
      userId: actor.id, actor,
      note: `จัดหมวดวัสดุใหม่จาก PR: ${item.code} ${item.name} (${group.category} › ${group.name})`,
    });
    return { code: item.code };
  });
}

/** A one-off that does not belong in the register: every waiting line of the same name leaves the queue */
export async function skipQueuedItem(db: Db, actor: SessionUser, lineId: string): Promise<void> {
  assertCan(actor, 'master.manage');
  await db.transaction(async (tx) => {
    const line = await waitingLine(tx, lineId);
    const key = normalizeForDuplicate(line.description);
    const waiting = await tx.select({ id: prLines.id, description: prLines.description }).from(prLines).where(eq(prLines.itemQueue, 'WAITING'));
    const same = waiting.filter((l) => normalizeForDuplicate(l.description) === key).map((l) => l.id);
    await tx.update(prLines).set({ itemQueue: 'SKIPPED', updatedAt: new Date() }).where(inArray(prLines.id, same));
    await logActivity(tx, {
      entityType: 'PR',
      entityId: line.prId,
      action: 'item_queue_skip',
      userId: actor.id, actor,
      note: `ไม่เก็บ "${line.description}" เข้าทะเบียนสินค้า`,
    });
  });
}

/** Corrects the group of an item the system filed by itself; the code follows the group */
export async function moveAutoFiledItem(db: Db, actor: SessionUser, itemId: string, groupCode: string): Promise<{ code: string }> {
  assertCan(actor, 'master.manage');
  const group = groupByCode(groupCode);
  return db.transaction(async (tx) => {
    await lockRegister(tx);
    const id = z.string().uuid().safeParse(itemId);
    const [item] = id.success ? await tx.select().from(items).where(eq(items.id, id.data)).limit(1) : [];
    if (!item || !item.autoFiledFrom) throw new DomainError('NOT_FOUND', 'ไม่พบรายการนี้ในรายการที่ระบบจัดให้', 404);
    if (item.code.startsWith(`${group.code}-`)) return { code: item.code };
    // Goods already received under the code would lose their link to the register
    const [inStock] = await tx.select({ id: stockItems.id }).from(stockItems).where(eq(stockItems.sku, item.code)).limit(1);
    if (inStock) throw new DomainError('INVALID_STATE', `รหัส ${item.code} มีในสต็อกแล้ว ย้ายกลุ่มไม่ได้`, 409);
    const code = await nextCode(tx, group);
    await tx.update(items).set({ code, category: group.category, updatedAt: new Date() }).where(eq(items.id, item.id));
    await logActivity(tx, {
      entityType: 'ITEM',
      entityId: item.id,
      action: 'update',
      userId: actor.id, actor,
      note: `ย้ายกลุ่ม ${item.code} → ${code} ${item.name} (${group.category} › ${group.name})`,
    });
    return { code };
  });
}
