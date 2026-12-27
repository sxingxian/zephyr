import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app';
import {
  APP,
  call,
  env,
  initKeys,
  installFetch,
  type Jar,
  jar,
  read,
  resetWorld,
  sbToken,
  type User,
  world,
} from './helpers';

/** Superior Niko's link and answers. The rules in the database are tested in SQL (98_superior_niko_test.sql). */
const MEI: User = { id: '20000000-0000-0000-0000-000000000001', email: 'mei@example.com', passkeys: 1 };
const TEAM = '20000000-0000-0000-0000-000000000002';
const VIEW = '20000000-0000-0000-0000-000000000003';
const db = { code: '', token: '', asked: 0 };
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const gallery = (name: string, days: number, x = {}) => ({
  id: name,
  name,
  status: 'live',
  photoCount: 12,
  coverPhotoId: null,
  passcode: true,
  downloads: 'web',
  expiresAt: inDays(days),
  pausedUntil: null,
  views: 1,
  favourites: 0,
  createdAt: inDays(-1),
  ...x,
});
const album = (name: string, photoCount: number) => ({
  id: name,
  name,
  photoCount,
  coverPhotoIds: [],
  createdAt: inDays(-9),
  updatedAt: '2026-12-20T18:00:00Z',
});

async function signedIn(authAgo = 0): Promise<Jar> {
  const j = jar();
  j.cookies.set('__Host-zs-at', await sbToken({ sub: MEI.id, email: MEI.email, authAgo }));
  return j;
}
/** Superior Niko's server: no cookie and no Origin. */
const niko = (method: string, path: string, body?: unknown, token?: string) =>
  app.request(
    `${APP}/api/v1/niko${path}`,
    {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    },
    env,
  );
async function link(): Promise<string> {
  const made = await read(await call('/api/v1/me/niko', { method: 'POST', jar: await signedIn(), body: {} }));
  return ((await (await niko('POST', '/exchange', { code: made.code })).json()) as { token: string }).token;
}
const ask = async (token: string, q: string, name = '') =>
  (await (await niko('POST', '/ask', { ask: q, name, tz: -480 }, token)).json()) as {
    say: string;
    rows: [string, string][];
    next?: string;
  };

