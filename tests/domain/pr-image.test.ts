import { describe, expect, it } from 'vitest';
import { placePrImageLine, projectOfPrImage, type PrImageLine } from '@/domain/pr-image';

const read = (p: Partial<PrImageLine>): PrImageLine => ({ kind: 'GOODS', unitPrice: 0, name: '', size: '', quantity: 1, unit: '', groupCode: '', groupWritten: false, usedFor: '', ...p });
const register = [{ id: 'i1', code: '30-04-001', name: 'บอลวาล์ว 3/4"', unitName: 'ตัว', category: null }];

describe('placing a line read from a photo', () => {
  it('picks the register item of the same name, whatever group was read', () => {
    expect(placePrImageLine(read({ name: 'บอลวาล์ว', size: '3/4"', groupCode: '30-01', groupWritten: true }), register)).toMatchObject({
      itemId: 'i1', unitName: 'ตัว', category: 'งานสุขาภิบาล', group: 'ก๊อกน้ำ วาล์ว และอุปกรณ์', autoType: false,
    });
  });
  it('does not take an item of another size', () => {
    expect(placePrImageLine(read({ name: 'บอลวาล์ว', size: '1"' }), register)).toMatchObject({ itemId: '', description: 'บอลวาล์ว 1"' });
  });
  it('uses the group written on the paper, and marks a judged one as a guess', () => {
    expect(placePrImageLine(read({ name: 'ของแปลก', groupCode: '90-02', groupWritten: true }), [])).toMatchObject({ category: 'อื่น', autoType: false });
    expect(placePrImageLine(read({ name: 'ของแปลก', groupCode: '90-02' }), [])).toMatchObject({ category: 'อื่น', autoType: true });
  });
  it('falls back to the words in the name, and leaves an unread quantity blank', () => {
    expect(placePrImageLine(read({ name: 'สังกะสีลอนเล็ก', quantity: 0 }), [])).toMatchObject({ category: 'งานสถาปัตยกรรม', group: 'งานหลังคา', qty: '' });
    expect(placePrImageLine(read({ name: 'xyz' }), [])).toMatchObject({ category: '', autoType: false });
  });
  it('gives hired work no register item, its own unit, its wage, and only a written group', () => {
    const work = read({ kind: 'LABOR', name: 'บอลวาล์ว 3/4"', groupCode: '30-04', unitPrice: 150 });
    expect(placePrImageLine(work, register)).toMatchObject({ kind: 'LABOR', itemId: '', unitName: 'งาน', estUnitPrice: '150', category: 'งานสุขาภิบาล', group: '' });
    expect(placePrImageLine({ ...work, groupWritten: true }, register).group).toBe('ก๊อกน้ำ วาล์ว และอุปกรณ์');
  });
});

describe('project named on the paper', () => {
  const projects = [
    { code: 'K69-003', name: 'ศูนย์พักพิงสัตว์ไร้บ้าน' },
    { code: 'K69-004', name: 'ศาลเยาวชนและครอบครัวจังหวัดชัยภูมิ' },
  ];
  it('matches by code, then by name, and never guesses', () => {
    expect(projectOfPrImage('K69-004 ศาลเยาวชนฯ', projects)?.code).toBe('K69-004');
    expect(projectOfPrImage('ศูนย์พักพิงสัตว์ไร้บ้าน', projects)?.code).toBe('K69-003');
    expect(projectOfPrImage('บ้านคุณสมชาย', projects)).toBeUndefined();
    expect(projectOfPrImage('', projects)).toBeUndefined();
  });
});
