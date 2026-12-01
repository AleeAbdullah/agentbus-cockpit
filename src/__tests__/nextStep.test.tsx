// @vitest-environment jsdom
// The first run's one next step: add an agent, connect it, start a session.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextStep } from '../components/NextStep';
import { nextStep } from '../data/nextStep';
import { SavedAgent, SubscriptionList } from '../types';
import { click, render, unmountAll } from './helpers';

const CLAUDE: SavedAgent = { id: 'claude', name: 'Claude Code', harness: 'claude', access: 'subscription' };
const CODEX: SavedAgent = { id: 'codex', name: 'Codex', harness: 'codex', access: 'subscription' };
const subs = (claude: boolean, codex = false): SubscriptionList => ({
  subscriptions: [
    { harness: 'claude', connected: claude, expired: false },
    { harness: 'codex', connected: codex, expired: false },
  ],
});

afterEach(unmountAll);

describe('nextStep', () => {
  it('says nothing before the agents are read, and once a session exists', () => {
    expect(nextStep(undefined, subs(true), 0)).toBeNull();
    expect(nextStep([CLAUDE], subs(true), 1)).toBeNull();
    expect(nextStep([], subs(true), 3)).toBeNull();
  });
  it('with no agent, says add one', () => {
    expect(nextStep([], subs(false), 0)).toEqual({ kind: 'add-agent' });
    expect(nextStep([], undefined, 0)).toEqual({ kind: 'add-agent' });
  });
  it('waits for the subscriptions rather than flip from start to connect', () => {
    expect(nextStep([CLAUDE], undefined, 0)).toBeNull();
  });
  it('with agents and none connected, says connect the first', () => {
    expect(nextStep([CLAUDE, CODEX], subs(false), 0)).toEqual({ kind: 'connect', agent: CLAUDE });
  });
  it('with one connected, says start, on that agent', () => {
    expect(nextStep([CLAUDE, CODEX], subs(false, true), 0)).toEqual({ kind: 'start', agent: CODEX });
  });
  it('where the service keeps no subscriptions, an agent is taken as able to run', () => {
    expect(nextStep([CLAUDE], null, 0)).toEqual({ kind: 'start', agent: CLAUDE });
  });
});

describe('NextStep', () => {
  it('shows the step in the hint look, and its button does it', async () => {
    const add = vi.fn();
    const connect = vi.fn();
    const start = vi.fn();
    const a = await render(<NextStep step={{ kind: 'add-agent' }} onAddAgent={add} />);
    expect(a.container.querySelector('.form-hint')?.textContent).toContain('Add your first agent');
    await click(a.container.querySelector('.next-step-go')!);
    expect(add).toHaveBeenCalled();
    const c = await render(<NextStep step={{ kind: 'connect', agent: CLAUDE }} onConnect={connect} />);
    expect(c.container.querySelector('.form-hint')?.textContent).toContain('Connect Claude Code to start a session.');
    await click(c.container.querySelector('.next-step-go')!);
    expect(connect).toHaveBeenCalledWith('claude');
    const s = await render(<NextStep step={{ kind: 'start', agent: CODEX }} onNewSession={start} />);
    await click(s.container.querySelector('.next-step-go')!);
    expect(start).toHaveBeenCalledWith('codex');
  });
  it('leaves out a button the source cannot act on', async () => {
    const r = await render(<NextStep step={{ kind: 'add-agent' }} />);
    expect(r.container.querySelector('.next-step-go')).toBeNull();
  });
});
