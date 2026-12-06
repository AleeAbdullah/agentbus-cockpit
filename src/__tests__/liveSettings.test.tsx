// @vitest-environment jsdom
// One rule: whatever a settings.changed event names, the cockpit reads again
// from the API, so a change made anywhere (the API, another tab, an agent,
// the CLI) shows at once.
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { DataSource, SavedAgent } from '../types';
import { ev, liveReplay, render, unmountAll } from './helpers';

afterEach(() => {
  unmountAll();
  document.body.innerHTML = '';
  window.history.replaceState(null, '', '/');
});

async function waitFor(check: () => boolean, what: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error('timed out waiting for ' + what);
}

const agentRows = (c: HTMLElement) => [...c.querySelectorAll('#agents [data-agent]')].map((x) => x.getAttribute('data-agent'));

describe('settings.changed on the stream', () => {
  it('reads the agents again when an event names agents', async () => {
    let agents: SavedAgent[] = [{ id: 'a1', name: 'Claude Code', harness: 'claude', access: 'subscription' }];
    const listAgents = vi.fn(async () => agents);
    const live = liveReplay([], { listAgents } as Partial<DataSource>);
    const r = await render(<App dataSource={live.source} />);
    await waitFor(() => agentRows(r.container).length === 1, 'the first agent');
    // An agent made through the API, not through this tab.
    agents = [...agents, { id: 'a2', name: 'Codex', harness: 'codex', access: 'subscription' }];
    await act(async () => {
      live.push(ev({ session: '', kind: 'settings.changed', setting: 'agents', keys: ['a2'], settings_version: 2 }));
    });
    await waitFor(() => agentRows(r.container).length === 2, 'the new agent without a reload');
    expect(agentRows(r.container)).toEqual(['a1', 'a2']);
  });

  it('reads nothing of agents for a change that names something else', async () => {
    const listAgents = vi.fn(async (): Promise<SavedAgent[]> => []);
    const live = liveReplay([], { listAgents } as Partial<DataSource>);
    await render(<App dataSource={live.source} />);
    await waitFor(() => listAgents.mock.calls.length > 0, 'the first read');
    const reads = listAgents.mock.calls.length;
    await act(async () => {
      live.push(ev({ session: '', kind: 'settings.changed', setting: 'instructions', keys: ['text'], settings_version: 3 }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(listAgents.mock.calls.length).toBe(reads);
  });
});
