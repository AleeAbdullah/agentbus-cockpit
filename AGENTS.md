# AGENTS.md: working in this repository

For people and coding agents who change the AgentBus cockpit. `CLAUDE.md` is a symlink to this
file, so every agent reads the same text. Keep it a symlink.

## What this repository is

The browser cockpit for [AgentBus](https://github.com/staysup/agentbus). It shows sessions, turns,
every model call, its cost and the conversation, and it can start a turn. It is one client of the
AgentBus client API, and it uses nothing else.

## Build and test

You need Node.js 20.19 or later in the 20 line, or 22.12 or later.

```sh
npm ci
npm run dev     # http://localhost:5173
npm run build   # type-check, then write dist/
npm test
```

For live data, start the service. It allows any browser origin, and the token guards every call:

```sh
agentbus up
```

## The gate

A change is ready when `npm run build` and `npm test` pass, and the app renders the recorded data
with no console errors. Open it in a browser and look before saying it works.

## Data sources

- **Screens get data through one interface**, `DataSource` in `src/types.ts`. Screens never know
  which implementation they have.
- **The live source** (`src/data/LiveDataSource.ts`) uses the AgentBus client API and nothing else.
  It never reads the service's store or files. The contract is the OpenAPI description a running
  service generates and serves at `/api/v0/openapi.json` (and as a page at `/docs`). If a
  screen needs data the API does not offer, ask for it in the AgentBus repository. Do not work
  around it here.
- **The replay source** (`src/data/ReplayDataSource.ts`) reads a recorded `.jsonl` file. Adding
  `?recorded` to the address opens it, with no service needed. The connect screen has no button
  for it: recorded data is for development and tests only.
- **`testdata/sessions-v0.jsonl`** is two real Claude Code sessions recorded through the gateway,
  with the person's name and email replaced. It predates the `seq` and `turn` fields and the
  `session.registered` event, so the replay source must work without them.
- **The token stays in the browser session.** It is sent only to the service address the user
  entered.
- **One API, one address, one token.** The turn queue comes from the same agentbus API
  as sessions (`src/data/jobs.ts`). Every action is on a turn: start, stop, diff, apply. Its
  contract is the same OpenAPI description. The cockpit probes `GET /api/v0/turns`; a 404 there
  means no queue. Reviewing a turn is no longer a cockpit action: a person asks an agent in chat
  to review instead.

## Conventions

- **Stack:** TypeScript, Vite and React. Keep dependencies few. A new one needs a reason in its
  commit message.
- **The look:** dense and plain. Show data rather than sentences. Use colour only for status.
- **Error text comes from the API.** When a request fails, show the API's own words.
- **Settings holds only what you set.** Nothing live and nothing read-only. What you watch, such
  as machines and the queue, is its own page.
- **One description per thing.** The Settings list shows only each tab's name. A tab has no lead
  line. Each setting gets one plain line.
- **A right panel on every Settings tab.** Every tab has the same "How it applies" column: what
  the tab is about and how its settings apply. It does not repeat the rows' own lines.
- **Real headings.** Where a tab holds two or more groups, each group's title uses the column
  title's type, so it reads louder than the rows under it. A tab with one group has no heading.
- **Every Settings row has one shape.** Its name, its one line, the control, then its unit after
  the box (never in the name). No default marker anywhere: an empty number box may show the
  default as its placeholder, without the word. An empty list shows "none". A tab never names or
  links to another tab.
- **One Save and Reset.** Every page that edits something uses the shared `SaveReset` from
  `Controls.tsx`. The labels are exactly "Save" and "Reset". Reset shows only while there are
  unsaved changes, and puts back what is stored.
- **"+ New" beside the header.** Wherever a page or column creates something, the shared
  `NewButton` sits beside its header and reads "+ New". No "+ App" or "+ Agent".
- **One icon per action.** Every icon comes from `Icons.tsx`, one per action, used the same way
  on every page. No inline SVG and no direct icon-library import in a screen.
- **Settings are live.** Whatever a `settings.changed` event names, the cockpit reads again from
  the API. A page with unsaved edits keeps them and says the stored value changed.
- **Tests live in `src/__tests__/`** and run under Vitest with jsdom.

## Changes and review

- Every change is reviewed by someone other than its author before it lands on `main`.
- Keep commits small, with a message that says what changed and why.

## License

The cockpit is source-available under the Functional Source License, FSL-1.1-ALv2 (see `LICENSE`).
Each release becomes Apache 2.0 two years after it is published. Contributions are accepted under
the same license.
