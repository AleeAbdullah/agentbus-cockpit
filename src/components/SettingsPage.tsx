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
import { Button, Seg, Switch } from "./Controls";
import { follow, setLeaveGuard, SETTINGS_TABS, SettingsTab, tabOf } from "../page";
import { APIKey, KeysApi, OpenRouterKey } from "./OpenRouterKey";
import { AlwaysOff, Harness, SubscriptionList, SubscriptionState } from "../types";
import { ConfirmDialog } from "./Dialog";
import { Loading, Notice } from "./Notice";
import { harnessName, KEPT, PRODUCT } from "../words";
import { MachinesProps, useMachines } from "./MachinesTab";
import { planOf, PlanUsage } from "./PlanUsage";

// The Settings page (/settings): AgentBus's settings, in seven tabs, each at
// its own address (/settings#machines): Sandbox, Agents, Limits, Machines,
// Context, Keys and Advanced. Every setting of the policy is a plain control
// on its tab; Machines also lists the machines, with each one's turns at once;
// Context holds the history budget and the instructions every turn gets; Keys
// the keys control holds, plan usage and old token files; Advanced the whole
// policy as JSON. Each tab saves on its own, with the version it read; a
// change made elsewhere in between is refused, and the page reads everything
// again.
//
// A save sends only the keys the person changed (PATCH), never a full copy with the defaults filled in: a copy
// would keep every default at today's value after a later build changes it.

interface SettingsPageProps {
  api: SettingsApi;
  onBack: () => void;
  // The foot nav targets, passed through to PageFrame: the sibling pages and
  // the Feedback box. The Settings row is left out here (this is that page).
  onApps?: () => void;
  onSettings?: () => void;
  version?: string;
  // The AgentBus card at the foot, the same as the cockpit's.
  sourceLabel?: string;
  streamUp?: boolean;
  onDisconnect?: () => void;
  disconnectLabel?: string;
  // The keys control holds, plan usage and old token files. Absent: a
  // service that keeps none, and the Keys tab says so.
  keys?: KeysApi;
  // The machines, for the Machines tab. Absent: a source without runners.
  machines?: MachinesProps;
  // GET /api/v0/harnesses, for what Agents lists as always off.
  harnesses?: () => Promise<Harness[]>;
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
  head?: string; // a small heading above it, where a group holds two kinds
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
  // NEEDS.md). Shown beside the control.
  dflt: unknown;
}

// A tool rule is stored in the same list as commands, with this prefix.
const TOOL = "tool:";
// The policy list a control edits: its own key, or the list a rule half splits.
const pkey = (c: Control): string => c.policyKey ?? c.key;
const isTool = (s: string): boolean => s.startsWith(TOOL);

type GroupId = "sandbox" | "agents" | "limits" | "machines" | "context";
type Part = SettingsTab;

interface Group {
  id: GroupId;
  name: string;
  sub: string;
  // The one plain line every tab opens with: what it holds, and where it
  // applies. It names no other tab.
  lead: string;
  controls: Control[];
  side: string[];
}

// The history budget's one line, under its control on Context.
export const BUDGET_LINE =
  "AgentBus keeps the history it carries into each turn under this share of the model's window, shortening older turns step by step. 100% turns it off.";

// The put-away's one line, under its control on Machines. As the framework
// does it (queue/putaway.go): after each apply or discard, a copy waits this
// long; it goes only if nothing used it since and nothing in it is still not
// applied.
export const PUT_AWAY_LINE =
  "Removes a copy once all its changes are applied or discarded and it has been quiet this long. A copy with changes not applied is always kept. 0 keeps every copy.";

// Each tab's lead line, in tab order. Exported for the tests.
export const LEADS: Record<SettingsTab, string> = {
  sandbox: "These rules apply only to Sandbox sessions. Direct and Copy sessions have none.",
  agents: "These rules apply to every turn, in every mode.",
  limits: "How much the work from one of your turns may cost.",
  machines: "The machines that run turns, the turns waiting for them, and how long a copy is kept.",
  context: "What every turn is told, and how much history it carries.",
  keys: "The API keys AgentBus adds to calls, and how much of each plan is used.",
  advanced: "The whole policy as JSON. Only the keys you change are saved.",
};

