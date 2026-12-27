import {
  type AlbumItem,
  type GallerySummary,
  type GuestSelection,
  type LibrarySummary,
  MIN_PERSON_FACES,
  type PersonSummary,
  roleCan,
  type Usage,
} from '@zephyr/shared';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { recentlyAuthenticated } from '../auth/session';
import { base64url, hmac, sha256, toPgBytea } from '../crypto';
import { notifyNikoCode } from '../email/notify';
import { type Env, list } from '../env';
import { burstOk, fail, guardWrite, logError, rateLimited, readBody } from '../http';
import { rpc } from '../supabase';
import type { HonoEnv } from '../types';
import { requireMember } from './session-helpers';

/**
 * Superior Niko's questions about a member's photos, once they linked it (…_superior_niko.sql). Look only, in words, and
 * whatever the member themself can see: their own library, the team libraries they're in (as far as their role goes),
 * and what guests picked. Never a photo, a face, a link or a passcode.
 */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O, 1/I/L
const HOURLY = 120;
const SHOWN = 12;
const DAY = 86_400_000;
type Ctx = Context<HonoEnv>;
interface Answer {
  say: string;
  rows: [string, string][];
  /** A page to offer when there is nothing yet (Superior Niko keeps the list). */
  next?: string;
}

function makeCode(): string {
  let out = '';
  while (out.length < 8)
    for (const b of crypto.getRandomValues(new Uint8Array(16)))
      if (b < 248 && out.length < 8) out += ALPHABET[b % 31]; // 248 = 8 × 31, so every character is equally likely
  return out;
}
/** Keyed, so a copy of the database can't be used to work the short code out. */
const codeHash = async (env: Env, code: string) =>
  toPgBytea(await hmac(`niko-code:${code}`, env.GALLERY_PEPPER));
const serverError = (c: Ctx, where: string, err: unknown) => {
  logError(c.get('requestId'), where, err);
  return c.json(fail('server'), 500);
};

/** /api/v1/me/niko: the member's own side. Make a code, see whether it is linked, end it. */
export const meNikoRoutes = new Hono<HonoEnv>();
meNikoRoutes.use(
  '*',
  guardWrite((env) => list(env.APP_ORIGINS)),
  requireMember,
);
meNikoRoutes.get('/', async (c) => {
  try {
    return c.json({
      ok: true,
      linked: await rpc<boolean>(c.env, 'niko_linked', { p_user: c.get('session').userId }),
    });
  } catch (err) {
    return serverError(c, 'niko_get', err);
  }
});
// A link outlives this sign-in, so it takes a recent one, and the account is told by email (docs/security.md 19).
meNikoRoutes.post('/', async (c) => {
  const s = c.get('session');
  if (!recentlyAuthenticated(s.claims)) return c.json(fail('reauth_required'), 403);
  if (!(await burstOk(c, 'niko_code'))) return rateLimited(c, 60);
  try {
    const code = makeCode();
    await rpc(c.env, 'niko_code', { p_user: s.userId, p_code_hash: await codeHash(c.env, code) });
    await notifyNikoCode(c, s.email);
    return c.json({ ok: true, code }, 201); // shown once
  } catch (err) {
    return serverError(c, 'niko_code', err);
  }
});
meNikoRoutes.delete('/', async (c) => {
  try {
    await rpc(c.env, 'niko_end', { p_user: c.get('session').userId });
    return c.body(null, 204);
  } catch (err) {
    return serverError(c, 'niko_end', err);
  }
});

/** /api/v1/niko: Superior Niko's server, with its own token. Not a session, and no other route takes it. */
export const nikoRoutes = new Hono<HonoEnv>();
nikoRoutes.use('*', bodyLimit({ maxSize: 2048, onError: (c) => c.json(fail('invalid'), 413) }));
nikoRoutes.onError((err, c) => serverError(c as Ctx, 'niko', err));

