import { randomUUID } from 'node:crypto';
import { and, count, inArray, isNotNull, ne, notInArray, sql, type SQL } from 'drizzle-orm';
import { type PgTable } from 'drizzle-orm/pg-core';
import { type Db } from '@/db/client';
import {
  activityLogs,
  apCreditNotes,
  bankReconciliations,
  glClosings,
  advanceExpenses,
  advances,
  arCreditNotes,
  arInvoiceLines,
  arInvoices,
  arReceipts,
  assetInspections,
  attachments,
  boqLines,
  boqOverrunRequests,
  boqs,
  closeShortRequests,
  comments,
  dailyReports,
  docCounters,
  invoicePayableMatches,
  invoices,
  journalEntries,
  journalLines,
  milestones,
  pettyCashClaims,
  pettyCashFunds,
  pettyCashVouchers,
  notifications,
  payables,
  poInstallments,
  poLines,
  poRevisions,
  pos,
  prLines,
  prs,
  prvItems,
  prvs,
  projectEvents,
  projectHandovers,
  pvLines,
  pvs,
  receiptLines,
  receipts,
  receiptSubstituteLines,
  receiptSubstitutes,
  salesDocLines,
  salesDocs,
  stockAdjustRequests,
  stockBalances,
  stockCountLines,
  stockCounts,
  stockDocs,
  stockMovements,
  variationOrders,
  vehiclePositions,
  vehicleTripExpenses,
  vehicleTrips,
  warrantyDefects,
  whtCerts,
  type EntityType,
  type SessionUser,
} from '@/db/schema';
import { DomainError } from '@/domain/errors';
import { type JournalSource } from '@/domain/gl';
import { assertCan } from '@/server/policy';
import { logActivity } from './activity';
import { removeStoredFile } from './attachments';
import { type DocPrefix } from './numbering';
import { guarded } from './record-delete';

/**
 * Clearing data before going live, by kind: the person ticks what goes, and only that goes. What the company set up
 * stays whatever is ticked: users, the BOQs (and the projects they belong to), suppliers, the item register and the
 * other registers. Only the owner and admin may run it, and it runs in one transaction.
 */

/** Typed by the person resetting, so it cannot happen by a stray click */
export const SYSTEM_RESET_CONFIRM = 'ล้างข้อมูลทั้งระบบ';

/**
 * Counters of the registers that stay: their codes are still in use, so these keep counting.
 * BOQ numbers, project codes, supplier codes, stock item codes, asset codes and BOQ take-offs.
 */
export const KEPT_COUNTERS = ['BOQ', 'PJ', 'V', 'MAT', 'AST', 'TO'] as const;

/** Files and comments on these stay, since the records they hang on stay */
const KEPT_ENTITY_TYPES: EntityType[] = ['BOQ', 'BOQ_TAKEOFF', 'PROJECT', 'MILESTONE', 'VENDOR', 'ITEM', 'ASSET', 'CUSTOMER', 'COMPANY_ACCOUNT', 'ACCOUNT_CATEGORY', 'VAULT', 'COMPANY_DOC'];

const STARTED_MILESTONE = inArray(milestones.status, ['CLAIMED', 'APPROVED', 'PAID']);
const ALERTED_BOQ_LINE = ne(boqLines.usageAlertLevel, 0);

interface ResetGroup {
  key: string;
  label: string;
  /** What it does to rows it does not delete, shown under the label */
  hint?: string;
  count: (db: Db) => Promise<number>;
  /**
   * Kinds that must go with this one: their rows point at this kind and cannot be left pointing at nothing,
   * or the two only make sense together (stock movements and balances)
   */
  requires?: string[];
  /** Running numbers of this kind, started again when numbers are reset */
  prefixes?: DocPrefix[];
  /** Files and comments hung on this kind */
  entityTypes?: EntityType[];
  /** Book entries posted from this kind, which go with it so the books do not keep entries of documents that are gone */
  journalSources?: JournalSource[];
  run: (tx: Db) => Promise<void>;
}

const all = (table: PgTable) => (db: Db) => countOf(db, table);

/**
 * Every kind that can be cleared, in the order the menus show them. A link that may be empty is cleared on the rows
 * that stay; a link that may not makes the kind it comes from a requirement.
 */
