import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  changeOf,
  flatPolicy,
  isEmpty,
  lines,
  nestPolicy,
  Policy,
  SettingsApi,
  SettingsInfo,
  Versioned,
} from "../data/settings";
import { ColHead, PageFrame } from "./PageFrame";
import { Button, SaveReset, Seg, Switch } from "./Controls";
import { follow, setLeaveGuard, SETTINGS_TABS, SettingsTab, tabOf } from "../page";
import { APIKey, KeysApi, OpenRouterKey } from "./OpenRouterKey";
import { SubscriptionList, SubscriptionState } from "../types";
import { ConfirmDialog } from "./Dialog";
import { Loading, Notice } from "./Notice";
import { harnessName, KEPT, PRODUCT } from "../words";

// The Settings page (/settings): what a person sets, and only that. Nothing
// live and nothing read-only: the machines and the queue are the Machines
// page. Six tabs, each at its own address (/settings#keys): Sandbox, Agents,
// Limits, Context, Keys and Advanced. Every setting of the policy is a plain
// control on its tab; Context also holds the instructions every turn gets;
// Keys the keys control holds and old token files; Advanced the whole policy
// as JSON. Each tab saves on its own, with the version it read; a change made
// elsewhere in between is refused, and the page reads everything again.
//
// One description per thing: the list shows only each tab's name, each
// setting has one line, and every tab has the right column ("How it applies")
// saying what the tab is about and how its settings apply.
//
// A save sends only the keys the person changed (PATCH), never a full copy with the defaults filled in: a copy
// would keep every default at today's value after a later build changes it.

interface SettingsPageProps {
  api: SettingsApi;
  onBack: () => void;
  // The foot nav targets, passed through to PageFrame: the sibling pages and
  // the Feedback box. The Settings row is left out here (this is that page).
  onApps?: () => void;
  onMachines?: () => void;
  onSettings?: () => void;
  version?: string;
  // The AgentBus card at the foot, the same as the cockpit's.
  sourceLabel?: string;
  streamUp?: boolean;
  onDisconnect?: () => void;
  disconnectLabel?: string;
  // The keys control holds and old token files. Absent: a service that
  // keeps none, and the Keys tab says so.
  keys?: KeysApi;
  // How many settings.changed events named each setting (permissions,
  // instructions), counted by the cockpit from its stream. A count that moves
  // reads that setting again; an unsaved draft stays and says so.
  changes?: Record<string, number>;
}

interface Loaded {
  info: Versioned<SettingsInfo>;
  policy: Versioned<Policy>;
  instructions: Versioned<string>;
}

// How a control edits its key. A list is one entry per line; a number is
// typed as text and checked.
type Kind =
  | { t: "switch" }
  | { t: "percent" } // a share in (0, 1], typed as a percent
  | { t: "onoff" } // a string key that is "on" or "off", as a switch
  | { t: "seg"; options: [string, string][] }
  | { t: "list"; mono?: boolean }
  | { t: "number"; whole: boolean };

interface Control {
  key: string; // the draft slot: a policy key, dotted, or a rule half's own slot
  name: string;
  line: string; // one short plain line: what it does
  kind: Kind;
  more?: string; // a second line, only where it must be said
  head?: string; // a group's heading above its first control, where a tab holds two or more groups
  // A rule half: the policy list this edits (allow/ask/forbid) and which half.
  // Commands and tools share one stored list; a tool rule carries the TOOL
  // prefix (B16), so the page splits by it on read and adds it on save. The
  // person never types the prefix.
  policyKey?: string;
  of?: "cmd" | "tool";
  // Shown only when the policy read holds the key: a service before it has
  // no such setting.
  optional?: boolean;
  // A unit after a number, such as "minutes". Never in the name.
  unit?: string;
  // The value a person who changed nothing has, as the policy holds it
  // (settings/defaults.go in the framework; the API does not serve it yet,
  // NEEDS.md). An empty box shows it as its placeholder, without a word.
  dflt: unknown;
}

// A tool rule is stored in the same list as commands, with this prefix.
const TOOL = "tool:";
// The policy list a control edits: its own key, or the list a rule half splits.
const pkey = (c: Control): string => c.policyKey ?? c.key;
const isTool = (s: string): boolean => s.startsWith(TOOL);

type GroupId = "sandbox" | "agents" | "limits" | "context";
type Part = SettingsTab;

interface Group {
  id: GroupId;
  name: string;
  controls: Control[];
  // "How it applies": what the tab is about and how its settings apply.
  side: string[];
}

// The history budget's one line, under its control on Context.
export const BUDGET_LINE =
  "AgentBus keeps the history it carries into each turn under this share of the model's window, shortening older turns step by step. 100% turns it off.";

