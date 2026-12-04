// Container start-up (deploy/nas): waits for Postgres, applies migrations, and creates the first admin
// only on an empty database. A database restored from a backup keeps its own users untouched.
import { sql } from 'drizzle-orm';
import { getDb } from './client';
import { runMigrations } from './migrate';
import { runSeed } from './seed';

async function waitForDb() {
  for (let attempt = 1; ; attempt++) {
    try {
      const db = await getDb();
      await db.execute(sql`select 1`);
      return db;
    } catch (err) {
      if (attempt >= 60) throw err;
      console.log(`db-init: waiting for database (${attempt}/60)`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

(async () => {
  const db = await waitForDb();
  await runMigrations(db);
  const result = await db.execute(sql`select count(*)::int as n from users`);
  const rows = ('rows' in result ? result.rows : result) as Array<{ n: number }>;
  if (Number(rows[0]?.n ?? 0) === 0) {
    await runSeed(db);
    console.log('db-init: empty database, first admin created');
  } else {
    console.log('db-init: migrations done, existing users kept');
  }
  process.exit(0);
})().catch((err) => {
  console.error('db-init failed:', err);
  process.exit(1);
});
