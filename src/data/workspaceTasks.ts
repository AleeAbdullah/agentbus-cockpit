import { SessionSummary } from '../types';

// Each workspace's task, for the Runners page: the title of the session (or
// sessions) the person started in it, newest first. The workspace list names
// no session. A session another agent asked for (a review) is titled by its
// prompt, which is not a task: it counts only when no session of the person's
// is in the workspace, and then it is named by the session that asked. When
// that one was asked too, the chain is followed up to the session the person
// started; a chain that loops or loses a link names nothing.
export function workspaceTasks(sessions: SessionSummary[]): (workspace: string) => string | undefined {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const personOf = (s: SessionSummary): string | undefined => {
    const seen = new Set<string>();
    let cur: SessionSummary | undefined = s;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      if (cur.origin?.kind !== 'asked') return cur.title || cur.id;
      cur = cur.origin.session ? byId.get(cur.origin.session) : undefined;
    }
    return undefined;
  };
  const own = new Map<string, string[]>();
  const asked = new Map<string, string[]>();
  for (const s of sessions) {
    if (!s.workspace) continue;
    const isAsked = s.origin?.kind === 'asked';
    const into = isAsked ? asked : own;
    const t = isAsked ? personOf(s) : s.title || s.id;
    if (t) into.set(s.workspace, [...new Set([...(into.get(s.workspace) ?? []), t])]);
  }
  return (ws) => (own.get(ws) ?? asked.get(ws))?.join(', ');
}
