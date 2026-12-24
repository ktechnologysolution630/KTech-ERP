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
  // Of the divs only a tab's one-line description is text; other divs are layout
  const re = /<(li|p|td)\b[^>]*>([\s\S]*?)<\/\1>|<div class="tabitem"[^>]*>([\s\S]*?)<\/div>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const inner = m[2] ?? m[3]!;
    // A list item that holds a nested list is read through its children
    if (/<(ul|ol)\b/i.test(inner)) continue;
    const t = inlineText(inner);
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
    // A branch box's label ("ทางแยก: ของมาไม่ครบ…") is the question its paragraph answers
    body = body.replace(/<span class="tag">([\s\S]*?)<\/span>\s*<p>/gi, (_, tag: string) => `<p><b>${stripTags(tag)}:</b> `);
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
  // The items for ใบสั่งวัสดุหน้างาน are on a sheet of their own, edited in the app (2026-12-24)
  [/(เพิ่ม|แก้|ลบ|เอา|ปรับ|เปลี่ยน).{0,10}รายการ.{0,8}(ใบสั่งวัสดุ|แบบฟอร์มกระดาษ|แผ่นลิสต์?)(หน้างาน|รายการ)?|(ใบสั่งวัสดุ|แผ่นลิสต์?)(หน้างาน|รายการ)?.{0,8}(เพิ่ม|แก้|ลบ|ปรับ).{0,4}(รายการ|ของ)/i, 'แก้รายการในแผ่นลิสต์รายการได้ในเว็บ'],
  [/(ดู|หา|รู้|พิมพ์|ปริ้น|แผ่น).{0,8}(รหัสกลุ่ม|ลิสต์?รายการ).*|รหัสกลุ่ม.{0,12}(ที่ไหน|อะไร|ใบสั่งวัสดุ).*/i, 'ใบสั่งวัสดุหน้างานเหลือหน้าเดียว รหัสกลุ่มแยกเป็นแผ่นลิสต์รายการ'],
  // ตั้งค่า › อัปเดตเอกสาร: blank paper forms, replaced by uploading a new PDF (2026-12-24)
  [/(พิมพ์|ปริ้น|print|โหลด|หา|ขอ).{0,12}(ใบสั่งวัสดุ|แบบฟอร์มกระดาษ|ฟอร์มเปล่า)|(อัปเดต|อัพเดท|อัพเดต) ?เอกสาร(?!.*\b(pr|po|prv|pv)\b).*|(อัปเดต|อัพเดท|อัพเดต|เปลี่ยน|แทน|แก้).{0,8}(ใบสั่งวัสดุ|แบบฟอร์มกระดาษ).*|(ฉบับเก่า|ประวัติ).{0,8}(ใบสั่งวัสดุ|แบบฟอร์ม)|เพิ่มเอกสารอื่น/i, 'อัปเดตเอกสาร ใบสั่งวัสดุหน้างาน แบบฟอร์มกระดาษ'],
  // PR form: Insert ไฟล์ภาพ / PDF reads a request into the lines (2026-12-23, PDF named and combined form 2026-12-24)
  [/insert.*|(อ่าน|ใส่|แทรก|นำเข้า|สแกน|ถ่าย|อัปโหลด|อัพโหลด|กรอก).{0,20}(รูป|ภาพ|pdf|ใบเสนอราคาช่าง).{0,30}(\bpr\b|ใบขอซื้อ|ใบสั่งวัสดุ|รายการ)|(\bpr\b|ใบขอซื้อ|ใบสั่งวัสดุ).{0,20}(จาก|ด้วย|ใส่|อ่าน|สแกน|ถ่าย).{0,10}(รูป|ภาพ|pdf)/i, 'Insert ไฟล์ภาพ / PDF ใน PR ระบบอ่านรายการจากไฟล์แล้วกรอกให้'],
  // "นอก BOQ" sits at the foot of the BOQ box on the PR form (2026-12-22)
  [/นอก ?boq.*(ไม่มี|ไม่เจอ|ไม่เห็น|หาย|ไหน|เลือก)|(หา|เลือก).*นอก ?boq|ไม่มีใน ?boq.*|(รายการ|ช่อง) ?boq.*(เลือกอะไร|เลือกยังไง)/i, 'เปิดใบขอซื้อ เลือก นอก BOQ ล่างสุดของรายการ ช่องรายการ BOQ'],
  // โพสต์ Facebook: every photo carries the company logo watermark (2026-12-21)
  [/อุปกรณ์ ?ช่าง|เครื่องมือ ?ช่าง|รถเข็น ?ปูน|ดอกสว่าน|ฟองน้ำ|กรวยจราจร|อื่น.{0,12}boq|boq.{0,12}อื่น/i, 'ขอซื้ออุปกรณ์ช่าง: กลุ่มใหม่ อุปกรณ์ช่าง ในหมวด อื่น และตัวเลือก อื่น ในช่องรายการ BOQ'],
  [/ลาย ?น้ำ|watermark|โลโก้.*(บน|ใน|ติด)?รูป|รูป.*(มี|ใส่|ติด)โลโก้/i, 'โพสต์ Facebook ทุกรูปมีลายน้ำโลโก้บริษัท'],
  [/เฟ[สซ] ?บุ[๊้]?[คก]|face ?book|\bfb\b|โพสต์(ลง)?เพจ|ขึ้นเพจ/i, 'โพสต์ Facebook'],
  // BOQ แปลงหน่วย: every row found gets a rate, rebar size read after Ø (2026-12-15)
  [/เหล็ก.*(เส้น|แปลง|ø|⌀)|(sd|sr|db|rb) ?\d|แปลงหน่วย.*(ไม่|คำนวณ|ออโต้|อัตโนมัติ)|(บัว|ปูนสลัด|ครอบสัน|ทางเท้า).*(แปลง|ถุง|แผ่น)/i, 'แปลงหน่วย เส้น ก้อน ถุง ทุกแถวที่ระบบเจอมีอัตราแปลงใส่ไว้ให้ เหล็กเส้น Ø'],
  // BOQ cement by area → bags: the rate is filled in from the kind of work (2026-12-15)
  [/(ปูน|ฉาบ|ขัดมัน).*(ถุง)|ถุง.*(ปูน|ตร\.?ม)|อัตราแปลง/i, 'แปลงปูน ตร.ม. เป็น ถุง ระบบใส่อัตราแปลงให้เลย 1 ถุง ใช้ได้กี่ ตร.ม. แปลงหน่วย'],
  // แอดมินจัดซื้อ-บัญชี (ติดตามเอกสาร / วางบิลผู้ขาย): above the supplier and payment rules, which would take the words first
  [/ส่ง(เอกสาร|ไฟล์).*(แอดมิน|admin)|จัดซื้อส่ง(เอกสาร|ไฟล์)|(ได้|รับ)เอกสาร.*จาก ?จัดซื้อ|เอกสาร.*จัดซื้อ.*(ได้)?(จาก|มา)ไหน|เอกสาร(ที่)?จัดซื้อส่งมา/i, 'จัดซื้อส่งเอกสาร PO ให้แอดมิน แนบไฟล์ กด ส่งเอกสารให้แอดมิน แอดมินกด รับเอกสารแล้ว'],
  [/pay ?-?in|เพย์อิน|ไฟล์(จาก)?บัญชี.*(แอดมิน|ซัพ)|แนบ.*(สลิป|pay).*pv|สลิป.*(ถึง|ไป(หา|ให้))แอดมิน/i, 'ไฟล์ Pay-in ที่บัญชีแนบใน PV ส่งถึงแอดมินจัดซื้อ-บัญชีเอง'],
  [/หลักฐาน(การ)?(จ่าย|ชำระ|โอน)|สลิป|ส่ง(หลักฐาน|ใบโอน)/i, 'ส่งหลักฐานการชำระเงินให้ซัพพลายเออร์แล้ว จ่ายแล้ว รอส่งหลักฐาน'],
  // After the admin takes the papers in, the PO goes on to accounting by itself, and comes back once paid
  [/(รับเอกสาร|รับแล้ว).*(ไป|ส่ง)(ต่อ)?(ที่|ให้|หา)?.*(ไหน|บัญชี)|ส่งต่อ(ไป)?(ให้|ที่|หา)?บัญชี|ไป(รอ|ขึ้น)ที่บัญชี|กลับมา(ที่|หา)แอดมิน|รอบัญชีบันทึก/i, 'แอดมินรับเอกสารแล้ว งานส่งต่อไปรอที่บัญชีเอง จ่ายแล้วกลับมาที่แอดมิน'],
  // The record button lives only on the รับเอกสารแล้ว tab (2026-12-14)
  [/ปุ่ม.*(บันทึก)?ใบแจ้งหนี้.*(หาย|ไม่มี|อยู่ไหน|ตรงไหน)|บันทึกใบแจ้งหนี้.*(ตรงไหน|ที่ไหน|กดที่ไหน)/i, 'แอดมินรับเอกสารแล้ว งานส่งต่อไปรอที่บัญชีเอง แท็บ รับเอกสารแล้ว รอบัญชีบันทึกใบแจ้งหนี้'],
  // The admin no longer records bills (2026-12-14): questions about it go to the what's-new tip
  [/แอดมิน.*(บันทึก|ทำ|ต้อง).*(วางบิล|ใบแจ้งหนี้)|(วางบิล|ใบแจ้งหนี้).*(ใคร|แอดมิน).*(บันทึก|ทำ)|ปุ่ม.*วางบิล.*(หาย|ไม่มี)/i, 'แอดมินจัดซื้อ-บัญชีไม่ต้องบันทึกวางบิลแล้ว บัญชีบันทึกใบแจ้งหนี้เอง'],
  [/แอดมินจัดซื้อ|แอดมิน.*บัญชี|ประสาน(งาน)?.*(จัดซื้อ|บัญชี)|ตำแหน่ง.*(เอกสาร|วางบิล)/i, 'แอดมินจัดซื้อ-บัญชี รับเอกสาร PO และส่งหลักฐานการจ่าย'],
  [/รับบิล|บิล.*แอดมิน(ส่ง)?/i, 'บิลเก่า ส่งบัญชีแล้ว รอบัญชีรับ กด รับบิลแล้ว'],
  [/วางบิล|ใบแจ้งหนี้.*(ร้าน|ซัพ|ผู้ขาย)|ติดตาม(เอกสาร|บิล|ใบเสร็จ|ใบกำกับ)|ตามบิล|ตามใบเสร็จ|เอกสาร.*(po|จัดซื้อ)/i, 'แอดมินจัดซื้อ-บัญชี บันทึกใบแจ้งหนี้ (บัญชี) บัญชีบันทึกเอง PO รอเอกสาร ติดตามเอกสาร'],
  [/รอฝ่ายไหน|ค้าง(อยู่)?ที่(ใคร|ฝ่ายไหน)|อยู่ที่(ใคร|ฝ่ายไหน)|ถึงไหนแล้ว|ป้ายสถานะ|สีป้าย|สถานะ.*(ฝ่าย|สี)/i, 'ป้ายสถานะบอกว่าเอกสารรอฝ่ายไหน'],
  [/magic ?wand|ไม้กายสิทธิ์|snap|สแนป|ดูด(จุด|เข้า)|หาขอบห้อง|คลิก(ใน)?ห้อง|วัดห้อง|เส้นทั้งแนว/i, 'ถอดแบบ BOQ Snap ดูดจุดเข้าเส้นแบบ ไม้กายสิทธิ์หาขอบห้องให้'],
  [/รีโมท|remote|anydesk|teamviewer|kdesk|ktec-remote|ควบคุมเครื่อง|ช่วยเครื่อง|คัดลอก ?(id|รหัส)/i, 'รีโมตช่วยเหลือ'],
  [/(สินค้า|ค่าของ|ของ|po\s*)?เครดิต\s*\d+(\s*วัน)?|ครบกำหนด(จ่าย)?|ยังไม่ครบเครดิต/i, 'PO ค่าของแบบเครดิต รอครบกำหนด รอทำจ่าย'],
  [/กลุ่ม\s*อื่น\s*ๆ?.*|หา(กลุ่ม|หมวด).*ไม่(เจอ|พบ)|ไม่มีกลุ่ม.*/i, 'วัสดุใหม่ใน PR กลุ่ม อื่นๆ เลือกได้ทุกหมวด'],
  [/(รอ)?จัดหมวด|จัดกลุ่ม|ย้ายกลุ่ม|(วัสดุ|สินค้า|ของ)ใหม่.*(pr|ใบขอซื้อ)(\s*ไป(อยู่)?ไหน)?|(pr|ใบขอซื้อ).*(วัสดุ|สินค้า|ของ)ใหม่(\s*ไป(อยู่)?ไหน)?/i, 'วัสดุใหม่ใน PR จัดหมวด รอจัดหมวด ทะเบียนสินค้า'],
  [/((pr|ใบขอซื้อ).*(อนุมัติแล้ว|ไปอยู่ไหน|ไปไหน|หาไม่เจอ))|รอเปิด ?po/i, 'ใบขอซื้ออนุมัติแล้วขึ้นในหน้าใบสั่งซื้อ PO ทันที กล่องรอเปิด PO'],
  [/(ไม่|ซ่อน|เอา.*ออก|ไม่ให้).*(พิมพ์|ปริ้น|print|pdf|โชว์)|ช่อง.*(พิมพ์|pdf)|quotation|contact delivery/i, 'เลือกช่องที่พิมพ์ในฟอร์ม PO / PR แบบฟอร์มเอกสาร'],
  [/(po|ใบสั่งซื้อ).*ใคร.*อนุมัติ|ใคร.*อนุมัติ.*(po|ใบสั่งซื้อ)/i, 'หัวหน้าจัดซื้อตรวจ แล้วเจ้าของอนุมัติ PO ทุกใบต้องให้เจ้าของอนุมัติ'],
  [/ใคร(เป็นคน|เป็นผู้)?อนุมัติ(?!แทน)|อนุมัติโดยใคร/i, 'ใครอนุมัติอะไร'],
  [/แก้(ไข)?.*(\bpr\b|ใบขอซื้อ)|(\bpr\b|ใบขอซื้อ).*แก้/i, 'จัดซื้อแก้ไขใบขอซื้อ (PR)'],
  [/เรียลไทม์|realtime|real-time|อัปเดต(เอง|อัตโนมัติ)|อัพเดท(เอง|อัตโนมัติ)|ต้อง(กด)?รีโหลด|ต้อง(กด)?รีเฟรช|refresh|reload|ข้อมูลไม่อัปเดต|ข้อมูลไม่ขึ้น/i, 'ข้อมูลอัปเดตเอง ไม่ต้องกดรีเฟรช'],
  [/คืนของ|ส่งคืน|คืนสินค้า|ส่งของคืน|ของเสีย|ของชำรุด/i, 'ใบลดหนี้ผู้ขาย / ส่งคืนสินค้า'],
  [/รับชำระ|(รับ|เก็บ)เงิน.*ลูกค้า|ลูกค้า.*(จ่าย|โอน|ชำระ)/i, 'รับเงินและติดตามหนี้ รายรับจากลูกค้า ใบเสร็จรับเงิน'],
  [/สิทธิ์|ไม่เห็นเมนู|เมนูหาย|เปิดเมนู|ซ่อนเมนู/i, 'ผู้ใช้งาน ตั้งค่าตามตำแหน่ง เมนูที่ใช้งานได้ ไม่เห็นเมนูที่ต้องใช้'],
  [/(เพิ่ม|สร้าง)ลูกค้า|ข้อมูลลูกค้า|ลูกค้าใหม่/i, 'ตั้งข้อมูลลูกค้า'],
  [/ลบโครงการ/i, 'ตั้งค่า ลบโครงการ (เจ้าของ/แอดมิน)'],
  [/อัปเดต.*(ตรง|ตาม)\s*ไฟล์|(แก้|อัปเดต|แทนที่).*boq.*(ไฟล์|pr|po|ใบขอซื้อ|ใบสั่งซื้อ)|boq.*(บันทึก|นำเข้า)(ไว้|ไป)?แล้ว.*(ไม่ตรง|ไม่เท่า)/i, 'BOQ ที่บันทึกไว้ยอดไม่ตรงกับไฟล์ กด อัปเดตให้ตรงไฟล์'],
  [/(boq|ไฟล์|excel).*(ยอด|ราคา).*(ไม่ตรง|ไม่เท่า|ต่าง)|(ยอด|ราคา).*(boq|ไฟล์|excel).*(ไม่ตรง|ไม่เท่า|ต่าง)|แถว(ที่)?ซ่อน|เลือกชีต|หน้าสรุป.*หาย|นำเข้า.*boq.*(ต่อ\s*1?\s*หน่วย|คูณ)/i, 'นำเข้า BOQ จาก Excel เทียบยอดกับไฟล์ให้เห็นก่อนกดนำเข้า ส่วนต่าง'],
  [/(นำเข้า|import).*(boq|excel)|excel.*boq|boq.*excel/i, 'ทำ BOQ สร้าง BOQ หลัก Import ไฟล์ Excel'],
  [/ถอดแบบ.*pdf|pdf.*ถอดแบบ/i, 'เริ่มงานถอดแบบ'],
  [/ส่งรูป|รูปหน้างาน|รูปความคืบหน้า|ถ่ายรูปงาน/i, 'รายงานประจำวัน แนบรูป'],
  [/^(?!.*นำเข้า).*((พิมพ์|ปริ้น|print).*pdf|pdf.*(พิมพ์|ปริ้น|print))/i, 'พิมพ์ PDF รวมไฟล์แนบ'],
  [/(ยกเลิก|ปิด).*(pr(?!v)|ใบขอซื้อ)|(pr(?!v)|ใบขอซื้อ).*(ยกเลิก|ปิด)/i, 'ยกเลิกใบขอซื้อ (PR) ยกเลิก PR'],
  [/ยกเลิก.*(po|ใบสั่งซื้อ)|(po|ใบสั่งซื้อ).*ยกเลิก/i, 'ยกเลิกใบสั่งซื้อ (PO) ยกเลิก PO'],
  [/ของ(มา|ส่ง)?(ไม่ครบ|ขาด)|ส่งไม่ครบ|ร้านไม่ส่ง|ปิดยอด/i, 'ของมาไม่ครบและไม่ส่งแล้ว ขอปิดยอดค้างรับ'],
  [/(จ่าย|ชำระ|โอน)(เงิน)?.*(ผู้ขาย|ร้าน|ซัพ)|(ผู้ขาย|ร้าน|ซัพ).*(จ่ายเงิน|ชำระ|โอนเงิน)/i, 'ทำใบสำคัญจ่าย จ่ายเงิน'],
  [/ซัพพลายเออร์|ซัพ|supplier|vendor|ผู้ขาย|ร้านค้า/i, 'ซัพพลายเออร์ (ผู้ขาย / ร้านค้า)'],
  [/(เพิ่ม|สร้าง|เปิด)(รหัส)?(สินค้า|วัสดุ)|ทะเบียน(สินค้า|วัสดุ)|รหัสสินค้า|\bsku\b/i, 'เพิ่มสินค้าในทะเบียนสินค้า รหัสสินค้า'],
  [/ลืมรหัส|เปลี่ยนรหัส|รีเซ็ตรหัส|reset ?password|เข้า(ระบบ)?ไม่ได้/i, 'ลืมรหัสผ่าน'],
  [/gantt( ?chart)?|แกนต์|แกนท์|s-?curve/i, 'แกนต์ วางแผนงานและอัปเดตความคืบหน้า'],
  [/ไทม์ไลน์|timeline/i, 'Timeline โครงการ ติดตามเงินและผลงาน'],
  [/จองรถ|ยืมรถ|เบิกรถ|ใช้รถ/i, 'ขอใช้รถ'],
  [/กระดิ่ง|แจ้งเตือน|notification|noti/i, 'กระดิ่ง มุมขวาบน ดูว่ามีงานอะไรรอคุณ'],
  [/(อยาก|จะ|ต้องการ)?(ซื้อ|สั่ง)(ปูน|เหล็ก|อิฐ|ทราย|หิน|สี|ไม้|ท่อ|สายไฟ|วัสดุ|ของ)[^\s?]*|(อยาก|จะ|ต้องการ)(ซื้อ|สั่ง)[^\s?]*/i, 'เปิดใบขอซื้อ'],
  [/แนบ(ไฟล์|รูป)?/i, 'แนบรูป แนบไฟล์'],
  [/ประกันผลงาน|retention|หักประกัน/i, 'ประกันผลงาน เปิดใบขอเบิก ยอดสุทธิ'],
  [/ใบ ?ap\b/i, 'ใบ AP มีสองความหมาย'],
  [/ai.*(ล่ม|ไม่ทำงาน|error|ขัดข้อง|ไม่ตอบ|ช้า)|(ล่ม|ขัดข้อง).*ai/i, 'AI ขัดข้อง ระบบบอกว่าต้องรอหรือกรอกเอง'],
  [/ตรวจสิทธิ์|เปิดหน้า(ไม่ได้|ไม่ขึ้น)/i, 'ระบบตรวจสิทธิ์เมนูไม่สำเร็จชั่วคราว'],
  [/ไฟล์แนบ.*(หาย|ไม่ครบ|ไม่ขึ้น)|pdf.*(ใหญ่|ไฟล์แนบ)/i, 'PDF รวมไฟล์แนบ ไฟล์ที่ใหญ่เกินจะบอกชื่อไว้หน้าสุดท้าย'],
  [/(กด)?ยอม|อนุญาต|consent/i, 'พนักงานต้องกดยอมทุกครั้ง'],
  // Features added after the assistant shipped (PR #133–#154)
  [/ค่าแรง|ค่าช่าง|จ่ายช่าง|จ้างช่าง/i, 'รับ PO ค่าแรงช่าง ขอเบิกเงิน (PRV) งวด'],
  [/ช่าง\s*2\s*ชุด|สองชุด|ชื่องานซ้ำ|งวดซ้ำ|แบ่งยอด/i, 'งวดงานชื่อซ้ำหักจากงวดเดิม หักยอดจากงวด'],
  [/แบ่งงวด|หลายงวด|แบ่งจ่าย/i, 'บัญชีเป็นคนแบ่งงวดจ่าย (%) ใน PO'],
  [/ล่วงหน้า|prepaid/i, 'จ่ายล่วงหน้า งวดรอเบิก'],
  [/ค่าของ|จ่าย.*po|po.*จ่าย|ทำจ่าย/i, 'ค่าของไปที่ PV ทันที รายการรอทำจ่าย'],
  [/โอนย้าย|โอนวัสดุ|โอนของ|จ่ายออก|เบิกวัสดุ|เบิกของ|ยืม/i, 'เคลื่อนไหวของ สร้างรายการ คลังต้นทาง'],
  [/คลัง(?!รหัส)/i, 'สต็อกทั้งหมด ดูของทีละคลัง'],
  [/สินค้าใหม่|วัสดุใหม่/i, 'ช่อง SKU ทะเบียนวัสดุ สร้างรหัสสินค้าใหม่'],
  [/ไม่เห็นราคา|ราคาหาย|ซ่อนราคา|ไม่มีราคา/i, 'ทีมหน้างานไม่เห็นราคาในสต็อก'],
  [/ล้างข้อมูล|ข้อมูลทดสอบ|reset|รีเซ็ต/i, 'ล้างข้อมูลทั้งระบบ'],
  [/ประวัติ.*แก้|แก้ไขย้อนหลัง/i, 'ประวัติการแก้ไข เหตุผลการแก้ไข รายงานประจำวัน'],
  [/(po|ใบสั่งซื้อ).*(เก่า|เดิม)|นำเข้า.*pdf|pdf.*(po|ใบสั่งซื้อ)/i, 'นำเข้า PDF ใบสั่งซื้อเดิมเข้าสต็อก'],
  [/รอใคร|ค้างที่|กล่องงาน|งานค้าง|ส่งต่อ/i, 'งานส่งต่อไปรอที่แผนกถัดไป กล่องงาน'],
  [/เกินงบ/i, 'PO เกินงบหมวด BOQ ต้องให้เจ้าของอนุมัติ'],
  [/แก้.*(po|ใบสั่งซื้อ)|(po|ใบสั่งซื้อ).*แก้|ยอด.*(po|สั่งซื้อ).*(ไม่|เปลี่ยน|อัปเดต|อัพเดต)|ฉบับแก้ไข/i, 'แก้ PO ที่อนุมัติแล้ว ยอดเปลี่ยนทันที ใช้ฉบับแก้ไขนี้'],
  // Short forms and common words last: each rule takes the words it matched out of the question,
  // so the specific rules above must see them first
  [/\bpo\b/i, 'ใบสั่งซื้อ'],
  [/\bpr\b/i, 'ใบขอซื้อ'],
  [/\bprv\b/i, 'ใบขอเบิกเงิน ใบสั่งจ่ายเงิน'],
  [/\bpv\b/i, 'ใบสำคัญจ่าย'],
  [/\bgrn\b|รับสินค้า/i, 'รับของ'],
  [/\bqt\b/i, 'ใบเสนอราคา'],
  [/\bso\b/i, 'ใบสั่งขาย'],
  [/\bti\b|ใบกำกับ/i, 'ใบกำกับภาษี'],
  [/\brc\b/i, 'ใบเสร็จรับเงิน'],
  [/\bboq\b/i, 'BOQ'],
  [/\bvo\b/i, 'งานเพิ่ม/ลด'],
  [/\baj\b/i, 'ปรับยอดสต็อก'],
  [/\bwht\b|หัก ณ ที่จ่าย/i, '50 ทวิ หัก ณ ที่จ่าย'],
  [/\bvat\b/i, 'ภาษีมูลค่าเพิ่ม VAT'],
  [/คลังรหัส|vault/i, 'คลังรหัสผ่าน'],
  [/รหัสผ่าน|password|ล็อกอิน|login/i, 'เข้าสู่ระบบ รหัสผ่าน'],
  [/อนุมัติแทน|ลาพัก|ลางาน|ลาป่วย|ตอนลา|ช่วงลา|ไม่อยู่|ไม่มา|รักษาการ|มอบหมาย|delegate/i, 'ตั้งผู้อนุมัติแทน ผู้อนุมัติแทน ช่วงลา ไม่อยู่'],
  [/อนุมัติ|approve/i, 'อนุมัติ K Tec Approve'],
  [/ลายเซ็น|เซ็น/i, 'ลายเซ็น'],
  [/สต๊อก|stock/i, 'สต็อก'],
  [/ซื้อของ|สั่งของ/i, 'ใบขอซื้อ ใบสั่งซื้อ'],
  [/(ขอ)?(เบิก)?(เงิน)?ทดรอง(จ่าย)?|ยืมเงินบริษัท/i, 'เงินทดรองจ่าย'],
  [/เบิกเงิน|ขอเงิน/i, 'ใบขอเบิกเงิน เงินทดรองจ่าย'],
  [/ผู้ใช้|user|พนักงานใหม่|บัญชีผู้ใช้/i, 'ผู้ใช้งาน'],
  [/พิมพ์|print/i, 'พิมพ์ PDF'],
  [/excel|csv|ส่งออก|export|ดาวน์โหลด/i, 'Export CSV Excel'],
  [/ลบ|delete/i, 'ลบ ยกเลิก'],
];

