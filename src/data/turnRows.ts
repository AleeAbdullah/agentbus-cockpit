import type { Turn } from '../types';

// Whether two plain values (what a turn row holds: strings, numbers, plain
// objects and arrays of them) are the same, field by field.
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bs = b as unknown[];
    return a.length === bs.length && a.every((x, i) => sameValue(x, bs[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(ao), ...Object.keys(bo)]);
  for (const k of keys) if (!sameValue(ao[k], bo[k])) return false;
  return true;
}

// A new read of the turn list, with each row that did not change kept as the
// object already shown. Every read builds new rows; keeping the old ones means
// the conversation renders only the turns whose row did change. Returns prev
// itself when nothing changed.
export function keepRows(prev: Turn[], next: Turn[]): Turn[] {
  if (prev.length === 0) return next;
  const was = new Map(prev.map((t) => [t.id, t]));
  let changed = prev.length !== next.length;
  const out = next.map((t, i) => {
    const old = was.get(t.id);
    const row = old && sameValue(old, t) ? old : t;
    if (row !== prev[i]) changed = true;
    return row;
  });
  return changed ? out : prev;
}

// How many turns the session has: the newest turn's number. The list may hold
// only the newest pages of a long session, so its length is not the count.
export function turnTotal(turns: { turnNumber: number }[]): number {
  let n = turns.length;
  for (const t of turns) if (t.turnNumber > n) n = t.turnNumber;
  return n;
}

// The line above the turns held while a session's first turns are not read:
// how many there are, from the oldest turn held.
export function earlierTurns(oldestHeld: number | undefined): string {
  const n = (oldestHeld ?? 1) - 1;
  if (n <= 0) return 'Earlier turns';
  return `${n.toLocaleString('en-US')} earlier ${n === 1 ? 'turn' : 'turns'}`;
}
