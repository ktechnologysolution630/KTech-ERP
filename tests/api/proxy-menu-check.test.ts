import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { forgetMenuChecks, proxy } from '@/proxy';
import { menuKeysForPath } from '@/domain/menu';

const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';

const send = (path: string, token = 'token-a') =>
  proxy(new NextRequest(`http://localhost${path}`, { headers: { 'user-agent': WINDOWS, cookie: `ktec_session=${token}` } }));

/** What the app answers when the proxy asks which menus are hidden */
let answer: () => Promise<Response>;

describe('the proxy when the menu check fails (fail closed)', () => {
  beforeEach(() => {
    forgetMenuChecks();
    vi.stubGlobal('fetch', vi.fn(() => answer()));
  });
  afterEach(() => vi.unstubAllGlobals());

  const works = (hiddenMenus: string[]) => () => Promise.resolve(Response.json({ hiddenMenus }));
  const down = () => Promise.reject(new Error('ECONNREFUSED'));

  test('a menu the user may open goes through', async () => {
    answer = works([]);
    expect((await send('/dashboard')).status).toBe(200);
  });

  test('a hidden menu is refused', async () => {
    answer = works(['DASHBOARD']);
    const res = await send('/dashboard');
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('http://localhost/no-access?menu=DASHBOARD');
  });

  test('with no answer a page is held back with a way to try again, not let through', async () => {
    answer = down;
    const res = await send('/dashboard');
    expect(res.status).toBe(303);
    const to = new URL(res.headers.get('location')!);
    expect(to.pathname).toBe('/no-access');
    expect(to.searchParams.get('check')).toBe('failed');
    expect(to.searchParams.get('retry')).toBe('/dashboard');
  });

  test('with no answer an API call gets 503, not the data', async () => {
    answer = () => Promise.resolve(new Response('boom', { status: 500 }));
    const path = '/api/pdf/po?id=x';
    const res = await send(path);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'MENU_CHECK_FAILED' });
  });

  test('someone already working keeps their last known menus through a brief failure', async () => {
    answer = works(['DASHBOARD']);
    await send('/projects');
    answer = down;
    expect((await send('/projects')).status).toBe(200);
    // and what was hidden stays hidden
    expect(new URL((await send('/dashboard')).headers.get('location')!).searchParams.get('check')).toBeNull();
    // another session has no last answer, so it is held back
    expect(new URL((await send('/projects', 'token-b')).headers.get('location')!).searchParams.get('check')).toBe('failed');
  });

  test('pages without a menu (the inbox, the no-access page) never wait on the check', async () => {
    answer = down;
    expect(menuKeysForPath('/no-access')).toEqual([]);
    expect((await send('/no-access?check=failed')).status).toBe(200);
  });
});
