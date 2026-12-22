import { STOCK_CATEGORIES, type StockCategory } from './stock';

/** Last group of every category, for things none of its other groups cover */
export const UNSORTED_GROUP = 'อื่นๆ';

/**
 * Item groups under each work category. Item codes are CC-GG-NNN (category, group, running number),
 * so 10-02-004 is in group 10-02. อื่นๆ is numbered 99, clear of groups added later (90-08 came first).
 */
export const ITEM_GROUPS: readonly { code: string; category: StockCategory; name: string }[] = [
  { code: '10-01', category: 'งานโครงสร้าง', name: 'ปูนซีเมนต์และคอนกรีต' },
  { code: '10-02', category: 'งานโครงสร้าง', name: 'เหล็กเสริม' },
  { code: '10-03', category: 'งานโครงสร้าง', name: 'เหล็กรูปพรรณ' },
  { code: '10-04', category: 'งานโครงสร้าง', name: 'ไม้แบบ นั่งร้าน และค้ำยัน' },
  { code: '10-05', category: 'งานโครงสร้าง', name: 'เสาเข็มและงานฐานราก' },
  { code: '10-06', category: 'งานโครงสร้าง', name: 'มวลรวมและดินถม' },
  { code: '10-07', category: 'งานโครงสร้าง', name: 'น้ำยาและสารผสมคอนกรีต' },
  { code: '10-08', category: 'งานโครงสร้าง', name: 'อุปกรณ์ยึดและงานโครงสร้างอื่น' },
  { code: '10-99', category: 'งานโครงสร้าง', name: UNSORTED_GROUP },
  { code: '20-01', category: 'งานสถาปัตยกรรม', name: 'งานผนังก่อ' },
  { code: '20-02', category: 'งานสถาปัตยกรรม', name: 'งานฉาบและผิวผนัง' },
  { code: '20-03', category: 'งานสถาปัตยกรรม', name: 'งานพื้นและวัสดุปู' },
  { code: '20-04', category: 'งานสถาปัตยกรรม', name: 'งานฝ้าเพดาน' },
  { code: '20-05', category: 'งานสถาปัตยกรรม', name: 'งานหลังคา' },
  { code: '20-06', category: 'งานสถาปัตยกรรม', name: 'ประตูและหน้าต่าง' },
  { code: '20-07', category: 'งานสถาปัตยกรรม', name: 'งานสีและเคลือบผิว' },
  { code: '20-08', category: 'งานสถาปัตยกรรม', name: 'งานตกแต่งและอุปกรณ์ประกอบ' },
  { code: '20-99', category: 'งานสถาปัตยกรรม', name: UNSORTED_GROUP },
  { code: '30-01', category: 'งานสุขาภิบาล', name: 'ท่อและข้อต่อน้ำดี' },
  { code: '30-02', category: 'งานสุขาภิบาล', name: 'ท่อน้ำทิ้งและระบายน้ำ' },
  { code: '30-03', category: 'งานสุขาภิบาล', name: 'สุขภัณฑ์' },
  { code: '30-04', category: 'งานสุขาภิบาล', name: 'ก๊อกน้ำ วาล์ว และอุปกรณ์' },
  { code: '30-05', category: 'งานสุขาภิบาล', name: 'ปั๊มน้ำและถังเก็บน้ำ' },
  { code: '30-06', category: 'งานสุขาภิบาล', name: 'ระบบบำบัดน้ำเสีย' },
  { code: '30-99', category: 'งานสุขาภิบาล', name: UNSORTED_GROUP },
  { code: '40-01', category: 'งานระบบไฟฟ้าและสื่อสาร', name: 'สายไฟฟ้า' },
  { code: '40-02', category: 'งานระบบไฟฟ้าและสื่อสาร', name: 'ท่อร้อยสายและรางสาย' },
  { code: '40-03', category: 'งานระบบไฟฟ้าและสื่อสาร', name: 'ตู้ควบคุมและอุปกรณ์ตัดตอน' },
  { code: '40-04', category: 'งานระบบไฟฟ้าและสื่อสาร', name: 'สวิตช์และเต้ารับ' },
  { code: '40-05', category: 'งานระบบไฟฟ้าและสื่อสาร', name: 'ดวงโคมและหลอดไฟ' },
  { code: '40-06', category: 'งานระบบไฟฟ้าและสื่อสาร', name: 'ระบบสื่อสารและเครือข่าย' },
  { code: '40-07', category: 'งานระบบไฟฟ้าและสื่อสาร', name: 'ระบบความปลอดภัยและแจ้งเหตุ' },
  { code: '40-08', category: 'งานระบบไฟฟ้าและสื่อสาร', name: 'ระบบไฟฟ้ากำลังและพลังงาน' },
  { code: '40-99', category: 'งานระบบไฟฟ้าและสื่อสาร', name: UNSORTED_GROUP },
  { code: '50-01', category: 'งานระบบปรับอากาศ', name: 'เครื่องปรับอากาศ' },
  { code: '50-02', category: 'งานระบบปรับอากาศ', name: 'ท่อน้ำยาและท่อน้ำทิ้ง' },
  { code: '50-03', category: 'งานระบบปรับอากาศ', name: 'ฉนวนและวัสดุหุ้มท่อ' },
  { code: '50-04', category: 'งานระบบปรับอากาศ', name: 'ท่อลมและหัวจ่ายลม' },
  { code: '50-05', category: 'งานระบบปรับอากาศ', name: 'ระบบระบายอากาศ' },
  { code: '50-06', category: 'งานระบบปรับอากาศ', name: 'อุปกรณ์ติดตั้งและน้ำยาทำความเย็น' },
  { code: '50-99', category: 'งานระบบปรับอากาศ', name: UNSORTED_GROUP },
  { code: '60-01', category: 'ครุภัณฑ์', name: 'ครุภัณฑ์สำนักงาน (เฟอร์นิเจอร์)' },
  { code: '60-02', category: 'ครุภัณฑ์', name: 'ครุภัณฑ์คอมพิวเตอร์' },
  { code: '60-03', category: 'ครุภัณฑ์', name: 'ครุภัณฑ์โฆษณาและเผยแพร่' },
  { code: '60-04', category: 'ครุภัณฑ์', name: 'ครุภัณฑ์งานบ้านงานครัว' },
  { code: '60-05', category: 'ครุภัณฑ์', name: 'ครุภัณฑ์ก่อสร้างและเครื่องมือช่าง' },
  { code: '60-06', category: 'ครุภัณฑ์', name: 'ครุภัณฑ์ยานพาหนะและขนส่ง' },
  { code: '60-07', category: 'ครุภัณฑ์', name: 'ครุภัณฑ์ความปลอดภัย' },
  { code: '60-99', category: 'ครุภัณฑ์', name: UNSORTED_GROUP },
  { code: '80-01', category: 'งานเตรียมการ', name: 'ที่พักคนงานและสิ่งอำนวยความสะดวกชั่วคราว' },
  { code: '80-02', category: 'งานเตรียมการ', name: 'สำนักงานสนามและโรงเก็บวัสดุชั่วคราว' },
  { code: '80-03', category: 'งานเตรียมการ', name: 'ไฟฟ้าและประปาชั่วคราว' },
  { code: '80-04', category: 'งานเตรียมการ', name: 'รั้วชั่วคราวและทางเข้าออกหน้างาน' },
  { code: '80-99', category: 'งานเตรียมการ', name: UNSORTED_GROUP },
  { code: '90-01', category: 'อื่น', name: 'อุปกรณ์ป้องกันอันตรายส่วนบุคคล (PPE)' },
  { code: '90-02', category: 'อื่น', name: 'วัสดุสิ้นเปลืองหน้างาน' },
  { code: '90-03', category: 'อื่น', name: 'งานชั่วคราวและป้าย' },
  { code: '90-04', category: 'อื่น', name: 'เครื่องเขียนและวัสดุสำนักงาน' },
  { code: '90-05', category: 'อื่น', name: 'งานภูมิทัศน์' },
  { code: '90-07', category: 'อื่น', name: 'อุปกรณ์ช่าง' },
  { code: '90-06', category: 'อื่น', name: 'บริการและค่าใช้จ่ายอื่น' },
  { code: '90-08', category: 'อื่น', name: UNSORTED_GROUP },
];