const GROUPS: Group[] = [
  {
    id: "sandbox",
    name: "Sandbox",
    sub: "What agents may do in Sandbox sessions",
    lead: LEADS.sandbox,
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
      "AgentBus decides every command and tool: Refuse wins, then Ask, then Allow.",
      "By default Allow holds * (every command) and tool:* (every tool), so with the default rules nothing is held.",
      "A command or tool is held for you only when you narrow Allow and it matches none of the lists.",
      "On a held command or tool, Allow once lets it run that turn only; Always allow adds it to the allow list.",
    ],
  },
  {
    id: "agents",
    name: "Agents",
    sub: "What agents may do, in every mode",
    lead: LEADS.agents,
    controls: [
      { key: "agent_api.apply", name: "Agents may apply", kind: { t: "switch" }, dflt: false,
        line: "An agent may apply a turn's changes to your folder. You always may." },
    ],
    side: [
      "Agents may always read, list agents, start, review, stop and rename work within the request they belong to.",
      "AgentBus is how agents ask agents.",
    ],
  },
  {
    id: "limits",
    name: "Limits",
    sub: "How much agents may spend",
    lead: LEADS.limits,
    controls: [
      { key: "limits.max_cost_usd_per_tree", name: "Cost per request tree", kind: { t: "number", whole: false }, unit: "USD", dflt: 0,
        line: "What all the work from one of your turns may cost before asking stops. 0 is off." },
    ],
    side: ["A request tree is your turn and all the work asked for from it, at any depth.", "Reaching the limit refuses the next request and says so."],
  },
  {
    id: "machines",
    name: "Machines",
    sub: "The machines that run turns",
    lead: LEADS.machines,
    controls: [
      { key: "workspaces.put_away_after_minutes", name: "Put a copy away after", head: "Copies", kind: { t: "number", whole: true }, unit: "minutes", optional: true, dflt: 30,
        line: PUT_AWAY_LINE },
    ],
    side: [],
  },
  {
    id: "context",
    name: "Context",
    sub: "What every turn is told and carries",
    lead: LEADS.context,
    controls: [
      { key: "context.history_budget", name: "History budget", kind: { t: "percent" }, unit: "% of the window", optional: true, dflt: 0.4,
        line: BUDGET_LINE },
    ],
    side: [],
  },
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