// The put-away's one line, under its control on Limits. As the framework
// does it (queue/putaway.go): after each apply or discard, a copy waits this
// long; it goes only if nothing used it since and nothing in it is still not
// applied.
export const PUT_AWAY_LINE =
  "Removes a copy once all its changes are applied or discarded and it has been quiet this long. A copy with changes not applied is always kept. 0 keeps every copy.";

const GROUPS: Group[] = [
  {
    id: "sandbox",
    name: "Sandbox",
    controls: [
      // Commands and tools are one stored list each; the Tools boxes hold the
      // same list's entries that carry the TOOL prefix, shown without it.
      { key: "allow", policyKey: "allow", of: "cmd", name: "Allow", head: "Commands", kind: { t: "list", mono: true }, dflt: ["*", "tool:*"],
        line: "Commands agents may run without asking, one per line." },
      { key: "ask", policyKey: "ask", of: "cmd", name: "Ask", kind: { t: "list", mono: true }, dflt: [],
        line: "Commands that wait for you, one per line." },
      { key: "forbid", policyKey: "forbid", of: "cmd", name: "Refuse", kind: { t: "list", mono: true }, dflt: [],
        line: "Commands they may never run, one per line." },
      { key: "allow.tool", policyKey: "allow", of: "tool", name: "Allow", head: "Tools", kind: { t: "list", mono: true }, dflt: ["*", "tool:*"],
        line: "Tools agents may use without asking, one per line." },
      { key: "ask.tool", policyKey: "ask", of: "tool", name: "Ask", kind: { t: "list", mono: true }, dflt: [],
        line: "Tools that wait for you, one per line." },
      { key: "forbid.tool", policyKey: "forbid", of: "tool", name: "Refuse", kind: { t: "list", mono: true }, dflt: [],
        line: "Tools they may never use, one per line." },
    ],
    side: [
      "These rules apply only to Sandbox sessions. Direct and Copy sessions have none.",
      "AgentBus decides every command and tool: Refuse wins, then Ask, then Allow.",
      "By default Allow holds * (every command) and tool:* (every tool), so with the default rules nothing is held.",
      "A command or tool is held for you only when you narrow Allow and it matches none of the lists.",
      "On a held command or tool, Allow once lets it run that turn only; Always allow adds it to the allow list.",
    ],
  },
  {
    id: "agents",
    name: "Agents",
    controls: [
      { key: "agent_api.apply", name: "Agents may apply", kind: { t: "switch" }, dflt: false,
        line: "An agent may apply a turn's changes to your folder, in every mode. You always may." },
    ],
    side: [
      "What an agent may do through AgentBus during a turn.",
      "Off: only you apply a turn's changes to your folder.",
      "A change applies from the next turn. A running turn keeps the rules it started with.",
    ],
  },
  {
    id: "limits",
    name: "Limits",
    controls: [
      { key: "limits.max_cost_usd_per_tree", name: "Cost per request tree", kind: { t: "number", whole: false }, unit: "USD", dflt: 0,
        line: "The most all the work from one of your turns may cost, at any depth. Past it, the next request is refused. 0 is off." },
      { key: "workspaces.put_away_after_minutes", name: "Put a copy away after", kind: { t: "number", whole: true }, unit: "minutes", optional: true, dflt: 30,
        line: PUT_AWAY_LINE },
    ],
    side: [
      "How much a turn may cost, and how long a finished copy is kept.",
      "The cost counts every model call of your turn and of the work it asks for. A change applies from the next request.",
      "A copy with changes not applied is never put away.",
    ],
  },
  {
    id: "context",
    name: "Context",
    controls: [
      { key: "context.history_budget", name: "History budget", kind: { t: "percent" }, unit: "% of the window", optional: true, dflt: 0.4,
        line: BUDGET_LINE },
    ],
    side: [
      "What each turn carries besides your message.",
      "The history budget is AgentBus's own limit. It is not where the agent's CLI compacts: that is the CLI's setting.",
      "Instructions reach every turn from the next one on. Words that stay the same let the model's cache work.",
    ],
  },
];

// The right column of Keys and Advanced, which hold no controls of GROUPS.
const KEYS_SIDE = (keptLine: string) => [
  `${PRODUCT} adds each key to its agents' calls. No runner or agent holds it. ${keptLine}`,
  "An agent on a plan needs no key here. It uses its tool's own sign-in, on the machine that runs the turn.",
];
const ADVANCED_SIDE = [
  "The whole policy as JSON, with the keys that have no row of their own.",
  "Save sends only the keys you changed. A key you leave out keeps its value.",
  "A change applies from the next turn. A running turn keeps the rules it started with.",
];