export const RESET_GROUPS: ResetGroup[] = [
  {
    key: 'pr',
    label: 'ใบขอซื้อ (PR)',
    count: all(prs),
    prefixes: ['PR'],
    entityTypes: ['PR'],
    run: async (tx) => {
      await tx.update(poLines).set({ prLineId: null }).where(isNotNull(poLines.prLineId));
      await tx.delete(prLines);
      await tx.delete(prs);
    },
  },
  {
    key: 'po',
    label: 'ใบสั่งซื้อ (PO)',
    count: all(pos),
    requires: ['receipt', 'apInvoice', 'overrun', 'closeShort'],
    prefixes: ['PO'],
    entityTypes: ['PO'],
    run: async (tx) => {
      await tx.update(prvs).set({ poId: null }).where(isNotNull(prvs.poId));
      await tx.update(payables).set({ poId: null, installmentId: null }).where(sql`${payables.poId} is not null or ${payables.installmentId} is not null`);
      await tx.delete(poRevisions);
      await tx.delete(poInstallments);
      await tx.delete(poLines);
      await tx.delete(pos);
    },
  },
  { key: 'overrun', label: 'คำขอเกินงบ BOQ (ใบ AP)', count: all(boqOverrunRequests), prefixes: ['AP'], run: async (tx) => void (await tx.delete(boqOverrunRequests)) },
  { key: 'closeShort', label: 'คำขอปิด PO ไม่ครบ', count: all(closeShortRequests), entityTypes: ['CLOSE_SHORT'], run: async (tx) => void (await tx.delete(closeShortRequests)) },
  {
    key: 'receipt',
    label: 'ใบรับของ',
    count: all(receipts),
    entityTypes: ['RECEIPT'],
    run: async (tx) => {
      await tx.delete(receiptLines);
      await tx.delete(receipts);
    },
  },
  {
    key: 'prv',
    label: 'ใบขอเบิกงวดผู้รับเหมา (PRV)',
    count: all(prvs),
    prefixes: ['PRV'],
    entityTypes: ['PRV'],
    run: async (tx) => {
      await tx.update(payables).set({ prvId: null }).where(isNotNull(payables.prvId));
      await tx.delete(prvItems);
      await tx.delete(prvs);
    },
  },
  {
    key: 'apInvoice',
    label: 'ใบแจ้งหนี้ผู้ขาย (AP)',
    count: all(invoices),
    requires: ['apCredit'],
    entityTypes: ['INVOICE'],
    journalSources: ['AP_INVOICE'],
    run: async (tx) => {
      await tx.update(payables).set({ invoiceId: null }).where(isNotNull(payables.invoiceId));
      await tx.delete(invoicePayableMatches);
      await tx.delete(invoices);
    },
  },
  { key: 'apCredit', label: 'ใบลดหนี้ผู้ขาย/ส่งคืนสินค้า', count: all(apCreditNotes), prefixes: ['PCN'], journalSources: ['AP_CREDIT_NOTE'], run: async (tx) => void (await tx.delete(apCreditNotes)) },
  {
    key: 'payable',
    label: 'รายการตั้งจ่าย',
    count: all(payables),
    requires: ['pv'],
    entityTypes: ['PAYABLE'],
    run: async (tx) => {
      await tx.update(apCreditNotes).set({ payableId: null }).where(isNotNull(apCreditNotes.payableId));
      await tx.delete(invoicePayableMatches);
      await tx.delete(payables);
    },
  },
  {
    key: 'pv',
    label: 'ใบสำคัญจ่าย (PV)',
    count: all(pvs),
    requires: ['wht'],
    prefixes: ['PV'],
    entityTypes: ['PV'],
    journalSources: ['PV'],
    run: async (tx) => {
      await tx.delete(pvLines);
      await tx.delete(pvs);
    },
  },
  { key: 'wht', label: 'หนังสือรับรองหัก ณ ที่จ่าย (50 ทวิ)', count: all(whtCerts), prefixes: ['WHT'], run: async (tx) => void (await tx.delete(whtCerts)) },
  {
    key: 'sales',
    label: 'เอกสารขาย/รับเงิน (ใบเสนอราคา ใบเสร็จ ใบกำกับภาษี ฯลฯ)',
    count: all(salesDocs),
    prefixes: ['QT', 'SO', 'REC', 'TI', 'STI', 'DN', 'INC', 'EXP'],
    entityTypes: ['SALES_DOC'],
    journalSources: ['SALES_DOC'],
    run: async (tx) => {
      await tx.delete(salesDocLines);
      await tx.delete(salesDocs);
    },
  },
  {
    key: 'arInvoice',
    label: 'ใบแจ้งหนี้/วางบิลลูกค้า',
    count: all(arInvoices),
    requires: ['arReceipt', 'arCredit'],
    prefixes: ['INV'],
    entityTypes: ['AR_INVOICE'],
    journalSources: ['AR_INVOICE'],
    run: async (tx) => {
      await tx.delete(arInvoiceLines);
      await tx.delete(arInvoices);
    },
  },
  { key: 'arReceipt', label: 'ใบเสร็จรับชำระจากใบแจ้งหนี้', count: all(arReceipts), prefixes: ['RC'], journalSources: ['AR_RECEIPT'], run: async (tx) => void (await tx.delete(arReceipts)) },
  { key: 'arCredit', label: 'ใบลดหนี้', count: all(arCreditNotes), prefixes: ['CN'], journalSources: ['AR_CREDIT_NOTE'], run: async (tx) => void (await tx.delete(arCreditNotes)) },
  {
    key: 'advance',
    label: 'ใบขอเงินทดรองจ่าย',
    count: all(advances),
    prefixes: ['ADV'],
    entityTypes: ['ADVANCE'],
    run: async (tx) => {
      await tx.update(receiptSubstitutes).set({ advanceId: null }).where(isNotNull(receiptSubstitutes.advanceId));
      await tx.update(vehicleTripExpenses).set({ claimId: null }).where(isNotNull(vehicleTripExpenses.claimId));
      await tx.delete(advanceExpenses);
      await tx.delete(advances);
    },
  },
  {
    key: 'substitute',
    label: 'ใบรับรองแทนใบเสร็จ',
    count: all(receiptSubstitutes),
    prefixes: ['RS'],
    entityTypes: ['RECEIPT_SUBSTITUTE'],
    run: async (tx) => {
      await tx.update(advanceExpenses).set({ substituteId: null }).where(isNotNull(advanceExpenses.substituteId));
      await tx.update(pettyCashVouchers).set({ substituteId: null }).where(isNotNull(pettyCashVouchers.substituteId));
      await tx.delete(receiptSubstituteLines);
      await tx.delete(receiptSubstitutes);
    },
  },
  {
    key: 'pettyCash',
    label: 'เงินสดย่อย (วงเงิน ใบสำคัญจ่าย ใบเบิกชดเชย)',
    count: all(pettyCashFunds),
    prefixes: ['PCF', 'PCV', 'PCR'],
    entityTypes: ['PETTY_CASH'],
    journalSources: ['PETTY_CASH_OPEN', 'PETTY_CASH_CLAIM', 'PETTY_CASH_CLOSE'],
    run: async (tx) => {
      await tx.delete(pettyCashVouchers);
      await tx.delete(pettyCashClaims);
      await tx.delete(pettyCashFunds);
    },
  },
  { key: 'stockDocs', label: 'เอกสารคลังสินค้า (รับ/เบิก/โอน/ยืม)', count: all(stockDocs), prefixes: ['GR', 'ISS', 'TRF', 'BRW'], entityTypes: ['STOCK_DOC'], run: async (tx) => void (await tx.delete(stockDocs)) },
  // Balances are the sum of the movements, so the two go together or not at all
  { key: 'stockMovements', label: 'รายการเคลื่อนไหวสต็อก', count: all(stockMovements), requires: ['stockBalances'], prefixes: ['SM'], run: async (tx) => void (await tx.delete(stockMovements)) },
  { key: 'stockBalances', label: 'ยอดคงเหลือสต็อก', hint: 'รายการสินค้าในคลังยังอยู่ ยอดกลับเป็น 0', count: all(stockBalances), requires: ['stockMovements'], run: async (tx) => void (await tx.delete(stockBalances)) },
  {
    key: 'stockAdjust',
    label: 'คำขอปรับยอดสต็อก',
    count: all(stockAdjustRequests),
    prefixes: ['AJ', 'SAR'],
    entityTypes: ['STOCK_ADJUST'],
    journalSources: ['STOCK_ADJUST'],
    run: async (tx) => void (await tx.delete(stockAdjustRequests)),
  },
  {
    key: 'stockCount',
    label: 'ใบตรวจนับสต็อก',
    count: all(stockCounts),
    prefixes: ['SC'],
    run: async (tx) => {
      await tx.delete(stockCountLines);
      await tx.delete(stockCounts);
    },
  },
  {
    key: 'vo',
    label: 'ใบสั่งเปลี่ยนแปลงงาน (VO)',
    hint: 'BOQ ที่ตั้งจาก VO ยังอยู่',
    count: all(variationOrders),
    prefixes: ['VO'],
    entityTypes: ['VO'],
    run: async (tx) => {
      await tx.update(boqs).set({ voId: null }).where(isNotNull(boqs.voId));
      await tx.delete(variationOrders);
    },
  },
  { key: 'dailyReport', label: 'รายงานประจำวัน', count: all(dailyReports), prefixes: ['DR'], entityTypes: ['DAILY_REPORT'], run: async (tx) => void (await tx.delete(dailyReports)) },
  { key: 'projectEvent', label: 'นัดหมาย/กิจกรรมโครงการ', count: all(projectEvents), run: async (tx) => void (await tx.delete(projectEvents)) },
  { key: 'handover', label: 'ส่งมอบงาน', count: all(projectHandovers), prefixes: ['WAR'], run: async (tx) => void (await tx.delete(projectHandovers)) },
  { key: 'warranty', label: 'แจ้งซ่อมในประกัน', count: all(warrantyDefects), prefixes: ['DF'], run: async (tx) => void (await tx.delete(warrantyDefects)) },
  {
    key: 'vehicleTrip',
    label: 'การจองใช้รถ',
    count: all(vehicleTrips),
    requires: ['vehicleExpense', 'vehiclePosition'],
    prefixes: ['VT'],
    entityTypes: ['VEHICLE_TRIP'],
    run: async (tx) => void (await tx.delete(vehicleTrips)),
  },
  { key: 'vehicleExpense', label: 'ค่าใช้จ่ายรถ', count: all(vehicleTripExpenses), entityTypes: ['VEHICLE_EXPENSE'], run: async (tx) => void (await tx.delete(vehicleTripExpenses)) },
  { key: 'vehiclePosition', label: 'ตำแหน่ง GPS รถ', count: all(vehiclePositions), run: async (tx) => void (await tx.delete(vehiclePositions)) },
  { key: 'assetInspection', label: 'ใบตรวจสภาพทรัพย์สิน', count: all(assetInspections), entityTypes: ['ASSET_INSPECTION'], run: async (tx) => void (await tx.delete(assetInspections)) },
  {
    key: 'journal',
    label: 'สมุดรายวันทั้งหมด (รวมบันทึกด้วยมือ ยอดยกมา ปิดงวด กระทบยอดธนาคาร)',
    count: all(journalEntries),
    prefixes: ['JV'],
    run: async (tx) => {
      await tx.delete(glClosings);
      await tx.delete(bankReconciliations);
      await tx.delete(journalLines);
      await tx.delete(journalEntries);
    },
  },
  {
    key: 'milestones',
    label: 'สถานะงวดงาน',
    hint: 'งวดงานยังอยู่ สถานะกลับเป็น "ตามแผน"',
    count: (db) => countOf(db, milestones, STARTED_MILESTONE),
    run: async (tx) =>
      void (await tx.update(milestones).set({ status: 'PLANNED', claimedAt: null, approvedAt: null, paidAt: null, updatedAt: new Date() }).where(STARTED_MILESTONE)),
  },
  {
    key: 'boqAlerts',
    label: 'ระดับแจ้งเตือนการใช้งบ BOQ',
    hint: 'กลับเป็น 0% แล้วจะแจ้งเตือนใหม่ตามยอดที่ใช้จริง',
    count: (db) => countOf(db, boqLines, ALERTED_BOQ_LINE),
    run: async (tx) => void (await tx.update(boqLines).set({ usageAlertLevel: 0 }).where(ALERTED_BOQ_LINE)),
  },
  { key: 'activity', label: 'ประวัติการทำงาน (Activity log)', count: all(activityLogs), run: async (tx) => void (await tx.delete(activityLogs)) },
  { key: 'notifications', label: 'การแจ้งเตือน', count: all(notifications), run: async (tx) => void (await tx.delete(notifications)) },
];

