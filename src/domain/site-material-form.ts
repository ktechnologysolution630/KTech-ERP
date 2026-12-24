import { ITEM_GROUPS } from './item-groups';

/**
 * ลิสต์รายการและรหัสกลุ่ม: the sheet foremen look at while they fill in ใบสั่งวัสดุหน้างาน (src/pdf/site-material-form.tsx
 * draws both). Its items of หมวด อื่น are edited in ตั้งค่า › อัปเดตเอกสาร; group codes and names follow ITEM_GROUPS,
 * the same as the PR form.
 */
export interface SiteFormItem {
  name: string;
  unit: string;
}

/** The items printed under each group code of หมวด อื่น */
export type SiteFormContent = Record<string, SiteFormItem[]>;

/** The groups of หมวด อื่น in the three columns of the sheet, left to right */
export const SITE_FORM_COLUMNS: readonly (readonly string[])[] = [
  ['90-07', '90-03'],
  ['90-02', '90-04'],
  ['90-01', '90-05', '90-06', '90-08'],
];
export const COLUMN_NAMES = ['ซ้าย', 'กลาง', 'ขวา'];

export const SITE_FORM_GROUP_CODES = SITE_FORM_COLUMNS.flat();
export const groupName = (code: string) => ITEM_GROUPS.find((g) => g.code === code)?.name ?? code;

export const MAX_ITEM_NAME = 45;
export const MAX_ITEM_UNIT = 10;

/** Heights in mm: the space for หมวด อื่น at the foot of the sheet, a group's title bar, the padding around its items, and the gap between groups */
const COLUMN_HEIGHT = 132;
const TITLE = 6.4;
const PADDING = 2.4;
export const GROUP_GAP = 2.4;
/** The usual height of an item, and the lowest that still reads well */
const ROW = 4.45;
const MIN_ROW = 3.7;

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

const itemsIn = (content: SiteFormContent, column: number) => SITE_FORM_COLUMNS[column]!.map((code) => content[code]?.length ?? 0);

/** What is left of a column's height for its items */
function heightForItems(content: SiteFormContent, column: number): number {
  const groups = itemsIn(content, column);
  return COLUMN_HEIGHT - groups.length * TITLE - (groups.length - 1) * GROUP_GAP - groups.filter((n) => n > 0).length * PADDING;
}

/** Items that still fit in a column of the sheet; negative when there are too many */
export function roomLeft(content: SiteFormContent, column: number): number {
  return Math.floor(heightForItems(content, column) / MIN_ROW) - itemsIn(content, column).reduce((a, b) => a + b, 0);
}

/** Height of the items in a column, in mm: lower once there are more than fit at the usual height */
export function itemHeight(content: SiteFormContent, column: number): number {
  const count = itemsIn(content, column).reduce((a, b) => a + b, 0);
  return count ? Math.min(ROW, heightForItems(content, column) / count) : ROW;
}
