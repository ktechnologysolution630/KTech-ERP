import { notFound, redirect } from 'next/navigation';
import { getDb } from '@/db/client';
import { DomainError } from '@/domain/errors';
import { requireUser } from '@/server/auth/current-user';
import { pettyCashClaimFundId } from '@/server/services/petty-cash';

/** A claim opens on its fund's page, where its expenses and the buttons are */
export default async function PettyCashClaimPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireUser();
  let fundId: string;
  try {
    fundId = await pettyCashClaimFundId(await getDb(), actor, id);
  } catch (err) {
    if (err instanceof DomainError && (err.status === 404 || err.status === 403)) notFound();
    throw err;
  }
  redirect(`/petty-cash/${fundId}#claim-${id}`);
}
