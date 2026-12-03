import Link from 'next/link';
import { getDb } from '@/db/client';
import { requireUser } from '@/server/auth/current-user';
import { can } from '@/server/policy';
import { previewSystemReset, SYSTEM_RESET_CONFIRM } from '@/server/services/system-reset';
import { ResetForm } from './reset-form';

/** The owner or admin ticks which kinds of documents go, and whether their running numbers start again */
export default async function SystemResetPage() {
  const actor = await requireUser();
  if (!can(actor, 'data.delete')) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">
        หน้านี้สำหรับผู้ดูแลระบบหรือเจ้าของเท่านั้น
      </div>
    );
  }
  const db = await getDb();
  const preview = await previewSystemReset(db, actor);

  return (
    <div className="max-w-2xl space-y-4 text-sm">
      <Link href="/settings" className="text-xs text-slate-500 hover:text-slate-800">
        ← ตั้งค่าบริษัท
      </Link>
      <div>
        <h1 className="text-xl font-bold text-slate-900">ล้างข้อมูลทั้งระบบ</h1>
        <p className="text-xs text-slate-500">ติ๊กเลือกเอกสารที่จะลบ จะลบทั้งหมดหรือบางชนิดก็ได้ เช่น ก่อนเริ่มใช้งานจริง</p>
      </div>

      <ResetForm preview={preview} confirmWords={SYSTEM_RESET_CONFIRM}>
        <section className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-900">
          <h2 className="text-sm font-bold">ไม่ถูกลบ ไม่ว่าจะติ๊กอะไร</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>BOQ ทุกฉบับ (รวมโครงการที่ BOQ สังกัด แผนงาน งวดงาน และงานถอดแบบ)</li>
            <li>ซัพพลายเออร์</li>
            <li>ทะเบียนสินค้า และรายการสินค้าในคลัง</li>
            <li>ผู้ใช้งาน เจ้าของ ผู้ดูแลระบบ สิทธิ์ และลายเซ็น</li>
            <li>ลูกค้า บัญชีเงินสด/ธนาคาร หมวดบัญชี ทะเบียนทรัพย์สิน/รถ หน่วยนับ ประกาศ ตั้งค่าบริษัทและแบบฟอร์ม</li>
            <li>เลขรหัสของข้อมูลที่ยังอยู่ (BOQ รหัสโครงการ รหัสซัพพลายเออร์ รหัสสินค้า รหัสทรัพย์สิน) นับต่อ เพื่อไม่ให้เลขซ้ำ</li>
          </ul>
        </section>
      </ResetForm>
    </div>
  );
}