beforeAll(initKeys);
beforeEach(() => {
  resetWorld();
  installFetch();
  Object.assign(db, { code: '', token: '', asked: 0 });
  Object.assign(world.rpc, {
    niko_code: (a: Record<string, unknown>) => {
      db.code = String(a.p_code_hash);
      return null;
    },
    niko_linked: () => !!db.token,
    niko_exchange: (a: Record<string, unknown>) => {
      if (!db.code || a.p_code_hash !== db.code) return false;
      db.token = String(a.p_token_hash);
      db.code = '';
      return true;
    },
    niko_user: (a: Record<string, unknown>) =>
      db.token && a.p_token_hash === db.token ? { userId: MEI.id, asked: ++db.asked } : null,
    niko_end: () => {
      db.token = '';
      return null;
    },
    list_libraries: () => [
      { ownerId: MEI.id, name: 'Mei', role: 'owner' },
      { ownerId: TEAM, name: 'Tan Studio', role: 'editor' },
      { ownerId: VIEW, name: 'Lim Family', role: 'viewer' },
    ],
    list_albums: () => [],
    list_galleries: () => [],
    ai_people_list: () => ({ people: [] }),
    get_usage: () => ({ photoCount: 0 }),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('linking', () => {
  it('takes a session, a recent sign-in and our own page, and tells the account by email', async () => {
    expect((await call('/api/v1/me/niko', { method: 'POST', body: {} })).status).toBe(401);
    const old = await call('/api/v1/me/niko', { method: 'POST', jar: await signedIn(601), body: {} });
    expect([old.status, (await read(old)).error]).toEqual([403, 'reauth_required']);
    expect(
      (
        await call('/api/v1/me/niko', {
          method: 'POST',
          jar: await signedIn(),
          body: {},
          origin: 'https://evil.example',
        })
      ).status,
    ).toBe(403);
    expect(db.code).toBe('');
    const made = await read(
      await call('/api/v1/me/niko', { method: 'POST', jar: await signedIn(), body: {} }),
    );
    expect(made.code).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);
    const mail = world.emails.map((m) => JSON.stringify(m));
    expect(mail).toHaveLength(1);
    expect(mail[0]).toContain('A code to link Superior Niko was made');
    expect(mail[0]).not.toContain(made.code);
    expect(JSON.stringify(world.calls.map((c) => c.body))).not.toContain(made.code);
  });

  it('swaps a code once for a token that is not a session, and ends from either side', async () => {
    const made = await read(
      await call('/api/v1/me/niko', { method: 'POST', jar: await signedIn(), body: {} }),
    );
    expect((await niko('POST', '/exchange', { code: 'AAAAAAAA' })).status).toBe(400);
    const res = await niko('POST', '/exchange', {
      code: `${made.code.slice(0, 4).toLowerCase()}-${made.code.slice(4)}`,
    });
    expect(res.status).toBe(201);
    const { token } = (await res.json()) as { token: string };
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(JSON.stringify(world.calls.map((c) => c.body))).not.toContain(token);
    expect((await niko('POST', '/exchange', { code: made.code })).status).toBe(400);
    expect(
      (await app.request(`${APP}/api/v1/albums`, { headers: { authorization: `Bearer ${token}` } }, env))
        .status,
    ).toBe(401);
    expect((await niko('POST', '/ask', { ask: 'albums' }, 'x'.repeat(43))).status).toBe(401);
    expect((await niko('DELETE', '', undefined, token)).status).toBe(200);
    expect((await niko('POST', '/ask', { ask: 'albums' }, token)).status).toBe(401);
    const again = await link();
    expect((await call('/api/v1/me/niko', { method: 'DELETE', jar: await signedIn() })).status).toBe(204);
    expect((await niko('POST', '/ask', { ask: 'albums' }, again)).status).toBe(401);
  });

  it('answers only its own questions, 120 an hour', async () => {
    const token = await link();
    expect((await niko('POST', '/ask', { ask: 'photos' }, token)).status).toBe(400);
    db.asked = 120;
    expect((await niko('POST', '/ask', { ask: 'albums' }, token)).status).toBe(429);
  });
});

describe('answers', () => {
  it('says so when there is nothing, with a page to go to', async () => {
    const token = await link();
    expect(await ask(token, 'albums')).toEqual({
      say: 'You have no albums in Zephyr yet.',
      rows: [],
      next: 'albums',
    });
    expect((await ask(token, 'shared')).next).toBe('shared');
    expect(await ask(token, 'ending')).toEqual({
      say: 'No share link ends in the next three days.',
      rows: [],
    });
    expect((await ask(token, 'picks')).rows).toEqual([]);
    expect((await ask(token, 'people')).next).toBe('people');
    expect((await ask(token, 'library')).next).toBe('library');
  });

  it('covers their own library and the ones shared with them, as far as their role goes', async () => {
    world.rpc.list_albums = (a) =>
      a.p_owner === MEI.id
        ? [album('Bali', 24), album('Home', 1)]
        : a.p_owner === VIEW
          ? [album('Grandma', 9)]
          : [];
    world.rpc.list_galleries = (a) =>
      a.p_owner === MEI.id
        ? [gallery('Bali for Jun', 9), gallery('Old', -1, { status: 'expired' })]
        : a.p_owner === TEAM
          ? [gallery('Wedding', 2, { favourites: 3, views: 4 })]
          : [gallery('Not for viewers', 1)];
    world.rpc.gallery_favourites = (a) =>
      a.p_owner === TEAM && a.p_id === 'Wedding'
        ? [{ guestId: 'g', name: 'Aisha', note: 'The first dance!', sentAt: inDays(0), photoIds: ['1', '2'] }]
        : null;
    const token = await link();
    const albums = await ask(token, 'albums');
    expect(albums.say).toBe('You have 3 albums in Zephyr.');
    expect(albums.rows).toEqual([
      ['Bali', '24 photos, changed Mon 21 Dec'], // already Monday in Singapore
      ['Home', '1 photo, changed Mon 21 Dec'],
      ['Grandma', '9 photos, changed Mon 21 Dec, in Lim Family'],
    ]);
    expect((await ask(token, 'albums', 'bali')).rows).toHaveLength(1);
    expect((await ask(token, 'albums', 'Paris')).say).toBe(
      'I found nothing called “Paris”. You have 3 albums in Zephyr.',
    );
    const shared = await ask(token, 'shared');
    expect(shared.say).toContain('2 share links are open. The first to end is “Wedding”');
    expect(shared.rows.map((r) => r[0])).toEqual(['Wedding', 'Bali for Jun']);
    expect(shared.rows[0]?.[1]).toMatch(/opened 4 times, in Tan Studio$/);
    expect((await ask(token, 'ending')).say).toContain('Your share link “Wedding” ends on');
    expect(await ask(token, 'picks')).toEqual({
      say: '1 guest picked photos from “Wedding”.',
      rows: [['Aisha', '2 photos from “Wedding”: The first dance!']],
    });
  });

  it('tells who they named and how full it is', async () => {
    world.rpc.ai_people_list = () => ({
      people: [
        { name: 'Jun', photoCount: 30, firstAt: '2024-01-01', lastAt: '2026-02-02' },
        { name: null, photoCount: 5 },
      ],
    });
    world.rpc.get_usage = () => ({ photoCount: 1200, usedBytes: 4.2e9, limitBytes: 1e11, trashBytes: 5e7 });
    const token = await link();
    expect(await ask(token, 'people')).toEqual({
      say: 'Jun is in 30 photos.',
      rows: [['Jun', '30 photos, from 2024 to 2026']],
    });
    expect(await ask(token, 'library')).toEqual({
      say: 'You have 1200 photos in Zephyr, using 4.2 GB of 100.0 GB.',
      rows: [['In Trash', '50 MB, freed when you empty it']],
    });
  });
});
