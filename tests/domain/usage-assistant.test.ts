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
    expect(topics.find((t) => t.id === po.nextId)?.title).toBe('หัวหน้าจัดซื้อตรวจ แล้วผู้มีอำนาจอนุมัติ');
  });

  test('answers common questions with the right topic', () => {
    expect(best('เปิด PO ยังไง')).toMatch(/เปิดใบสั่งซื้อ/);
    expect(best('รับของหน้างาน')).toBe('รับของหน้างาน');
    expect(best('ตั้งลายเซ็น')).toBe('ตั้งลายเซ็นของตัวเอง');
    expect(best('เพิ่มผู้ใช้ใหม่')).toBe('ผู้ใช้งาน');
    expect(best('ลืมรหัสผ่าน')).toBe('เข้าสู่ระบบ');
    expect(best('ขอเบิกเงินทดรอง')).toBe('เงินทดรองจ่าย');
    expect(best('ปรับยอดสต็อก')).toBe('นับและปรับยอด');
  });

  test('says nothing rather than a random topic', () => {
    expect(searchGuide(index, 'แมว')).toEqual([]);
    expect(searchGuide(index, '   ')).toEqual([]);
  });

  test('starter questions follow the position', () => {
    expect(starterQuestions(['FOREMAN'])).toContain('รับของหน้างานยังไง');
    expect(starterQuestions(['FINANCE'])).toContain('ทำใบสำคัญจ่าย');
    expect(starterQuestions(['ADMIN']).length).toBeLessThanOrEqual(6);
  });
});