/** Groups offered once a category is chosen */
export const groupsOfCategory = (category: string | null | undefined) => ITEM_GROUPS.filter((g) => g.category === category);

/** Group key of a code: "10-03" for 10-03-007 and for 10-003-274 alike; '' for other codes */
function groupKeyOf(code: string | null | undefined): string {
  const m = /^(\d{1,3})-(\d{1,3})(?:-|$)/.exec((code ?? '').trim());
  return m ? `${m[1]!.padStart(2, '0').slice(-2)}-${String(Number(m[2])).padStart(2, '0')}` : '';
}

/** Group an item code falls in; undefined for codes that do not follow CC-GG-NNN (10-003-274 counts as group 10-03) */
export function groupOfItemCode(code: string | null | undefined) {
  const key = groupKeyOf(code);
  return key ? ITEM_GROUPS.find((g) => g.code === key) : undefined;
}

/**
 * Next free code in a group, after the highest code the register already has there, written the
 * way the register writes it: 10-03-007 → 10-03-008, 10-003-274 → 10-003-275. A group with no
 * codes yet starts at CC-GG-001.
 */
export function nextItemCodeInGroup(codes: readonly string[], groupCode: string): string {
  let best: { head: string; num: number; width: number } | null = null;
  for (const raw of codes) {
    const code = raw.trim();
    if (groupKeyOf(code) !== groupCode) continue;
    const m = /^(\d{1,3}-\d{1,3})-(\d+)$/.exec(code);
    if (!m) continue;
    const num = Number(m[2]);
    if (!best || num > best.num) best = { head: m[1]!, num, width: m[2]!.length };
  }
  if (!best) return `${groupCode}-001`;
  const next = best.num + 1;
  return `${best.head}-${String(next).padStart(best.width, '0')}`;
}

/** Category and group to put on a line for a picked item: its code decides, else its own category */
export function classifyItem(item: { code: string; category?: string | null }): { category: StockCategory | ''; group: string } {
  const group = groupOfItemCode(item.code);
  if (group) return { category: group.category, group: group.name };
  const own = STOCK_CATEGORIES.find((c) => c === item.category);
  return { category: own ?? '', group: '' };
}
