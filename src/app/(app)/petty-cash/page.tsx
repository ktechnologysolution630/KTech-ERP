import { getDb } from '@/db/client';
import { requireUser } from '@/server/auth/current-user';
import { listProjects } from '@/server/services/master';
import { listPettyCashCustodians, listPettyCashFunds } from '@/server/services/petty-cash';
import { PettyCashClient } from './petty-cash-client';

export default async function PettyCashPage() {
  const actor = await requireUser();
  const db = await getDb();
  const data = await listPettyCashFunds(db, actor);
  const [projects, custodians] = data.permissions.manage ? await Promise.all([listProjects(db, actor), listPettyCashCustodians(db)]) : [[], []];
  return (
    <PettyCashClient
      data={data}
      currentUserId={actor.id}
      projects={projects.map((p) => ({ id: p.id, label: `${p.code} - ${p.name}` }))}
      custodians={custodians.map((u) => ({ id: u.id, label: u.name }))}
    />
  );
}