/**
 * The order kinds are cleared in: a kind goes before the kinds it points at, so no row is left pointing at a deleted
 * one. Links that may be empty are cleared by the kind they point at.
 */
const RUN_ORDER = [
  'notifications',
  'activity',
  'vehiclePosition',
  'vehicleExpense',
  'vehicleTrip',
  'assetInspection',
  'wht',
  'pv',
  'apCredit',
  'payable',
  'apInvoice',
  'pettyCash',
  'substitute',
  'advance',
  'arCredit',
  'arReceipt',
  'arInvoice',
  'sales',
  'receipt',
  'prv',
  'overrun',
  'closeShort',
  'po',
  'pr',
  'stockMovements',
  'stockBalances',
  'stockDocs',
  'stockAdjust',
  'stockCount',
  'vo',
  'dailyReport',
  'projectEvent',
  'handover',
  'warranty',
  'milestones',
  'boqAlerts',
  'journal',
];

const BY_KEY = new Map(RESET_GROUPS.map((g) => [g.key, g]));

/** The kinds ticked plus every kind they need, followed through */
export function withRequired(keys: Iterable<string>): Set<string> {
  const out = new Set<string>();
  const visit = (k: string) => {
    if (out.has(k) || !BY_KEY.has(k)) return;
    out.add(k);
    for (const r of BY_KEY.get(k)!.requires ?? []) visit(r);
  };
  for (const k of keys) visit(k);
  return out;
}