const CONTROLS = GROUPS.flatMap((g) => g.controls);

// A control's draft: text for a list or a number, a boolean for a switch,
// the value for a choice.
type Draft = Record<string, string | boolean>;

function draftOf(c: Control, v: unknown): string | boolean {
  // A rule half reads its share of the one stored list: the commands box takes
  // the entries without the TOOL prefix; the tools box takes the prefixed ones,
  // shown without it.
  if (c.of) {
    const all = Array.isArray(v) ? (v as string[]) : [];
    if (c.of === "tool") return all.filter(isTool).map((e) => e.slice(TOOL.length)).join("\n");
    return all.filter((e) => !isTool(e)).join("\n");
  }
  switch (c.kind.t) {
    case "switch":
      return v === true;
    case "onoff":
      return v === "on";
    case "list":
      return Array.isArray(v) ? v.join("\n") : "";
    case "number":
      return typeof v === "number" ? String(v) : "";
    case "percent":
      return typeof v === "number" ? String(Math.round(v * 1000) / 10) : "";
    case "seg":
      return typeof v === "string" ? v : "";
  }
}

// ruleChange is one policy list rebuilt from its two draft boxes: the commands
// as typed, then the tools with the TOOL prefix. A Tools line already written
// with the prefix (the form the policy documents and Advanced shows) keeps the
// one prefix, never a doubled tool:tool:. Undefined when the result matches what
// was read (commands then tools), so a save sends nothing.
function ruleChange(draft: Draft, cmdKey: string, toolKey: string, read: unknown): string[] | undefined {
  const cmd = lines(String(draft[cmdKey] ?? ""));
  const tool = lines(String(draft[toolKey] ?? "")).map((e) => (isTool(e) ? e : TOOL + e));
  const next = [...cmd, ...tool];
  const was = Array.isArray(read) ? (read as string[]) : [];
  const canon = [...was.filter((e) => !isTool(e)), ...was.filter(isTool)];
  return JSON.stringify(next) === JSON.stringify(canon) ? undefined : next;
}

// valueOf is a draft as the policy value it writes, or an error in words.
function valueOf(c: Control, d: string | boolean): { v: unknown } | { error: string } {
  switch (c.kind.t) {
    case "switch":
      return { v: d === true };
    case "onoff":
      return { v: d === true ? "on" : "off" };
    case "list":
      return { v: lines(String(d)) };
    case "seg":
      return { v: d };
    case "number": {
      const t = String(d).trim();
      const n = Number(t);
      if (t === "" || !Number.isFinite(n) || n < 0 || (c.kind.whole && !Number.isInteger(n))) {
        return { error: c.kind.whole ? "A whole number, 0 or more." : "A number, 0 or more." };
      }
      return { v: n };
    }
    case "percent": {
      const t = String(d).trim();
      const n = Number(t);
      if (t === "" || !Number.isFinite(n) || n <= 0 || n > 100) return { error: "A share from 1 to 100." };
      return { v: Math.round(n * 10) / 1000 };
    }
  }
}

const json = (p: Policy) => JSON.stringify(p, null, 2);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// The settings a settings.changed event names that this page holds. Either
// reads both again: one settings version covers the policy and the
// instructions, so both carry the version a later save sends.
const HELD = new Set(["permissions", "instructions"]);

interface ReadParts {
  policy: boolean;
  instructions: boolean;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({ api, onBack, onApps, onMachines, onSettings, version, sourceLabel, streamUp, onDisconnect, disconnectLabel, keys, changes }) => {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // The drafts, reset from what was read.
  const [draft, setDraft] = useState<Draft>({});
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [policyText, setPolicyText] = useState("");
  // The policy the Advanced draft was made from. A save of another part
  // reads a newer policy but keeps an unsaved Advanced draft; the draft's
  // change is what the person edited against this, never a revert of that
  // save.
  const [advancedBase, setAdvancedBase] = useState<Policy | null>(null);
  // The flat policy of the last read: a kept group's untouched controls
  // follow a newer read, so they write nothing back.
  const lastRead = useRef<Record<string, unknown>>({});
  const [instructions, setInstructions] = useState("");
  // The instructions of the last read, as lastRead is the policy's.
  const lastIns = useRef<string | null>(null);
  // The parts whose stored value changed under a draft not saved: a change
  // made elsewhere (another tab, an agent, the API) while the person edits.
  const [stale, setStale] = useState<Partial<Record<Part, boolean>>>({});
  // Which part is saving, and what the last save said.
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ part: string; text: string; ok: boolean } | null>(null);
  // The tab on screen: the address's hash. Choosing a tab changes the
  // address in place; a new hash (typed, or a link within the cockpit) opens
  // its tab.
  const [part, setPartState] = useState<Part>(() => tabOf(window.location.hash));
  useEffect(() => {
    const onHash = () => setPartState(tabOf(window.location.hash));
    window.addEventListener("hashchange", onHash);
    window.addEventListener("popstate", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("popstate", onHash);
    };
  }, []);
  const setPart = (k: Part) => {
    setPartState(k);
    if (window.location.hash !== `#${k}`) window.history.replaceState(null, "", `${window.location.pathname}#${k}`);
  };

