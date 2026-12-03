import { getDb } from '@/db/client';
import { delegableRoles } from '@/domain/delegation';
import { bangkokDateString } from '@/domain/thai';
import { requireUser } from '@/server/auth/current-user';
import { canSetDelegation, listDelegationPeople, listDelegations, managesAllDelegations } from '@/server/services/delegations';
import { DelegatesClient } from './delegates-client';

export default async function DelegatesPage() {
  const [actor, db] = await Promise.all([requireUser(), getDb()]);
  const mayCreate = canSetDelegation(actor);
  const [rows, people] = await Promise.all([listDelegations(db, actor), mayCreate ? listDelegationPeople(db) : Promise.resolve([])]);
  const all = managesAllDelegations(actor);
  // Whose stand-in may be set: anyone who approves for the owner/admin, otherwise only oneself
  const approvers = people.filter((p) => delegableRoles(p.roles).length > 0 && (all || p.id === actor.id));
  return (
    <DelegatesClient
      rows={rows}
      approvers={approvers.map((p) => ({ id: p.id, name: p.name, roles: delegableRoles(p.roles) }))}
      people={people.map((p) => ({ id: p.id, name: p.name }))}
      meId={actor.id}
      today={bangkokDateString()}
    />
  );
}