/** Question words in Thai that would match everywhere; removed before matching */
const FILLER =
  /อยากจะ|อยาก|ต้องการ|ทำยังไง|ยังไง|อย่างไร|ทำไง|ได้ไหม|ได้มั้ย|ได้ยังไง|ได้หรือเปล่า|ได้หรือไม่|หรือเปล่า|อยู่ตรงไหน|ตรงไหน|ที่ไหน|อยู่ไหน|หน่อย|ครับ|ค่ะ|คะ|จ้า|ไหม|มั้ย|อะไรบ้าง|บ้าง|วิธี|ทำไม|เพราะอะไร|เมื่อไหร่|เมื่อไร|คืออะไร|ฉัน|ผม|หนู|ตัวไหน|อันไหน|ไหนดี|ดีไหม|ดีกว่า|ดีที่สุด|แต่ละ/g;

function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/\*\*|\[\[|\]\]/g, '')
    .replace(/[่-์]/g, '') // tone marks: spelled loosely when typing
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ') // Thai vowels above/below are marks (\p{M}), part of the word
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
  /** Each line of each topic on its own, so one sentence deep in a long card can be found */
  lines: Set<string>[][];
  idf: Map<string, number>;
  /** idf of a piece of text the manual never uses */
  maxIdf: number;
  /** Normalized text of each topic and line, for one- and two-letter words that trigrams miss */
  text: string[];
  lineText: string[][];
  shortIdf: Map<string, number>;
}

