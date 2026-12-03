// POST /api/v0/workspaces with a typed folder: the service answers 202 while
// the machine checks the folder, and the cockpit sends the same POST again,
// with the same idempotency_key, until 201 or a 400 refusal. A 202's workspace
// id does not exist yet, so no session is ever asked for with it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveDataSource } from '../data/LiveDataSource';

const BASE = 'http://cockpit.test';

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const CHECKING = { job: 'fj_1', machine: 'con_1', state: 'checking', workspace: 'ws_1' };

// A fake service: workspace POSTs answer from the list in turn (the last one
// repeats); sessions and turns answer as made.
function service(answers: Array<() => Response>) {
  const calls: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];
  let i = 0;
  const fn = vi.fn(async (input: string, init?: RequestInit) => {
    const path = new URL(input).pathname;
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ method, path, body });
    if (path === '/api/v0/workspaces') return answers[Math.min(i++, answers.length - 1)]();
    if (path === '/api/v0/sessions') return json({ session: 's_new', workspace: body.workspace }, 201);
    if (path === '/api/v0/turns') return json({ session: 's_new', turn: 'T1', state: 'queued' }, 202);
    return json({ error: 'not here' }, 404);
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

const source = () => new LiveDataSource({ baseUrl: BASE, token: 't', folderCheckPollMs: 5, folderCheckTimeoutMs: 200 });
const posts = (calls: ReturnType<typeof service>, path: string) => calls.filter((c) => c.method === 'POST' && c.path === path);

afterEach(() => vi.unstubAllGlobals());

describe('createWorkspace and the folder check', () => {
  it('202 then 201 on the retry: returns the 201 workspace, and no session is asked for before it', async () => {
    const calls = service([() => json(CHECKING, 202), () => json(CHECKING, 202), () => json({ workspace: 'ws_1', mode: 'copy' }, 201)]);
    let checking = 0;
    const src = source();
    const ws = await src.createWorkspace({ agent: 'a', folder: '/Users/ana/x', onChecking: () => checking++ });
    expect(ws).toBe('ws_1');
    // The session is made only from the 201's workspace, when the first message is sent.
    const started = await src.startInWorkspace(ws, { agent: 'a', prompt: 'go' });
    expect(started.turn).toBe('T1');
    expect(checking).toBe(1);
    const wsPosts = posts(calls, '/api/v0/workspaces');
    expect(wsPosts).toHaveLength(3);
    // The session POST comes only after the last (201) workspace POST.
    const firstSession = calls.findIndex((c) => c.path === '/api/v0/sessions');
    expect(firstSession).toBeGreaterThan(calls.lastIndexOf(wsPosts[2]));
    expect(posts(calls, '/api/v0/sessions')).toHaveLength(1);
    expect(posts(calls, '/api/v0/sessions')[0].body.workspace).toBe('ws_1');
  });

  it('202 then 400: throws the refusal text, and no session is made', async () => {
    const calls = service([() => json(CHECKING, 202), () => json({ error: 'the folder does not exist on that machine' }, 400)]);
    await expect(source().createWorkspace({ agent: 'a', folder: '/nope' })).rejects.toMatchObject({
      message: 'the folder does not exist on that machine',
      status: 400,
    });
    expect(posts(calls, '/api/v0/sessions')).toHaveLength(0);
    expect(posts(calls, '/api/v0/turns')).toHaveLength(0);
  });

  it('every POST of one call carries the same idempotency_key, made when the request has none', async () => {
    const calls = service([() => json(CHECKING, 202), () => json(CHECKING, 202), () => json({ workspace: 'ws_1' }, 201)]);
    await source().createWorkspace({ agent: 'a', folders: [{ folder: '/a' }, { folder_ref: 'fld_1' }], machine: 'con_1' });
    const keys = posts(calls, '/api/v0/workspaces').map((c) => c.body.idempotency_key);
    expect(keys).toHaveLength(3);
    expect(typeof keys[0]).toBe('string');
    expect((keys[0] as string).length).toBeGreaterThan(8);
    expect(new Set(keys).size).toBe(1);
    // The body is the same on every send.
    const bodies = posts(calls, '/api/v0/workspaces').map((c) => JSON.stringify(c.body));
    expect(new Set(bodies).size).toBe(1);
  });

  it("uses the request's own key when it has one", async () => {
    const calls = service([() => json(CHECKING, 202), () => json({ workspace: 'ws_1' }, 201)]);
    await source().createWorkspace({ agent: 'a', folder: '/a', idempotency_key: 'k1' });
    expect(posts(calls, '/api/v0/workspaces').map((c) => c.body.idempotency_key)).toEqual(['k1', 'k1']);
  });

  it('a folder_ref body that gets 201 at once behaves as before, with one POST', async () => {
    const calls = service([() => json({ workspace: 'ws_9' }, 201)]);
    let checking = 0;
    const id = await source().createWorkspace({ agent: 'a', folder_ref: 'fld_1', machine: 'con_1', onChecking: () => checking++ });
    expect(id).toBe('ws_9');
    expect(checking).toBe(0);
    const ws = posts(calls, '/api/v0/workspaces');
    expect(ws).toHaveLength(1);
    expect(ws[0].body).toEqual({ folder_ref: 'fld_1', machine: 'con_1', mode: 'copy' });
  });

  it('a check that never ends stops with its own words after the time limit', async () => {
    const calls = service([() => json(CHECKING, 202)]);
    await expect(source().createWorkspace({ agent: 'a', folder: '/slow' })).rejects.toThrow(
      'the machine did not check the folder in time; send it again'
    );
    expect(posts(calls, '/api/v0/sessions')).toHaveLength(0);
  });

  it('503 and other refusals throw the service words with the status, as before', async () => {
    service([() => json({ error: 'machine con_1 is offline' }, 503)]);
    await expect(source().createWorkspace({ agent: 'a', folder: '/a', machine: 'con_1' })).rejects.toMatchObject({
      message: 'machine con_1 is offline',
      status: 503,
    });
  });
});