  // Which parts hold changes not saved, as of the last render: a read
  // after one part's save leaves another part's unsaved draft as it is.
  const dirtyRef = useRef<Partial<Record<Part, boolean>>>({});
  // The instructions box as typed, for a read to tell whether the person
  // edited it (Context holds other controls too).
  const instructionsRef = useRef("");
  instructionsRef.current = instructions;
  // Reads in the order they started: an answer older than one already
  // applied is dropped, so it never puts back what a newer read replaced.
  const readsStarted = useRef(0);
  const readApplied = useRef(0);
  const read = useCallback(
    async (parts: ReadParts, saved?: Part | "all") => {
      const keep = (p: Part) => saved !== "all" && p !== saved && !!dirtyRef.current[p];
      const id = ++readsStarted.current;
      const [info, policy, ins] = await Promise.all([
        api.getSettings(),
        parts.policy ? api.getPolicy() : undefined,
        parts.instructions ? api.getInstructions() : undefined,
      ]);
      if (id < readApplied.current) return;
      readApplied.current = id;
      setLoaded((cur) => {
        if (!cur && (!policy || !ins)) return cur;
        return {
          info,
          policy: policy ?? cur!.policy,
          instructions: ins ?? cur!.instructions,
        };
      });
      // A kept draft whose stored value moved under it is marked, so the
      // person sees it before saving over it. A part saved or read whole is
      // current again.
      const moved: Partial<Record<Part, boolean>> = {};
      if (policy) {
        const flat = flatPolicy(policy.value);
        const before = lastRead.current;
        lastRead.current = flat;
        const cur0 = draftRef.current;
        for (const g of GROUPS) {
          if (!keep(g.id)) continue;
          // Only a control the person changed: an untouched one follows the read.
          if (g.controls.some((c) => c.key in cur0 && cur0[c.key] !== draftOf(c, before[pkey(c)]) && !same(before[pkey(c)], flat[pkey(c)])))
            moved[g.id] = true;
        }
        if (keep("advanced") && !same(before, flat)) moved.advanced = true;
        setDraft((cur) => {
          const next: Draft = { ...cur };
          for (const g of GROUPS) {
            const kept = keep(g.id);
            for (const c of g.controls) {
              if (kept && c.key in cur && cur[c.key] !== draftOf(c, before[pkey(c)])) continue;
              next[c.key] = draftOf(c, flat[pkey(c)]);
            }
          }
          return next;
        });
        if (!keep("advanced")) {
          setPolicyText(json(policy.value));
          setAdvancedBase(policy.value);
        }
      }
      if (ins) {
        // Only an edited instructions box is kept: an untouched one follows
        // the read, even while another Context control holds a draft.
        const edited =
          saved !== "all" && saved !== "context" && lastIns.current !== null && instructionsRef.current !== lastIns.current;
        if (edited && ins.value !== lastIns.current) moved.context = true;
        lastIns.current = ins.value;
        if (!edited) {
          instructionsRef.current = ins.value;
          setInstructions(ins.value);
        }
      }
      setStale((cur) => {
        const next = saved === "all" ? {} : { ...cur };
        if (saved && saved !== "all") delete next[saved];
        for (const k of Object.keys(moved) as Part[]) next[k] = true;
        return next;
      });
    },
    [api],
  );

  // A settings.changed on the stream reads what it names again: a change
  // made anywhere shows here at once. A draft not saved stays (read keeps
  // it) and is marked when its stored value moved.
  // One that arrives before the first read is done waits for it, then reads.
  const seen = useRef(changes);
  const waiting = useRef(false);
  const firstDone = loaded !== null;
  useEffect(() => {
    const was = seen.current ?? {};
    seen.current = changes;
    for (const [name, n] of Object.entries(changes ?? {})) {
      if (n !== (was[name] ?? 0) && HELD.has(name)) waiting.current = true;
    }
    if (!waiting.current || !firstDone) return;
    waiting.current = false;
    read({ policy: true, instructions: true }).catch((err: Error) => console.warn("Reading the settings again failed:", err));
  }, [changes, read, firstDone]);