export function buildGuideIndex(topics: GuideTopic[]): GuideIndex {
  // The name is also read with its spaces and slashes dropped, so "งานเพิ่มลด" finds "งานเพิ่ม/ลด"
  const title = topics.map((t) => new Set([...grams(`${t.title} ${t.where}`), ...grams(normalize(t.title).replace(/ /g, ''))]));
  const body = topics.map((t, i) => new Set([...grams(`${t.section} ${t.lines.join(' ')}`), ...title[i]!]));
  const lines = topics.map((t) => t.lines.map((l) => new Set(grams(l))));
  const df = new Map<string, number>();
  for (const set of body) for (const g of set) df.set(g, (df.get(g) ?? 0) + 1);
  const idf = new Map<string, number>();
  for (const [g, n] of df) idf.set(g, Math.log(1 + topics.length / n));
  const text = topics.map((t) => ` ${normalize(`${t.title} ${t.where} ${t.section} ${t.lines.join(' ')}`)} `);
  const lineText = topics.map((t) => t.lines.map((l) => normalize(l)));
  return { topics, title, body, lines, idf, maxIdf: Math.log(1 + topics.length), text, lineText, shortIdf: new Map() };
}

/** A word of one or two letters is looked up inside the text, since Thai runs words together */
function idfOf(index: GuideIndex, g: string): number | undefined {
  if (g.length >= 3) return index.idf.get(g);
  let v = index.shortIdf.get(g);
  if (v === undefined) {
    const n = index.text.filter((t) => t.includes(g)).length;
    v = n ? Math.log(1 + index.topics.length / n) : 0;
    index.shortIdf.set(g, v);
  }
  return v || undefined;
}

