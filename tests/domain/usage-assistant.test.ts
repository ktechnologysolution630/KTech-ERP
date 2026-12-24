import { readFileSync } from 'fs';
import { describe, expect, test } from 'vitest';
import { buildGuideIndex, parseGuide, searchGuide, starterQuestions } from '@/domain/usage-assistant';

const topics = parseGuide(readFileSync('docs/ktec-usage-guide.html', 'utf8'));
const index = buildGuideIndex(topics);
const best = (q: string, roles: Parameters<typeof searchGuide>[2] = ['PM']) => searchGuide(index, q, roles)[0]?.topic.title;

describe('usage assistant', () => {
  test('splits the manual into how-to topics with menu path, steps and positions', () => {
    expect(topics.length).toBeGreaterThan(100);
    const po = topics.find((t) => t.title === 'เปิดใบสั่งซื้อ')!;
    expect(po.where).not.toBe('');
    expect(po.lines.length).toBeGreaterThan(1);
    expect(po.lines.join(' ')).toMatch(/\[\[[^\]]+\]\]/);
    expect(po.roles.length).toBeGreaterThan(0);
    // Cards in a work line point to the next step
    expect(topics.find((t) => t.id === po.nextId)?.title).toBe('หัวหน้าจัดซื้อตรวจ แล้วเจ้าของอนุมัติ');
  });

  test('answers common questions with the right topic', () => {
    expect(best('เปิด PO ยังไง')).toMatch(/เปิดใบสั่งซื้อ/);
    expect(best('รับของหน้างาน')).toBe('รับของหน้างาน');
    expect(best('ตั้งลายเซ็น')).toBe('ตั้งลายเซ็นของตัวเอง');
    expect(best('เพิ่มผู้ใช้ใหม่')).toBe('ผู้ใช้งาน');
    expect(best('ลืมรหัสผ่าน')).toBe('เข้าสู่ระบบ');
    expect(best('ขอเบิกเงินทดรอง')).toBe('เงินทดรองจ่าย');
    // Live updates: the tip says how often pages refresh by themselves
    for (const q of ['ข้อมูลอัปเดตเรียลไทม์ไหม', 'ต้องกดรีโหลดไหม', 'ข้อมูลไม่อัปเดต']) expect(best(q), q).toBe('พิมพ์ PDF รวมไฟล์แนบ และข้อมูลอัปเดตเอง');
    // BOQ import checked against the file's own total
    for (const q of ['ยอด BOQ ไม่ตรงกับไฟล์', 'ราคาใน BOQ กับในไฟล์ไม่เท่ากัน', 'นำเข้า BOQ เลือกชีตได้ไหม', 'นำเข้า BOQ แล้วครุภัณฑ์ในหน้าสรุปหาย', 'นำเข้า BOQ ราคาต่อ 1 หน่วยต้องคูณเองไหม']) expect(best(q), q).toBe('นำเข้า BOQ จาก Excel: เทียบยอดกับไฟล์ให้เห็นก่อนกดนำเข้า');
    for (const q of ['อัปเดต BOQ ให้ตรงไฟล์', 'BOQ นำเข้าไปแล้วยอดไม่ตรง', 'แทนที่ BOQ ที่มี PO แล้ว']) expect(best(q), q).toBe('BOQ ที่บันทึกไว้ยอดไม่ตรงกับไฟล์: กด อัปเดตให้ตรงไฟล์');
    // BOQ cement ตร.ม. → ถุง: the rate is filled in for the person
    for (const q of ['แปลงปูนใน BOQ เป็นถุง', 'ฉาบปูน 1 ถุงได้กี่ ตร.ม.', 'อัตราแปลงปูนไม่ขึ้น']) expect(best(q), q).toBe('แปลงปูน ตร.ม. เป็น ถุง: ระบบใส่อัตราแปลงให้เลย');
    for (const q of ['ทำไมกดแปลงหน่วยแล้วเหล็กไม่แปลงเป็นเส้น', 'เหล็ก SD 40 Ø 12 แปลงเป็นเส้น', 'แปลงหน่วยไม่คำนวณให้', 'บัวปูนปั้นแปลงเป็นถุง'])
      expect(best(q), q).toBe('แปลงหน่วย เส้น/ก้อน/ถุง: ทุกแถวที่ระบบเจอมีอัตราแปลงใส่ไว้ให้');
    // The note on the store-limited dialog may come first; the how-to card must be right behind it
    expect(searchGuide(index, 'ปรับยอดสต็อก', ['PM']).slice(0, 2).map((m) => m.topic.title)).toContain('นับและปรับยอด');
  });

  test('answers questions about the latest features', () => {
    expect(best('เบิกงวดค่าแรงช่าง', ['FOREMAN'])).toMatch(/ค่าแรงช่าง/);
    expect(best('จ้างช่าง 2 ชุดงานเดียวกัน')).toMatch(/ช่าง 2 ชุด/);
    expect(best('จ่ายเงินค่าของตาม PO', ['FINANCE'])).toMatch(/ค่าของไปที่ PV/);
    expect(best('แบ่งงวดจ่าย PO', ['FINANCE'])).toMatch(/แบ่งงวดจ่าย/);
    expect(best('PO เครดิต 30 วันจ่ายเมื่อไหร่', ['FINANCE'])).toMatch(/เครดิต รอครบกำหนด/);
    expect(best('สินค้าเครดิต 30 อยู่ตรงไหน', ['OWNER'])).toMatch(/เครดิต/);
    expect(best('นำเข้า PDF ใบสั่งซื้อเก่า', ['PURCHASING'])).toMatch(/นำเข้า PDF ใบสั่งซื้อ/);
    expect(best('PO เกินงบ BOQ ใครอนุมัติ', ['PURCHASING'])).toMatch(/เจ้าของอนุมัติ/);
    expect(best('วัดพื้นที่ห้องด้วยไม้กายสิทธิ์', ['ENGINEER'])).toMatch(/ไม้กายสิทธิ์/);
    expect(best('magic wand ใช้ยังไง', ['ARCHITECT'])).toMatch(/ไม้กายสิทธิ์/);
    expect(best('snap ดูดจุดเข้าเส้น', ['ENGINEER'])).toMatch(/Snap/);
    expect(best('ไม่อยากให้ PO พิมพ์ Quotation No.', ['OWNER'])).toBe('เลือกช่องที่พิมพ์ในฟอร์ม PO / PR');
    expect(best('ซ่อนรหัสสินค้าใน PDF', ['ADMIN'])).toBe('เลือกช่องที่พิมพ์ในฟอร์ม PO / PR');
    expect(best('แก้รายงานประจำวันที่ส่งแล้ว', ['FOREMAN'])).toBe('รายงานประจำวัน');
    expect(best('ทำไมไม่เห็นราคาสต็อก', ['FOREMAN'])).toMatch(/ไม่เห็นราคา/);
    expect(best('ดูสต็อกแต่ละคลัง', ['FOREMAN'])).toMatch(/ทีละคลัง/);
    expect(best('ล้างข้อมูลทั้งระบบ', ['ADMIN'])).toBe('ล้างข้อมูลทั้งระบบ');
    expect(best('ตั้งผู้อนุมัติแทนตอนลา', ['PURCHASING_HEAD'])).toMatch(/ผู้อนุมัติแทน/);
    expect(best('หัวหน้าจัดซื้อไม่มา ใครอนุมัติแทน', ['PURCHASING'])).toMatch(/ผู้อนุมัติแทน/);
    expect(best('ลาพักร้อน ให้คนอื่นอนุมัติ', ['PM'])).toMatch(/ผู้อนุมัติแทน/);
    expect(best('รีโมตช่วยเหลือเครื่องพนักงาน', ['ADMIN'])).toMatch(/รีโมตช่วยเหลือ/);
    expect(best('รีโมทเข้าเครื่องพนักงาน', ['ADMIN'])).toMatch(/รีโมตช่วยเหลือ/);
    expect(best('ขอซื้ออุปกรณ์ช่าง', ['FOREMAN'])).toMatch(/อุปกรณ์ช่าง/);
    expect(best('รถเข็นปูนเลือกกลุ่มอะไร', ['FOREMAN'])).toMatch(/อุปกรณ์ช่าง/);
    expect(best('ดอกสว่าน อยู่หมวดไหน', ['PURCHASING'])).toMatch(/อุปกรณ์ช่าง/);
    expect(best('รายการ BOQ เลือกอื่นได้ไหม', ['FOREMAN'])).toMatch(/อุปกรณ์ช่าง/);
    expect(best('ลายน้ำรูปโพสต์ Facebook', ['ADMIN'])).toMatch(/Facebook/);
    expect(best('รูปที่ขึ้นเฟสบุ๊คมีโลโก้ไหม', ['OWNER'])).toMatch(/Facebook/);
    expect(best('อนุมัติโพสต์ facebook ยังไง', ['ADMIN'])).toMatch(/Facebook/);
    expect(best('ต้องใส่ relay server ไหม', ['ADMIN'])).toMatch(/รีโมตช่วยเหลือ/);
    // แอดมินจัดซื้อ-บัญชี
    for (const q of ['แอดมินจัดซื้อ-บัญชีทำอะไร', 'ซัพพลายเออร์วางบิลมาแล้วทำยังไง', 'ติดตามใบเสร็จจากร้าน', 'PO ที่ต้องติดตามเอกสาร']) {
      expect(best(q, ['PROCUREMENT_ADMIN']), q).toMatch(/แอดมินจัดซื้อ-บัญชี/);
    }
    expect(best('ส่งหลักฐานการชำระเงินให้ซัพพลายเออร์', ['PROCUREMENT_ADMIN'])).toMatch(/แอดมินจัดซื้อ-บัญชี/);
    expect(best('ส่งสลิปให้ร้าน', ['PROCUREMENT_ADMIN'])).toMatch(/แอดมินจัดซื้อ-บัญชี/);
    expect(best('รับบิลที่แอดมินส่งมา', ['FINANCE'])).toMatch(/แอดมินจัดซื้อ-บัญชี/);
    // The admin no longer records bills: accounting does
    for (const [q, roles] of [
      ['แอดมินต้องบันทึกวางบิลไหม', ['PROCUREMENT_ADMIN']],
      ['ปุ่มวางบิลหายไปไหน', ['PROCUREMENT_ADMIN']],
      ['ใบแจ้งหนี้ผู้ขายใครบันทึก', ['FINANCE']],
    ] as const) {
      expect(best(q, [...roles]), q).toMatch(/ไม่ต้องบันทึกวางบิลแล้ว|บัญชีบันทึกใบแจ้งหนี้|แอดมินจัดซื้อ-บัญชี/);
    }
    // แอดมินรับเอกสารแล้ว → ส่งต่อบัญชีเอง → จ่ายแล้วกลับมาที่แอดมิน
    for (const [q, roles] of [
      ['รับเอกสารแล้วส่งต่อบัญชียังไง', ['PROCUREMENT_ADMIN']],
      ['PO ที่แอดมินรับเอกสารแล้ว รอบัญชีบันทึก', ['FINANCE']],
      ['จ่ายเงินแล้วกลับมาที่แอดมินไหม', ['PROCUREMENT_ADMIN']],
    ] as const) {
      expect(best(q, [...roles]), q).toMatch(/ส่งต่อไปรอที่บัญชีเอง/);
    }

    expect(best('ปุ่มบันทึกใบแจ้งหนี้อยู่ตรงไหน', ['FINANCE'])).toMatch(/ส่งต่อไปรอที่บัญชีเอง|แอดมินจัดซื้อ-บัญชี/);

    for (const [q, roles] of [
      ['ไฟล์ Pay-in จากบัญชีอยู่ไหน', ['PROCUREMENT_ADMIN']],
      ['แนบไฟล์ payin ใน PV แล้วแอดมินเห็นไหม', ['FINANCE']],
    ] as const) {
      expect(best(q, [...roles]), q).toMatch(/Pay-in/);
    }

    // จัดซื้อส่งเอกสาร PO ให้แอดมินในระบบ
    for (const [q, roles] of [
      ['ส่งเอกสาร PO ให้แอดมิน', ['PURCHASING']],
      ['จัดซื้อส่งไฟล์ PO ยังไง', ['PURCHASING']],
      ['ได้เอกสาร PO จากจัดซื้อแล้ว ได้จากไหน', ['PROCUREMENT_ADMIN']],
      ['รับเอกสารที่จัดซื้อส่งมา', ['PROCUREMENT_ADMIN']],
    ] as const) {
      expect(best(q, [...roles]), q).toBe('จัดซื้อส่งเอกสาร PO ให้แอดมิน');
    }
  });

  test('stale notes replaced by later changes are gone from the manual', () => {
    const titles = topics.map((t) => t.title);
    expect(titles).not.toContain('จ่ายเงินตาม PO ต้องผ่านใบขอเบิก (PO → PRV → PV)');
    expect(titles).not.toContain('งวดรอเบิกขึ้นในเมนู PRV ให้หน้างานกดเบิกเอง');
    expect(topics.find((t) => t.title === 'เปิดใบขอเบิก')!.lines.join(' ')).not.toMatch(/เลือกประเภท: งวดงานผู้รับเหมา/);
  });

  test('says nothing rather than a random topic', () => {
    expect(best('แก้ PO แล้วยอดไม่เปลี่ยน', ['PURCHASING'])).toBe('แก้ PO ที่อนุมัติแล้ว (ปรับราคา / จำนวน)');
    const noPoButton = searchGuide(index, 'ปุ่มสร้าง PO หายไปไหน', ['PURCHASING']).slice(0, 3).map((r) => r.topic.title);
    expect(noPoButton).toContain('ใบขอซื้ออนุมัติแล้วขึ้นในหน้าใบสั่งซื้อ PO ทันที');
    const awaiting = searchGuide(index, 'PR อนุมัติแล้วไปอยู่ไหน', ['PURCHASING']).slice(0, 3).map((r) => r.topic.title);
    expect(awaiting).toContain('ใบขอซื้ออนุมัติแล้วขึ้นในหน้าใบสั่งซื้อ PO ทันที');
    expect(best('เอกสารค้างอยู่ที่ฝ่ายไหน', ['FOREMAN'])).toBe('ป้ายสถานะบอกว่าเอกสารรอฝ่ายไหน');
    expect(best('PR อนุมัติแล้วถึงไหนแล้ว', ['PM'])).toBe('ป้ายสถานะบอกว่าเอกสารรอฝ่ายไหน');
    expect(searchGuide(index, 'แมว')).toEqual([]);
    expect(searchGuide(index, '   ')).toEqual([]);
  });

  test('keeps Thai vowels inside words, so a stray syllable does not match everything', () => {
    // Before: ุ ิ ั were read as spaces, "หุ้น" became "ห น" and matched most of the manual
    expect(searchGuide(index, 'หุ้นตัวไหนดี', ['OWNER'])).toEqual([]);
    expect(searchGuide(index, 'สูตรอาหาร', ['OWNER'])).toEqual([]);
    expect(searchGuide(index, 'มัดจำ', ['FINANCE'])).toEqual([]);
  });

  test('answers from the right card for questions it used to miss', () => {
    expect(best('ยกเลิก PO', ['PURCHASING'])).toBe('ยกเลิกใบสั่งซื้อ (PO)');
    expect(best('ยกเลิกใบขอซื้อ', ['PROJECT_CLERK'])).toBe('ยกเลิกใบขอซื้อ (PR)');
    expect(best('ทำไมยกเลิก PR ไม่ได้', ['FOREMAN'])).toBe('ยกเลิกใบขอซื้อ (PR)');
    expect(best('ยกเลิก PR หลัง PM อนุมัติ', ['PM'])).toBe('ยกเลิกใบขอซื้อ (PR)');
    expect(best('ยกเลิกใบสั่งซื้อได้ไหม', ['PURCHASING'])).toBe('ยกเลิกใบสั่งซื้อ (PO)');
    expect(best('เพิ่มผู้ขาย', ['PURCHASING'])).toBe('เพิ่มซัพพลายเออร์ (ผู้ขาย / ร้านค้า)');
    expect(best('เพิ่มซัพพลายเออร์', ['PURCHASING'])).toBe('เพิ่มซัพพลายเออร์ (ผู้ขาย / ร้านค้า)');
    expect(best('เพิ่มสินค้าใหม่', ['PURCHASING'])).toBe('เพิ่มสินค้าในทะเบียนสินค้า (รหัสสินค้า / วัสดุใหม่)');
    expect(best('จัดหมวดวัสดุใหม่จาก PR', ['PURCHASING'])).toBe('จัดหมวดวัสดุใหม่จาก PR (รอจัดหมวด)');
    expect(best('ย้ายกลุ่มสินค้าที่ระบบจัดผิด', ['PURCHASING'])).toBe('จัดหมวดวัสดุใหม่จาก PR (รอจัดหมวด)');
    expect(best('กลุ่มอื่นๆ ในหมวดงานโครงสร้าง', ['FOREMAN'])).toMatch(/^วัสดุใหม่ใน PR กลุ่ม อื่นๆ/);
    expect(best('หากลุ่มที่ตรงไม่เจอ', ['FOREMAN'])).toMatch(/^วัสดุใหม่ใน PR กลุ่ม อื่นๆ/);
    expect(best('วัสดุใหม่ใน PR ไปไหน', ['FOREMAN'])).toMatch(/วัสดุใหม่(ใน|จาก) PR/);
    expect(best('ลืมรหัสผ่าน', ['FOREMAN'])).toBe('เข้าสู่ระบบ');
    expect(best('พนักงานลืมรหัสผ่าน', ['ADMIN'])).toBe('ผู้ใช้งาน');
    for (const q of ['นอก BOQ ไม่มีให้เลือก', 'ของไม่มีใน BOQ', 'ช่องรายการ BOQ ต้องเลือกอะไร']) expect(best(q, ['FOREMAN']), q).toBe('เปิดใบขอซื้อ');
    expect(best('อยากซื้อปูน', ['FOREMAN'])).toBe('เปิดใบขอซื้อ');
    expect(best('PO ใครอนุมัติ', ['OWNER'])).toMatch(/เจ้าของอนุมัติ/);
    expect(best('แก้ใบขอซื้อ', ['PURCHASING'])).toBe('จัดซื้อแก้ไขใบขอซื้อ (PR)');
    expect(best('ส่งของคืนผู้ขาย', ['PURCHASING'])).toBe('ใบลดหนี้ผู้ขาย / ส่งคืนสินค้า');
    expect(best('ชำระเงินผู้ขาย', ['FINANCE'])).toBe('ทำใบสำคัญจ่าย');
    expect(best('เพิ่มลูกค้า', ['FINANCE'])).toMatch(/ตั้งข้อมูลลูกค้า/);
    expect(best('ทำ BOQ', ['ENGINEER'])).toBe('ทำ BOQ');
    expect(best('งานเพิ่มลด', ['PM'])).toBe('งานเพิ่ม/ลด');
    expect(best('Gantt chart', ['PM'])).toBe('วางแผนงานและอัปเดตความคืบหน้า');
    expect(best('แจ้งเตือน', ['PM'])).toBe('ดูว่ามีงานอะไรรอคุณ');
    expect(best('ส่งรูปหน้างาน', ['FOREMAN'])).toBe('รายงานประจำวัน');
    expect(best('พิมพ์ PDF ใบสั่งซื้อ', ['PURCHASING'])).toBe('พิมพ์ PDF รวมไฟล์แนบ และข้อมูลอัปเดตเอง');
    for (const q of ['กรอก PR จากรูปหรือ PDF', 'Insert ไฟล์ภาพ', 'อ่าน PDF ลงใบขอซื้อ', 'อ่านรูปลงใบขอซื้อ', 'ถ่ายรูปใบสั่งวัสดุแล้วเปิด PR']) {
      expect(best(q, ['FOREMAN']), q).toBe('Insert ไฟล์ภาพ / PDF ใน PR: ระบบอ่านรายการจากไฟล์แล้วกรอกให้');
    }
    for (const q of ['อัปเดตเอกสาร', 'พิมพ์ใบสั่งวัสดุหน้างาน', 'อัปเดตเอกสารใบสั่งวัสดุหน้างาน', 'เปลี่ยนใบสั่งวัสดุเป็นไฟล์ใหม่', 'ดูประวัติแบบฟอร์มเก่า']) {
      expect(best(q, ['ADMIN']), q).toMatch(/อัปเดตเอกสาร/);
    }
    expect(best('เปลี่ยนเลขที่เอกสาร', ['ADMIN'])).not.toMatch(/อัปเดตเอกสาร/);
    expect(starterQuestions(['FOREMAN'])).toContain('พิมพ์ใบสั่งวัสดุหน้างาน');
    expect(starterQuestions(['OWNER'])).toContain('เพิ่มรายการในแผ่นลิสต์รายการ');
    for (const q of ['เพิ่มรายการในใบสั่งวัสดุหน้างาน', 'ใบสั่งวัสดุแก้รายการยังไง', 'เพิ่มรายการในแผ่นลิสต์รายการ']) expect(best(q, ['OWNER']), q).toBe('แก้รายการในแผ่นลิสต์รายการได้ในเว็บ');
    for (const q of ['ดูรหัสกลุ่มที่ไหน', 'พิมพ์แผ่นลิสต์รายการ']) expect(best(q, ['FOREMAN']), q).toBe('ใบสั่งวัสดุหน้างานเหลือหน้าเดียว รหัสกลุ่มแยกเป็นแผ่นลิสต์รายการ');
    expect(best('KDesk ต้องกดยอมรับไหม', ['ADMIN'])).toMatch(/รีโมตช่วยเหลือ/);
  });

  test('points at the line that answers inside a long card', () => {
    const r = searchGuide(index, 'ของมาไม่ครบ', ['FOREMAN'])[0]!;
    expect(r.hits.length).toBeGreaterThan(0);
    expect(r.hits.map((h) => r.topic.lines[h]).join(' ')).toMatch(/ขอปิดยอดค้างรับ/);
    const del = searchGuide(index, 'ลบโครงการ', ['ADMIN'])[0]!;
    expect(del.hits.map((h) => del.topic.lines[h]).join(' ')).toMatch(/ลบโครงการ/);
    // A branch box keeps its label, so the question it answers is part of the text
    expect(topics.find((t) => t.title === 'รับของหน้างาน')!.lines.join(' ')).toMatch(/ทางแยก: ของมาไม่ครบ/);
  });

  test('marks a weak match as "not sure" instead of stating it as the answer', () => {
    for (const q of ['เปิดใบขอซื้อยังไง', 'ยกเลิก PO', 'ทำใบสำคัญจ่าย']) expect(searchGuide(index, q, ['PURCHASING'])[0]!.sure, q).toBe(true);
    for (const r of searchGuide(index, 'ดูเอกสารรออนุมัติ', ['OWNER'])) expect(r.coverage).toBeGreaterThanOrEqual(0.65);
  });

  test('starter questions follow the position', () => {
    expect(starterQuestions(['FOREMAN'])).toContain('รับของหน้างานยังไง');
    expect(starterQuestions(['FINANCE'])).toContain('จ่ายเงินค่าของตาม PO');
    expect(searchGuide(index, 'จ่ายเงินสดแล้วบันทึกใบกำกับภาษี', ['FINANCE']).slice(0, 3).map((m) => m.topic.title)).toContain(
      'เงินสดกับเครดิต: จ่ายเงินสดแล้วต้องบันทึกใบกำกับภาษี และเครดิต 0 วันต้องรับของก่อนจ่าย',
    );
    expect(searchGuide(index, 'เครดิต 0 วันต้องรับของก่อนไหม', ['FINANCE']).slice(0, 3).map((m) => m.topic.title)).toContain(
      'เงินสดกับเครดิต: จ่ายเงินสดแล้วต้องบันทึกใบกำกับภาษี และเครดิต 0 วันต้องรับของก่อนจ่าย',
    );
    expect(starterQuestions(['PM'])).toContain('PM ตรวจใบขอเบิก PRV');
    expect(starterQuestions(['ADMIN']).length).toBeLessThanOrEqual(6);
    expect(starterQuestions(['FOREMAN'])).toContain('ขอซื้ออุปกรณ์ช่าง');
    expect(starterQuestions(['OWNER'])).toContain('ลายน้ำรูปโพสต์ Facebook');
    expect(starterQuestions(['PURCHASING_HEAD'])).toContain('ตั้งผู้อนุมัติแทนตอนลา');
    // Every suggested chip must find an answer
    const all = ['FOREMAN', 'PM', 'PURCHASING', 'PROCUREMENT_ADMIN', 'FINANCE', 'OWNER', 'ADMIN'] as const;
    for (const r of all) for (const q of starterQuestions([r])) expect(searchGuide(index, q, [r]).length, q).toBeGreaterThan(0);
  });
});