  // load reads everything again, and drops every draft.
  const load = useCallback(async () => {
    try {
      await read({ policy: true, instructions: true }, "all");
      setLoadError(null);
    } catch (err) {
      setLoadError((err as Error).message);
    }
  }, [read]);

  useEffect(() => {
    load();
  }, [load]);

  // save runs one part's write, then reads the settings' state and what the
  // write changed. A draft of a part it did not change stays.
  const save = async (part: Part, write: () => Promise<unknown>, wrote: ReadParts) => {
    if (busy) return;
    setBusy(part);
    setMessage(null);
    try {
      await write();
      setMessage({ part, text: "Saved.", ok: true });
      await read(wrote, part);
    } catch (err) {
      const e = err as Error & { status?: number };
      const text =
        e.status === 412 ? "Changed elsewhere since this page read it. Read again, then make your change." : e.message;
      setMessage({ part, text, ok: false });
    } finally {
      setBusy(null);
    }
  };

  const note = (part: string) =>
    message?.part === part && (
      message.ok ? (
        <div className="nd-note ok">{message.text}</div>
      ) : (
        <Notice kind="error">
          {message.text}{" "}
          <Button kind="link" onClick={load}>
            Read again
          </Button>
        </Notice>
      )
    );

  const flatRead = loaded ? flatPolicy(loaded.policy.value) : {};
  // A control is on screen unless it is optional and the policy read has no
  // such key (a service before it).
  const shownControl = (c: Control) => !c.optional || pkey(c) in flatRead;
  // groupChange is what a group's drafts change from what was read: only
  // those keys. An entry that is not a value yet holds an error instead.
  const groupChange = (g: Group): { change: Record<string, unknown>; errors: Record<string, string> } => {
    const change: Record<string, unknown> = {};
    const errors: Record<string, string> = {};
    // A rule list is rebuilt from its Commands and Tools boxes into one list.
    for (const k of [...new Set(g.controls.filter((c) => c.of).map(pkey))]) {
      const cmd = g.controls.find((c) => pkey(c) === k && c.of === "cmd");
      const tool = g.controls.find((c) => pkey(c) === k && c.of === "tool");
      if (!cmd || !tool || !(cmd.key in draft) || !(tool.key in draft)) continue;
      const next = ruleChange(draft, cmd.key, tool.key, flatRead[k]);
      if (next !== undefined) change[k] = next;
    }
    for (const c of g.controls) {
      if (c.of || !shownControl(c)) continue;
      // Untouched is no change, whatever was read (a key an older control
      // does not have reads as empty).
      if (!(c.key in draft) || draft[c.key] === draftOf(c, flatRead[c.key])) continue;
      const r = valueOf(c, draft[c.key]);
      if ("error" in r) {
        errors[c.key] = r.error;
        continue;
      }
      if (!same(r.v, flatRead[c.key])) change[c.key] = r.v;
    }
    return { change, errors };
  };

  const instructionsChanged = !!loaded && instructions !== loaded.instructions.value;

  // saveGroup sends only the group's changed keys (PATCH). Context also
  // writes the instructions, when they changed: their own document (PUT).
  const saveGroup = (g: Group) => {
    if (!loaded) return;
    const { change, errors } = groupChange(g);
    if (Object.keys(errors).length > 0) return;
    const policy = Object.keys(change).length > 0;
    const ins = g.id === "context" && instructionsChanged;
    if (!policy && !ins) return;
    save(
      g.id,
      async () => {
        // One settings version covers the policy and the instructions, so
        // the instructions go with the version the policy's save answered.
        const saved = policy ? await api.patchPolicy(nestPolicy(change), loaded.policy.etag) : null;
        if (ins) await api.putInstructions(instructions, saved ? saved.etag : loaded.instructions.etag);
      },
      { policy, instructions: ins },
    );
  };

  const saveAdvanced = () => {
    if (!loaded) return;
    let p: Policy;
    try {
      p = JSON.parse(policyText);
    } catch {
      setMessage({ part: "advanced", text: "The policy is not valid JSON.", ok: false });
      return;
    }
    if (!p || typeof p !== "object" || Array.isArray(p)) {
      setMessage({ part: "advanced", text: "The policy must be one JSON object.", ok: false });
      return;
    }
    const change = changeOf(advancedBase ?? loaded.policy.value, p);
    if (isEmpty(change)) {
      setMessage({ part: "advanced", text: "Nothing changed. A key left out keeps its value.", ok: true });
      setPolicyText(json(loaded.policy.value));
      setAdvancedBase(loaded.policy.value);
      return;
    }
    save("advanced", () => api.patchPolicy(change, loaded.policy.etag), { policy: true, instructions: false });
  };

  const info = loaded?.info.value;
  const ready = !!(loaded && info);