/** The question split into what the asker typed and the manual's words for the terms it knows */
interface ParsedQuestion {
  /** Text used to rank topics: own words plus every synonym's manual wording */
  expanded: string;
  /** The asker's own words (fillers and synonym terms taken out), as trigram groups per word */
  own: { gram: string; from: number; to: number }[][];
  /** One entry per synonym that fired: the manual wording and how many letters it stood for */
  terms: { words: string[][]; weight: number }[];
}

function parseQuestion(question: string): ParsedQuestion {
  const asked = question.slice(0, MAX_QUESTION_CHARS);
  let rest = asked;
  let expanded = asked.replace(FILLER, ' ');
  const terms: ParsedQuestion['terms'] = [];
  for (const [re, add] of SYNONYMS) {
    const m = re.exec(rest);
    if (!m) continue;
    expanded += ` ${add}`;
    const weight = normalize(m[0].replace(FILLER, ' ')).replace(/ /g, '').length;
    if (weight > 0) terms.push({ words: add.split(/\s+/).map((w) => grams(w)).filter((g) => g.length), weight });
    rest = rest.slice(0, m.index) + ' ' + rest.slice(m.index + m[0].length);
  }
  const own = normalize(rest.replace(FILLER, ' '))
    .split(' ')
    .filter(Boolean)
    .map((w) => (w.length <= 3 ? [{ gram: w, from: 0, to: w.length }] : Array.from({ length: w.length - 2 }, (_, i) => ({ gram: w.slice(i, i + 3), from: i, to: i + 3 }))));
  return { expanded, own, terms };
}

