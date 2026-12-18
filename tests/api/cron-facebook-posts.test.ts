import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createTestDb } from '../helpers/test-db';
import { GET } from '@/app/api/cron/facebook-posts/route';

const session = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@/db/client', () => ({ getDb: vi.fn(async () => session.db) }));

const call = (auth?: string) =>
  GET(new Request('http://localhost/api/cron/facebook-posts', { headers: auth ? { authorization: auth } : {} }));

describe('facebook posts scheduler route', () => {
  beforeEach(async () => {
    session.db = await createTestDb();
    vi.stubEnv('CRON_SECRET', 'a-long-test-secret');
    vi.stubEnv('FACEBOOK_PAGE_ID', '');
    vi.stubEnv('FACEBOOK_PAGE_ACCESS_TOKEN', '');
  });
  afterEach(() => vi.unstubAllEnvs());

  test('refuses callers without the secret, and when no secret is set', async () => {
    expect((await call()).status).toBe(401);
    expect((await call('Bearer wrong')).status).toBe(401);
    vi.stubEnv('CRON_SECRET', '');
    expect((await call('Bearer ')).status).toBe(401);
  });

  test('runs with the secret and does not post while the page is not connected', async () => {
    const res = await call('Bearer a-long-test-secret');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.published).toMatchObject({ posted: [], skipped: 'FACEBOOK_NOT_CONFIGURED' });
  });
});
