import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { type Db } from '@/db/client';
import {
  closeShortRequests,
  invoices,
  payables,
  pos,
  prLines,
  projects,
  prs,
  prvs,
  pvs,
  receipts,
  salesDocs,
  vendors,
  type SessionUser,
} from '@/db/schema';
import { computeDocTotals, D, type Decimal } from '@/domain/money';
import { bangkokDateString, formatThaiDate } from '@/domain/thai';
import { can } from '@/server/policy';
import { type SerializedPoRevisionPayload } from './po';
import { orderedQtyByPrLine, prApproveContexts } from './pr';
import { goodsPoIds, hiredWorkPoIds, listGoodsPosToPay } from './po-pay-route';
import { listPosToSplit } from './po-installments';
import { canActOnOwnClaim, listClaimableInstallments, listClaimableReceivedPos, prvNextStep } from './prv';
import { listItemQueue } from './item-queue';
import { listReceivablePos } from './receipt';
import { vendorDocsCounts } from './vendor-docs';

export type InboxKey =
  | 'PR_TO_APPROVE'
  | 'PR_TO_ORDER'
  | 'ITEMS_TO_FILE'
  | 'PO_TO_REVIEW'
  | 'PO_TO_APPROVE'
  | 'PO_TO_ORDER'
  | 'PO_TO_RECEIVE'
  | 'PO_TO_CLAIM'
  | 'PRV_TO_ACT'
  | 'GOODS_PO_TO_PAY'
  | 'PO_TO_SPLIT'
  | 'PO_TO_BILL'
  | 'PAID_TO_TAX_INVOICE'
  | 'PAYABLES_OPEN'
  | 'PV_TO_APPROVE'
  | 'PV_TO_PAY'
  | 'WHT_TO_ISSUE'
  | 'SO_TO_INVOICE'
  | 'TI_TO_COLLECT'
  | 'PO_DOCS_TO_SEND'
  | 'VENDOR_DOCS_TO_FOLLOW'
  | 'VENDOR_BILLS_TO_ACCEPT'
  | 'VENDOR_DOCS_TO_INVOICE'
  | 'PROOF_TO_SEND'
  | 'MY_REJECTED'
  | 'CLOSE_SHORT_TO_APPROVE';

export interface InboxItem {
  id: string;
  number: string;
  title: string;
  href: string;
  amount?: string;
  date: string;
}

export interface InboxGroup {
  key: InboxKey;
  label: string;
  count: number;
  items: InboxItem[];
}

/** The amount awaiting approval on a PO (a new PO or a submitted revision), or null when nothing is awaiting. */
export function poPendingGross(po: typeof pos.$inferSelect): Decimal | null {
  const pendingRev = po.pendingRevision as SerializedPoRevisionPayload | null;
  if (po.status !== 'PENDING_APPROVAL' && !pendingRev?.submittedForApproval) return null;
  return pendingRev
    ? computeDocTotals({
        vatMode: pendingRev.vatMode,
        billDiscount: D(pendingRev.billDiscount || 0),
        shipping: D(pendingRev.shipping || 0),
        lines: pendingRev.lines.map((l) => ({
          qty: D(l.qty),
          unitPrice: D(l.unitPrice),
          discount: D(l.discount),
        })),
      }).gross
    : D(po.gross);
}

