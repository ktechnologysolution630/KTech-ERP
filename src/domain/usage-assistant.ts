import type { Role } from '@/db/schema';

/**
 * Usage assistant: the floating "ถามวิธีใช้งาน" chat answers from the user manual
 * (docs/ktec-usage-guide.html) with no AI service. The manual is split into topics (each how-to
 * card, each tip, each section intro), and a question is matched to topics by Thai character
 * n-grams, so it works without word segmentation. No I/O here.
 */

export interface GuideTopic {
  id: string;
  /** Manual section the topic sits in, e.g. จัดซื้อ → รับของ → จ่ายเงิน */
  section: string;
  title: string;
  /** Menu path from the card's "where" line, e.g. จัดซื้อ / สั่งซื้อ › ใบสั่งซื้อ */
  where: string;
  /** Lines to show; **bold** and [[ปุ่ม]] markers kept for the chat to render */
  lines: string[];
  /** Positions the manual marks for this topic (empty = everyone) */
  roles: string[];
  /** The next step of the same work line, when the topic is one card of a sequence */
  nextId?: string;
}

export interface GuideMatch {
  topic: GuideTopic;
  score: number;
}

export const MAX_QUESTION_CHARS = 300;

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rarr: '→', larr: '←', rsaquo: '›',
  middot: '·', ndash: '–', mdash: '—', times: '×', hellip: '…',
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/** Inline HTML → one line of text with **bold** and [[button]] markers */
function inlineText(html: string): string {
  const s = html
    .replace(/<b class="btn">([\s\S]*?)<\/b>/gi, (_, t: string) => `[[${stripTags(t)}]]`)
    .replace(/<(b|strong)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, t: string) => `**${stripTags(t)}**`)
    .replace(/<br\s*\/?>/gi, ' ');
  return stripTags(s);
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Text lines of a block: list items and paragraphs, each its own line */
function blockLines(html: string): string[] {
  const lines: string[] = [];
  const re = /<(li|p|td)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    // A list item that holds a nested list is read through its children
    if (/<(ul|ol)\b/i.test(m[2]!)) continue;
    const t = inlineText(m[2]!);
    if (t) lines.push(t);
  }
  return lines;
}

const rolesOf = (attr: string | undefined) => (attr ? attr.split(/\s+/).filter((r) => r && r !== 'ALL') : []);

/** Splits the manual HTML into topics the assistant can show */
export function parseGuide(html: string): GuideTopic[] {
  const topics: GuideTopic[] = [];
  const sectionRe = /<section\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/section>/gi;
  let sec: RegExpExecArray | null;
  while ((sec = sectionRe.exec(html))) {
    const secId = sec[1]!;
    let body = sec[2]!.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, '');
    const h2 = /<h2\b[^>]*>([\s\S]*?)<\/h2>/i.exec(body);
    const section = h2 ? stripTags(h2[1]!) : secId;

    // Tips: <li data-roles><b>title</b>text</li>, each a topic of its own
    const tipRe = /<li\b[^>]*data-roles="([^"]*)"[^>]*>\s*<b>([\s\S]*?)<\/b>([\s\S]*?)<\/li>/gi;
    body = body.replace(tipRe, (_, roles: string, title: string, rest: string) => {
      const text = inlineText(rest);
      if (text) {
        topics.push({ id: `${secId}-${topics.length}`, section, title: stripTags(title), where: '', lines: [text], roles: rolesOf(roles) });
      }
      return '';
    });

    // How-to cards and sub-headings: from each h3 to the next one
    let lastCard: GuideTopic | null = null;
    const h3s = [...body.matchAll(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi)];
    const introEnd = h3s.length ? h3s[0]!.index! : body.length;
    const intro = blockLines(body.slice(h2 ? h2.index! + h2[0].length : 0, introEnd));
    if (h2 && intro.length) {
      topics.push({ id: `${secId}-intro`, section, title: section, where: '', lines: intro, roles: [] });
    }
    h3s.forEach((h, i) => {
      const start = h.index! + h[0].length;
      const end = i + 1 < h3s.length ? h3s[i + 1]!.index! : body.length;
      const chunk = body.slice(start, end);
      const before = body.slice(Math.max(0, h.index! - 300), h.index!);
      const roleAttr = [...before.matchAll(/data-roles="([^"]*)"/g)].pop()?.[1];
      const whereMatch = /<span class="where">([\s\S]*?)<\/span>/i.exec(chunk);
      const lines = blockLines(chunk.replace(/<div class="meta">[\s\S]*?<\/div>/i, ''));
      const title = stripTags(h[1]!);
      if (!title || (!lines.length && !whereMatch)) return;
      const isCard = /class="card"[^>]*>\s*(<div class="card-title">[\s\S]*)?$/.test(before);
      const topic: GuideTopic = {
        id: `${secId}-${topics.length}`,
        section,
        title,
        where: whereMatch ? stripTags(whereMatch[1]!) : '',
        lines,
        roles: rolesOf(roleAttr),
      };
      // Cards one after another in a section are the steps of one work line
      if (isCard && lastCard) lastCard.nextId = topic.id;
      lastCard = isCard ? topic : null;
      topics.push(topic);
    });
  }
  return topics;
}

