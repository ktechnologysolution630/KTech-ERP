import { getDb } from '@/db/client';
import { requireUser } from '@/server/auth/current-user';
import { can } from '@/server/policy';
import { listProjects } from '@/server/services/master';
import { listOrderablePrLines, listPrs } from '@/server/services/pr';
import { PR_TYPE_META } from '@/domain/pr-type';
import { formatThaiDate } from '@/domain/thai';
import { listPos } from '@/server/services/po';
import { poStagesFor } from '@/server/services/dept-stage';
import { PoListClient } from './po-list-client';

export default async function PoListPage() {
  const actor = await requireUser();
  const db = await getDb();

  const canOrder = can(actor, 'po.manage');
  const [prs, rawPos, projects, orderable] = await Promise.all([
    listPrs(db, actor, {}),
    listPos(db, actor, {}),
    listProjects(db, actor),
    canOrder ? listOrderablePrLines(db, actor) : Promise.resolve([]),
  ]);
  const stageMap = await poStagesFor(db, rawPos.map((p) => p.id));
  const pos = rawPos.map((p) => ({ ...p, stage: stageMap.get(p.id)! }));

  // Approved PRs that still have lines without a PO: purchasing opens POs from here
  const linesLeft = new Map<string, number>();
  for (const l of orderable) linesLeft.set(l.prId, (linesLeft.get(l.prId) ?? 0) + 1);
  const prsAwaitingPo = prs
    .filter((pr) => linesLeft.has(pr.id))
    .map((pr) => ({
      id: pr.id,
      number: pr.number,
      projectId: pr.projectId,
      projectCode: pr.projectCode,
      projectName: pr.projectName,
      requesterName: pr.requesterName,
      typeLabel: PR_TYPE_META[pr.prType]?.label ?? '',
      linesLeft: linesLeft.get(pr.id) ?? 0,
      date: formatThaiDate(pr.createdAt),
    }));

  // Group by project
  const projectStats = projects.map((prj) => {
    const prList = prs.filter((p) => p.projectId === prj.id);
    const poList = pos.filter((p) => p.projectId === prj.id);
    const totalValue = poList.reduce((sum, p) => sum + Number(p.gross || 0), 0);

    return {
      projectId: prj.id,
      projectCode: prj.code,
      projectName: prj.name,
      prCount: prList.length,
      poCount: poList.length,
      totalDocs: prList.length + poList.length,
      totalValue,
      pos: poList,
    };
  }).filter((p) => p.poCount > 0);

  return (
    <PoListClient
      projectStats={projectStats}
      allPos={pos}
      roles={actor.roles}
      prsAwaitingPo={prsAwaitingPo}
      canDelete={can(actor, 'po.delete')}
    />
  );
}