import { ITEM_GROUPS } from './item-groups';

/**
 * ใบสั่งวัสดุหน้างาน: the paper form foremen fill in (src/pdf/site-material-form.tsx draws it). The things to tick
 * on its second page are edited in ตั้งค่า › อัปเดตเอกสาร; group codes and names follow ITEM_GROUPS, the same as
 * the PR form, and the first page is all blank lines.
 */
export interface SiteFormItem {
  name: string;
  unit: string;
}

/** The items printed under each group code of หมวด อื่น */
export type SiteFormContent = Record<string, SiteFormItem[]>;

/** The two columns of the second page, with the rows each group has on the original form */
export const SITE_FORM_COLUMNS: readonly (readonly { code: string; rows: number }[])[] = [
  [
    { code: '90-07', rows: 15 },
    { code: '90-02', rows: 15 },
  ],
  [
    { code: '90-01', rows: 9 },
    { code: '90-03', rows: 4 },
    { code: '90-04', rows: 5 },
    { code: '90-05', rows: 2 },
    { code: '90-06', rows: 1 },
    { code: '90-08', rows: 4 },
  ],
];

export const SITE_FORM_GROUP_CODES = SITE_FORM_COLUMNS.flat().map((g) => g.code);
export const groupName = (code: string) => ITEM_GROUPS.find((g) => g.code === code)?.name ?? code;

export const MAX_ITEM_NAME = 45;
export const MAX_ITEM_UNIT = 10;

/** Row heights in mm: the usual one, and the lowest that still leaves room to write by hand */
const ROW = 6.9;
const MIN_ROW = 5.4;

const list = (...rows: string[]): SiteFormItem[] =>
  rows.map((r) => {
    const [name, unit = ''] = r.split('|');
    return { name: name!, unit };
  });

/** What the first version of the form prints */
export const DEFAULT_SITE_FORM: SiteFormContent = {
  '90-07': list('รถเข็นปูน|คัน', 'ดอกสว่านเจาะปูน|ดอก', 'ฟองน้ำฉาบปูน|แพ็ค', 'กรวยจราจร|ชิ้น', 'เกรียงฉาบ|อัน', 'ถังปูน|ใบ', 'จอบ / เสียม / พลั่ว|เล่ม', 'ตลับเมตร|อัน', 'ใบเลื่อย|ใบ'),
  '90-02': list('ไม้กวาดดอกหญ้า|ด้าม', 'ไม้กวาดก้านมะพร้าว|ด้าม', 'ใบตัด / ใบเจียร|ใบ', 'ถุงขยะ|แพ็ค', 'ผ้าใบ / พลาสติกคลุม|ผืน', 'เชือก|ม้วน', 'เทปกาว|ม้วน', 'กระดาษทราย|แผ่น', 'เคเบิ้ลไทร์|ถุง'),
  '90-01': list('หมวกนิรภัย|ใบ', 'ถุงมือ|คู่', 'รองเท้าบูท|คู่', 'แว่นตานิรภัย|อัน', 'หน้ากากกันฝุ่น|กล่อง', 'เสื้อสะท้อนแสง|ตัว', 'เข็มขัดนิรภัย|ชุด'),
  '90-03': list('เทปกั้นเขต ขาวแดง|ม้วน', 'ป้ายเตือน / ป้ายความปลอดภัย|ป้าย', 'ไฟกระพริบ|ดวง'),
  '90-04': list('กระดาษ A4|รีม', 'ปากกา|ด้าม', 'แฟ้ม|แฟ้ม', 'หมึกพิมพ์|ตลับ'),
  '90-05': list('หญ้า / ต้นไม้', 'ดินปลูก / ปุ๋ย|ถุง'),
  '90-06': [],
  '90-08': [],
};

export interface SiteFormColumn {
  /** Height of every row in the column, in mm */
  rowHeight: number;
  groups: { code: string; items: SiteFormItem[]; blanks: number }[];
}

const usualRows = (column: number) => SITE_FORM_COLUMNS[column]!.reduce((n, g) => n + g.rows, 0);
const maxRows = (column: number) => Math.floor((usualRows(column) * ROW) / MIN_ROW);

/** Items that still fit in a column of the page; negative when there are too many. An empty group keeps one line. */
export function roomLeft(content: SiteFormContent, column: number): number {
  return maxRows(column) - SITE_FORM_COLUMNS[column]!.reduce((n, g) => n + Math.max(1, content[g.code]?.length ?? 0), 0);
}

/**
 * Fits the items on the page: new items take the place of blank lines, first in the groups with the most of
 * them. When only one blank line is left in each group the rows get lower, and after that the last blanks go.
 */
export function layoutSiteForm(content: SiteFormContent): SiteFormColumn[] {
  return SITE_FORM_COLUMNS.map((column, c) => {
    const groups = column.map(({ code, rows }) => {
      const items = content[code] ?? [];
      return { code, items, blanks: Math.max(1, rows - items.length) };
    });
    // The original leaves งานภูมิทัศน์ without a blank line; one is added only where there is room for it
    const total = () => groups.reduce((n, g) => n + g.items.length + g.blanks, 0);
    const trimTo = (target: number, keep: (g: (typeof groups)[number]) => number) => {
      while (total() > target) {
        const most = groups.filter((g) => g.blanks > keep(g)).sort((a, b) => b.blanks - a.blanks)[0];
        if (!most) return;
        most.blanks--;
      }
    };
    trimTo(usualRows(c), () => 1);
    trimTo(maxRows(c), (g) => (g.items.length ? 0 : 1));
    return { groups, rowHeight: Math.min(ROW, (usualRows(c) * ROW) / total()) };
  });
}
