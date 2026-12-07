// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { ReplayDataSource } from '../data/ReplayDataSource';
import { BUDGET_LINE, PUT_AWAY_LINE, SETTINGS_CONTROLS, SettingsPage, shortWhen } from '../components/SettingsPage';
import { SETTINGS_TABS } from '../page';
import { LiveDataSource } from '../data/LiveDataSource';
import { changeOf, flatPolicy, homeFilesOf, isEmpty, lines, nestPolicy, Policy, SettingsApi, SettingsInfo } from '../data/settings';
import { click, ev, flush, jsonl, panelOpen, render, unmountAll, until } from './helpers';

// The policy as GET /api/v0/settings/permissions sends it on 0.6's
// defaults, every value filled, with forbid set.
function policy(): Policy {
  return {
    allow: [],
    ask: [],
    forbid: ['git push'],
    isolation: 'auto',
    home_files: [],
    limits: { max_cost_usd_per_tree: 0 },
    agent_api: { apply: false },
    workspaces: { put_away_after_minutes: 30 },
    context: { history_budget: 0.4 },
  };
}

async function setValue(el: Element | null, value: string) {
  if (!el) throw new Error('no field');
  const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

// pick opens a part of the page, or anything else by its selector. A tab is
// a link: its click is cancelable, as a browser sends it.
async function pick(c: HTMLElement, sel: string) {
  const el = c.querySelector(sel);
  if (!el) throw new Error('nothing to click');
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
  });
}

function button(c: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...c.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
}

// The Cockpit row in the foot nav: the way back from a page, in place of the
// old separate back link.
const cockpitLink = (c: HTMLElement): HTMLElement | undefined =>
  [...c.querySelectorAll('.side-link')].find((el) => el.textContent?.trim() === 'Cockpit') as HTMLElement | undefined;

// A settings API in memory that refuses a stale ETag with 412, as the service
// does. As there, each part has its own ETag, a hash of its content: the
// policy's and the instructions' never stand in for each other. A PATCH writes
// only the keys it is sent.
function fakeApi(info: Partial<SettingsInfo> = {}) {
  const state = {
    info: { version: 3, ...info } as SettingsInfo,
    policy: policy(),
    instructions: 'Be brief.',
  };
  const hash = (s: string) => {
    let h = 0;
    for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0;
    return (h >>> 0).toString(16);
  };
  const etags = {
    policy: () => `"p-${hash(JSON.stringify(state.policy))}"`,
    instructions: () => `"i-${hash(state.instructions)}"`,
  };
  const stale = (got: string, want: string) => {
    if (got !== want) throw Object.assign(new Error('changed'), { status: 412 });
    state.info.version++;
    state.info.changed = '2026-11-12T10:00:00Z';
  };
  const api = {
    getSettings: vi.fn(async () => ({ value: { ...state.info }, etag: `"${state.info.version}"` })),
    getPolicy: vi.fn(async () => ({ value: structuredClone(state.policy), etag: etags.policy() })),
    patchPolicy: vi.fn(async (change: Policy, e: string) => {
      stale(e, etags.policy());
      state.policy = nestPolicy({ ...flatPolicy(state.policy), ...flatPolicy(structuredClone(change)) });
      return { value: structuredClone(state.policy), etag: etags.policy() };
    }),
    getInstructions: vi.fn(async () => ({ value: state.instructions, etag: etags.instructions() })),
    putInstructions: vi.fn(async (t: string, e: string) => {
      stale(e, etags.instructions());
      state.instructions = t;
      return { value: t, etag: etags.instructions() };
    }),
  } satisfies SettingsApi;
  return { api, state, etags };
}

afterEach(() => {
  unmountAll();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('a change of the policy', () => {
  it('holds only the keys whose value differs, nested as a policy', () => {
    const read = policy();
    const draft = { ...policy(), isolation: 'copy', limits: { ...read.limits as object, max_depth: 3 }, forbid: ['git push'] };
    expect(changeOf(read, draft)).toEqual({ isolation: 'copy', limits: { max_depth: 3 } });
    expect(isEmpty(changeOf(read, policy()))).toBe(true);
    // A list counts as one value: any change sends the whole list.
    expect(changeOf(read, { ...policy(), forbid: ['git push', 'rm'] })).toEqual({ forbid: ['git push', 'rm'] });
    // A key left out of the draft is not a change.
    expect(changeOf(read, { isolation: 'auto' })).toEqual({});
  });

  it('reads and writes dotted keys', () => {
    expect(flatPolicy({ limits: { max_depth: 2 }, allow: [] })).toEqual({ 'limits.max_depth': 2, allow: [] });
    expect(nestPolicy({ 'limits.max_depth': 2, 'limits.max_jobs_per_turn': 1, allow: ['x'] })).toEqual({
      limits: { max_depth: 2, max_jobs_per_turn: 1 }, allow: ['x'],
    });
  });

  it('reads one entry per line, and the home files as a list', () => {
    expect(lines(' ~/.aws/config \n\n~/.config/gcloud\n')).toEqual(['~/.aws/config', '~/.config/gcloud']);
    expect(homeFilesOf({ home_files: ['~/.aws/config'] })).toEqual(['~/.aws/config']);
    expect(homeFilesOf({})).toEqual([]);
  });
});

describe('the settings routes', () => {
  it('reads the ETag, sends it back in If-Match, and changes keys with PATCH', async () => {
    const seen: { method: string; ifMatch: string | null; body: unknown }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      expect(h.get('Authorization')).toBe('Bearer tok');
      seen.push({ method: init?.method ?? 'GET', ifMatch: h.get('If-Match'), body: init?.body ? JSON.parse(init.body as string) : undefined });
      if (input.endsWith('/api/v0/settings/permissions') && init?.method === 'PATCH' && h.get('If-Match') !== '"v1"') {
        return new Response(JSON.stringify({ error: 'the setting changed' }), { status: 412 });
      }
      return new Response(JSON.stringify(input.endsWith('instructions') ? { text: 'hi' } : policy()), {
        status: 200, headers: { ETag: '"v1"' },
      });
    }));
    const src = new LiveDataSource({ baseUrl: 'http://127.0.0.1:8787', token: 'tok' });
    const got = await src.getPolicy();
    expect(got.etag).toBe('"v1"');
    await src.patchPolicy({ forbid: ['git push'] }, got.etag);
    expect(seen[1]).toEqual({ method: 'PATCH', ifMatch: '"v1"', body: { forbid: ['git push'] } });
    await expect(src.patchPolicy({ forbid: ['git push'] }, '"v0"')).rejects.toMatchObject({ status: 412 });
    expect((await src.getInstructions()).value).toBe('hi');
    // No ETag is an error, never a write that overwrites whatever is there.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(policy()), { status: 200 })));
    await expect(src.getPolicy()).rejects.toThrow('agentbus sent no ETag (an older AgentBus, or a proxy that drops it)');
    vi.unstubAllGlobals();
  });
});

