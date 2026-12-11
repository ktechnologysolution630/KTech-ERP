import Link from 'next/link';
import { ShieldAlert } from 'lucide-react';
import { isMenuKey, MENU_CHECK_FAILED_MESSAGE, MENU_LABELS } from '@/domain/menu';
import { safeReturnPath } from '@/lib/return-path';

export default async function NoAccessPage({ searchParams }: { searchParams: Promise<{ menu?: string; check?: string; retry?: string }> }) {
  const { menu, check, retry } = await searchParams;
  const label = isMenuKey(menu) ? MENU_LABELS[menu] : null;
  if (check === 'failed') {
    // The proxy could not check this user's menus, so it held the page back rather than guess
    const again = safeReturnPath(retry) ?? '/inbox';
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="max-w-md space-y-3 rounded-xl border border-slate-200 bg-white p-8 text-center shadow-xs">
          <ShieldAlert className="mx-auto h-10 w-10 text-amber-500" />
          <h1 className="text-lg font-bold text-slate-900">{MENU_CHECK_FAILED_MESSAGE}</h1>
          <p className="text-sm text-slate-600">ถ้ายังเปิดไม่ได้หลายครั้ง กรุณาแจ้งผู้ดูแลระบบ</p>
          <a href={again} className="inline-block rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">
            ลองเปิด{label ? ` ${label}` : 'หน้านี้'}อีกครั้ง
          </a>
        </div>
      </div>
    );
  }
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <div className="max-w-md space-y-3 rounded-xl border border-slate-200 bg-white p-8 text-center shadow-xs">
        <ShieldAlert className="mx-auto h-10 w-10 text-amber-500" />
        <h1 className="text-lg font-bold text-slate-900">บัญชีนี้ไม่ได้เปิดใช้เมนู{label ? ` ${label}` : 'นี้'}</h1>
        <p className="text-sm text-slate-600">หากต้องใช้งาน กรุณาติดต่อผู้ดูแลระบบเพื่อเปิดเมนูนี้ในหน้าผู้ใช้งาน</p>
        <Link href="/inbox" prefetch={false} className="inline-block rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">
          กลับไปพอร์ทัลของฉัน
        </Link>
      </div>
    </div>
  );
}
