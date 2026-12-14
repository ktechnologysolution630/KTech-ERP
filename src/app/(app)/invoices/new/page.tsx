import { getDb } from '@/db/client';
import { bangkokDateString } from '@/domain/thai';
import { requireUser } from '@/server/auth/current-user';
import { listPoBillingInfo } from '@/server/services/invoice';
import { listPos } from '@/server/services/po';
import { getBillPrefill } from '@/server/services/vendor-docs';
import { InvoiceForm } from './invoice-form';

export default async function NewInvoicePage({
  searchParams,
}: {
  searchParams: Promise<{ poId?: string; billId?: string }>;
}) {
  const sp = await searchParams;
  const actor = await requireUser();
  const db = await getDb();
  const allPos = await listPos(db, actor);
  const validPos = allPos.filter(
    (p) => p.status === 'APPROVED' || p.status === 'ORDERED' || p.status === 'COMPLETED',
  );
  const billing = await listPoBillingInfo(db, actor, validPos.map((p) => p.id));
  // Opened from รับบิล on ติดตามเอกสาร / วางบิล: the admin's bill fills the form in
  const fromBill = sp.billId && sp.poId ? await getBillPrefill(db, actor, sp.billId, sp.poId) : null;

  return (
    <div className="max-w-xl space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">
          บันทึกใบแจ้งหนี้ / ใบกำกับภาษี (วางบิล)
        </h1>
        <p className="text-xs text-slate-600">
          PO เครดิต: รับของก่อนจึงวางบิลได้ ระบบตั้งเจ้าหนี้และคำนวณวันครบกำหนดจ่ายให้ · PO เงินสด: บันทึกใบกำกับภาษี/ใบเสร็จที่ได้หลังจ่ายเงิน เพื่อลงต้นทุนและภาษีซื้อ
        </p>
      </div>

      <InvoiceForm
        pos={validPos.map((p) => ({
          id: p.id,
          number: p.number,
          vendorName: p.vendorName,
          gross: String(p.gross),
          // The PO's own VAT rate, so the bill's VAT fills itself in (0 for a PO without VAT)
          vatRate: Number(p.beforeVat) > 0 ? Math.round((Number(p.vat) / Number(p.beforeVat)) * 100) : 0,
        }))}
        billing={billing}
        initialPoId={sp.poId ?? ''}
        fromBill={fromBill}
        today={bangkokDateString()}
      />
    </div>
  );
}