export interface SystemResetGroupPreview {
  key: string;
  label: string;
  hint?: string;
  count: number;
  /** Kinds (shown on the page) that must be ticked with this one */
  requires: string[];
  /** Files on documents of this kind, deleted with them */
  files: number;
  /** Running-number counters of this kind that start again */
  counters: number;
}

export interface SystemResetPreview {
  /** Kinds with something to clear; kinds with nothing are left out */
  groups: SystemResetGroupPreview[];
  /** Every running-number counter that could start again */
  counters: number;
}

export interface SystemResetResult {
  documents: { label: string; count: number }[];
  counters: number;
}

async function countOf(db: Db, table: PgTable, where?: SQL) {
  const [row] = await db.select({ n: count() }).from(table).where(where);
  return row?.n ?? 0;
}

const resettable = notInArray(docCounters.prefix, [...KEPT_COUNTERS]);
const docAttachments = notInArray(attachments.entityType, KEPT_ENTITY_TYPES);
const docComments = notInArray(comments.entityType, KEPT_ENTITY_TYPES);

export async function previewSystemReset(db: Db, actor: SessionUser): Promise<SystemResetPreview> {
  assertCan(actor, 'data.delete');
  const rows = await Promise.all(
    RESET_GROUPS.map(async (g) => {
      const [n, files, counters] = await Promise.all([
        g.count(db),
        g.entityTypes?.length ? countOf(db, attachments, inArray(attachments.entityType, g.entityTypes)) : 0,
        g.prefixes?.length ? countOf(db, docCounters, inArray(docCounters.prefix, g.prefixes)) : 0,
      ]);
      return { g, n, files, counters };
    }),
  );
  const shown = new Set(rows.filter((r) => r.n > 0).map((r) => r.g.key));
  const groups = rows
    .filter((r) => shown.has(r.g.key))
    .map(({ g, n, files, counters }) => ({
      key: g.key,
      label: g.label,
      ...(g.hint ? { hint: g.hint } : {}),
      count: n,
      requires: (g.requires ?? []).filter((k) => shown.has(k)),
      files,
      counters,
    }));
  return { groups, counters: await countOf(db, docCounters, resettable) };
}