  // What each part holds that is not saved: its draft against what was read.
  const dirty: Partial<Record<Part, boolean>> = {};
  for (const g of GROUPS) {
    const { change, errors } = groupChange(g);
    dirty[g.id] = !!loaded && (Object.keys(change).length > 0 || Object.keys(errors).length > 0);
  }
  dirty.context = dirty.context || instructionsChanged;
  dirty.advanced = !!loaded && policyText !== json(advancedBase ?? loaded.policy.value);
  // Each key save and each Remove is done at once, so nothing waits to be
  // saved.
  dirty.keys = false;
  dirtyRef.current = dirty;
  // A part with nothing unsaved is current: nothing of it is marked.
  const staleKey = (Object.keys(stale) as Part[]).filter((k) => stale[k] && !dirty[k]).join(",");
  useEffect(() => {
    if (!staleKey) return;
    setStale((cur) => {
      const next = { ...cur };
      for (const k of staleKey.split(",")) delete next[k as Part];
      return next;
    });
  }, [staleKey]);

  // reset puts a part back to what is stored: its drafts from the last read.
  const reset = (p: Part) => {
    if (!loaded) return;
    const g = GROUPS.find((x) => x.id === p);
    if (g) {
      setDraft((cur) => {
        const next: Draft = { ...cur };
        for (const c of g.controls) next[c.key] = draftOf(c, flatRead[pkey(c)]);
        return next;
      });
    }
    if (p === "context") setInstructions(loaded.instructions.value);
    if (p === "advanced") {
      setPolicyText(json(loaded.policy.value));
      setAdvancedBase(loaded.policy.value);
    }
    setStale((cur) => {
      const next = { ...cur };
      delete next[p];
      return next;
    });
    setMessage(null);
  };

  // The left column: the six tabs, in order, each saved on its own. Only
  // the name: each setting says what it does on its own row.
  const NAMES: Record<Part, string> = {
    sandbox: "Sandbox",
    agents: "Agents",
    limits: "Limits",
    context: "Context",
    keys: "Keys",
    advanced: "Advanced",
  };
  const parts: [Part, string][] = SETTINGS_TABS.map((k) => [k, NAMES[k]]);
  const unsaved = parts.filter(([k]) => dirty[k]).map(([, n]) => n);