export const SettingsPage: React.FC<SettingsPageProps> = ({ api, onBack, onApps, onSettings, version, sourceLabel, streamUp, onDisconnect, disconnectLabel, keys, machines, harnesses }) => {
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
  const mv = useMachines(machines);

  // Which parts hold changes not saved, as of the last render: a read
  // after one part's save leaves another part's unsaved draft as it is.
  const dirtyRef = useRef<Partial<Record<Part, boolean>>>({});
  const read = useCallback(
    async (parts: { policy: boolean; instructions: boolean }, saved?: Part | "all") => {
      const keep = (p: Part) => saved !== "all" && p !== saved && !!dirtyRef.current[p];
      const [info, policy, ins] = await Promise.all([
        api.getSettings(),
        parts.policy ? api.getPolicy() : undefined,
        parts.instructions ? api.getInstructions() : undefined,
      ]);
      setLoaded((cur) => ({
        info,
        policy: policy ?? cur!.policy,
        instructions: ins ?? cur!.instructions,
      }));
      if (policy) {
        const flat = flatPolicy(policy.value);
        const before = lastRead.current;
        lastRead.current = flat;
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
      if (ins && !keep("context")) setInstructions(ins.value);
    },
    [api],
  );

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
  const save = async (part: Part, write: () => Promise<unknown>, changes: { policy: boolean; instructions: boolean }) => {
    if (busy) return;
    setBusy(part);
    setMessage(null);
    try {
      await write();
      setMessage({ part, text: "Saved.", ok: true });
      await read(changes, part);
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
  // Each key save, each Remove and each turns at once is done at once, so
  // nothing waits to be saved.
  dirty.keys = false;
  dirtyRef.current = dirty;

  // The left column: the seven tabs, in order, each saved on its own.
  const SUBS: Record<Part, [string, string]> = {
    sandbox: ["Sandbox", "What agents may do in Sandbox sessions"],
    agents: ["Agents", "What agents may do, in every mode"],
    limits: ["Limits", "How much agents may spend"],
    machines: ["Machines", "The machines that run turns"],
    context: ["Context", "What every turn is told and carries"],
    keys: ["Keys", "API keys and plan usage"],
    advanced: ["Advanced", "The whole policy, as JSON"],
  };
  const parts: [Part, string, string][] = SETTINGS_TABS.map((k) => [k, SUBS[k][0], SUBS[k][1]]);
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

  const list = parts.map(([k, name, sub]) => (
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
      <span className="pr-m2">{sub}</span>
    </a>
  ));

  // Save is open only while the part on screen holds a change it can save.
  const saveBtn = (label: string, onClick: () => void, can = true) => (
    <span className="pg-save-at">
      {dirty[part] && <span className="pg-dirty">Unsaved changes</span>}
      <Button kind="primary" className="pg-save" disabled={!ready || !!busy || !dirty[part] || !can} onClick={onClick}>
        {busy === part ? "Saving…" : label}
      </Button>
    </span>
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
            aria-label={c.name}
          />
        );
        input = (
          <span className="pg-budget-in">
            {box}
            {c.unit && <span className="pg-unit">{c.unit}</span>}
            {dfltMark(c, d)}
          </span>
        );
        break;
      }
    }
    if (c.kind.t === "switch" || c.kind.t === "onoff") {
      input = (
        <span className="pg-budget-in">
          {input}
          {dfltMark(c, d)}
        </span>
      );
    }
    return (
      <React.Fragment key={c.key}>
      {c.head && <div className="pg-ctl-h">{c.head}</div>}
      <div className="pg-ctl" data-key={c.key}>
        <span className="pg-ctl-n">{c.name}</span>
        <span className="pg-note">{c.line}</span>
        {c.more && <span className="nd-note">{c.more}</span>}
        {input}
        {c.kind.t === "list" && dfltMark(c, d)}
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
        {head(group.name, saveBtn(`Save ${group.name.toLowerCase()}`, () => saveGroup(group), can))}
        <div className="colbody pg-body">
          <p className="pg-note pg-lead">{group.lead}</p>
          {group.id === "machines" && mv.list}
          {group.id === "machines" && !machines && <p className="empty">This service keeps no machines.</p>}
          {status}
          {ready && (
            <>
              {note(group.id)}
              {shown.length > 0 && (
                <fieldset className="pg-edit pg-ctls" disabled={!!busy}>
                  {shown.map((c) => control(c, errors[c.key]))}
                </fieldset>
              )}
              {group.id === "agents" && <AlwaysOffField load={harnesses} />}
              {group.id === "context" && (
                <div className="pg-ctls pg-instructions">
                  <div className="pg-ctl" data-key="instructions">
                    <span className="pg-ctl-n">Instructions</span>
                    <span className="pg-note">
                      Every turn gets these words. <code>{"{session}"}</code> becomes the turn&apos;s session id.{" "}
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
    if (group.id === "machines") {
      side = mv.detail ?? (
        <>
          {head("Machine")}
          <div className="colbody pg-body">
            {machines && <p className="empty">No machine yet.</p>}
          </div>
        </>
      );
    } else {
      side = (
        <>
          {head("How it applies")}
          <div className="colbody pg-body">
            {group.side.map((t, i) => (
              <p className="pg-note" key={i}>
                {t}
              </p>
            ))}
            {group.id === "context" && <p className="f-note first">The instructions are at most 64 KiB.</p>}
            <p className="f-note first">The next turn runs under what you save.</p>
          </div>
        </>
      );
    }
  } else if (part === "keys") {
    main = (
      <>
        {head("Keys")}
        <div className="colbody pg-body">
          <p className="pg-note pg-lead">{LEADS.keys}</p>
          {keys ? <KeysPart api={keys} /> : <p className="empty">This service keeps no keys.</p>}
        </div>
      </>
    );
    side = (
      <>
        {head("How it applies")}
        <div className="colbody pg-body">
          <p className="pg-note">An agent on an API key uses the key set here. {PRODUCT} adds it to each call. No runner or agent holds it.</p>
          <p className="pg-note">{KEPT.replace("It stays", "Each key stays")}</p>
          <p className="pg-note">An agent on a plan uses its tool&apos;s own login, on the machine that runs the turn.</p>
          <p className="f-note first">A turn whose key or login is missing is refused, and says so.</p>
        </div>
      </>
    );
  } else {
    let keys: [string, string][] = [];
    if (loaded) keys = flatKeys(loaded.policy.value);
    main = (
      <>
        {head("Advanced", saveBtn("Save policy", saveAdvanced))}
        <div className="colbody pg-body">
          <p className="pg-note pg-lead">{LEADS.advanced}</p>
          {status}
          {ready && (
            <>
              {note("advanced")}
              <textarea
                name="policy"
                className="st-code pg-code"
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
    side = (
      <>
        {head("As saved")}
        <div className="colbody pg-body">
          {ready && (
            <>
              <p className="pg-note">The next turn runs under what you save. No restart.</p>
              <table className="grid pg-kv" aria-label="Saved policy">
                <tbody>
                  {keys.map(([k, v]) => (
                    <tr key={k}>
                      <td>
                        <code>{k}</code>
                      </td>
                      <td>
                        <code className="pg-val">{v}</code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      </>
    );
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

// flatKeys is the policy as rows: a nested key as its dotted path
// (limits.max_depth), each value as JSON, an empty list as "none".
function flatKeys(v: unknown, at = ""): [string, string][] {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    return Object.entries(v as Record<string, unknown>).flatMap(([k, x]) => flatKeys(x, at ? `${at}.${k}` : k));
  }
  if (Array.isArray(v) && v.length === 0) return [[at, "none"]];
  return [[at, Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(", ") : typeof v === "string" ? v : JSON.stringify(v)]];
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

// dfltText is a control's default as the person reads it: "30 minutes",
// "40% of the window", "Off", "*", or "none" for an empty list.
export function dfltText(c: Control): string {
  const d = draftOf(c, c.dflt);
  switch (c.kind.t) {
    case "switch":
    case "onoff":
      return d === true ? "On" : "Off";
    case "list":
      return lines(String(d)).join(", ") || "none";
    case "seg":
      return String(d);
    case "number":
    case "percent":
      return !c.unit ? String(d) : c.unit.startsWith("%") ? `${d}${c.unit}` : `${d} ${c.unit}`;
  }
}

// isDefault says the draft d holds the control's default.
function isDefault(c: Control, d: string | boolean | undefined): boolean {
  const def = draftOf(c, c.dflt);
  if (c.kind.t === "list") return lines(String(d ?? "")).join("\n") === lines(String(def)).join("\n");
  if (c.kind.t === "number" || c.kind.t === "percent") return String(d ?? "").trim() !== "" && Number(String(d).trim()) === Number(def);
  return d === def;
}

// dfltMark is the default beside a control: "(default)" when it holds it,
// else "(default: 30 minutes)". So an empty box never hides a value.
function dfltMark(c: Control, d: string | boolean | undefined): React.ReactNode {
  return <span className="dim pg-dflt">{isDefault(c, d) ? "(default)" : `(default: ${dfltText(c)})`}</span>;
}

// KeysPart is the Keys tab: the keys control holds (OpenRouter, then each
// vendor's), plan usage per tool, and each token file a Connect left on
// control before 0.6.11, with Remove.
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
  const plans = list.subscriptions.filter((s) => s.usage_known !== undefined || (s.usage && s.usage.length > 0));
  const left = list.subscriptions.filter((s) => s.left_at);
  return (
    <>
      <div className="pg-ctl-h">API keys</div>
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
      <div className="pg-ctl-h">Plan usage</div>
      {plans.length === 0 && <p className="empty keys-plans-none">No plan reported yet.</p>}
      {plans.length > 0 && (
        <>
          <table className="grid keys-plans" aria-label="Plan usage">
            <tbody>
              {plans.map((s) => {
                const usage = planOf(s);
                return (
                  <tr key={s.harness} data-harness={s.harness}>
                    <td>{harnessName(s.harness)}</td>
                    <td className="ag-t keys-plan">{usage ? <PlanUsage usage={usage} /> : <span className="dim">not known yet</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
      {left.length > 0 && api.removeStoredToken && (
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

// alwaysOffLine is one thing a harness always has turned off, as a line.
// The registry's why is a full sentence that names the tool, so it is the
// line; without one, "Claude Code: its own subagents", and "cannot be turned
// off" where the tool cannot keep it.
export function alwaysOffLine(label: string, a: AlwaysOff): string {
  if (typeof a === "string") return `${label}: ${a}`;
  if (a.why) return a.why;
  const what = a.text ?? a.what ?? a.name ?? "";
  const cannot = a.can === false || a.cannot === true;
  return cannot ? `${label}: ${what}. Cannot be turned off.` : `${label}: ${what}`;
}

// AlwaysOffField is Agents' read-only field: what AgentBus always turns off
// in each harness, in every mode, from the registry through
// GET /api/v0/harnesses. Not a choice. Empty when the service does not say.
const AlwaysOffField: React.FC<{ load?: () => Promise<Harness[]> }> = ({ load }) => {
  const [lines, setLines] = useState<string[]>([]);
  useEffect(() => {
    if (!load) return;
    let alive = true;
    load().then(
      (hs) => {
        if (!alive) return;
        setLines(
          hs.flatMap((h) => (Array.isArray(h.always_off) ? h.always_off.map((a) => alwaysOffLine(h.label || harnessName(h.name), a)) : [])),
        );
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [load]);
  return (
    <div className="pg-ctls pg-always-off">
      <div className="pg-ctl" data-key="always_off">
        <span className="pg-ctl-n">Always off</span>
        <span className="pg-note">What {PRODUCT} turns off in each tool, in every mode. Not a setting.</span>
        <textarea name="always_off" className="pg-mono" readOnly disabled rows={Math.max(2, lines.length)} value={lines.join("\n")} aria-label="Always off" />
      </div>
    </div>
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

