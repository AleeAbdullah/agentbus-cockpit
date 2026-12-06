import React from 'react';
import { ColumnFoot } from './ColumnFoot';
import type { Page } from '../page';

interface PageFrameProps {
  title: string;
  // current is the page this frame is, so the foot nav leaves its row out.
  // onBack is the Cockpit row, the way back. onApps and onSettings open the
  // sibling pages, absent when the source does not have them. The rest feed the
  // shared foot (ColumnFoot): the Feedback box, and the AgentBus card (build,
  // live dot, address, Disconnect).
  current: Page;
  // subtitle is a small, muted note just above the column foot, such as when the settings
  // last changed.
  subtitle?: React.ReactNode;
  onBack: () => void;
  onApps?: () => void;
  onMachines?: () => void;
  onSettings?: () => void;
  version?: string;
  sourceLabel?: string;
  streamUp?: boolean;
  onDisconnect?: () => void;
  disconnectLabel?: string;
  // The left column holds only the list to pick from; the foot is the shared
  // ColumnFoot, the same as the cockpit's. listAction sits beside its title.
  list: React.ReactNode;
  listAction?: React.ReactNode;
  // The middle column (what was picked) and the right one (its detail).
  // Without side, the middle column takes the width.
  main: React.ReactNode;
  side?: React.ReactNode;
}

// PageFrame is a page of its own beside the cockpit, in the mockup's three
// columns: a list with the page's title, then what was picked, then its detail.
// Each column scrolls on its own. The foot is ColumnFoot, identical to the
// cockpit's; its Cockpit row is the way back.
export const PageFrame: React.FC<PageFrameProps> = ({
  title,
  current,
  subtitle,
  onBack,
  onApps,
  onMachines,
  onSettings,
  version,
  sourceLabel,
  streamUp,
  onDisconnect,
  disconnectLabel,
  list,
  listAction,
  main,
  side,
}) => (
  <div id="page" className="page" aria-label={title}>
    <aside className="pg-list">
      <header className="colhead">
        <h1 className="colhead-title">{title}</h1>
        {listAction}
      </header>
      <div className="colbody">{list}</div>
      {subtitle && <p className="pg-foot-note">{subtitle}</p>}
      <ColumnFoot
        current={current}
        onCockpit={onBack}
        onApps={onApps}
        onMachines={onMachines}
        onSettings={onSettings}
        version={version}
        sourceLabel={sourceLabel}
        streamUp={streamUp}
        onDisconnect={onDisconnect}
        disconnectLabel={disconnectLabel}
      />
    </aside>
    <main className={`pg-main${side ? '' : ' wide'}`}>{main}</main>
    {side && <section className="pg-side">{side}</section>}
  </div>
);

// ColHead is a column's 72px header row: a title, a quiet note after it, and
// an action on the right.
export const ColHead: React.FC<{ title: React.ReactNode; sub?: React.ReactNode; action?: React.ReactNode }> = ({
  title,
  sub,
  action,
}) => (
  <header className="colhead">
    <div className="colhead-title">
      {title}
      {sub && <span className="ch-sub">{sub}</span>}
    </div>
    {action}
  </header>
);