/** The question with the manual's wording for the terms it knows added (for tests and debugging) */
export function expandQuestion(question: string): string {
  return parseQuestion(question).expanded;
}

/**
 * How much of the question a piece of the manual speaks to, 0–1. Each letter the asker typed counts
 * once, weighted by how rare its words are in the manual (a word the manual never uses weighs the
 * most, so a question about something the system does not have gets a low coverage and no answer).
 * A known term (PO, ค่าแรง…) counts as covered when the manual's wording for it is there.
 */
function coverage(index: GuideIndex, pq: ParsedQuestion, has: (g: string) => boolean): number {
  let total = 0;
  let got = 0;
  for (const word of pq.own) {
    const len = word[word.length - 1]!.to;
    let wTotal = 0;
    let wGot = 0;
    for (let pos = 0; pos < len; pos++) {
      let w = 0;
      let hit = false;
      for (const g of word) {
        if (g.from > pos || g.to <= pos) continue;
        w = Math.max(w, idfOf(index, g.gram) ?? index.maxIdf);
        if (has(g.gram)) hit = true;
      }
      wTotal += w;
      if (hit) wGot += w;
    }
    // A short word found only in pieces is most likely another word ("มัดจำ" in "ตัดจำนวน")
    if (len <= 6 && wGot < wTotal) wGot *= 0.5;
    total += wTotal;
    got += wGot;
  }
  const avg = index.maxIdf * 0.6;
  for (const t of pq.terms) {
    let best = 0;
    for (const word of t.words) best = Math.max(best, word.filter(has).length / word.length);
    const all = t.words.flat();
    best = Math.max(best, all.filter(has).length / all.length);
    total += t.weight * avg;
    got += t.weight * avg * best;
  }
  return total ? got / total : 0;
}