/** Words people type that the manual writes another way */
const SYNONYMS: [RegExp, string][] = [
  [/รอฝ่ายไหน|ค้าง(อยู่)?ที่(ใคร|ฝ่ายไหน)|อยู่ที่(ใคร|ฝ่ายไหน)|ถึงไหนแล้ว|ป้ายสถานะ|สีป้าย|สถานะ.*(ฝ่าย|สี)/i, 'ป้ายสถานะบอกว่าเอกสารรอฝ่ายไหน'],
  [/magic ?wand|ไม้กายสิทธิ์|snap|สแนป|ดูด(จุด|เข้า)|หาขอบห้อง|คลิก(ใน)?ห้อง|วัดห้อง|เส้นทั้งแนว/i, 'ถอดแบบ BOQ Snap ดูดจุดเข้าเส้นแบบ ไม้กายสิทธิ์หาขอบห้องให้'],
  [/รีโมท|remote|anydesk|teamviewer|ควบคุมเครื่อง|ช่วยเครื่อง|คัดลอก ?(id|รหัส)/i, 'รีโมตช่วยเหลือ'],
  [/เครดิต\s*\d+\s*วัน|ครบกำหนด(จ่าย)?|ยังไม่ครบเครดิต/i, 'PO ค่าของแบบเครดิต รอครบกำหนด รอทำจ่าย'],
  [/((pr|ใบขอซื้อ).*(อนุมัติแล้ว|ไปอยู่ไหน|ไปไหน|หาไม่เจอ))|รอเปิด ?po/i, 'ใบขอซื้ออนุมัติแล้วขึ้นในหน้าใบสั่งซื้อ PO ทันที กล่องรอเปิด PO'],
  [/(ไม่|ซ่อน|เอา.*ออก|ไม่ให้).*(พิมพ์|ปริ้น|print|pdf|โชว์)|ช่อง.*(พิมพ์|pdf)|quotation|contact delivery/i, 'เลือกช่องที่พิมพ์ในฟอร์ม PO / PR แบบฟอร์มเอกสาร'],
  [/\bpo\b/i, 'ใบสั่งซื้อ'],
  [/\bpr\b/i, 'ใบขอซื้อ'],
  [/\bprv\b/i, 'ใบขอเบิกเงิน ใบสั่งจ่ายเงิน'],
  [/\bpv\b/i, 'ใบสำคัญจ่าย'],
  [/\bgrn\b|รับสินค้า/i, 'รับของ'],
  [/\bqt\b/i, 'ใบเสนอราคา'],
  [/\bso\b/i, 'ใบสั่งขาย'],
  [/\bti\b|ใบกำกับ/i, 'ใบกำกับภาษี'],
  [/\brc\b/i, 'ใบเสร็จรับเงิน'],
  [/\bboq\b/i, 'BOQ ถอดแบบ'],
  [/\bvo\b/i, 'งานเพิ่ม/ลด'],
  [/\baj\b/i, 'ปรับยอดสต็อก'],
  [/\bwht\b|หัก ณ ที่จ่าย/i, '50 ทวิ หัก ณ ที่จ่าย'],
  [/\bvat\b/i, 'ภาษีมูลค่าเพิ่ม VAT'],
  [/รหัสผ่าน|password|ล็อกอิน|login/i, 'เข้าสู่ระบบ รหัสผ่าน'],
  [/อนุมัติแทน|ลาพัก|ลางาน|ลาป่วย|ตอนลา|ช่วงลา|ไม่อยู่|ไม่มา|รักษาการ|มอบหมาย|delegate/i, 'ตั้งผู้อนุมัติแทน ผู้อนุมัติแทน ช่วงลา ไม่อยู่'],
  [/อนุมัติ|approve/i, 'อนุมัติ K Tec Approve'],
  [/ลายเซ็น|เซ็น/i, 'ลายเซ็น'],
  [/สต๊อก|stock/i, 'สต็อก'],
  [/ซื้อของ|สั่งของ/i, 'ใบขอซื้อ ใบสั่งซื้อ'],
  [/เบิกเงิน|ขอเงิน/i, 'ใบขอเบิกเงิน เงินทดรองจ่าย'],
  [/ผู้ใช้|user|พนักงานใหม่|บัญชีผู้ใช้/i, 'ผู้ใช้งาน'],
  [/พิมพ์|print/i, 'พิมพ์ PDF'],
  [/excel|csv|ส่งออก|export/i, 'Export Excel CSV'],
  [/ลบ|delete/i, 'ลบ ยกเลิก'],
  // Features added after the assistant shipped (PR #133–#154)
  [/ค่าแรง|ค่าช่าง|จ่ายช่าง|จ้างช่าง/i, 'รับ PO ค่าแรงช่าง ขอเบิกเงิน (PRV) งวด'],
  [/ช่าง\s*2\s*ชุด|สองชุด|ชื่องานซ้ำ|งวดซ้ำ|แบ่งยอด/i, 'งวดงานชื่อซ้ำหักจากงวดเดิม หักยอดจากงวด'],
  [/แบ่งงวด|หลายงวด|แบ่งจ่าย/i, 'บัญชีเป็นคนแบ่งงวดจ่าย (%) ใน PO'],
  [/ล่วงหน้า|prepaid/i, 'จ่ายล่วงหน้า งวดรอเบิก'],
  [/ค่าของ|จ่าย.*po|po.*จ่าย|ทำจ่าย/i, 'ค่าของไปที่ PV ทันที รายการรอทำจ่าย'],
  [/โอนย้าย|โอนวัสดุ|โอนของ|จ่ายออก|เบิกวัสดุ|เบิกของ|ยืม/i, 'เคลื่อนไหวของ สร้างรายการ คลังต้นทาง'],
  [/คลัง/i, 'สต็อกทั้งหมด ดูของทีละคลัง'],
  [/รหัสสินค้า|สินค้าใหม่|วัสดุใหม่|\bsku\b/i, 'ช่อง SKU ทะเบียนวัสดุ สร้างรหัสสินค้าใหม่'],
  [/ไม่เห็นราคา|ราคาหาย|ซ่อนราคา|ไม่มีราคา/i, 'ทีมหน้างานไม่เห็นราคาในสต็อก'],
  [/ล้างข้อมูล|ข้อมูลทดสอบ|reset|รีเซ็ต/i, 'ล้างข้อมูลทั้งระบบ'],
  [/ประวัติ.*แก้|แก้ไขย้อนหลัง/i, 'ประวัติการแก้ไข เหตุผลการแก้ไข รายงานประจำวัน'],
  [/(po|ใบสั่งซื้อ).*(เก่า|เดิม)|นำเข้า.*pdf|pdf.*(po|ใบสั่งซื้อ)/i, 'นำเข้า PDF ใบสั่งซื้อเดิมเข้าสต็อก'],
  [/รอใคร|ค้างที่|กล่องงาน|งานค้าง|ส่งต่อ/i, 'งานส่งต่อไปรอที่แผนกถัดไป กล่องงาน'],
  [/เกินงบ/i, 'PO ไม่ต้องรอเจ้าของแล้ว ยกเว้นหมวด BOQ เกินงบ'],
  [/แก้.*(po|ใบสั่งซื้อ)|(po|ใบสั่งซื้อ).*แก้|ยอด.*(po|สั่งซื้อ).*(ไม่|เปลี่ยน|อัปเดต|อัพเดต)|ฉบับแก้ไข/i, 'แก้ PO ที่อนุมัติแล้ว ยอดเปลี่ยนทันที ใช้ฉบับแก้ไขนี้'],
];

