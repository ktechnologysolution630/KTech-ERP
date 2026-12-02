import { getDb } from '@/db/client';
import { bangkokDateString } from '@/domain/thai';
import { requireUser } from '@/server/auth/current-user';
import { can } from '@/server/policy';
import { listItems, listVendors } from '@/server/services/master';
import { getStockPageData } from '@/server/services/stock';
import { listBoqTreeForStock, listStockDocs } from '@/server/services/stock-docs';
import { StockClient } from './stock-client';

export default async function StockPage() {
  const actor = await requireUser();
  const db = await getDb();
  const [data, vendors, boqTree, docs, register] = await Promise.all([
    getStockPageData(db, actor),
    listVendors(db),
    listBoqTreeForStock(db, actor),
    listStockDocs(db, actor),
    listItems(db),
  ]);
  return (
    <StockClient
      data={data}
      canDelete={can(actor, 'data.delete')}
      docOptions={{
        vendors: vendors.filter((v) => v.active).map((v) => ({ id: v.id, code: v.code, name: v.name })),
        boqTree,
        docs,
        register: register.filter((i) => i.active).map((i) => ({ code: i.code, name: i.name, unit: i.unitName, category: i.category ?? '' })),
        meName: actor.name,
        today: bangkokDateString(),
      }}
    />
  );
}