export interface GuideAnswer extends GuideMatch {
  /** Lines of the topic that answer the question most directly (indexes into topic.lines) */
  hits: number[];
  /** Share of the question the topic speaks to, 0–1 */
  coverage: number;
  /** false = the closest topic found, but it may not be what was asked */
  sure: boolean;
}

/** Answers below this share of the question are not shown at all */
const MIN_COVERAGE = 0.65;
/** …and below this one are shown as "closest topic", not as the answer */
const SURE_COVERAGE = 0.72;

/**
 * Best topics for a question; topics marked for the asker's position rank a little higher. A topic
 * is only returned when it speaks to most of what was asked, so an unknown question gets no answer
 * instead of a random one.
 */
export function searchGuide(index: GuideIndex, question: string, roles: Role[] = [], limit = 4): GuideAnswer[] {
  const pq = parseQuestion(question);
  const flatQuestion = normalize(pq.expanded).replace(/ /g, '');
  const flatAsked = normalize(question.slice(0, MAX_QUESTION_CHARS)).replace(/ /g, '');
  const q = [...new Set(grams(pq.expanded))];
  if (!q.length || (!pq.own.length && !pq.terms.length)) return [];
  const maxScore = q.reduce((s, g) => s + (idfOf(index, g) ?? 0), 0);
  if (maxScore === 0) return [];
  const site = roles.some((r) => ['FOREMAN', 'ENGINEER', 'ARCHITECT', 'PROJECT_CLERK'].includes(r));
  const matches: GuideAnswer[] = [];
  index.topics.forEach((topic, i) => {
    const titleSet = index.title[i]!;
    const bodySet = index.body[i]!;
    const flatTitleText = normalize(`${topic.title} ${topic.where}`);
    const title = { has: (g: string) => (g.length < 3 ? flatTitleText.includes(g) : titleSet.has(g)) };
    const body = { has: (g: string) => (g.length < 3 ? index.text[i]!.includes(g) : bodySet.has(g)), size: bodySet.size };
    let score = 0;
    for (const g of q) {
      const w = idfOf(index, g) ?? 0;
      if (title.has(g)) score += w * 2;
      else if (body.has(g)) score += w;
    }
    if (score === 0) return;
    // Long topics share many grams by chance: a mild length penalty
    score /= Math.pow(Math.max(body.size, 40) / 40, 0.15);
    let cover = coverage(index, pq, (g) => body.has(g));

    // One line of the topic (with the topic's name around it) that answers on its own
    const lineScores = index.lines[i]!.map((lineSet, li) => {
      const lt = index.lineText[i]![li]!;
      const set = { has: (g: string) => (g.length < 3 ? lt.includes(g) : lineSet.has(g)), size: lineSet.size };
      const has = (g: string) => set.has(g) || title.has(g);
      let s = 0;
      for (const g of q) {
        const w = idfOf(index, g) ?? 0;
        // A word in the topic's name still beats one that only sits in a line
        if (title.has(g)) s += w * 2;
        else if (set.has(g)) s += w * 1.3;
      }
      return { li, s: s / Math.pow(Math.max(set.size, 30) / 30, 0.15), c: coverage(index, pq, has) };
    });
    const bestLine = lineScores.reduce((a, b) => (b.c * b.s > a.c * a.s ? b : a), { li: -1, s: 0, c: 0 });
    if (bestLine.li >= 0 && bestLine.c >= cover - 0.05 && bestLine.s > score * 0.6) {
      score = Math.max(score, bestLine.s);
      cover = Math.max(cover, bestLine.c);
    }
    // The whole topic name typed (or implied by a synonym) is the strongest hint
    const flatTitle = normalize(topic.title.replace(/\(.*?\)/g, '')).replace(/ /g, '');
    if (flatTitle.length >= 4 && flatAsked.includes(flatTitle)) score += maxScore;
    else if (flatTitle.length >= 4 && flatQuestion.includes(flatTitle)) score += maxScore * 0.8;
    const hits =
      topic.lines.length > 1 && bestLine.li >= 0 && bestLine.c >= MIN_COVERAGE
        ? lineScores
            .filter((l) => l.c >= bestLine.c - 0.08 && l.s * l.c >= bestLine.s * bestLine.c * 0.75)
            .sort((a, b) => b.s * b.c - a.s * a.c)
            .slice(0, 3)
            .map((l) => l.li)
            .sort((a, b) => a - b)
        : [];

    const forMe = topic.roles.length === 0 || topic.roles.some((r) => roles.includes(r as Role) || (r === 'SITE' && site));
    if (topic.roles.length && forMe) score *= 1.15;
    if (!forMe && roles.length) score *= 0.85;
    // A how-to card (menu path + steps) answers "how do I" better than a one-line tip
    if (topic.where) score *= 1.2;
    // Coverage matters most: a topic that speaks to every word beats one that repeats a few
    const rank = (score / maxScore) * Math.pow(0.15 + cover, 2);
    matches.push({ topic, score: rank, hits, coverage: cover, sure: cover >= SURE_COVERAGE });
  });
  matches.sort((a, b) => b.score - a.score);
  const best = matches.find((m) => m.coverage >= MIN_COVERAGE);
  if (!best) return [];
  const bestScore = best.score;
  // Too weak to be an answer, or far below the best one
  return matches
    .filter((m) => m.coverage >= MIN_COVERAGE && m.score >= 0.2 && m.score >= bestScore * 0.45)
    .slice(0, limit);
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
  PROCUREMENT_ADMIN: 'แอดมินจัดซื้อ-บัญชี',
  FINANCE: 'การเงิน/บัญชี',
  GENERAL_MANAGER: 'ผู้จัดการทั่วไป',
  OWNER: 'เจ้าของ',
  ADMIN: 'ผู้ดูแลระบบ',
};