/** Question words in Thai that would match everywhere; removed before matching */
const FILLER = /อยากจะ|อยาก|ต้องการ|ยังไง|อย่างไร|ทำไง|ได้ไหม|ได้มั้ย|ได้ยังไง|ตรงไหน|ที่ไหน|หน่อย|ครับ|ค่ะ|คะ|ไหม|มั้ย|อะไรบ้าง|บ้าง|วิธี/g;

function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/\*\*|\[\[|\]\]/g, '')
    .replace(/[่-์]/g, '') // tone marks: spelled loosely when typing
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Character trigrams of each word (whole word when shorter), so Thai needs no word splitting */
function grams(s: string): string[] {
  const out: string[] = [];
  for (const w of normalize(s).split(' ')) {
    if (!w) continue;
    if (w.length <= 3) out.push(w);
    else for (let i = 0; i + 3 <= w.length; i++) out.push(w.slice(i, i + 3));
  }
  return out;
}

export interface GuideIndex {
  topics: GuideTopic[];
  title: Set<string>[];
  body: Set<string>[];
  idf: Map<string, number>;
}

export function buildGuideIndex(topics: GuideTopic[]): GuideIndex {
  const title = topics.map((t) => new Set(grams(`${t.title} ${t.where}`)));
  const body = topics.map((t, i) => new Set([...grams(`${t.section} ${t.lines.join(' ')}`), ...title[i]!]));
  const df = new Map<string, number>();
  for (const set of body) for (const g of set) df.set(g, (df.get(g) ?? 0) + 1);
  const idf = new Map<string, number>();
  for (const [g, n] of df) idf.set(g, Math.log(1 + topics.length / n));
  return { topics, title, body, idf };
}

