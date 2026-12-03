import { describe, expect, test } from 'vitest';
import { eq } from 'drizzle-orm';
import { stockDocs, stockMovements } from '@/db/schema';
import { can } from '@/server/policy';
import { getStockPageData, upsertStockItem } from '@/server/services/stock';
import { CENTRAL_KEY, getStockCard } from '@/server/services/stock-card';
import { createStockDoc, listStockDocs } from '@/server/services/stock-docs';
import { bangkokDateString } from '@/domain/thai';
import { seedBasics } from '../helpers/fixtures';
import { createTestDb } from '../helpers/test-db';

describe('stock prices are hidden from site staff', () => {
  test('foremen see quantities only; PM and office roles see prices', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    expect(can(f.users.foreman, 'stock.prices')).toBe(false);
    for (const u of [f.users.pm, f.users.buyer, f.users.finance, f.users.owner, f.users.admin]) expect(can(u, 'stock.prices')).toBe(true);

    const cement = await upsertStockItem(db, f.users.buyer, { name: 'ปูนซีเมนต์', unit: 'ถุง', unitCost: 150 });
    await createStockDoc(db, f.users.buyer, {
      type: 'RECEIVE',
      docDate: bangkokDateString(),
      projectId: null,
      warehouseName: '',
      vendorId: f.vendorCo,
      taxType: 'NONE',
      lines: [{ stockItemId: cement.id, quantity: 10, unitPrice: 150 }],
    });

    const site = await getStockPageData(db, f.users.foreman);
    expect(site.permissions.showPrices).toBe(false);
    const it = site.items.find((i) => i.id === cement.id)!;
    expect([it.totalQty, it.unitCost, it.totalValue]).toEqual([10, 0, 0]);
    expect(site.movements.every((m) => m.value === 0)).toBe(true);
    expect(site.monthly.every((m) => m.receiveValue === 0 && m.issueValue === 0)).toBe(true);
    expect((await listStockDocs(db, f.users.foreman)).every((d) => d.net === 0)).toBe(true);

    const pm = await getStockPageData(db, f.users.pm);
    expect(pm.permissions.showPrices).toBe(true);
    expect(pm.items.find((i) => i.id === cement.id)!.totalValue).toBe(1500);

    const card = await getStockCard(db, f.users.foreman, { stockItemId: cement.id, store: CENTRAL_KEY, from: '2026-01-01', to: bangkokDateString() });
    expect(card.showPrices).toBe(false);
    expect(card.closing).toEqual({ qty: 10, value: 0, avgCost: 0 });
    expect(card.rows.every((r) => r.valueIn === 0 && r.unitCost === 0 && r.balanceValue === 0)).toBe(true);
  });

  test('a receipt by a foreman, who sends no price, is costed at the item cost price', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    const cement = await upsertStockItem(db, f.users.buyer, { name: 'ปูนซีเมนต์', unit: 'ถุง', unitCost: 150 });
    const gr = await createStockDoc(db, f.users.foreman, {
      type: 'RECEIVE',
      docDate: bangkokDateString(),
      projectId: f.projectA,
      warehouseName: '',
      supplierName: 'ร้านวัสดุ',
      taxType: 'NONE',
      lines: [{ stockItemId: cement.id, quantity: 4 }],
    });
    const [doc] = await db.select().from(stockDocs).where(eq(stockDocs.id, gr.id));
    expect(doc!.net).toBe('600.00');
    const [line] = await db.select().from(stockMovements).where(eq(stockMovements.docId, gr.id));
    expect(line!.unitCost).toBe('150.00');
  });
});