nikoRoutes.post('/exchange', async (c) => {
  const body = await readBody(c, z.object({ code: z.string().max(40) }));
  const code = (body?.code ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const ok =
    code.length === 8 &&
    (await rpc<boolean>(c.env, 'niko_exchange', {
      p_code_hash: await codeHash(c.env, code),
      p_token_hash: toPgBytea(await sha256(token)),
    }));
  return ok === true ? c.json({ token }, 201) : c.json(fail('invalid_code'), 400);
});

const askSchema = z.object({
  ask: z.enum(['albums', 'shared', 'ending', 'picks', 'people', 'library']),
  name: z.string().max(80).default(''),
  /** Minutes behind UTC, as a browser gives it. */
  tz: z.number().int().min(-840).max(840).default(0),
});
nikoRoutes.post('/ask', async (c) => {
  const who = await holder(c);
  if (!who) return c.json(fail('unauthenticated'), 401);
  if (who.asked > HOURLY) return rateLimited(c, 3600);
  const body = await readBody(c, askSchema);
  if (!body) return c.json(fail('invalid'), 400);
  return c.json(await ANSWERS[body.ask](c.env, who.userId, body.name, body.tz));
});
nikoRoutes.delete('/', async (c) => {
  const who = await holder(c);
  if (!who) return c.json(fail('unauthenticated'), 401);
  await rpc(c.env, 'niko_end', { p_user: who.userId });
  return c.json({ ok: true });
});

async function holder(c: Ctx): Promise<{ userId: string; asked: number } | null> {
  const token = /^Bearer ([\w-]{43})$/.exec(c.req.header('Authorization') ?? '')?.[1];
  return token ? rpc(c.env, 'niko_user', { p_token_hash: toPgBytea(await sha256(token)) }) : null;
}

// ---- the answers -------------------------------------------------------------------------------------------
const many = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
const rowsOf = (all: [string, string][]): [string, string][] =>
  all.length > SHOWN
    ? [...all.slice(0, SHOWN - 1), ['And more', `${all.length - SHOWN + 1} others, in Zephyr`]]
    : all;
/** The day a moment falls on where the member is. */
const day = (iso: string, tz: number) =>
  new Date(Date.parse(iso) - tz * 60_000).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
/** Those with the name asked for in theirs; all of them when nothing fits, so there is always an answer. */
function named<T extends { name: string | null }>(all: T[], name: string): { items: T[]; missed: string } {
  const want = name.trim().toLowerCase();
  if (!want) return { items: all, missed: '' };
  const items = all.filter((x) => x.name?.toLowerCase().includes(want));
  return items.length
    ? { items, missed: '' }
    : { items: all, missed: `I found nothing called “${name.trim()}”. ` };
}
const size = (bytes: number) =>
  bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`;

/** The libraries this member may open, their own first: the same list as the app's library switcher. */
const libraries = (env: Env, member: string) =>
  rpc<LibrarySummary[]>(env, 'list_libraries', { p_member: member });
const inTeam = (l: LibrarySummary) => (l.role === 'owner' ? '' : `, in ${l.name}`);
type Open = GallerySummary & { owner: string; where: string };
async function openLinks(env: Env, member: string): Promise<Open[]> {
  const mine = (await libraries(env, member)).filter((l) => roleCan(l.role, 'galleries'));
  const all = await Promise.all(
    mine.map(async (l) =>
      (await rpc<GallerySummary[]>(env, 'list_galleries', { p_owner: l.ownerId })).map((g) => ({
        ...g,
        owner: l.ownerId,
        where: inTeam(l),
      })),
    ),
  );
  return all
    .flat()
    .filter((g) => g.status === 'live' || g.status === 'paused')
    .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
}
const linkRow = (g: Open, tz: number): [string, string] => [
  g.name,
  `${many(g.photoCount, 'photo')}, ends ${day(g.expiresAt, tz)}, opened ${g.views === 1 ? 'once' : `${g.views} times`}${g.status === 'paused' ? ', paused for now' : ''}${g.where}`,
];

const ANSWERS: Record<
  z.output<typeof askSchema>['ask'],
  (env: Env, owner: string, name: string, tz: number) => Promise<Answer>
> = {
  async albums(env, owner, name, tz) {
    const all = (
      await Promise.all(
        (
          await libraries(env, owner)
        ).map(async (l) =>
          (
            await rpc<AlbumItem[]>(env, 'list_albums', { p_owner: l.ownerId })
          ).map((a) => ({
            ...a,
            where: inTeam(l),
          })),
        ),
      )
    ).flat();
    if (!all.length) return { say: 'You have no albums in Zephyr yet.', rows: [], next: 'albums' };
    const { items, missed } = named(all, name);
    return {
      say: `${missed}${items.length === all.length ? `You have ${many(all.length, 'album')} in Zephyr.` : `I found ${many(items.length, 'album')}.`}`,
      rows: rowsOf(
        items.map((a) => [
          a.name,
          `${many(a.photoCount, 'photo')}, changed ${day(a.updatedAt, tz)}${a.where}`,
        ]),
      ),
    };
  },
  async shared(env, owner, name, tz) {
    const all = await openLinks(env, owner);
    if (!all.length) return { say: 'You have no open share links in Zephyr.', rows: [], next: 'shared' };
    const { items, missed } = named(all, name);
    const first = items[0] as Open;
    return {
      say: `${missed}${items.length === 1 ? `“${first.name}” is shared until ${day(first.expiresAt, tz)}.` : `${items.length} share links are open. The first to end is “${first.name}”, on ${day(first.expiresAt, tz)}.`}`,
      rows: rowsOf(items.map((g) => linkRow(g, tz))),
    };
  },
  async ending(env, owner, _name, tz) {
    const soon = (await openLinks(env, owner)).filter((g) => Date.parse(g.expiresAt) < Date.now() + 3 * DAY);
    const first = soon[0];
    if (!first) return { say: 'No share link ends in the next three days.', rows: [] };
    return {
      say:
        soon.length === 1
          ? `Your share link “${first.name}” ends on ${day(first.expiresAt, tz)}.`
          : `${soon.length} of your share links end in the next three days.`,
      rows: rowsOf(soon.map((g) => linkRow(g, tz))),
    };
  },
  async picks(env, owner, name) {
    const picked = (await openLinks(env, owner)).filter((g) => g.favourites > 0);
    if (!picked.length) return { say: 'No guest has picked photos from your open links yet.', rows: [] };
    const { items, missed } = named(picked, name);
    const guests = (
      await Promise.all(
        items.slice(0, SHOWN).map(async (g) =>
          (
            (await rpc<GuestSelection[] | null>(env, 'gallery_favourites', {
              p_owner: g.owner,
              p_id: g.id,
            })) ?? []
          ).map((x): [string, string] => [
            x.name ?? 'A guest',
            `${many(x.photoIds.length, 'photo')} from “${g.name}”${x.sentAt ? '' : ', not sent yet'}${x.note ? `: ${x.note}` : ''}`,
          ]),
        ),
      )
    ).flat();
    return {
      say: `${missed}${many(guests.length, 'guest')} picked photos${items.length === 1 && items[0] ? ` from “${items[0].name}”` : ''}.`,
      rows: rowsOf(guests),
    };
  },
  async people(env, owner, name) {
    const r = await rpc<{ people?: PersonSummary[]; error?: string }>(env, 'ai_people_list', {
      p_owner: owner,
      p_hidden: false,
      p_min: MIN_PERSON_FACES,
    });
    const all = (r.people ?? []).filter((p) => p.name);
    if (!all.length) return { say: 'You haven’t named anyone in your photos yet.', rows: [], next: 'people' };
    const { items, missed } = named(all, name);
    const years = (p: PersonSummary) => {
      const [a, b] = [p.firstAt?.slice(0, 4), p.lastAt?.slice(0, 4)];
      return a && b ? (a === b ? `, from ${a}` : `, from ${a} to ${b}`) : '';
    };
    return {
      say: `${missed}${items.length === 1 && items[0] ? `${items[0].name} is in ${many(items[0].photoCount, 'photo')}.` : `You have named ${items.length} people in your photos.`}`,
      rows: rowsOf(items.map((p) => [p.name ?? '', `${many(p.photoCount, 'photo')}${years(p)}`])),
    };
  },
  async library(env, owner) {
    const u = await rpc<Omit<Usage, 'ok'> | null>(env, 'get_usage', { p_owner: owner });
    if (!u?.photoCount) return { say: 'Your Zephyr library is empty.', rows: [], next: 'library' };
    return {
      say: `You have ${many(u.photoCount, 'photo')} in Zephyr, using ${size(u.usedBytes)} of ${size(u.limitBytes)}.`,
      rows: u.trashBytes ? [['In Trash', `${size(u.trashBytes)}, freed when you empty it`]] : [],
    };
  },
};
