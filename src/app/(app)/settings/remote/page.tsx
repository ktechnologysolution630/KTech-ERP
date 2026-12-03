import { requireUser } from '@/server/auth/current-user';
import { can } from '@/server/policy';
import { RemoteClient } from './remote-client';

export const metadata = { title: 'รีโมตช่วยเหลือ' };

/**
 * Remote support viewer (see src/domain/remote-desk.ts). Admins and owners only: it controls
 * another person's computer. The relay is built into this site; KDESK_RELAY_URL points at an outside one instead.
 */
export default async function RemotePage() {
  const actor = await requireUser();
  if (!can(actor, 'settings.manage')) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">
        หน้านี้สำหรับผู้ดูแลระบบหรือเจ้าของเท่านั้น
      </div>
    );
  }
  return <RemoteClient relayOverride={process.env.KDESK_RELAY_URL ?? ''} viewerName={actor.name} />;
}