describe('the Settings page', () => {
  // Settings holds only what you set: no lead line, nothing live (machines,
  // queue, plan usage), no read-only box, a heading only beside another, and
  // the right column only where a rule needs explaining.
  it('holds only what you set: no lead line, nothing live or read-only, and no tab names another', async () => {
    const { api } = fakeApi();
    const keys = {
      list: vi.fn(async () => ({
        subscriptions: [
          {
            harness: 'claude',
            usage_known: true,
            usage: [{ window: '5h', window_minutes: 300, used_percent: 40, read_at: new Date().toISOString() }],
          },
        ],
        api_keys: {},
        env_keys: {},
      })),
      setKey: vi.fn(),
      removeKey: vi.fn(),
      setAPIKey: vi.fn(),
      removeAPIKey: vi.fn(),
    };
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} keys={keys} />);
    await flush();
    const names: Record<string, string> = {
      sandbox: 'Sandbox', agents: 'Agents', limits: 'Limits',
      context: 'Context', keys: 'Keys', advanced: 'Advanced',
    };
    const sides: string[] = [];
    for (const tab of SETTINGS_TABS) {
      await pick(container, `[data-part="${tab}"]`);
      await flush();
      expect(container.querySelector('.pg-lead'), tab).toBeNull();
      // Nothing live: no machines, no queue, no plan usage, no meter.
      expect(container.querySelector('.rn-machines, .rn-queue-all, [aria-label="Plan usage"], [role="meter"]'), tab).toBeNull();
      expect(container.textContent, tab).not.toMatch(/Turns at once|Plan usage|Always off/);
      // No read-only box.
      expect(container.querySelector('textarea[readonly], input[readonly], [aria-label="Saved policy"]'), tab).toBeNull();
      expect(container.querySelector('textarea:disabled, input:disabled'), tab).toBeNull();
      // The tab's own columns, not the tab list or the foot nav.
      const text = [...container.querySelectorAll('.pg-main, .pg-side')].map((x) => x.textContent).join(' ');
      for (const other of SETTINGS_TABS.filter((t) => t !== tab)) {
        expect(new RegExp(`\\b${names[other]}\\b`).test(text), `${tab} names ${names[other]}`).toBe(false);
      }
      expect(container.querySelector('.pg-main a[href^="/settings"], .pg-side a[href^="/settings"]'), tab).toBeNull();
      // A heading never stands alone.
      expect(container.querySelectorAll('.pg-main .pg-ctl-h').length, tab).not.toBe(1);
      if (container.querySelector('.pg-side')) sides.push(tab);
    }
    // Every tab has its "How it applies" column, in one shape.
    expect(sides).toEqual([...SETTINGS_TABS]);
  });

  it('Keys shows the keys and old token files, no plan usage, with no Connect', async () => {
    const { api } = fakeApi();
    const removeStoredToken = vi.fn(async (_h: string) => undefined);
    let left = true;
    const keys = {
      list: vi.fn(async () => ({
        subscriptions: [
          {
            harness: 'claude',
            ...(left ? { left_at: '2026-11-20T10:00:00Z' } : {}),
            usage_known: true,
            usage: [{ window: '5h', window_minutes: 300, used_percent: 40, read_at: new Date().toISOString() }],
          },
          { harness: 'codex', usage_known: false },
        ],
        api_keys: { anthropic: { set: true }, openrouter: { set: false } },
        env_keys: {},
      })),
      setKey: vi.fn(),
      removeKey: vi.fn(),
      setAPIKey: vi.fn(),
      removeAPIKey: vi.fn(),
      removeStoredToken: vi.fn(async (h: string) => {
        left = false;
        await removeStoredToken(h);
      }),
    };
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} keys={keys} />);
    await flush();
    await pick(container, '[data-part="keys"]');
    await flush();
    await flush();
    const text = container.textContent ?? '';
    // The OpenRouter key once, then each vendor's.
    expect([...text.matchAll(/OpenRouter key/g)]).toHaveLength(1);
    expect(text).not.toContain('openrouter API key');
    expect(text).toContain('Anthropic API key');
    // No Connect anywhere.
    expect(container.querySelector('.connect-step:not(.key-row)')).toBeNull();
    expect([...container.querySelectorAll('button')].some((b) => /^connect/i.test(b.textContent ?? ''))).toBe(false);
    // Plan usage is shown elsewhere, never here.
    expect(container.querySelector('[aria-label="Plan usage"], [role="meter"]')).toBeNull();
    // Two groups, each under its heading.
    expect([...container.querySelectorAll('.pg-main .pg-ctl-h')].map((x) => x.textContent)).toEqual(['API keys', 'Old stored tokens']);
    // No line points at another tab.
    expect(container.querySelector('.pg-main a')).toBeNull();
    // The old token file: Remove asks first, then removes it, and the group goes.
    const leftRows = container.querySelector('[aria-label="Old stored tokens"]')!;
    expect(leftRows.querySelector('[data-harness="claude"]')).not.toBeNull();
    await click(container.querySelector('.keys-left-remove'));
    expect(removeStoredToken).not.toHaveBeenCalled();
    const ask = document.querySelector('[role="alertdialog"]')!;
    await click([...ask.querySelectorAll('button')].find((b) => b.textContent === 'Remove')!);
    await flush();
    await flush();
    expect(removeStoredToken).toHaveBeenCalledWith('claude');
    expect(container.querySelector('[aria-label="Old stored tokens"]')).toBeNull();
    // One group left: no heading.
    expect(container.querySelector('.pg-main .pg-ctl-h')).toBeNull();
  });

  it('Keys says so on a service that keeps none, and a failed read says why and reads again', async () => {
    const { api } = fakeApi();
    const { container: none } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    await pick(none, '[data-part="keys"]');
    expect(none.textContent).toContain('This service keeps no keys.');

    const keys = {
      list: vi
        .fn()
        .mockRejectedValueOnce(new Error('agentbus answered 502'))
        .mockResolvedValue({ subscriptions: [], api_keys: { anthropic: { set: false } } }),
      setAPIKey: vi.fn(),
      removeAPIKey: vi.fn(),
    };
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} keys={keys} />);
    await flush();
    await pick(container, '[data-part="keys"]');
    await flush();
    expect(container.textContent).toContain('agentbus answered 502');
    await click(button(container, 'Read again'));
    await flush();
    await flush();
    expect(container.textContent).not.toContain('agentbus answered 502');
    expect(container.textContent).toContain('Anthropic API key');
  });

  it('shows no versions, but when the settings last changed in the header', async () => {
    const { api } = fakeApi({ version: 3, changed: '2026-11-12T09:00:00Z' });
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    const text = container.textContent ?? '';
    expect(text).toContain(`Last changed ${shortWhen('2026-11-12T09:00:00Z')}`);
    expect(text).not.toMatch(/[Vv]ersion/);
    expect(text).not.toContain('Defaults');
  });

  it('says nothing of changes when the settings never changed', async () => {
    const { api } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    expect(container.textContent).not.toContain('Last changed');
    expect(container.textContent).toContain('Sandbox');
  });

  it('has six tabs by name alone, a plain control for every setting, and no Grants', async () => {
    const { api } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    const parts = [...container.querySelectorAll('.pg-list [data-part]')].map((x) => x.getAttribute('data-part'));
    expect(parts).toEqual(['sandbox', 'agents', 'limits', 'context', 'keys', 'advanced']);
    // Each tab by its name alone: no line under it.
    const heads = [...container.querySelectorAll('.pg-list [data-part]')].map((x) => x.textContent);
    expect(heads).toEqual(['Sandbox', 'Agents', 'Limits', 'Context', 'Keys', 'Advanced']);
    expect(container.querySelector('.pg-list .pr-m2')).toBeNull();
    // No OS differences anywhere on the page.
    for (const g of parts) {
      await pick(container, `[data-part="${g}"]`);
      expect(container.textContent).not.toMatch(/macOS|Linux|Mac\b/);
    }
    expect(container.querySelector('[data-part="grants"]')).toBeNull();
    expect(container.textContent).not.toContain('Grants');
    expect(container.querySelector('[data-part="config"]')).toBeNull();
    // Every key of the policy has a control, and each control a key. The
    // rules split into a Commands box and a Tools box per list, but both
    // halves write the one stored list, so the policy key counts once.
    // isolation and home_files are in Advanced only.
    const advancedOnly = ['isolation', 'home_files'];
    expect([...SETTINGS_CONTROLS].sort()).toEqual(Object.keys(flatPolicy(policy())).filter((k) => !advancedOnly.includes(k)).sort());
    const groups: Record<string, string[]> = {
      sandbox: ['allow', 'ask', 'forbid', 'allow.tool', 'ask.tool', 'forbid.tool'],
      agents: ['agent_api.apply'],
      limits: ['limits.max_cost_usd_per_tree', 'workspaces.put_away_after_minutes'],
      context: ['context.history_budget', 'instructions'],
    };
    for (const [g, keys] of Object.entries(groups)) {
      await pick(container, `[data-part="${g}"]`);
      const shown = [...container.querySelectorAll('.pg-main .pg-ctl')];
      expect(shown.map((x) => x.getAttribute('data-key'))).toEqual(keys);
      // Each has a name and one plain line.
      for (const x of shown) {
        expect(x.querySelector('.pg-ctl-n')!.textContent).not.toBe('');
        expect(x.querySelector('.pg-note')!.textContent).not.toBe('');
      }
    }
    // The three count limits retired: only cost per request tree is left.
    await pick(container, '[data-part="limits"]');
    expect(container.querySelector('input[name="limits.max_depth"]')).toBeNull();
    expect((container.querySelector('input[name="limits.max_cost_usd_per_tree"]') as HTMLInputElement).value).toBe('0');
    // The rules split into a Commands group and a Tools group.
    await pick(container, '[data-part="sandbox"]');
    expect(container.querySelector('.pg-side')!.textContent).toContain('These rules apply only to Sandbox sessions. Direct and Copy sessions have none.');
    expect(container.textContent).not.toContain('Permissions');
    expect([...container.querySelectorAll('.pg-main .pg-ctl-h')].map((x) => x.textContent)).toEqual(['Commands', 'Tools']);
    expect((container.querySelector('textarea[name="forbid"]') as HTMLTextAreaElement).value).toBe('git push');
    // An empty box says none, never an example that reads as a value, and
    // no default marker stands beside it.
    expect((container.querySelector('textarea[name="forbid.tool"]') as HTMLTextAreaElement).placeholder).toBe('none');
    expect(container.querySelector('.pg-dflt')).toBeNull();
    // Agents may apply is on Agents, not Sandbox.
    expect(container.querySelector('[data-key="agent_api.apply"]')).toBeNull();
  });

  it('leaves out a setting the service does not have', async () => {
    const { api, state } = fakeApi();
    delete (state.policy as Record<string, unknown>).context;
    delete (state.policy as Record<string, unknown>).workspaces;
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    await pick(container, '[data-part="context"]');
    expect(container.querySelector('[data-key="context.history_budget"]')).toBeNull();
    expect(container.querySelector('textarea[name="instructions"]')).not.toBeNull();
    await pick(container, '[data-part="limits"]');
    expect(container.querySelector('[data-key="workspaces.put_away_after_minutes"]')).toBeNull();
  });

  it('puts Agents may apply on Agents, with one line, true in every mode', async () => {
    const { api } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    await pick(container, '[data-part="agents"]');
    expect(container.querySelector('[data-key="agent_api.apply"] .pg-note')!.textContent).toBe(
      "An agent may apply a turn's changes to your folder, in every mode. You always may."
    );
    expect(container.querySelector('.pg-dflt')).toBeNull();
    expect(container.querySelector('.pg-side .colhead')!.textContent).toBe('How it applies');
    await pick(container, '[data-part="sandbox"]');
    expect(container.querySelector('[data-key="agent_api.apply"]')).toBeNull();
  });

  it('says plainly that the default rules hold nothing', async () => {
    const { api } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    await pick(container, '[data-part="sandbox"]');
    const t = container.textContent!;
    expect(t).toContain('with the default rules nothing is held.');
    expect(t).toContain('held for you only when you narrow Allow');
    expect(t).not.toContain('is held for you.');
  });

  // The one stored list holds commands and tool rules together; a tool rule
  // carries the tool: prefix (B16). The page splits it into a Commands box and
  // a Tools box, strips the prefix for the Tools box, and adds it back on save.
  // The person never types the prefix.
  it('splits each rule list into Commands and Tools by the tool: prefix, and adds it back on save', async () => {
    const { api, state } = fakeApi();
    state.policy.allow = ['go test', 'tool:list_turns', 'tool:get_turn'];
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    await pick(container, '[data-part="sandbox"]');
    // Commands box: the plain command. Tools box: the tool rules without tool:.
    expect((container.querySelector('textarea[name="allow"]') as HTMLTextAreaElement).value).toBe('go test');
    expect((container.querySelector('textarea[name="allow.tool"]') as HTMLTextAreaElement).value).toBe('list_turns\nget_turn');
    // A mixed list read back is not an unsaved change.
    expect(container.querySelector('[data-part="sandbox"]')!.textContent).not.toContain('Unsaved');
    // Add a tool in the Tools box (no prefix typed) and save.
    await setValue(container.querySelector('textarea[name="allow.tool"]'), 'list_turns\nget_turn\nmcp_github_*');
    await click(button(container, 'Save'));
    await flush();
    // Saved as the one list: commands as typed, then tools with tool: added.
    expect(api.patchPolicy.mock.calls[0][0]).toEqual({ allow: ['go test', 'tool:list_turns', 'tool:get_turn', 'tool:mcp_github_*'] });
    expect(state.policy.allow).toEqual(['go test', 'tool:list_turns', 'tool:get_turn', 'tool:mcp_github_*']);
    // Editing the Commands box keeps the tools, and writes only its list.
    await setValue(container.querySelector('textarea[name="forbid"]'), 'rm -rf');
    await click(button(container, 'Save'));
    await flush();
    expect(api.patchPolicy.mock.calls[1][0]).toEqual({ forbid: ['rm -rf'] });
  });

  // A Tools line the person writes with the tool: prefix (the form the policy
  // documents and Advanced shows) is stored with one prefix, never doubled.
  it('does not double a tool: prefix the person types into a Tools box', async () => {
    const { api, state } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    await pick(container, '[data-part="sandbox"]');
    // forbid starts ['git push']: commands box 'git push', tools box empty.
    await setValue(container.querySelector('textarea[name="forbid.tool"]'), 'tool:web_fetch\nedit');
    await click(button(container, 'Save'));
    await flush();
    // Both land as one tool: prefix, so the gateway matches them.
    expect(api.patchPolicy.mock.calls[0][0]).toEqual({ forbid: ['git push', 'tool:web_fetch', 'tool:edit'] });
    expect(state.policy.forbid).toEqual(['git push', 'tool:web_fetch', 'tool:edit']);
  });

  // The rule for every control: a save writes only the keys the person
  // changed, never a full copy with the defaults filled in, which would keep
  // every default at today's value after a later build changes it.
  it('saves only the keys the person changed, never a full copy', async () => {
    const { api, state, etags } = fakeApi();
    const read = etags.policy();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    await pick(container, '[data-part="sandbox"]');
    await setValue(container.querySelector('textarea[name="forbid"]'), 'git push\nrm');
    await click(button(container, 'Save'));
    await flush();
    expect(api.patchPolicy).toHaveBeenCalledTimes(1);
    expect(api.patchPolicy.mock.calls[0]).toEqual([{ forbid: ['git push', 'rm'] }, read]);
    expect(state.policy.forbid).toEqual(['git push', 'rm']);
    expect(container.textContent).toContain('Saved.');

    await pick(container, '[data-part="limits"]');
    await setValue(container.querySelector('input[name="limits.max_cost_usd_per_tree"]'), '2.5');
    const saved = etags.policy();
    await click(button(container, 'Save'));
    await flush();
    expect(api.patchPolicy.mock.calls[1]).toEqual([{ limits: { max_cost_usd_per_tree: 2.5 } }, saved]);

    // Advanced too: the JSON is whole, the save is only what changed in it.
    await pick(container, '[data-part="advanced"]');
    const area = container.querySelector('textarea[name="policy"]') as HTMLTextAreaElement;
    const edited = JSON.parse(area.value);
    edited.forbid = ['rm'];
    edited.isolation = 'git';
    await setValue(area, JSON.stringify(edited));
    await click(button(container, 'Save'));
    await flush();
    expect(api.patchPolicy.mock.calls[2][0]).toEqual({ forbid: ['rm'], isolation: 'git' });
    // Never once a full copy: no call held a key the person did not change.
    for (const [change] of api.patchPolicy.mock.calls) {
      expect(Object.keys(flatPolicy(change)).length).toBeLessThanOrEqual(2);
      expect(change).not.toHaveProperty('home_files');
    }
  });

  it('refuses a number that is not one, and names why', async () => {
    const { api } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    await pick(container, '[data-part="limits"]');
    const at = 'workspaces.put_away_after_minutes';
    expect(container.querySelector(`[data-key="${at}"] .pg-note`)!.textContent).toBe(PUT_AWAY_LINE);
    await setValue(container.querySelector(`input[name="${at}"]`), '1.5');
    expect(container.querySelector(`[data-key="${at}"] .form-error`)!.textContent).toBe('A whole number, 0 or more.');
    expect(button(container, 'Save')!.disabled).toBe(true);
    await setValue(container.querySelector(`input[name="${at}"]`), '-1');
    expect(button(container, 'Save')!.disabled).toBe(true);
    await setValue(container.querySelector(`input[name="${at}"]`), '45');
    expect(container.querySelector(`[data-key="${at}"] .form-error`)).toBeNull();
    await click(button(container, 'Save'));
    await flush();
    expect(api.patchPolicy.mock.calls[0][0]).toEqual({ workspaces: { put_away_after_minutes: 45 } });
  });

  it('refuses a stale write and says so', async () => {
    const { api, state } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    state.policy = { ...state.policy, isolation: 'copy' }; // changed elsewhere
    await pick(container, '[data-part="sandbox"]');
    await setValue(container.querySelector('textarea[name="forbid"]'), 'git push\nrm');
    await click(button(container, 'Save'));
    await flush();
    expect(container.textContent).toContain('Changed elsewhere since this page read it.');
    expect(state.policy.forbid).toEqual(['git push']);
    await click(button(container, 'Read again'));
    await flush();
    expect((container.querySelector('textarea[name="forbid"]') as HTMLTextAreaElement).value).toBe('git push');
  });

  it('refuses JSON that does not parse, and saves nothing when nothing changed', async () => {
    const { api } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    await pick(container, '[data-part="advanced"]');
    const area = container.querySelector('textarea[name="policy"]');
    await setValue(area, '{ not json');
    await click(button(container, 'Save'));
    await flush();
    expect(container.textContent).toContain('The policy is not valid JSON.');
    // The same policy with a key left out: nothing to send.
    const { forbid: _, ...rest } = policy();
    await setValue(area, JSON.stringify(rest));
    await click(button(container, 'Save'));
    await flush();
    expect(container.textContent).toContain('Nothing changed. A key left out keeps its value.');
    expect(api.patchPolicy).not.toHaveBeenCalled();
  });

  it('keeps an unsaved draft of another part when one part saves', async () => {
    const { api, state } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    await pick(container, '[data-part="context"]');
    await setValue(container.querySelector('textarea[name="instructions"]'), 'Draft, not saved.');
    await pick(container, '[data-part="limits"]');
    await setValue(container.querySelector('input[name="limits.max_cost_usd_per_tree"]'), '3');
    await pick(container, '[data-part="sandbox"]');
    await setValue(container.querySelector('textarea[name="forbid"]'), 'git push\nrm');
    await click(button(container, 'Save'));
    await flush();
    expect(state.policy.forbid).toEqual(['git push', 'rm']);
    await pick(container, '[data-part="context"]');
    expect((container.querySelector('textarea[name="instructions"]') as HTMLTextAreaElement).value).toBe('Draft, not saved.');
    expect(api.getInstructions).toHaveBeenCalledTimes(1);
    await pick(container, '[data-part="limits"]');
    expect((container.querySelector('input[name="limits.max_cost_usd_per_tree"]') as HTMLInputElement).value).toBe('3');
    expect((state.policy.limits as Record<string, number>).max_cost_usd_per_tree).toBe(0);
    // The page read the state again: the header shows when the settings changed.
    expect(container.textContent).toContain('Last changed');
  });

  it('a draft kept across another part\'s save never writes back what that save changed', async () => {
    const { api, state } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    // An Advanced draft, then a Permissions save under it.
    await pick(container, '[data-part="advanced"]');
    await setValue(container.querySelector('textarea[name="policy"]'), JSON.stringify({ ...policy(), forbid: ['git push', 'rm'] }));
    await pick(container, '[data-part="sandbox"]');
    await setValue(container.querySelector('textarea[name="ask"]'), 'git pull');
    await click(button(container, 'Save'));
    await flush();
    expect(state.policy.ask).toEqual(['git pull']);
    await pick(container, '[data-part="advanced"]');
    expect((container.querySelector('textarea[name="policy"]') as HTMLTextAreaElement).value).toContain('"rm"');
    await click(button(container, 'Save'));
    await flush();
    // Only what was edited in Advanced: the ask list saved before stays.
    expect(api.patchPolicy).toHaveBeenLastCalledWith({ forbid: ['git push', 'rm'] }, expect.any(String));
    expect(state.policy.ask).toEqual(['git pull']);
    expect(state.policy.forbid).toEqual(['git push', 'rm']);
    // A group draft, then an Advanced save of another key in that group.
    await pick(container, '[data-part="sandbox"]');
    await setValue(container.querySelector('textarea[name="allow"]'), 'go test');
    await pick(container, '[data-part="advanced"]');
    await setValue(container.querySelector('textarea[name="policy"]'), JSON.stringify({ ...state.policy, forbid: ['x'] }));
    await click(button(container, 'Save'));
    await flush();
    expect(state.policy.forbid).toEqual(['x']);
    await pick(container, '[data-part="sandbox"]');
    expect((container.querySelector('textarea[name="allow"]') as HTMLTextAreaElement).value).toBe('go test');
    expect((container.querySelector('textarea[name="forbid"]') as HTMLTextAreaElement).value).toBe('x');
    await click(button(container, 'Save'));
    await flush();
    expect(api.patchPolicy).toHaveBeenLastCalledWith({ allow: ['go test'] }, expect.any(String));
    expect(state.policy.forbid).toEqual(['x']);
  });

  it('shows which parts hold unsaved changes, and opens Save only then', async () => {
    const { api } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    const dirty = () => [...container.querySelectorAll('.pg-list [data-part]')].filter((x) => x.querySelector('.pr-dirty')).map((x) => x.getAttribute('data-part'));
    expect(dirty()).toEqual([]);
    await pick(container, '[data-part="sandbox"]');
    expect(button(container, 'Save')!.disabled).toBe(true);
    expect(container.querySelector('.pg-dirty')).toBeNull();
    await setValue(container.querySelector('textarea[name="forbid"]'), 'git push\nrm');
    expect(dirty()).toEqual(['sandbox']);
    expect(container.querySelector('.pg-main .pg-dirty')!.textContent).toBe('Unsaved changes');
    expect(button(container, 'Save')!.disabled).toBe(false);
    // Put back as it was: nothing to save again.
    await setValue(container.querySelector('textarea[name="forbid"]'), 'git push');
    expect(dirty()).toEqual([]);
    expect(button(container, 'Save')!.disabled).toBe(true);
    await pick(container, '[data-part="context"]');
    expect(button(container, 'Save')!.disabled).toBe(true);
    await setValue(container.querySelector('textarea[name="instructions"]'), 'New words.');
    expect(dirty()).toEqual(['context']);
    await click(button(container, 'Save'));
    await flush();
    expect(dirty()).toEqual([]);
    expect(button(container, 'Save')!.disabled).toBe(true);
  });

  it('asks before leaving with unsaved changes, and stays or leaves on the answer', async () => {
    const { api } = fakeApi();
    const { usePage } = await import('../page');
    window.history.replaceState(null, '', '/settings');
    const Pages: React.FC = () => {
      const [page, go] = usePage();
      return page === 'settings' ? <SettingsPage api={api} onBack={() => go('cockpit')} /> : <div id="cockpit-shown" />;
    };
    const { container } = await render(<Pages />);
    await flush();
    await pick(container, '[data-part="sandbox"]');
    const ask = () => document.querySelector('[role="alertdialog"]');
    // A link's click, as a browser sends it: cancelable, so the page keeps it.
    const back = () =>
      act(async () => {
        cockpitLink(container)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
      });
    await setValue(container.querySelector('textarea[name="forbid"]'), 'git push\nrm');
    // A reload or a closed tab asks through the browser.
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    await back();
    expect(ask()!.textContent).toContain('Your changes to Sandbox are not saved.');
    await click([...ask()!.querySelectorAll('button')].find((x) => x.textContent === 'Cancel')!);
    expect(ask()).toBeNull();
    // Escape is Cancel too.
    await back();
    await act(async () => {
      ask()!.querySelector('button')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(ask()).toBeNull();
    expect(window.location.pathname).toBe('/settings');
    expect(container.querySelector('#cockpit-shown')).toBeNull();
    // The browser's Back asks too, and the address stays on the page meanwhile.
    window.history.pushState(null, '', '/');
    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(window.location.pathname).toBe('/settings');
    expect(ask()).not.toBeNull();
    const entries = window.history.length;
    await click([...ask()!.querySelectorAll('button')].find((x) => x.textContent === 'Leave without saving')!);
    // Leaving goes back to where Back went (the browser's move ends in a
    // later task), adding no entry of its own.
    await until(() => container.querySelector('#cockpit-shown') !== null, 'the cockpit, once Back has moved');
    expect(window.location.pathname).toBe('/');
    expect(window.history.length).toBe(entries);
    expect(ask()).toBeNull();
    // Gone from the page, the guard is gone too.
    const later = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(later);
    expect(later.defaultPrevented).toBe(false);
  });

  it('asked to leave while a save lands, it leaves once nothing is unsaved', async () => {
    const { api, state, etags } = fakeApi();
    const { usePage } = await import('../page');
    window.history.replaceState(null, '', '/settings');
    const Pages: React.FC = () => {
      const [page, go] = usePage();
      return page === 'settings' ? <SettingsPage api={api} onBack={() => go('cockpit')} /> : <div id="cockpit-shown" />;
    };
    const { container } = await render(<Pages />);
    await flush();
    await pick(container, '[data-part="sandbox"]');
    await setValue(container.querySelector('textarea[name="forbid"]'), 'git push\nrm');
    // The read after the write waits until released.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    api.getPolicy.mockImplementationOnce(async () => {
      await held;
      return { value: structuredClone(state.policy), etag: etags.policy() };
    });
    await click(button(container, 'Save'));
    await act(async () => {
      cockpitLink(container)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
    await act(async () => release());
    await flush();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(container.querySelector('#cockpit-shown')).not.toBeNull();
  });

  it('leaves at once when nothing is unsaved', async () => {
    const { api } = fakeApi();
    const { usePage } = await import('../page');
    window.history.replaceState(null, '', '/settings');
    const Pages: React.FC = () => {
      const [page, go] = usePage();
      return page === 'settings' ? <SettingsPage api={api} onBack={() => go('cockpit')} /> : <div id="cockpit-shown" />;
    };
    const { container } = await render(<Pages />);
    await flush();
    await act(async () => {
      cockpitLink(container)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(container.querySelector('#cockpit-shown')).not.toBeNull();
  });

  it('lays out as the mockup: the parts, the picked one, its detail', async () => {
    const { api } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    expect(container.querySelector('.pg-list .on')!.getAttribute('data-part')).toBe('sandbox');
    expect(container.querySelector('.pg-main .colhead')!.textContent).toContain('Sandbox');
    expect(container.querySelector('.pg-side .colhead')!.textContent).toBe('How it applies');
    // Advanced has the same right column as every tab.
    await pick(container, '[data-part="advanced"]');
    expect(container.querySelector('.pg-side .colhead')!.textContent).toBe('How it applies');
    expect(container.querySelector('[aria-label="Saved policy"]')).toBeNull();
    expect((container.querySelector('textarea[name="policy"]') as HTMLTextAreaElement).value).toContain('"forbid"');
  });

  // Folder is the isolation key in two choices: "none" is Your folder, any
  // other value a copy made that way, its method a detail of A copy.

  it('no tab shows the home files, and nothing of Config shows anywhere', async () => {
    const { api } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    expect(container.querySelector('[data-part="config"]')).toBeNull();
    expect(container.textContent).not.toContain('Config');
    for (const part of SETTINGS_TABS) {
      await pick(container, `[data-part="${part}"]`);
      expect(container.querySelector('[data-key="home_files"]')).toBeNull();
      expect(container.querySelector('textarea[name="home_files"]')).toBeNull();
      expect(container.textContent).not.toContain('Copied from your home');
      expect(container.textContent).not.toContain('Use my config');
    }
  });

  it('a save of another tab never sends home_files, and keeps what the service holds', async () => {
    const { api, state } = fakeApi();
    state.policy = { ...state.policy, home_files: ['~/.aws/config'] } as Policy;
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    for (const [part, key, value] of [['sandbox', 'forbid', 'git push\nrm'], ['limits', 'limits.max_cost_usd_per_tree', '4']] as const) {
      await pick(container, `[data-part="${part}"]`);
      await setValue(container.querySelector(`[name="${key}"]`), value);
      await click(button(container, 'Save'));
      await flush();
    }
    expect(api.patchPolicy).toHaveBeenCalledTimes(2);
    for (const [change] of api.patchPolicy.mock.calls) expect(change).not.toHaveProperty('home_files');
    expect(state.policy.home_files).toEqual(['~/.aws/config']);
  });

  it('home_files is still editable in Advanced', async () => {
    const { api, state } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    await pick(container, '[data-part="advanced"]');
    const area = container.querySelector('textarea[name="policy"]') as HTMLTextAreaElement;
    const edited = JSON.parse(area.value);
    edited.home_files = ['~/.aws/config', '~/.gitconfig'];
    await setValue(area, JSON.stringify(edited));
    await click(button(container, 'Save'));
    await flush();
    expect(api.patchPolicy.mock.calls[0][0]).toEqual({ home_files: ['~/.aws/config', '~/.gitconfig'] });
    expect(state.policy.home_files).toEqual(['~/.aws/config', '~/.gitconfig']);
  });

  it('saves the instructions on Context, alone', async () => {
    const { api, state, etags } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    const instructionsEtag = etags.instructions();
    await pick(container, '[data-part="context"]');
    expect((container.querySelector('textarea[name="instructions"]') as HTMLTextAreaElement).value).toBe('Be brief.');
    await setValue(container.querySelector('textarea[name="instructions"]'), 'Be kind.');
    await click(button(container, 'Save'));
    await flush();
    expect(api.putInstructions).toHaveBeenCalledWith('Be kind.', instructionsEtag);
    expect(api.patchPolicy).not.toHaveBeenCalled();
    expect(state.instructions).toBe('Be kind.');
  });

  it('Agents may apply saves only its key', async () => {
    const { api } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    await pick(container, '[data-part="agents"]');
    await click(container.querySelector('[data-key="agent_api.apply"] button, [data-key="agent_api.apply"] [role="switch"]'));
    await click(button(container, 'Save'));
    await flush();
    expect(api.patchPolicy.mock.calls[0][0]).toEqual({ agent_api: { apply: true } });
  });

  it('opens the tab its address names, and choosing a tab changes the address', async () => {
    window.history.replaceState(null, '', '/settings#limits');
    const { api } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    expect(container.querySelector('.pg-list .on')!.getAttribute('data-part')).toBe('limits');
    await pick(container, '[data-part="keys"]');
    expect(window.location.pathname + window.location.hash).toBe('/settings#keys');
    expect(container.querySelector('.pg-list [data-part="keys"]')!.getAttribute('href')).toBe('/settings#keys');
    // A new hash opens its tab.
    await act(async () => {
      window.history.replaceState(null, '', '/settings#context');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(container.querySelector('.pg-list .on')!.getAttribute('data-part')).toBe('context');
    // No name, or one not known, opens Sandbox.
    window.history.replaceState(null, '', '/settings#nope');
    const { container: c2 } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    expect(c2.querySelector('.pg-list .on')!.getAttribute('data-part')).toBe('sandbox');
    window.history.replaceState(null, '', '/');
  });
});

describe('the Settings page in the app', () => {
  afterEach(() => window.history.replaceState(null, '', '/'));

  const source = () => {
    const replay = new ReplayDataSource(jsonl([
      ev({ seq: 1, session: 'st', kind: 'session.registered', agent: 'claude', folder: '/w' }),
      ev({ seq: 2, session: 'st', kind: 'turn.started', turn: 'T1', exchange: 'x1', text: 'hi', agent: 'claude', folder: '/w' }),
      ev({ seq: 3, session: 'st', kind: 'turn.completed', turn: 'T1', exchange: 'x1', outcome: 'finished' }),
    ]));
    return Object.assign(replay, fakeApi().api);
  };
  // A click as a browser sends it, cancelable, for a link.
  const follow = async (el: Element | undefined) => {
    await act(async () => {
      el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    });
  };
  const link = (c: HTMLElement, text: string) =>
    [...c.querySelectorAll('a')].find((a) => a.textContent?.trim() === text) as HTMLAnchorElement | undefined;

  it('opens at /settings from the Settings link, and Cockpit and Back return', async () => {
    const r = await render(<App dataSource={source()} />);
    await flush();
    await flush();
    const go = link(r.container, 'Settings');
    expect(go?.getAttribute('href')).toBe('/settings');
    await follow(go);
    await flush();
    expect(window.location.pathname).toBe('/settings');
    expect(r.container.querySelector('#page[aria-label="Settings"]')).not.toBeNull();
    expect(r.container.querySelector('#agents, #sessions')).toBeNull();
    // Esc on a page of its own does nothing.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(r.container.querySelector('#page[aria-label="Settings"]')).not.toBeNull();
    await follow(link(r.container, 'Cockpit'));
    await flush();
    expect(window.location.pathname).toBe('/');
    expect(r.container.querySelector('#page')).toBeNull();
    // Forward to Settings again, then the browser's Back.
    await follow(link(r.container, 'Settings'));
    await flush();
    await act(async () => {
      window.history.replaceState(null, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await flush();
    expect(r.container.querySelector('#page')).toBeNull();
    expect(link(r.container, 'Settings')).toBeDefined();
  });

  it('opens straight on the page at /settings, as a reload or a bookmark does', async () => {
    window.history.replaceState(null, '', '/settings');
    const r = await render(<App dataSource={source()} />);
    await flush();
    await flush();
    expect(r.container.querySelector('#page[aria-label="Settings"]')).not.toBeNull();
    expect(r.container.textContent).toContain('Sandbox');
  });

  it('shows the cockpit at /settings when the source keeps no settings', async () => {
    window.history.replaceState(null, '', '/settings');
    const replay = new ReplayDataSource(jsonl([ev({ seq: 1, session: 'st', kind: 'session.registered', agent: 'claude', folder: '/w' })]));
    const r = await render(<App dataSource={replay} />);
    await flush();
    expect(r.container.querySelector('#page')).toBeNull();
    expect(link(r.container, 'Settings')).toBeUndefined();
  });

  it('keeps Esc working in the cockpit shown at /settings when the source keeps no settings', async () => {
    window.history.replaceState(null, '', '/settings');
    const replay = new ReplayDataSource(jsonl([
      ev({ seq: 1, session: 'st', kind: 'session.registered', agent: 'claude', folder: '/w' }),
      ev({ seq: 2, session: 'st', kind: 'turn.started', turn: 'T1', exchange: 'x1', text: 'hi', agent: 'claude', folder: '/w' }),
      ev({ seq: 3, session: 'st', kind: 'turn.completed', turn: 'T1', exchange: 'x1', outcome: 'finished' }),
    ]));
    const r = await render(<App dataSource={replay} />);
    await flush();
    await flush();
    await click(r.container.querySelector('#convo .tb'));
    await flush();
    expect(panelOpen(r.container)).toBe(true);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(panelOpen(r.container)).toBe(false);
  });
});


describe('the history budget on Context', () => {
  it('shows the policy key as a share of the window with one plain line, and saves it like any key', async () => {
    const { api, state } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    await pick(container, '[data-part="context"]');
    const row = container.querySelector('[data-key="context.history_budget"]')!;
    expect(row.querySelector('.pg-ctl-n')!.textContent).toBe('History budget');
    expect(row.querySelector('.pg-note')!.textContent).toBe(BUDGET_LINE);
    const input = row.querySelector('input[name="context.history_budget"]') as HTMLInputElement;
    expect(input.value).toBe('40');
    expect(button(container, 'Save')!.disabled).toBe(true);
    // Out of range: said, and not saved.
    await setValue(input, '0');
    expect(row.querySelector('.form-error')!.textContent).toBe('A share from 1 to 100.');
    expect(button(container, 'Save')!.disabled).toBe(true);
    await setValue(input, '30');
    await click(button(container, 'Save'));
    await flush();
    // Only that key, through the policy; the instructions are not sent.
    expect(api.patchPolicy.mock.calls[0][0]).toEqual({ context: { history_budget: 0.3 } });
    expect(api.putInstructions).not.toHaveBeenCalled();
    expect((state.policy.context as Record<string, number>).history_budget).toBe(0.3);
  });

  it('saves the budget and the instructions together when both changed', async () => {
    const { api, state, etags } = fakeApi();
    // Each part is written with its own ETag, as read.
    const policyEtag = etags.policy();
    const instructionsEtag = etags.instructions();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    await pick(container, '[data-part="context"]');
    await setValue(container.querySelector('input[name="context.history_budget"]'), '50');
    await setValue(container.querySelector('textarea[name="instructions"]'), 'Short.');
    await click(button(container, 'Save'));
    await flush();
    expect(api.patchPolicy).toHaveBeenCalledWith({ context: { history_budget: 0.5 } }, policyEtag);
    expect(api.putInstructions).toHaveBeenCalledWith('Short.', instructionsEtag);
    expect((state.policy.context as Record<string, number>).history_budget).toBe(0.5);
    expect(state.instructions).toBe('Short.');
    expect(container.textContent).not.toContain('Changed elsewhere');
  });
});

describe('Save and Reset on Settings', () => {
  it('shows Reset only with unsaved changes, and Reset puts back what is stored', async () => {
    const { api } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    await pick(container, '[data-part="limits"]');
    const box = () => container.querySelector('input[name="limits.max_cost_usd_per_tree"]') as HTMLInputElement;
    expect(button(container, 'Reset')).toBeUndefined();
    expect(button(container, 'Save')!.disabled).toBe(true);
    await setValue(box(), '12');
    expect(button(container, 'Reset')).toBeDefined();
    expect(button(container, 'Save')!.disabled).toBe(false);
    await click(button(container, 'Reset'));
    await flush();
    expect(box().value).toBe('0');
    expect(button(container, 'Reset')).toBeUndefined();
    expect(container.querySelector('[data-part="limits"]')!.textContent).not.toContain('Unsaved');
    expect(api.patchPolicy).not.toHaveBeenCalled();
    // The same pair on Advanced and Context, labelled the same.
    await pick(container, '[data-part="context"]');
    await setValue(container.querySelector('textarea[name="instructions"]'), 'Other.');
    await click(button(container, 'Reset'));
    await flush();
    expect((container.querySelector('textarea[name="instructions"]') as HTMLTextAreaElement).value).toBe('Be brief.');
  });

  it('shows no default marker, and an empty number box shows its default as the placeholder', async () => {
    const { api } = fakeApi();
    const { container } = await render(<SettingsPage api={api} onBack={() => {}} />);
    await flush();
    for (const tab of SETTINGS_TABS) {
      await pick(container, `[data-part="${tab}"]`);
      expect(container.textContent, tab).not.toMatch(/\(default/);
    }
    await pick(container, '[data-part="limits"]');
    expect((container.querySelector('input[name="limits.max_cost_usd_per_tree"]') as HTMLInputElement).placeholder).toBe('0');
  });
});

describe('a settings change made elsewhere', () => {
  it('reads the Sandbox tab again when permissions change', async () => {
    const { api, state } = fakeApi();
    const r = await render(<SettingsPage api={api} onBack={() => {}} changes={{}} />);
    await flush();
    await pick(r.container, '[data-part="sandbox"]');
    expect((r.container.querySelector('textarea[name="forbid"]') as HTMLTextAreaElement).value).toBe('git push');
    // Another tab, an agent or the API changes the policy; the stream says so.
    state.policy.forbid = ['git push', 'rm -rf /'];
    state.info.version++;
    await act(async () => {
      r.root.render(<SettingsPage api={api} onBack={() => {}} changes={{ permissions: 1 }} />);
    });
    await flush();
    expect((r.container.querySelector('textarea[name="forbid"]') as HTMLTextAreaElement).value).toBe('git push\nrm -rf /');
    expect(r.container.querySelector('.pg-stale')).toBeNull();
    // A change the page does not hold reads nothing.
    const reads = api.getPolicy.mock.calls.length;
    await act(async () => {
      r.root.render(<SettingsPage api={api} onBack={() => {}} changes={{ permissions: 1, agents: 1 }} />);
    });
    await flush();
    expect(api.getPolicy.mock.calls.length).toBe(reads);
  });

  it('keeps an unsaved edit and says the stored value changed under it', async () => {
    const { api, state } = fakeApi();
    const r = await render(<SettingsPage api={api} onBack={() => {}} changes={{}} />);
    await flush();
    await pick(r.container, '[data-part="sandbox"]');
    await setValue(r.container.querySelector('textarea[name="forbid"]'), 'mine');
    state.policy.forbid = ['theirs'];
    state.info.version++;
    await act(async () => {
      r.root.render(<SettingsPage api={api} onBack={() => {}} changes={{ permissions: 1 }} />);
    });
    await flush();
    expect((r.container.querySelector('textarea[name="forbid"]') as HTMLTextAreaElement).value).toBe('mine');
    expect(r.container.querySelector('.pg-stale')!.textContent).toContain('Changed elsewhere');
    // Reset shows what is stored now, and the note goes.
    await click(button(r.container, 'Reset'));
    await flush();
    expect((r.container.querySelector('textarea[name="forbid"]') as HTMLTextAreaElement).value).toBe('theirs');
    expect(r.container.querySelector('.pg-stale')).toBeNull();
  });

  it('reads the instructions again when they change', async () => {
    const { api, state } = fakeApi();
    const r = await render(<SettingsPage api={api} onBack={() => {}} changes={{}} />);
    await flush();
    await pick(r.container, '[data-part="context"]');
    state.instructions = 'Changed by an agent.';
    await act(async () => {
      r.root.render(<SettingsPage api={api} onBack={() => {}} changes={{ instructions: 1 }} />);
    });
    await flush();
    expect((r.container.querySelector('textarea[name="instructions"]') as HTMLTextAreaElement).value).toBe('Changed by an agent.');
  });
});

describe('a settings change made elsewhere, in the corners', () => {
  it('follows new instructions while only the budget holds a draft, and never writes the old ones back', async () => {
    const { api, state } = fakeApi();
    const r = await render(<SettingsPage api={api} onBack={() => {}} changes={{}} />);
    await flush();
    await pick(r.container, '[data-part="context"]');
    await setValue(r.container.querySelector('input[name="context.history_budget"]'), '50');
    state.instructions = 'New from an agent.';
    state.info.version++;
    await act(async () => {
      r.root.render(<SettingsPage api={api} onBack={() => {}} changes={{ instructions: 1 }} />);
    });
    await flush();
    expect((r.container.querySelector('textarea[name="instructions"]') as HTMLTextAreaElement).value).toBe('New from an agent.');
    await click(button(r.container, 'Save'));
    await flush();
    expect(api.putInstructions).not.toHaveBeenCalled();
    expect(state.instructions).toBe('New from an agent.');
  });

  it('waits for the first read when a change arrives before it, then reads', async () => {
    const { api, state } = fakeApi();
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const first = api.getInstructions.getMockImplementation()!;
    api.getInstructions.mockImplementationOnce(async () => {
      await gate;
      return first();
    });
    const r = await render(<SettingsPage api={api} onBack={() => {}} changes={{}} />);
    state.policy.forbid = ['later'];
    state.info.version++;
    await act(async () => {
      r.root.render(<SettingsPage api={api} onBack={() => {}} changes={{ permissions: 1 }} />);
    });
    await flush();
    await act(async () => release());
    await flush();
    await pick(r.container, '[data-part="sandbox"]');
    expect((r.container.querySelector('textarea[name="forbid"]') as HTMLTextAreaElement).value).toBe('later');
  });
});
