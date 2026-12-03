/**
 * What changed between two versions of a daily report, written the way the form reads,
 * so the edit history can show "หัวข้อ: เดิม → ใหม่" without the old copy of the report.
 */

export interface DailyReportChange {
  label: string;
  before: string;
  after: string;
}

type Weather = 'SUNNY' | 'CLOUDY' | 'RAIN' | 'HEAVY_RAIN' | 'OTHER';
const WEATHER: Record<Weather, string> = { SUNNY: 'แดด', CLOUDY: 'เมฆครึ้ม', RAIN: 'ฝนตก', HEAVY_RAIN: 'ฝนตกหนัก', OTHER: 'อื่นๆ' };

export interface DiffableDailyReport {
  reportDate: string;
  startTime: string | null;
  endTime: string | null;
  weatherMorning: Weather;
  weatherAfternoon: Weather;
  scheduleImpact: boolean;
  scheduleNote: string;
  work: { taskId: string | null; description: string; progressPercent: number | null; outcome?: 'COMPLETED' | 'DELAYED' | null; note: string }[];
  progress: { area: string; taskId: string | null; detail: string; todayPercent: number | null; note: string }[];
  labour: { company: string; workers: number; hours: number }[];
  equipment: { type: string; hours: number }[];
  accident: boolean;
  safetyNote: string;
  visitors: string;
  issues: string;
  summary: string;
}

const time = (t: string | null) => (t ? t.slice(0, 5) : '');
const num = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));
const join = (parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' · ');

/** Lists the fields that differ. `taskName` turns a Gantt task id into the name the user picked. */
export function diffDailyReport(
  before: DiffableDailyReport,
  after: DiffableDailyReport,
  taskName: (id: string) => string = (id) => id,
): DailyReportChange[] {
  const changes: DailyReportChange[] = [];
  const push = (label: string, a: string, b: string) => {
    if (a !== b) changes.push({ label, before: a, after: b });
  };
  const yesNo = (v: boolean, yes: string, no: string) => (v ? yes : no);

  push('วันที่รายงาน', before.reportDate, after.reportDate);
  push('เวลาเริ่มงาน', time(before.startTime), time(after.startTime));
  push('เวลาเลิกงาน', time(before.endTime), time(after.endTime));
  push('สภาพอากาศช่วงเช้า', WEATHER[before.weatherMorning], WEATHER[after.weatherMorning]);
  push('สภาพอากาศช่วงบ่าย', WEATHER[before.weatherAfternoon], WEATHER[after.weatherAfternoon]);
  push('ผลกระทบต่อแผนงาน', yesNo(before.scheduleImpact, 'มีผลกระทบ', 'ไม่มีผลกระทบ'), yesNo(after.scheduleImpact, 'มีผลกระทบ', 'ไม่มีผลกระทบ'));
  push('หมายเหตุผลต่อแผนงาน', before.scheduleNote, after.scheduleNote);

  const work = (w: DiffableDailyReport['work'][number]) =>
    join([
      w.taskId && taskName(w.taskId),
      w.description,
      w.progressPercent !== null && `${num(w.progressPercent)}%`,
      w.outcome === 'COMPLETED' ? 'Completed' : w.outcome === 'DELAYED' ? 'Delayed' : null,
      w.note && `หมายเหตุ ${w.note}`,
    ]);
  const progress = (p: DiffableDailyReport['progress'][number]) =>
    join([
      p.area,
      p.taskId && taskName(p.taskId),
      p.detail,
      p.todayPercent !== null && `ผลงานวันนี้ ${num(p.todayPercent)}%`,
      p.note && `หมายเหตุ ${p.note}`,
    ]);
  const labour = (l: DiffableDailyReport['labour'][number]) => join([l.company, `${l.workers} คน`, `${num(l.hours)} ชม.`]);
  const equipment = (e: DiffableDailyReport['equipment'][number]) => join([e.type, `${num(e.hours)} ชม.`]);

  const lines = <T>(label: string, a: T[], b: T[], text: (x: T) => string) => {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      push(`${label} แถว ${i + 1}`, a[i] ? text(a[i]) : '', b[i] ? text(b[i]) : '');
    }
  };
  lines('สรุปงานประจำวัน', before.work, after.work, work);
  lines('แรงงาน', before.labour, after.labour, labour);
  lines('เครื่องจักร', before.equipment, after.equipment, equipment);

  push('อุบัติเหตุ', yesNo(before.accident, 'มี', 'ไม่มี'), yesNo(after.accident, 'มี', 'ไม่มี'));
  push('บันทึกความปลอดภัย', before.safetyNote, after.safetyNote);
  push('ผู้เยี่ยมชม', before.visitors, after.visitors);
  lines("Today's Overall Progress", before.progress, after.progress, progress);
  push('ปัญหา / อุปสรรค', before.issues, after.issues);
  push('สรุปภาพรวม', before.summary, after.summary);
  return changes;
}