export async function getInbox(db: Db, actor: SessionUser): Promise<InboxGroup[]> {
  const groups: InboxGroup[] = [];
  // Names only, read side by side with what the first groups need
  const [allProjects, allVendors, pendingPrs, allPos] = await Promise.all([
    db.select({ id: projects.id, name: projects.name }).from(projects),
    db.select({ id: vendors.id, name: vendors.name }).from(vendors),
    db
      .select()
      .from(prs)
      .where(inArray(prs.status, ['SUBMITTED', 'OWNER_REVIEW']))
      .orderBy(desc(prs.createdAt)),
    // POs waiting for the purchasing head or for approval (new, or with a revision), approved ones waiting to be ordered, and this user's rejected ones
    db
      .select()
      .from(pos)
      .where(
        or(
          inArray(pos.status, ['PENDING_REVIEW', 'PENDING_APPROVAL', 'APPROVED']),
          isNotNull(pos.pendingRevision),
          and(eq(pos.status, 'REJECTED'), eq(pos.createdBy, actor.id)),
        ),
      )
      .orderBy(desc(pos.createdAt)),
  ]);
  const projMap = new Map(allProjects.map((p) => [p.id, p]));
  const vendorMap = new Map(allVendors.map((v) => [v.id, v]));

  // 1. PR_TO_APPROVE

  // The PM decides submitted PRs (the owner only on a project without a PM); PRs over the BOQ then wait on the owner
  const prCtx = await prApproveContexts(db, pendingPrs.map((p) => p.projectId));
  const prToApprove = pendingPrs.filter((pr) =>
    can(actor, pr.status === 'OWNER_REVIEW' ? 'pr.approveOverBoq' : 'pr.approve', prCtx(pr.projectId)),
  );
  if (prToApprove.length > 0) {
    groups.push({
      key: 'PR_TO_APPROVE',
      label: 'ใบขอซื้อรออนุมัติ (PR)',
      count: prToApprove.length,
      items: prToApprove.map((pr) => ({
        id: pr.id,
        number: pr.number,
        title: `โครงการ ${projMap.get(pr.projectId)?.name ?? ''}`,
        href: `/pr/${pr.id}`,
        date: formatThaiDate(pr.createdAt),
      })),
    });
  }

  // 2. PR_TO_ORDER (for PURCHASING / PURCHASING_HEAD)
  if (can(actor, 'po.manage')) {
    const approvedPrs = await db
      .select()
      .from(prs)
      .where(eq(prs.status, 'APPROVED'))
      .orderBy(desc(prs.createdAt));

    if (approvedPrs.length > 0) {
      const prIds = approvedPrs.map((pr) => pr.id);
      const lines = await db
        .select()
        .from(prLines)
        .where(inArray(prLines.prId, prIds));
      const lineIds = lines.map((l) => l.id);
      const ordMap =
        lineIds.length > 0
          ? await orderedQtyByPrLine(db, lineIds)
          : new Map();

      const prsWithRemaining = approvedPrs.filter((pr) => {
        const myLines = lines.filter((l) => l.prId === pr.id);
        return myLines.some((l) => D(l.qty).gt(ordMap.get(l.id) ?? D(0)));
      });

      if (prsWithRemaining.length > 0) {
        groups.push({
          key: 'PR_TO_ORDER',
          label: 'ใบขอซื้ออนุมัติแล้ว รอเปิด PO',
          count: prsWithRemaining.length,
          items: prsWithRemaining.map((pr) => ({
            id: pr.id,
            number: pr.number,
            title: `โครงการ ${projMap.get(pr.projectId)?.name ?? ''}`,
            href: `/po/new?prId=${pr.id}`,
            date: formatThaiDate(pr.createdAt),
          })),
        });
      }
    }
  }

  // 2b. ITEMS_TO_FILE: new materials from PRs the system could not put in a group by itself
  if (can(actor, 'master.manage')) {
    const waiting = await listItemQueue(db);
    if (waiting.length > 0) {
      groups.push({
        key: 'ITEMS_TO_FILE',
        label: 'วัสดุใหม่จาก PR รอจัดหมวดในทะเบียนสินค้า',
        count: waiting.length,
        items: waiting.map((w) => ({
          id: w.lineId,
          number: w.prNumbers[0]!,
          title: w.name,
          href: '/purchasing/items#item-queue',
          date: formatThaiDate(w.createdAt),
        })),
      });
    }
  }

  // 3a. PO_TO_REVIEW: sent by purchasing, waiting for the purchasing head before the owner
  const poToReview = allPos.filter((po) => po.status === 'PENDING_REVIEW' && can(actor, 'po.review', { createdBy: po.createdBy }));
  if (poToReview.length > 0) {
    groups.push({
      key: 'PO_TO_REVIEW',
      label: 'ใบสั่งซื้อรอหัวหน้าจัดซื้อตรวจสอบ (PO)',
      count: poToReview.length,
      items: poToReview.map((po) => ({
        id: po.id,
        number: po.number,
        title: vendorMap.get(po.vendorId)?.name ?? '',
        href: `/po/${po.id}`,
        amount: po.gross,
        date: formatThaiDate(po.createdAt),
      })),
    });
  }

  // 3b. PO_TO_APPROVE
  const poToApprove = allPos.filter((po) => {
    const gross = poPendingGross(po);
    if (!gross) return false;

    // Only the owner gives a PO its final approval, after the purchasing head has checked it
    return can(actor, 'po.approve', { createdBy: po.createdBy });
  });

  if (poToApprove.length > 0) {
    groups.push({
      key: 'PO_TO_APPROVE',
      label: 'ใบสั่งซื้อรออนุมัติ (PO)',
      count: poToApprove.length,
      items: poToApprove.map((po) => ({
        id: po.id,
        number: po.number,
        title: vendorMap.get(po.vendorId)?.name ?? '',
        href: `/po/${po.id}`,
        amount: po.gross,
        date: formatThaiDate(po.createdAt),
      })),
    });
  }

  // 4. PO_TO_ORDER
  if (can(actor, 'po.manage')) {
    const poToOrder = allPos.filter((po) => po.status === 'APPROVED');
    if (poToOrder.length > 0) {
      groups.push({
        key: 'PO_TO_ORDER',
        label: 'ใบสั่งซื้ออนุมัติแล้ว รอสั่งของกับร้าน',
        count: poToOrder.length,
        items: poToOrder.map((po) => ({
          id: po.id,
          number: po.number,
          title: vendorMap.get(po.vendorId)?.name ?? '',
          href: `/po/${po.id}`,
          amount: po.gross,
          date: formatThaiDate(po.createdAt),
        })),
      });
    }
  }

  // 5. PO_TO_RECEIVE
  const receivablePos = await listReceivablePos(db, actor);
  if (receivablePos.length > 0) {
    groups.push({
      key: 'PO_TO_RECEIVE',
      label: 'ใบสั่งซื้อรอรับของเข้าหน้างาน',
      count: receivablePos.length,
      items: receivablePos.map((r) => ({
        id: r.id,
        number: r.number,
        title: `${r.vendorName}${r.projectName ? ` (${r.projectName})` : ''}`,
        href: `/receive/${r.id}`,
        date: r.deliveryDate ?? '',
      })),
    });
  }

  // 5b. PO_TO_CLAIM: installments that are due and hired work already received wait for the site's ขอเบิก (PRV)
  const [dueInstallments, receivedToClaim] = await Promise.all([listClaimableInstallments(db, actor), listClaimableReceivedPos(db, actor)]);
  const claimItems: InboxItem[] = [
    ...dueInstallments.map((i) => ({
      id: i.installmentId,
      number: i.poNumber,
      title: `${i.vendorName} · งวดที่ ${i.seq}: ${i.name}${i.projectName ? ` (${i.projectName})` : ''}`,
      href: `/prv/new?poId=${i.poId}&installment=${i.seq}`,
      amount: i.amount,
      date: '',
    })),
    ...receivedToClaim.map((p) => ({
      id: p.poId,
      number: p.poNumber,
      title: `${p.vendorName} · ${p.paymentType === 'PREPAID' ? 'จ่ายล่วงหน้า' : 'รับงานแล้ว'}${p.projectName ? ` (${p.projectName})` : ''}`,
      href: `/prv/new?poId=${p.poId}`,
      amount: p.remaining,
      date: '',
    })),
  ];
  if (claimItems.length > 0) {
    groups.push({ key: 'PO_TO_CLAIM', label: 'งวด / PO รอขอเบิกเงิน (PRV)', count: claimItems.length, items: claimItems });
  }

  // 5c. PRV_TO_ACT: claims waiting on this user's check (PM, purchasing) or approval (owner)
  const openPrvs = await db
    .select()
    .from(prvs)
    .where(inArray(prvs.status, ['SUBMITTED', 'PM_VERIFIED', 'PURCHASING_REVIEWED']))
    .orderBy(desc(prvs.createdAt));
  const STEP_TEXT = { verify: 'รอ PM ตรวจ', review: 'รอจัดซื้อตรวจกับ PO', approve: 'รอเจ้าของอนุมัติ' } as const;
  const prvItems: InboxItem[] = [];
  for (const prv of openPrvs) {
    const step = prvNextStep(prv);
    if (!step) continue;
    if (prv.requestedBy === actor.id && !canActOnOwnClaim(actor, prv, step)) continue;
    const policy = step === 'verify' ? 'prv.verify' : step === 'review' ? 'prv.review' : 'prv.approve';
    if (!can(actor, policy, { projectId: prv.projectId })) continue;
    prvItems.push({
      id: prv.id,
      number: prv.prvNumber,
      title: `${prv.payeeName} · ${STEP_TEXT[step]}`,
      href: `/prv/${prv.id}`,
      amount: prv.netAmount,
      date: formatThaiDate(prv.createdAt),
    });
  }
  if (prvItems.length > 0) {
    groups.push({ key: 'PRV_TO_ACT', label: 'ใบขอเบิก (PRV) รอฉันตรวจ / อนุมัติ', count: prvItems.length, items: prvItems });
  }

  // 5c2. PO_TO_SPLIT: installment POs approved without installments; finance splits them by %
  if (can(actor, 'po.installments')) {
    const toSplit = await listPosToSplit(db);
    if (toSplit.length > 0) {
      groups.push({
        key: 'PO_TO_SPLIT',
        label: 'PO แบ่งจ่ายหลายงวด รอบัญชีแบ่งงวด (%)',
        count: toSplit.length,
        items: toSplit.map((p) => ({
          id: p.id,
          number: p.number,
          title: p.vendorName ?? '',
          href: `/po/${p.id}`,
          amount: p.gross,
          date: formatThaiDate(p.createdAt),
        })),
      });
    }
  }

  // 5d. GOODS_PO_TO_PAY: goods POs go straight to finance on the PV menu
  const goodsToPay = await listGoodsPosToPay(db, actor);
  if (goodsToPay.length > 0) {
    groups.push({
      key: 'GOODS_PO_TO_PAY',
      label: 'ค่าของตาม PO รอทำจ่าย (PV)',
      count: goodsToPay.length,
      items: goodsToPay.map((g) => ({
        id: g.installmentId ?? g.poId,
        number: g.poNumber,
        title: `${g.vendorName} · ${g.label}`,
        href: '/pv',
        amount: g.amount,
        date: '',
      })),
    });
  }

  // 5e. PO_TO_BILL: credit POs outside a project, or goods POs bought on credit days, received, with no vendor bill yet
  if (can(actor, 'invoice.manage')) {
    const creditGoodsRows = await db
      .select({ id: pos.id })
      .from(pos)
      .where(and(isNotNull(pos.projectId), eq(pos.paymentType, 'CREDIT'), inArray(pos.status, ['APPROVED', 'ORDERED', 'COMPLETED'])));
    const creditGoodsIds = [...(await goodsPoIds(db, creditGoodsRows.map((r) => r.id)))];
    const toBill = await db
      .select({ id: pos.id, number: pos.number, vendorId: pos.vendorId, gross: pos.gross, createdAt: pos.createdAt })
      .from(pos)
      .where(
        and(
          creditGoodsIds.length > 0 ? or(isNull(pos.projectId), inArray(pos.id, creditGoodsIds)) : isNull(pos.projectId),
          eq(pos.paymentType, 'CREDIT'),
          inArray(pos.status, ['APPROVED', 'ORDERED', 'COMPLETED']),
          sql`exists (select 1 from ${receipts} where ${receipts.poId} = ${pos.id} and ${receipts.status} = 'CONFIRMED')`,
          sql`not exists (select 1 from ${invoices} where ${invoices.poId} = ${pos.id} and ${invoices.status} = 'ACTIVE')`,
          sql`not exists (select 1 from ${payables} where ${payables.poId} = ${pos.id} and ${payables.status} <> 'CANCELLED')`,
        ),
      )
      .orderBy(desc(pos.createdAt));
    if (toBill.length > 0) {
      groups.push({
        key: 'PO_TO_BILL',
        label: 'รับของแล้ว รอตั้งหนี้จากบิลผู้ขาย',
        count: toBill.length,
        items: toBill.map((po) => ({
          id: po.id,
          number: po.number,
          title: vendorMap.get(po.vendorId)?.name ?? '',
          href: `/invoices/new?poId=${po.id}`,
          amount: po.gross,
          date: formatThaiDate(po.createdAt),
        })),
      });
    }
  }

  // 5f. PAID_TO_TAX_INVOICE: bought for cash / paid ahead, and the vendor's tax invoice or receipt is not
  // recorded yet for all that was paid: the purchase, stock cost and input VAT wait for it
  if (can(actor, 'invoice.manage')) {
    const paidAhead = await db
      .select({ poId: payables.poId, gross: sql<string>`sum(${payables.gross})` })
      .from(payables)
      .innerJoin(pos, eq(pos.id, payables.poId))
      .where(
        and(
          eq(payables.status, 'PAID'),
          inArray(payables.sourceType, ['PREPAID_REQUEST', 'INSTALLMENT']),
          inArray(pos.status, ['APPROVED', 'ORDERED', 'COMPLETED']),
        ),
      )
      .groupBy(payables.poId);
    const poIdsPaid = paidAhead.map((r) => r.poId).filter((x): x is string => !!x);
    if (poIdsPaid.length > 0) {
      const hired = await hiredWorkPoIds(db, poIdsPaid);
      const billed = await db
        .select({ poId: invoices.poId, gross: sql<string>`sum(${invoices.gross})` })
        .from(invoices)
        .where(and(inArray(invoices.poId, poIdsPaid), eq(invoices.status, 'ACTIVE')))
        .groupBy(invoices.poId);
      const billedBy = new Map(billed.map((b) => [b.poId, D(b.gross)]));
      const waiting = paidAhead.filter((r) => r.poId && !hired.has(r.poId) && D(r.gross).gt(billedBy.get(r.poId) ?? D(0)));
      if (waiting.length > 0) {
        const poRows = await db
          .select({ id: pos.id, number: pos.number, vendorId: pos.vendorId, createdAt: pos.createdAt })
          .from(pos)
          .where(inArray(pos.id, waiting.map((w) => w.poId!)))
          .orderBy(desc(pos.createdAt));
        const owedBy = new Map(waiting.map((w) => [w.poId!, D(w.gross).minus(billedBy.get(w.poId!) ?? D(0))]));
        groups.push({
          key: 'PAID_TO_TAX_INVOICE',
          label: 'จ่ายเงินสดแล้ว รอบันทึกใบกำกับภาษี / ใบเสร็จ',
          count: poRows.length,
          items: poRows.map((po) => ({
            id: po.id,
            number: po.number,
            title: vendorMap.get(po.vendorId)?.name ?? '',
            href: `/invoices/new?poId=${po.id}`,
            amount: owedBy.get(po.id)!.toFixed(2),
            date: formatThaiDate(po.createdAt),
          })),
        });
      }
    }
  }

  // 6. PAYABLES_OPEN
  if (can(actor, 'pv.manage')) {
    // A vendor bill on credit waits here only once its credit days have run out
    const today = bangkokDateString();
    const openPayables = (await db
      .select()
      .from(payables)
      .where(eq(payables.status, 'OPEN'))
      .orderBy(asc(payables.dueDate))).filter((p) => p.sourceType !== 'CREDIT_INVOICE' || p.dueDate <= today);

    if (openPayables.length > 0) {
      groups.push({
        key: 'PAYABLES_OPEN',
        label: 'รายการตั้งหนี้รอทำใบสำคัญจ่าย (PV)',
        count: openPayables.length,
        items: openPayables.map((p) => ({
          id: p.id,
          number: p.sourceType,
          title: `${vendorMap.get(p.vendorId)?.name ?? ''} · ${p.note}`,
          href: `/pv/new?vendorId=${p.vendorId}&payableId=${p.id}`,
          amount: p.gross,
          date: p.dueDate,
        })),
      });
    }
  }

  // 7. PV_TO_APPROVE & 8. PV_TO_PAY, and this user's rejected PVs for group 9
  const allPvs = await db
    .select()
    .from(pvs)
    .where(or(inArray(pvs.status, ['PENDING_APPROVAL', 'APPROVED']), and(eq(pvs.status, 'REJECTED'), eq(pvs.createdBy, actor.id))))
    .orderBy(desc(pvs.createdAt));

  if (can(actor, 'pv.approve')) {
    const pvToApprove = allPvs.filter((pv) => pv.status === 'PENDING_APPROVAL');
    if (pvToApprove.length > 0) {
      groups.push({
        key: 'PV_TO_APPROVE',
        label: 'ใบสำคัญจ่ายรออนุมัติ (PV)',
        count: pvToApprove.length,
        items: pvToApprove.map((pv) => ({
          id: pv.id,
          number: pv.number,
          title: vendorMap.get(pv.vendorId)?.name ?? '',
          href: `/pv/${pv.id}`,
          amount: pv.net,
          date: formatThaiDate(pv.createdAt),
        })),
      });
    }
  }

  if (can(actor, 'pv.pay')) {
    const pvToPay = allPvs.filter((pv) => pv.status === 'APPROVED');
    if (pvToPay.length > 0) {
      groups.push({
        key: 'PV_TO_PAY',
        label: 'ใบสำคัญจ่ายอนุมัติแล้ว รอโอนจ่าย',
        count: pvToPay.length,
        items: pvToPay.map((pv) => ({
          id: pv.id,
          number: pv.number,
          title: vendorMap.get(pv.vendorId)?.name ?? '',
          href: `/pv/${pv.id}`,
          amount: pv.net,
          date: formatThaiDate(pv.createdAt),
        })),
      });
    }
  }

  // 8b. WHT_TO_ISSUE: paid PVs with tax withheld but no 50 ทวิ (normally issued by itself on payment)
  if (can(actor, 'pv.manage')) {
    const missingCert = await db
      .select()
      .from(pvs)
      .where(and(eq(pvs.status, 'PAID'), gt(pvs.wht, '0'), isNull(pvs.whtCertId)))
      .orderBy(desc(pvs.paidAt));
    if (missingCert.length > 0) {
      groups.push({
        key: 'WHT_TO_ISSUE',
        label: 'PV จ่ายแล้ว รอออก 50 ทวิ',
        count: missingCert.length,
        items: missingCert.map((pv) => ({
          id: pv.id,
          number: pv.number,
          title: vendorMap.get(pv.vendorId)?.name ?? '',
          href: '/exports',
          amount: pv.wht,
          date: pv.paidAt ?? '',
        })),
      });
    }
  }

  // 8c. SO_TO_INVOICE & TI_TO_COLLECT: the sales side, QT → SO → TI → RC
  if (can(actor, 'ar.manage')) {
    const [openSos, openTis] = await Promise.all([
      db
        .select()
        .from(salesDocs)
        .where(
          and(
            eq(salesDocs.kind, 'SO'),
            eq(salesDocs.status, 'ISSUED'),
            sql`not exists (select 1 from ${salesDocs} t where t.source_id = "sales_docs"."id" and t.kind in ('TI', 'STI') and t.status = 'ISSUED')`,
          ),
        )
        .orderBy(desc(salesDocs.docDate)),
      db
        .select({
          doc: salesDocs,
          received: sql<string>`coalesce((select sum(r.total) from ${salesDocs} r where r.source_id = "sales_docs"."id" and r.kind = 'RC' and r.status = 'ISSUED'), 0)`,
        })
        .from(salesDocs)
        .where(and(eq(salesDocs.kind, 'TI'), eq(salesDocs.status, 'ISSUED'), ne(salesDocs.total, '0')))
        .orderBy(asc(salesDocs.docDate)),
    ]);
    if (openSos.length > 0) {
      groups.push({
        key: 'SO_TO_INVOICE',
        label: 'ใบสั่งขาย (SO) รอออกใบกำกับภาษี',
        count: openSos.length,
        items: openSos.map((d) => ({
          id: d.id,
          number: d.number,
          title: d.customerName,
          href: `/sales/sales-orders/${d.id}`,
          amount: d.total,
          date: d.docDate,
        })),
      });
    }
    const unpaid = openTis
      .map((r) => ({ ...r.doc, left: D(r.doc.total).minus(D(r.received ?? 0)) }))
      .filter((d) => d.left.gt(0));
    if (unpaid.length > 0) {
      groups.push({
        key: 'TI_TO_COLLECT',
        label: 'ใบกำกับภาษีรอรับเงิน (ออกใบเสร็จ)',
        count: unpaid.length,
        items: unpaid.map((d) => ({
          id: d.id,
          number: d.number,
          title: d.customerName,
          href: `/sales/tax-invoices/${d.id}`,
          amount: d.left.toFixed(2),
          date: d.dueDate ?? d.docDate,
        })),
      });
    }
  }

  // 8b2. Purchasing: approved POs whose papers have not gone to the แอดมินจัดซื้อ-บัญชี yet
  if (can(actor, 'po.manage')) {
    const { toSend } = await vendorDocsCounts(db);
    if (toSend.length > 0) {
      groups.push({
        key: 'PO_DOCS_TO_SEND',
        label: 'PO อนุมัติแล้ว รอส่งเอกสารให้แอดมิน',
        count: toSend.length,
        items: toSend.map((p) => ({
          id: p.id,
          number: p.number,
          title: p.vendorName,
          href: `/po/${p.id}#send-docs`,
          amount: p.gross,
          date: p.approvedAt ? formatThaiDate(p.approvedAt) : '',
        })),
      });
    }
  }

  // 8c. แอดมินจัดซื้อ-บัญชี: POs whose papers or supplier bill are still to come, bills waiting on accounting,
  // and paid PVs whose proof has not gone to the supplier
  const followsDocs = can(actor, 'vendorDocs.manage');
  const takesBills = can(actor, 'vendorDocs.accept');
  const recordsInvoices = can(actor, 'invoice.manage');
  if (followsDocs || takesBills || recordsInvoices) {
    const docs = await vendorDocsCounts(db);
    if (followsDocs) {
      // A PO waits while its papers are not in; accounting records the supplier's bill itself
      const waiting = docs.poRows.filter((p) => !p.collectedAt);
      if (waiting.length > 0) {
        groups.push({
          key: 'VENDOR_DOCS_TO_FOLLOW',
          label: 'PO รอรับเอกสารจากจัดซื้อ',
          count: waiting.length,
          items: waiting.map((p) => ({
            id: p.id,
            number: p.number,
            title: `${p.vendorName}${p.collectedAt ? '' : p.sentAt ? ' · จัดซื้อส่งเอกสารแล้ว รอรับ' : ' · รอจัดซื้อส่งเอกสาร'}`,
            href: `/vendor-docs?tab=po&q=${encodeURIComponent(p.number)}`,
            amount: p.gross,
            date: p.approvedAt ? formatThaiDate(p.approvedAt) : '',
          })),
        });
      }
      if (docs.proofs.length > 0) {
        groups.push({
          key: 'PROOF_TO_SEND',
          label: 'จ่ายเงินแล้ว รอส่งหลักฐานการชำระเงินให้ซัพพลายเออร์',
          count: docs.proofs.length,
          items: docs.proofs.map((pv) => ({
            id: pv.id,
            number: pv.number,
            title: pv.vendorName,
            href: `/vendor-docs?tab=proof&q=${encodeURIComponent(pv.number)}`,
            amount: pv.net,
            date: pv.paidAt ? formatThaiDate(pv.paidAt) : '',
          })),
        });
      }
    }
    // The admin took the papers in: the PO goes on to accounting to record the ใบแจ้งหนี้ / วางบิล
    // (skip POs already listed above as received on credit or paid in cash)
    if (recordsInvoices) {
      const listed = new Set(
        groups.filter((g) => g.key === 'PO_TO_BILL' || g.key === 'PAID_TO_TAX_INVOICE').flatMap((g) => g.items.map((i) => i.id)),
      );
      const toInvoice = docs.toInvoice.filter((p) => !listed.has(p.id));
      if (toInvoice.length > 0) {
        groups.push({
          key: 'VENDOR_DOCS_TO_INVOICE',
          label: 'แอดมินรับเอกสารแล้ว รอบัญชีบันทึกใบแจ้งหนี้ / วางบิล',
          count: toInvoice.length,
          items: toInvoice.map((p) => ({
            id: p.id,
            number: p.number,
            title: p.vendorName,
            href: `/invoices/new?poId=${p.id}`,
            amount: p.gross,
            date: p.collectedAt ? formatThaiDate(p.collectedAt) : '',
          })),
        });
      }
    }
    if (takesBills && docs.sent.length > 0) {
      groups.push({
        key: 'VENDOR_BILLS_TO_ACCEPT',
        label: 'บิลวางบิลที่แอดมินส่งมา รอบัญชีรับ',
        count: docs.sent.length,
        items: docs.sent.map((b) => ({
          id: b.id,
          number: b.poNumber,
          title: `${b.vendorName} · บิล ${b.billNo || '-'}`,
          href: `/vendor-docs?tab=finance&q=${encodeURIComponent(b.poNumber)}`,
          amount: b.amount,
          date: formatThaiDate(b.billDate),
        })),
      });
    }
  }

  // 9. MY_REJECTED
  const myRejectedPrs = await db
    .select()
    .from(prs)
    .where(and(eq(prs.requestedBy, actor.id), eq(prs.status, 'REJECTED')));
  const myRejectedPos = allPos.filter(
    (po) => po.createdBy === actor.id && po.status === 'REJECTED',
  );
  const myRejectedPvs = allPvs.filter(
    (pv) => pv.createdBy === actor.id && pv.status === 'REJECTED',
  );

  const rejectedItems: InboxItem[] = [
    ...myRejectedPrs.map((p) => ({
      id: p.id,
      number: p.number,
      title: `PR ถูกตีกลับ: ${p.rejectReason ?? ''}`,
      href: `/pr/${p.id}`,
      date: formatThaiDate(p.createdAt),
    })),
    ...myRejectedPos.map((po) => ({
      id: po.id,
      number: po.number,
      title: `PO ถูกตีกลับ: ${po.rejectReason ?? ''}`,
      href: `/po/${po.id}`,
      amount: po.gross,
      date: formatThaiDate(po.createdAt),
    })),
    ...myRejectedPvs.map((pv) => ({
      id: pv.id,
      number: pv.number,
      title: `PV ถูกตีกลับ: ${pv.rejectReason ?? ''}`,
      href: `/pv/${pv.id}`,
      amount: pv.net,
      date: formatThaiDate(pv.createdAt),
    })),
  ];

  if (rejectedItems.length > 0) {
    groups.push({
      key: 'MY_REJECTED',
      label: 'เอกสารของฉันที่ถูกตีกลับ',
      count: rejectedItems.length,
      items: rejectedItems,
    });
  }

  // 10. CLOSE_SHORT_TO_APPROVE
  if (can(actor, 'closeShort.approve')) {
    const pendingCs = await db
      .select({ r: closeShortRequests, poNumber: pos.number })
      .from(closeShortRequests)
      .leftJoin(pos, eq(pos.id, closeShortRequests.poId))
      .where(eq(closeShortRequests.status, 'PENDING'))
      .orderBy(desc(closeShortRequests.createdAt));

    if (pendingCs.length > 0) {
      groups.push({
        key: 'CLOSE_SHORT_TO_APPROVE',
        label: 'คำขอปิดยอดค้างรับรออนุมัติ',
        count: pendingCs.length,
        items: pendingCs.map(({ r, poNumber }) => ({
          id: r.id,
          number: poNumber ?? '',
          title: r.reason,
          href: `/po/${r.poId}`,
          date: formatThaiDate(r.createdAt),
        })),
      });
    }
  }

  return groups;
}