/** Starter questions shown when the chat opens, by the asker's position */
export function starterQuestions(roles: Role[]): string[] {
  const has = (...r: Role[]) => r.some((x) => roles.includes(x));
  const out: string[] = ['เอกสารค้างอยู่ที่ฝ่ายไหน'];
  if (has('FOREMAN', 'ENGINEER', 'ARCHITECT', 'PROJECT_CLERK')) out.push('เปิดใบขอซื้อยังไง', 'กรอก PR จากรูปหรือ PDF', 'ขอซื้ออุปกรณ์ช่าง', 'พิมพ์ใบสั่งวัสดุหน้างาน', 'รับของหน้างานยังไง', 'เบิกงวดค่าแรงช่าง', 'แก้รายงานประจำวันที่ส่งแล้ว', 'ยกเลิกใบขอซื้อ');
  if (has('ENGINEER', 'ARCHITECT')) out.splice(1, 0, 'วัดพื้นที่ห้องด้วยไม้กายสิทธิ์');
  if (has('PM')) out.push('PM ตรวจใบขอเบิก PRV', 'จ้างช่าง 2 ชุดงานเดียวกัน', 'PM อนุมัติใบขอซื้อ', 'แปลงปูนใน BOQ เป็นถุง', 'ยอด BOQ ไม่ตรงกับไฟล์', 'อัปเดต BOQ ให้ตรงไฟล์');
  if (has('PURCHASING', 'PURCHASING_HEAD')) out.push('ส่งเอกสาร PO ให้แอดมิน', 'ใบขอซื้ออนุมัติแล้วรอเปิด PO', 'จัดหมวดวัสดุใหม่จาก PR', 'แก้ PO ที่อนุมัติแล้ว');
  if (has('PROCUREMENT_ADMIN')) out.push('แอดมินจัดซื้อ-บัญชีทำอะไร', 'รับเอกสารที่จัดซื้อส่งมา', 'แอดมินต้องบันทึกวางบิลไหม', 'รับเอกสารแล้วส่งต่อบัญชียังไง', 'ไฟล์ Pay-in จากบัญชีอยู่ไหน', 'ส่งหลักฐานการชำระเงินให้ซัพพลายเออร์', 'PO ที่ต้องติดตามเอกสาร');
  if (has('FINANCE')) out.push('PO ที่แอดมินรับเอกสารแล้ว รอบัญชีบันทึก', 'บันทึกใบแจ้งหนี้ผู้ขาย', 'จ่ายเงินสดแล้วบันทึกใบกำกับภาษี', 'จ่ายเงินค่าของตาม PO', 'PO เครดิต 30 วันจ่ายเมื่อไหร่', 'แบ่งงวดจ่าย PO', 'เงินสดย่อย', 'ทำใบสำคัญจ่าย');
  if (has('OWNER', 'GENERAL_MANAGER')) out.push('อนุมัติเอกสารที่ K Tec Approve', 'PO ใครอนุมัติ');
  if (has('OWNER', 'ADMIN')) out.push('เพิ่มรายการในแผ่นลิสต์รายการ', 'ลายน้ำรูปโพสต์ Facebook');
  if (has('ADMIN')) out.push('เพิ่มผู้ใช้งานใหม่', 'พนักงานลืมรหัสผ่าน', 'รีโมตช่วยเหลือเครื่องพนักงาน', 'ล้างข้อมูลทั้งระบบ');
  if (has('PM', 'PURCHASING', 'PURCHASING_HEAD', 'FINANCE', 'GENERAL_MANAGER', 'OWNER', 'ADMIN')) out.push('ตั้งผู้อนุมัติแทนตอนลา');
  out.push('ดูสต็อกแต่ละคลัง', 'ตั้งลายเซ็นของตัวเอง', 'ถอดแบบ BOQ จาก PDF');
  return [...new Set(out)].slice(0, 6);
}
