import { DEPT_META, DEPTS, stageColor, type Dept, type DeptStage } from '@/domain/dept-stage';

/** "รอ <ฝ่าย> <ทำอะไร>" in the colour of the department the work waits on */
export function DeptStageBadge({ stage }: { stage: DeptStage }) {
  return (
    <span
      title={`อยู่ที่: ${DEPT_META[stage.dept].label}`}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium ${stageColor(stage)}`}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${DEPT_META[stage.dept].dot}`} aria-hidden />
      {stage.label}
    </span>
  );
}

/** Chips: ทั้งหมด + one per department that has documents in the list, with counts */
export function DeptFilterChips({
  stages,
  value,
  onChange,
}: {
  stages: DeptStage[];
  value: Dept | 'ALL';
  onChange: (v: Dept | 'ALL') => void;
}) {
  const counts = new Map<Dept, number>();
  for (const s of stages) counts.set(s.dept, (counts.get(s.dept) ?? 0) + 1);
  const chip = (active: boolean) =>
    `inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition ${
      active ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
    }`;
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="กรองตามฝ่ายที่รอ">
      <span className="mr-1 text-[11px] font-medium text-slate-500">รอฝ่ายไหน:</span>
      <button type="button" className={chip(value === 'ALL')} onClick={() => onChange('ALL')} aria-pressed={value === 'ALL'}>
        ทั้งหมด <span className="opacity-70">{stages.length}</span>
      </button>
      {DEPTS.filter((d) => counts.has(d)).map((d) => (
        <button key={d} type="button" className={chip(value === d)} onClick={() => onChange(d)} aria-pressed={value === d}>
          <span className={`h-1.5 w-1.5 rounded-full ${DEPT_META[d].dot}`} aria-hidden />
          {DEPT_META[d].filterLabel} <span className="opacity-70">{counts.get(d)}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * The same chips for server-rendered lists: each chip is a link that sets ?dept=. `selected` is the
 * page's resolved choice (see resolveDeptParam).
 */
export function DeptFilterLinks({
  stages,
  selected,
  basePath,
}: {
  stages: DeptStage[];
  selected: Dept | 'ALL';
  basePath: string;
}) {
  const counts = new Map<Dept, number>();
  for (const s of stages) counts.set(s.dept, (counts.get(s.dept) ?? 0) + 1);
  const chip = (active: boolean) =>
    `inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition ${
      active ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
    }`;
  return (
    <nav className="flex flex-wrap items-center gap-1.5" aria-label="กรองตามฝ่ายที่รอ">
      <span className="mr-1 text-[11px] font-medium text-slate-500">รอฝ่ายไหน:</span>
      <a href={`${basePath}?dept=ALL`} className={chip(selected === 'ALL')} aria-current={selected === 'ALL' ? 'page' : undefined}>
        ทั้งหมด <span className="opacity-70">{stages.length}</span>
      </a>
      {DEPTS.filter((d) => counts.has(d)).map((d) => (
        <a key={d} href={`${basePath}?dept=${d}`} className={chip(selected === d)} aria-current={selected === d ? 'page' : undefined}>
          <span className={`h-1.5 w-1.5 rounded-full ${DEPT_META[d].dot}`} aria-hidden />
          {DEPT_META[d].filterLabel} <span className="opacity-70">{counts.get(d)}</span>
        </a>
      ))}
    </nav>
  );
}
