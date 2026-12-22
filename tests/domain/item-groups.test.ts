import { describe, expect, test } from 'vitest';
import { classifyItem, groupOfItemCode, groupsOfCategory, ITEM_GROUPS, nextItemCodeInGroup } from '@/domain/item-groups';
import { STOCK_CATEGORIES } from '@/domain/stock';
import { prSignatures } from '@/domain/pr-type';

describe('item groups', () => {
  test('every category has groups and every group code is its own', () => {
    for (const c of STOCK_CATEGORIES) expect(groupsOfCategory(c).length).toBeGreaterThan(0);
    for (const c of STOCK_CATEGORIES) expect(groupsOfCategory(c).at(-1)!.name).toBe('อื่นๆ');
    expect(new Set(ITEM_GROUPS.map((g) => g.code)).size).toBe(ITEM_GROUPS.length);
    expect(groupsOfCategory('')).toEqual([]);
    expect(groupsOfCategory(null)).toEqual([]);
    expect(groupsOfCategory('อื่น').map((g) => g.name).slice(-3)).toEqual(['อุปกรณ์ช่าง', 'บริการและค่าใช้จ่ายอื่น', 'อื่นๆ']);
  });

  test('an item code CC-GG-NNN names its group', () => {
    expect(groupOfItemCode('10-02-004')).toMatchObject({ category: 'งานโครงสร้าง', name: 'เหล็กเสริม' });
    expect(groupOfItemCode(' 40-01-001 ')).toMatchObject({ name: 'สายไฟฟ้า' });
    expect(groupOfItemCode('80-01-001')).toMatchObject({ category: 'งานเตรียมการ', name: 'ที่พักคนงานและสิ่งอำนวยความสะดวกชั่วคราว' });
    expect(groupOfItemCode('ITM-001')).toBeUndefined();
    expect(groupOfItemCode('99-99-001')).toBeUndefined();
    expect(groupOfItemCode(null)).toBeUndefined();
  });

  test('a picked item is placed by its code, else by its own category', () => {
    expect(classifyItem({ code: '30-03-002', category: 'อื่น' })).toEqual({ category: 'งานสุขาภิบาล', group: 'สุขภัณฑ์' });
    expect(classifyItem({ code: 'ITM-001', category: 'ครุภัณฑ์' })).toEqual({ category: 'ครุภัณฑ์', group: '' });
    expect(classifyItem({ code: 'ITM-002', category: 'ทั่วไป' })).toEqual({ category: '', group: '' });
    expect(classifyItem({ code: 'ITM-003' })).toEqual({ category: '', group: '' });
  });
});

describe('PR signatures', () => {
  test('on every form the requester and the preparer share one box', () => {
    expect(prSignatures('GOODS')).toEqual(['ผู้ขอซื้อ / ผู้จัดทำ', 'ผู้จัดการโครงการ (PM)']);
    expect(prSignatures('LABOR')).toEqual(['ผู้ขอจ้าง / ผู้จัดทำ', 'ผู้จัดการโครงการ (PM)']);
    expect(prSignatures('GOODS_AND_LABOR')).toEqual(['ผู้ขอซื้อ / ผู้จัดทำ', 'ผู้จัดการโครงการ (PM)']);
  });
});

describe('next code in a group', () => {
  test('follows the highest code the register has in the group', () => {
    expect(nextItemCodeInGroup(['10-03-001', '10-03-007', '10-02-050', '20-03-099'], '10-03')).toBe('10-03-008');
  });
  test('keeps the register spelling of 3-digit groups', () => {
    expect(nextItemCodeInGroup(['10-003-274', '10-003-099', 'MAT-6912-0001'], '10-03')).toBe('10-003-275');
    expect(groupOfItemCode('10-003-274')?.name).toBe('เหล็กรูปพรรณ');
  });
  test('starts a new group at 001', () => {
    expect(nextItemCodeInGroup(['10-03-001'], '40-01')).toBe('40-01-001');
  });
});
