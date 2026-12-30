/**
 * Linking Superior Niko without leaving it: it shows this page in a frame. Only its address may (the page's own
 * frame-ancestors), and every other page of this app stays unframeable. Allowing makes the same code Settings makes, which
 * works once, for ten minutes, and tells it to that one address only. Signing in never happens in the frame.
 */
const NIKO = 'https://app.midnightpoetry.studio';
const el = (id) => document.getElementById(id);
const main = el('link');
const say = el('say');
const allow = el('allow');
const signIn = el('sign-in');
const app = main.dataset.app;
const signInPage = signIn.href;
const tell = (what) => window.parent.postMessage(what, NIKO);
let busy = false;
let done = false;
let turn = 0; // An answer that was overtaken by a later tap or look changes nothing.

/** What went wrong, and what to do about it. */
function show(e) {
  const again = e.code === 'reauth_required';
  const out = e.status === 401;
  const there = out || e.status === 403 || e.status === 428;
  signIn.href = (again && main.dataset.again) || (out ? signInPage : '/');
  signIn.textContent = out || again ? `Sign in to ${app}` : `Open ${app}`;
  signIn.hidden = !there;
  allow.hidden = there;
  say.textContent = again
    ? `For your security, sign in to ${app} again, then come back here.`
    : out
      ? `You’re signed out of ${app}. Sign in, then come back here.`
      : there
        ? `${app} needs something from you first. Open it, then come back here.`
        : e.status
          ? 'That didn’t work. Try again in a moment.'
          : `${app} can’t be reached. Check your connection and try again.`;
}

async function look() {
  if (busy || done) return;
  const mine = ++turn;
  try {
    const r = await call('GET');
    if (mine !== turn) return;
    const may = r.may !== false;
    say.textContent = may ? '' : `Only a grown-up can link ${app}.`;
    signIn.hidden = true;
    allow.hidden = false;
    allow.disabled = !may;
  } catch (e) {
    if (mine !== turn) return;
    show(e);
    allow.disabled = false;
  }
}

allow.addEventListener('click', async (e) => {
  if (!e.isTrusted || busy || done) return;
  turn++;
  busy = allow.disabled = true;
  try {
    const { code } = await call('POST');
    done = true;
    allow.textContent = 'Allowed';
    say.textContent = '';
    tell({ niko: 'code', code });
  } catch (x) {
    show(x);
    allow.disabled = false;
  }
  busy = false;
});

if (window.parent === window) {
  say.textContent = 'Open this from Superior Niko, on its page for this app.';
  allow.hidden = true;
} else {
  // Back from signing in, in the other tab.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void look());
  window.addEventListener('focus', () => void look());
  new ResizeObserver(() =>
    tell({ niko: 'size', height: Math.ceil(main.getBoundingClientRect().height) }),
  ).observe(main);
  tell({ niko: 'ready' });
  void look();
}

async function call(method) {
  const { api, header } = document.getElementById('link').dataset;
  let res;
  try {
    res = await fetch(api, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        accept: 'application/json',
        ...(method === 'POST' && { 'content-type': 'application/json' }),
        ...(header && { [header]: '1' }),
      },
      ...(method === 'POST' && { body: '{}' }),
    });
  } catch {
    throw { status: 0 };
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw { status: res.status, code: data?.error?.code ?? data?.code ?? data?.error };
  return data;
}