export function expandQuestion(question: string): string {
  const asked = question.slice(0, MAX_QUESTION_CHARS);
  let q = asked.replace(FILLER, ' ');
  for (const [re, add] of SYNONYMS) if (re.test(asked)) q += ` ${add}`;
  return q;
}

/** Best topics for a question; topics marked for the asker's position rank a little higher */
export function searchGuide(index: GuideIndex, question: string, roles: Role[] = [], limit = 4): GuideMatch[] {
  const expanded = expandQuestion(question);
  const flatQuestion = normalize(expanded).replace(/ /g, '');
  const q = [...new Set(grams(expanded))];
  if (!q.length) return [];
  const maxScore = q.reduce((s, g) => s + (index.idf.get(g) ?? 0), 0);
  if (maxScore === 0) return [];
  const site = roles.some((r) => ['FOREMAN', 'ENGINEER', 'ARCHITECT', 'PROJECT_CLERK'].includes(r));
  const matches: GuideMatch[] = [];
  index.topics.forEach((topic, i) => {
    let score = 0;
    for (const g of q) {
      const w = index.idf.get(g) ?? 0;
      if (index.title[i]!.has(g)) score += w * 2;
      else if (index.body[i]!.has(g)) score += w;
    }
    if (score === 0) return;
    // The whole topic name typed (or implied by a synonym) is the strongest hint
    const flatTitle = normalize(topic.title.replace(/\(.*?\)/g, '')).replace(/ /g, '');
    if (flatTitle.length >= 4 && flatQuestion.includes(flatTitle)) score += maxScore * 0.5;
    // Long topics share many grams by chance: a mild length penalty
    score /= Math.pow(Math.max(index.body[i]!.size, 40) / 40, 0.15);
    const forMe = topic.roles.length === 0 || topic.roles.some((r) => roles.includes(r as Role) || (r === 'SITE' && site));
    if (topic.roles.length && forMe) score *= 1.15;
    if (!forMe && roles.length) score *= 0.85;
    // A how-to card (menu path + steps) answers "how do I" better than a one-line tip
    if (topic.where) score *= 1.2;
    matches.push({ topic, score: score / maxScore });
  });
  matches.sort((a, b) => b.score - a.score);
  const best = matches[0]?.score ?? 0;
  // Too weak to be an answer, or far below the best one
  return matches.filter((m) => m.score >= 0.25 && m.score >= best * 0.45).slice(0, limit);
}

