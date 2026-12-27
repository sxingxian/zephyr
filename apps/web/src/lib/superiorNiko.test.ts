import { describe, expect, it } from 'vitest';
import { nikoAsked, noteNiko } from './superiorNiko';

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2027, 0, 1);
const box = () => {
  const m = new Map<string, string>();
  return () => ({
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
  });
};
const blocked = () => {
  throw new Error('storage blocked');
};

describe('when the Superior Niko section shows', () => {
  it('stays hidden for everyone who did not come to link', () => {
    const s = box();
    noteNiko('', s, NOW);
    noteNiko('#two-step', s, NOW);
    expect(nikoAsked('', s, NOW)).toBe(false);
    expect(nikoAsked('', blocked, NOW)).toBe(false);
  });
  it('shows for an hour after Superior Niko opened the app, even once signing in changed the address', () => {
    const s = box();
    noteNiko('#superior-niko', s, NOW);
    expect(nikoAsked('', s, NOW + HOUR - 1)).toBe(true);
    expect(nikoAsked('', s, NOW + HOUR)).toBe(false);
    expect(nikoAsked('', s, NOW - 1)).toBe(false);
  });
  it('still shows at that address when storage is blocked', () => {
    noteNiko('#superior-niko', blocked, NOW);
    expect(nikoAsked('#superior-niko', blocked, NOW)).toBe(true);
  });
});
