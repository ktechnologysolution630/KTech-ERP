import { describe, expect, it } from 'vitest';
import { readPoPdf, type PoPdfReader } from '@/server/services/po-pdf-read';

const fake: PoPdfReader = async (images, fileName) => ({
  warnings: [`pages ${images.length} ${fileName}`],
  orders: [
    {
      poNumber: ' K69-003-260127 ',
      date: '2569-12-02',
      vendor: 'บริษัท ดูโฮม จำกัด (มหาชน)',
      project: 'K69-003 ศูนย์พักพิงสัตว์ไร้บ้าน',
      lines: [
        { name: 'ทินเนอร์ BARCO (AAA) 11KG.', quantity: 6, unit: 'ปี๊ป', unitPrice: 764.73, itemCode: '' },
        { name: 'ค่าขนส่ง', quantity: 0, unit: 'เที่ยว', unitPrice: 500, itemCode: '' },
        { name: '  ', quantity: 3, unit: 'ชิ้น', unitPrice: 0, itemCode: '' },
      ],
    },
    { poNumber: '', date: 'n/a', vendor: '', project: '', lines: [] },
  ],
});

describe('reading an earlier PO pdf', () => {
  it('keeps receivable lines, turns a Buddhist-era date into a calendar date and drops empty orders', async () => {
    const r = await readPoPdf({ fileName: 'po.pdf', pages: { p1: 'AAAA', p2: 'BBBB' } }, fake);
    expect(r.warnings).toEqual(['pages 2 po.pdf']);
    expect(r.orders).toHaveLength(1);
    expect(r.orders[0]).toMatchObject({ poNumber: 'K69-003-260127', date: '2026-12-02' });
    expect(r.orders[0]!.lines).toEqual([{ name: 'ทินเนอร์ BARCO (AAA) 11KG.', quantity: 6, unit: 'ปี๊ป', unitPrice: 764.73, itemCode: '' }]);
  });

  it('refuses a call without pages', async () => {
    await expect(readPoPdf({ pages: {} }, fake)).rejects.toThrow('กรุณาเลือกไฟล์ PDF ใบสั่งซื้อ');
  });
});
