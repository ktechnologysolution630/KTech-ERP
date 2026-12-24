import { describe, expect, it } from 'vitest';
import { readPrImages, type PrImageReader } from '@/server/services/pr-image-read';

const line = { kind: 'GOODS' as const, unitPrice: 12.5, name: 'ท่อ PVC', size: '3/4"', quantity: 8, unit: 'เส้น', groupCode: '30-01', groupWritten: true, usedFor: '' };
const fake: PrImageReader = async (images) => ({
  project: ' K69-004 ',
  neededDate: '2569-12-25',
  deliveryPlace: '',
  receiver: '',
  warnings: [`pages ${images.length}`, ' '],
  lines: [line, { ...line, name: '  ' }, { ...line, name: 'ข้องอ', quantity: -1, unitPrice: -3, groupCode: '77-01' }],
});

describe('reading a photo of a material request', () => {
  it('keeps named lines, clears what cannot be used and turns a Buddhist-era date back', async () => {
    const r = await readPrImages({ pages: { p1: 'AAAA', p2: 'BBBB' } }, fake);
    expect(r).toMatchObject({ project: 'K69-004', neededDate: '2026-12-25', warnings: ['pages 2'] });
    expect(r.lines).toEqual([line, { ...line, name: 'ข้องอ', quantity: 0, unitPrice: 0, groupCode: '' }]);
  });

  it('drops a date that does not exist', async () => {
    const r = await readPrImages({ pages: { p1: 'AAAA' } }, async (i) => ({ ...(await fake(i)), neededDate: '2026-02-31' }));
    expect(r.neededDate).toBe('');
  });

  it('refuses a call without images', async () => {
    await expect(readPrImages({ pages: {} }, fake)).rejects.toThrow('กรุณาเลือกไฟล์ภาพ');
  });
});
