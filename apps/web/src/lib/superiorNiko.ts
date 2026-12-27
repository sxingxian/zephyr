/**
 * Superior Niko opens this app at #superior-niko. Its section shows only then, for an hour on this device (so signing
 * in first doesn't lose it), and for as long as it is linked. Tidiness only: the server decides who may make a code.
 */
const KEY = 'superior-niko';
const HOUR = 60 * 60 * 1000;
type Store = () => Pick<Storage, 'getItem' | 'setItem'>;
const local: Store = () => localStorage;

export const nikoHere = (hash = location.hash) => hash === '#superior-niko';

/** On start-up, before sign-in or the router can change the address. */
export function noteNiko(hash = location.hash, s = local, now = Date.now()): void {
  if (!nikoHere(hash)) return;
  try {
    s().setItem(KEY, String(now));
  } catch {
    /* storage blocked: it still shows while the address says so */
  }
}

export function nikoAsked(hash = location.hash, s = local, now = Date.now()): boolean {
  if (nikoHere(hash)) return true;
  try {
    const ago = now - Number(s().getItem(KEY));
    return ago >= 0 && ago < HOUR;
  } catch {
    return false;
  }
}