export interface SystemResetChoice {
  /** Kinds ticked; the kinds they need are added */
  keys: string[];
  /** Start the running numbers of the cleared kinds again from 1 */
  resetNumbers: boolean;
  /** Every kind was ticked on the page: clear every kind, including any that had nothing when the page loaded */
  all?: boolean;
}

/** Every kind and every running number: the full reset */
export const EVERYTHING: SystemResetChoice = { keys: [], all: true, resetNumbers: true };

/**
 * Clears the kinds ticked, and the kinds they need, in one transaction: if anything fails nothing is removed.
 * Files, comments and book entries of the cleared documents go with them. With every kind ticked it is the full
 * reset: every document file and every running number (other than the registers') goes.
 */
export async function resetSystem(db: Db, actor: SessionUser, confirm: string, choice: SystemResetChoice = EVERYTHING): Promise<SystemResetResult> {
  assertCan(actor, 'data.delete');
  if (confirm.trim() !== SYSTEM_RESET_CONFIRM) {
    throw new DomainError('INVALID_CONFIRMATION', `พิมพ์ "${SYSTEM_RESET_CONFIRM}" ให้ตรงก่อน จึงจะล้างข้อมูลได้`);
  }
  const unknown = choice.keys.filter((k) => !BY_KEY.has(k));
  if (unknown.length > 0) throw new DomainError('INVALID_INPUT', 'รายการที่เลือกไม่ถูกต้อง โหลดหน้าใหม่แล้วลองอีกครั้ง');
  const keys = withRequired(choice.all ? RESET_GROUPS.map((g) => g.key) : choice.keys);
  if (keys.size === 0 && !choice.resetNumbers) throw new DomainError('NOTHING_SELECTED', 'ติ๊กเลือกอย่างน้อย 1 รายการที่จะลบ');
  const everything = RESET_GROUPS.every((g) => keys.has(g.key));
  const chosen = RUN_ORDER.filter((k) => keys.has(k)).map((k) => BY_KEY.get(k)!);

  const entityTypes = [...new Set(chosen.flatMap((g) => g.entityTypes ?? []))];
  const journalSources = [...new Set(chosen.flatMap((g) => g.journalSources ?? []))];
  const prefixes = [...new Set(chosen.flatMap((g) => g.prefixes ?? []))];
  const files = everything ? docAttachments : entityTypes.length ? inArray(attachments.entityType, entityTypes) : undefined;
  const notes = everything ? docComments : entityTypes.length ? inArray(comments.entityType, entityTypes) : undefined;
  const counters = everything ? resettable : prefixes.length ? inArray(docCounters.prefix, prefixes) : undefined;

  const counts = await Promise.all(chosen.map((g) => g.count(db)));
  const documents = chosen.map((g, i) => ({ label: g.label, count: counts[i]! })).filter((d) => d.count > 0);
  const counterCount = choice.resetNumbers && counters ? await countOf(db, docCounters, counters) : 0;

  return guarded(() =>
    db.transaction(async (tx) => {
      if (files) {
        const gone = await tx.select({ url: attachments.url }).from(attachments).where(files);
        await tx.delete(attachments).where(files);
        for (const f of gone) await removeStoredFile(tx, f.url);
      }
      if (notes) await tx.delete(comments).where(notes);

      for (const g of chosen) await g.run(tx);
      // Entries posted from the cleared documents go with them; the journal kind takes every entry
      if (!keys.has('journal') && journalSources.length > 0) {
        await tx.update(glClosings).set({ yearCloseEntryId: null }).where(
          inArray(glClosings.yearCloseEntryId, tx.select({ id: journalEntries.id }).from(journalEntries).where(inArray(journalEntries.sourceType, journalSources))),
        );
        await tx.delete(journalEntries).where(inArray(journalEntries.sourceType, journalSources));
      }

      if (choice.resetNumbers && counters) {
        await tx.delete(docCounters).where(counters);
        // Deleted numbers are listed in the log so they are skipped; for the kinds starting again they may be used again
        if (!keys.has('activity') && prefixes.length > 0) {
          const like = sql.join(
            prefixes.map((p) => sql`n like ${`${p}-%`}`),
            sql` or `,
          );
          await tx
            .update(activityLogs)
            .set({ data: sql`${activityLogs.data} - 'deletedNumbers'` })
            .where(and(isNotNull(activityLogs.data), sql`exists (select 1 from jsonb_array_elements_text(case when jsonb_typeof(${activityLogs.data} -> 'deletedNumbers') = 'array' then ${activityLogs.data} -> 'deletedNumbers' else '[]'::jsonb end) as t(n) where ${like})`));
        }
      }

      const summary = { documents, counters: counterCount };
      await logActivity(tx, {
        entityType: 'SYSTEM',
        entityId: randomUUID(),
        action: 'RESET',
        userId: actor.id, actor,
        note: `ล้างข้อมูล${everything ? 'ทั้งระบบ' : 'บางส่วน'}: ${documents.map((d) => `${d.label} ${d.count}`).join(', ') || 'ไม่มีเอกสาร'}${choice.resetNumbers ? ` · เริ่มเลขที่เอกสารใหม่ ${counterCount} ตัวนับ` : ''}`,
        data: { keys: [...keys], documents, counters: counterCount, resetNumbers: choice.resetNumbers },
      });
      return summary;
    }),
  );
}
