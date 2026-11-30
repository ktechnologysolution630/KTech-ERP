import { KeyRound } from 'lucide-react';
import { getDb } from '@/db/client';
import { requireUser } from '@/server/auth/current-user';
import {
  canManageVault,
  canOpenVault,
  listVaultCandidates,
  listVaultEntries,
  listVaultLog,
  listVaultMembers,
} from '@/server/services/vault';
import { VaultClient } from './vault-client';

export default async function VaultPage() {
  const actor = await requireUser();
  const db = await getDb();
  if (!(await canOpenVault(db, actor))) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="max-w-md space-y-3 rounded-xl border border-slate-200 bg-white p-8 text-center shadow-xs">
          <KeyRound className="mx-auto h-10 w-10 text-amber-500" />
          <h1 className="text-lg font-bold text-slate-900">ยังไม่ได้รับสิทธิ์เปิดคลังรหัสผ่าน</h1>
          <p className="text-sm text-slate-600">ขอสิทธิ์ได้จากผู้ดูแลระบบ</p>
        </div>
      </div>
    );
  }
  const manager = canManageVault(actor);
  const [entries, members, candidates, log] = await Promise.all([
    listVaultEntries(db, actor),
    manager ? listVaultMembers(db, actor) : Promise.resolve([]),
    manager ? listVaultCandidates(db, actor) : Promise.resolve([]),
    manager ? listVaultLog(db, actor) : Promise.resolve([]),
  ]);
  return <VaultClient entries={entries} manager={manager} members={members} candidates={candidates} log={log} />;
}