  // Leaving with changes not saved asks first: a move within the cockpit
  // through the page guard, a reload or a closed tab through the browser.
  const [asking, setAsking] = useState<(() => void) | null>(null);
  const anyDirty = unsaved.length > 0;
  // Asked while a save was landing, and nothing is unsaved now: nothing
  // would be lost, so the move goes on.
  useEffect(() => {
    if (anyDirty || !asking) return;
    setAsking(null);
    asking();
  }, [anyDirty, asking]);
  useEffect(() => {
    if (!anyDirty) return;
    setLeaveGuard((leave) => setAsking(() => leave));
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onUnload);
    return () => {
      setLeaveGuard(null);
      window.removeEventListener("beforeunload", onUnload);
    };
  }, [anyDirty]);

  const list = parts.map(([k, name]) => (
    <a
      key={k}
      href={`/settings#${k}`}
      className={`prow pick${part === k ? " on" : ""}`}
      data-part={k}
      aria-current={part === k}
      onClick={follow(() => setPart(k))}
    >
      <span className="pr-n">
        {name}
        {dirty[k] && <span className="pr-dirty">Unsaved</span>}
      </span>
    </a>
  ));

  // Save is open only while the part on screen holds a change it can save;
  // Reset shows only then.
  const saveBtn = (onClick: () => void, can = true) => (
    <span className="pg-save-at">
      {dirty[part] && <span className="pg-dirty">Unsaved changes</span>}
      <SaveReset
        dirty={ready && !!dirty[part]}
        saving={busy === part}
        canSave={can && !busy}
        onSave={onClick}
        onReset={() => reset(part)}
      />
    </span>
  );

  // The stored value changed under a draft not saved.
  const staleNote = (p: Part) =>
    stale[p] &&
    dirty[p] && (
      <Notice kind="warn" className="pg-stale" role="status">
        Changed elsewhere since you started. Your edits are kept. Reset shows what is stored now.
      </Notice>
    );

  // The right column of every tab: what it is about and how it applies.
  const sidePanel = (lines: string[]) => (
    <>
      {head("How it applies")}
      <div className="colbody pg-body">
        {lines.map((t, i) => (
          <p className="pg-note" key={i}>
            {t}
          </p>
        ))}
      </div>
    </>
  );

  const head = (title: React.ReactNode, action?: React.ReactNode) => <ColHead title={title} action={action} />;
  const status = (
    <>
      {loadError && (
        <Notice kind="error">
          {loadError}{" "}
          <Button kind="link" onClick={load}>
            Read again
          </Button>
        </Notice>
      )}
      {!loaded && !loadError && <Loading />}
    </>
  );

  const set = (key: string, v: string | boolean) => setDraft((cur) => ({ ...cur, [key]: v }));


  // control is one setting: its name, the control, and its one plain line.
  const control = (c: Control, error?: string) => {
    const d = draft[c.key];
    let input: React.ReactNode;
    switch (c.kind.t) {
      case "switch":
      case "onoff": {
        input = <Switch name={c.key} label={d === true ? "On" : "Off"} on={d === true} onChange={(v) => set(c.key, v)} />;
        break;
      }
      case "seg":
        input = (
          <Seg
            label={c.name}
            value={String(d ?? "")}
            options={c.kind.options.map(([value, label]) => ({ value, label }))}
            onChange={(v) => set(c.key, v)}
          />
        );
        break;
      case "list":
        input = (
          <textarea
            name={c.key}
            rows={4}
            className={c.kind.mono ? "pg-mono" : undefined}
            value={String(d ?? "")}
            onChange={(e) => set(c.key, e.target.value)}
            placeholder="none"
            spellCheck={false}
            aria-label={c.name}
          />
        );
        break;
      case "number":
      case "percent": {
        const box = (
          <input
            type="text"
            inputMode={c.kind.t === "number" && c.kind.whole ? "numeric" : "decimal"}
            name={c.key}
            className="pg-num"
            value={String(d ?? "")}
            onChange={(e) => set(c.key, e.target.value)}
            placeholder={String(draftOf(c, c.dflt))}
            aria-label={c.name}
          />
        );
        input = (
          <span className="pg-budget-in">
            {box}
            {c.unit && <span className="pg-unit">{c.unit}</span>}
          </span>
        );
        break;
      }
    }
    return (
      <React.Fragment key={c.key}>
      {c.head && <div className="pg-ctl-h">{c.head}</div>}
      <div className="pg-ctl" data-key={c.key}>
        <span className="pg-ctl-n">{c.name}</span>
        <span className="pg-note">{c.line}</span>
        {c.more && <span className="nd-note">{c.more}</span>}
        {input}
        {error && (
          <Notice kind="error" inline>
            {error}
          </Notice>
        )}
      </div>
      </React.Fragment>
    );
  };

  let main: React.ReactNode;
  let side: React.ReactNode;
  const group = GROUPS.find((g) => g.id === part);
  if (group) {
    const { errors } = groupChange(group);
    const can = Object.keys(errors).length === 0;
    const shown = group.controls.filter(shownControl);
    const words = instructions.trim() ? instructions.trim().split(/\s+/).length : 0;
    main = (
      <>
        {head(group.name, saveBtn(() => saveGroup(group), can))}
        <div className="colbody pg-body">
          {status}
          {ready && (
            <>
              {note(group.id)}
              {staleNote(group.id)}
              {shown.length > 0 && (
                <fieldset className="pg-edit pg-ctls" disabled={!!busy}>
                  {shown.map((c) => control(c, errors[c.key]))}
                </fieldset>
              )}
              {group.id === "context" && (
                <div className="pg-ctls pg-instructions">
                  <div className="pg-ctl" data-key="instructions">
                    <span className="pg-ctl-n">Instructions</span>
                    <span className="pg-note">
                      Every turn gets these words, at most 64 KiB. <code>{"{session}"}</code> becomes the turn&apos;s session id.{" "}
                      <span className="dim">{plural(words, "word")}</span>
                    </span>
                    <textarea
                      name="instructions"
                      className="pg-text"
                      aria-label="Instructions"
                      value={instructions}
                      onChange={(e) => setInstructions(e.target.value)}
                      disabled={!!busy}
                    />
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </>
    );
    side = sidePanel(group.side);
  } else if (part === "keys") {
    main = (
      <>
        {head("Keys")}
        <div className="colbody pg-body">
          {keys ? <KeysPart api={keys} /> : <p className="empty">This service keeps no keys.</p>}
        </div>
      </>
    );
    side = sidePanel(KEYS_SIDE(KEPT.replace("It stays", "Each key stays")));
  } else {
    main = (
      <>
        {head("Advanced", saveBtn(saveAdvanced))}
        <div className="colbody pg-body">
          {status}
          {ready && (
            <>
              {note("advanced")}
              {staleNote("advanced")}
              <textarea
                name="policy"
                className="st-code pg-code"
                aria-label="Policy"
                value={policyText}
                onChange={(e) => setPolicyText(e.target.value)}
                disabled={!!busy}
                spellCheck={false}
              />
            </>
          )}
        </div>
      </>
    );
    side = sidePanel(ADVANCED_SIDE);
  }

  const leaveAsk = asking && (
    <ConfirmDialog
      className="leave-ask"
      title="Unsaved changes"
      line={`Your changes to ${unsaved.join(" and ").replace(/ and (?=.* and )/g, ", ")} are not saved. Leave and lose them?`}
      action="Leave without saving"
      busyAction="Leaving…"
      onConfirm={async () => {
        const leave = asking;
        setLeaveGuard(null);
        leave();
      }}
      onClose={() => setAsking(null)}
    />
  );

  return (
    <>
    {leaveAsk}
    <PageFrame
      title="Settings"
      current="settings"
      subtitle={info?.changed ? `Last changed ${shortWhen(info.changed)}` : undefined}
      onBack={onBack}
      onApps={onApps}
      onMachines={onMachines}
      onSettings={onSettings}
      version={version}
      sourceLabel={sourceLabel}
      streamUp={streamUp}
      onDisconnect={onDisconnect}
      disconnectLabel={disconnectLabel}
      list={list}
      main={main}
      side={side}
    />
    </>
  );
};

// SETTINGS_CONTROLS are every control, for tests: each key of the policy a
// person may set has one.
export const SETTINGS_CONTROLS = [...new Set(CONTROLS.map(pkey))];

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

// KeysPart is the Keys tab: the keys control holds (OpenRouter, then each
// vendor's), and each token file a Connect left on control before 0.6.11,
// with Remove. A heading over each group only when there are two.
const KeysPart: React.FC<{ api: KeysApi }> = ({ api }) => {
  const [list, setList] = useState<SubscriptionList | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  // Read again after a failed read, and after a Remove.
  const [reads, setReads] = useState(0);
  useEffect(() => {
    let alive = true;
    setError(null);
    api.list().then(
      (l) => alive && setList(l),
      (e: Error) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, [api, reads]);
  if (error)
    return (
      <Notice kind="error">
        {error}{" "}
        <Button kind="link" onClick={() => setReads((n) => n + 1)}>
          Read again
        </Button>
      </Notice>
    );
  if (list === undefined) return <Loading />;
  if (list === null) return <p className="empty">This service keeps no keys.</p>;
  const left = list.subscriptions.filter((s) => s.left_at);
  const oldTokens = left.length > 0 && !!api.removeStoredToken;
  return (
    <>
      {oldTokens && <div className="pg-ctl-h">API keys</div>}
      <div className="subs-list">
        {/* OpenRouter has its own card; its api_keys entry is shown there, not
            again by the vendor-key loop below. */}
        <OpenRouterKey api={api} />
        {Object.keys(list.api_keys ?? {})
          .filter((name) => name !== "openrouter")
          .sort()
          .map((name) => (
            <APIKey key={name} api={api} name={name} />
          ))}
      </div>
      {oldTokens && (
        <>
          <div className="pg-ctl-h">Old stored tokens</div>
          <p className="pg-note">A token a Connect kept in AgentBus before 0.6.11. Nothing reads it now. It stays until you remove it.</p>
          <table className="grid keys-left" aria-label="Old stored tokens">
            <tbody>
              {left.map((s) => (
                <LeftToken key={s.harness} s={s} remove={api.removeStoredToken!} onDone={() => setReads((n) => n + 1)} />
              ))}
            </tbody>
          </table>
        </>
      )}
    </>
  );
};

// One token file left on control, with Remove, which asks first.
const LeftToken: React.FC<{ s: SubscriptionState; remove: (harness: string) => Promise<void>; onDone: () => void }> = ({ s, remove, onDone }) => {
  const [asking, setAsking] = useState(false);
  return (
    <tr data-harness={s.harness}>
      <td>{harnessName(s.harness)}</td>
      <td className="t">{s.left_at ? shortWhen(s.left_at) : ""}</td>
      <td>
        <Button kind="secondary" small className="keys-left-remove" onClick={() => setAsking(true)}>
          Remove
        </Button>
        {asking && (
          <ConfirmDialog
            className="keys-left-ask"
            title={`Remove ${harnessName(s.harness)}'s old token?`}
            line="It is removed from AgentBus. Turns are not affected: a plan turn uses the tool's own login on its machine."
            action="Remove"
            busyAction="Removing…"
            onConfirm={async () => {
              await remove(s.harness);
              setAsking(false);
              onDone();
            }}
            onClose={() => setAsking(false)}
          />
        )}
      </td>
    </tr>
  );
};

// shortWhen is a date and time short enough for one line of the side column:
// "16 Nov, 15:47" in the reader's own locale and clock.
export function shortWhen(iso: string): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return `${day}, ${time}`;
}