/** Position names as the manual writes them; SITE is the manual's tag for the site team */
export const ROLE_TITLES: Record<string, string> = {
  FOREMAN: 'โฟร์แมน',
  ENGINEER: 'วิศวกร',
  ARCHITECT: 'สถาปนิกโครงการ',
  PROJECT_CLERK: 'ธุรการโครงการ',
  SITE: 'ทีมหน้างาน',
  PM: 'ผู้จัดการโครงการ (PM)',
  PURCHASING: 'จัดซื้อ',
  PURCHASING_HEAD: 'หัวหน้าจัดซื้อ',
  FINANCE: 'การเงิน/บัญชี',
  GENERAL_MANAGER: 'ผู้จัดการทั่วไป',
  OWNER: 'เจ้าของ',
  ADMIN: 'ผู้ดูแลระบบ',
};

/** Starter questions shown when the chat opens, by the asker's position */
export function starterQuestions(roles: Role[]): string[] {
  const has = (...r: Role[]) => r.some((x) => roles.includes(x));
  const out: string[] = ['เอกสารค้างอยู่ที่ฝ่ายไหน'];
  if (has('FOREMAN', 'ENGINEER', 'ARCHITECT', 'PROJECT_CLERK')) out.push('เปิดใบขอซื้อยังไง', 'รับของหน้างานยังไง', 'เบิกงวดค่าแรงช่าง', 'แก้รายงานประจำวันที่ส่งแล้ว');
  if (has('ENGINEER', 'ARCHITECT')) out.splice(1, 0, 'วัดพื้นที่ห้องด้วยไม้กายสิทธิ์');
  if (has('PM')) out.push('PM ตรวจใบขอเบิก PRV', 'จ้างช่าง 2 ชุดงานเดียวกัน', 'PM อนุมัติใบขอซื้อ');
  if (has('PURCHASING', 'PURCHASING_HEAD')) out.push('ใบขอซื้ออนุมัติแล้วรอเปิด PO', 'แก้ PO ที่อนุมัติแล้ว', 'PO เกินงบ BOQ ใครอนุมัติ');
  if (has('FINANCE')) out.push('จ่ายเงินค่าของตาม PO', 'PO เครดิต 30 วันจ่ายเมื่อไหร่', 'แบ่งงวดจ่าย PO', 'เงินสดย่อย', 'ทำใบสำคัญจ่าย');
  if (has('OWNER', 'GENERAL_MANAGER')) out.push('อนุมัติเอกสารที่ K Tec Approve', 'PO เกินงบ BOQ ใครอนุมัติ');
  if (has('ADMIN')) out.push('เพิ่มผู้ใช้งานใหม่', 'รีโมตช่วยเหลือเครื่องพนักงาน', 'ล้างข้อมูลทั้งระบบ');
  if (has('PM', 'PURCHASING', 'PURCHASING_HEAD', 'FINANCE', 'GENERAL_MANAGER', 'OWNER', 'ADMIN')) out.push('ตั้งผู้อนุมัติแทนตอนลา');
  out.push('ดูสต็อกแต่ละคลัง', 'ตั้งลายเซ็นของตัวเอง', 'ถอดแบบ BOQ จาก PDF');
  return [...new Set(out)].slice(0, 6);
}
