import { describe, expect, it } from 'vitest';

// No test waits on wall-clock time. A test waits for a condition it can read
// (until, untilPopstate in helpers.tsx), and time the code needs to move comes
// from a clock the test hands it (vi.useFakeTimers, then advance it). A sleep,
// a poll with a deadline, or a fake clock that follows the real one makes a
// test pass or fail by how fast the machine is. This reads every test file,
// comments left out, and fails on those shapes.
//
// helpers.tsx holds the one real timer (a zero wait, one turn of the event
// loop) and is read like any other file: it calls no timer by name.
const files = import.meta.glob(['./*.ts', './*.tsx'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const SHAPES: [RegExp, string][] = [
  [/\bset(?:Timeout|Interval|Immediate)\s*\(/, 'a real timer: wait for a condition with until, or fake the clock and advance it'],
  [/\bvi\.wait(?:For|Until)\s*\(/, 'a poll with its own deadline: use until or untilAdvanced'],
  [/\bshouldAdvanceTime\b/, 'a fake clock that follows the real one: advance it in the test'],
  [/\bperformance\.now\s*\(/, 'a measure of real time'],
];

// Files allowed a count of these shapes, while they are fixed. The list only
// shrinks: a file with fewer than its number fails too, so the number comes
// down with the fix.
const EXCEPTIONS: Record<string, number> = {};

const SELF = './noWallClock.test.ts';

function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

function hits(src: string): string[] {
  const out: string[] = [];
  code(src)
    .split('\n')
    .forEach((line, i) => {
      for (const [re, why] of SHAPES) if (re.test(line)) out.push(`${i + 1}: ${line.trim()} (${why})`);
    });
  return out;
}

describe('no test waits on wall-clock time', () => {
  it('reads the test files', () => {
    expect(Object.keys(files).length).toBeGreaterThan(50);
    expect(files['./helpers.tsx']).toBeDefined();
  });

  for (const [path, src] of Object.entries(files)) {
    if (path === SELF) continue;
    it(path, () => {
      const found = hits(src);
      const allowed = EXCEPTIONS[path] ?? 0;
      if (found.length > allowed) expect.fail(`${path} waits on wall-clock time:\n${found.join('\n')}`);
      expect(found.length, `${path} has fewer exceptions now: lower its number in EXCEPTIONS`).toBe(allowed);
    });
  }

  it('catches each shape', () => {
    expect(hits('await new Promise((r) => setTimeout(r, 10));')).toHaveLength(1);
    expect(hits('const t = setInterval(tick, 10);')).toHaveLength(1);
    expect(hits('await vi.waitFor(() => expect(x).toBe(1), { timeout: 2000 });')).toHaveLength(1);
    expect(hits('vi.useFakeTimers({ shouldAdvanceTime: true });')).toHaveLength(1);
    expect(hits('const t0 = performance.now();')).toHaveLength(1);
    expect(hits('// a comment naming setTimeout(r, 10)')).toHaveLength(0);
    expect(hits('await vi.advanceTimersByTimeAsync(500);')).toHaveLength(0);
  });

  it('lists only files that exist', () => {
    for (const path of Object.keys(EXCEPTIONS)) expect(files[path], path).toBeDefined();
  });
});
