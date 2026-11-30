import { describe, expect, it } from 'vitest';
import { workspaceTasks } from '../data/workspaceTasks';
import { SessionSummary } from '../types';

const s = (id: string, title: string, workspace: string, extra: Partial<SessionSummary> = {}): SessionSummary =>
  ({ id, title, workspace, started: '2026-11-30T10:00:00Z', ...extra }) as SessionSummary;

describe("a workspace's task on the Runners page", () => {
  const REVIEW = 'Review turn 3 of the session "Fix the login page": look for bugs in the diff and report';
  it("is the person's session title, never a review prompt", () => {
    const task = workspaceTasks([
      s('s1', 'Fix the login page', 'ws_a'),
      // A review asked for by s1, run in the same workspace: titled by its prompt.
      s('s2', REVIEW, 'ws_a', { origin: { kind: 'asked', session: 's1', turn: 't1' } }),
    ]);
    expect(task('ws_a')).toBe('Fix the login page');
  });

  it('a workspace holding only an asked session is named by the session that asked', () => {
    const task = workspaceTasks([
      s('s1', 'Fix the login page', 'ws_a'),
      s('s2', REVIEW, 'ws_b', { origin: { kind: 'asked', session: 's1', turn: 't1' } }),
    ]);
    expect(task('ws_b')).toBe('Fix the login page');
    expect(task('ws_b')).not.toContain('Review turn');
  });

  it('an asked session whose asker is not known shows no task rather than its prompt', () => {
    const task = workspaceTasks([s('s2', REVIEW, 'ws_c', { origin: { kind: 'asked', session: 'gone', turn: 't1' } })]);
    expect(task('ws_c')).toBeUndefined();
  });

  it('follows a chain of askers up to the session the person started; a loop or a lost link names nothing', () => {
    const asked = (id: string, by: string, ws: string) => s(id, `Review prompt of ${id}`, ws, { origin: { kind: 'asked', session: by, turn: 't' } });
    const task = workspaceTasks([
      s('s1', 'Fix the login page', 'ws_a'),
      asked('s2', 's1', 'ws_b'),
      asked('s3', 's2', 'ws_c'),
      asked('s4', 's5', 'ws_d'),
      asked('s5', 's4', 'ws_e'),
      asked('s6', 'missing', 'ws_f'),
    ]);
    // Two levels: s3 was asked by s2, which s1 asked.
    expect(task('ws_c')).toBe('Fix the login page');
    expect(task('ws_d')).toBeUndefined();
    expect(task('ws_e')).toBeUndefined();
    expect(task('ws_f')).toBeUndefined();
  });

  it('several sessions of the person in one workspace are listed once each', () => {
    const task = workspaceTasks([s('s1', 'Fix it', 'ws_d'), s('s2', 'Then ship it', 'ws_d'), s('s3', 'Fix it', 'ws_d')]);
    expect(task('ws_d')).toBe('Fix it, Then ship it');
  });

  it('a session with no title is named by its id; a workspace with no session has no task', () => {
    const task = workspaceTasks([s('s9', '', 'ws_e')]);
    expect(task('ws_e')).toBe('s9');
    expect(task('ws_none')).toBeUndefined();
  });
});
