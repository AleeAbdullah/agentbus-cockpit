import React, { useEffect, useState } from 'react';
import { ColHead, PageFrame } from './PageFrame';
import { follow } from '../page';
import { MachinesProps, useMachines } from './MachinesTab';

// The Machines page (/machines): what runs turns, and what is waiting to run.
// Not a setting, so not in Settings. Two views, each at its own address:
// Machines (/machines), the machines with each one's turns at once on its row
// and the picked machine beside them; Queue (/machines#queue), the turns
// waiting and running. /runners and /settings#machines open it (page.ts).

type View = 'machines' | 'queue';
const viewOf = (hash: string): View => (hash === '#queue' ? 'queue' : 'machines');
const VIEWS: [View, string][] = [
  ['machines', 'Machines'],
  ['queue', 'Queue'],
];

interface MachinesPageProps {
  // The machines and the queue. Absent: a source without runners.
  machines?: MachinesProps;
  onBack: () => void;
  onApps?: () => void;
  onSettings?: () => void;
  version?: string;
  sourceLabel?: string;
  streamUp?: boolean;
  onDisconnect?: () => void;
  disconnectLabel?: string;
}

export const MachinesPage: React.FC<MachinesPageProps> = ({ machines, onBack, onApps, onSettings, version, sourceLabel, streamUp, onDisconnect, disconnectLabel }) => {
  const [view, setViewState] = useState<View>(() => viewOf(window.location.hash));
  useEffect(() => {
    const onHash = () => setViewState(viewOf(window.location.hash));
    window.addEventListener('hashchange', onHash);
    window.addEventListener('popstate', onHash);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('popstate', onHash);
    };
  }, []);
  const setView = (v: View) => {
    setViewState(v);
    const hash = v === 'queue' ? '#queue' : '';
    if (window.location.hash !== hash) window.history.replaceState(null, '', `${window.location.pathname}${hash}`);
  };
  const mv = useMachines(machines);

  const list = VIEWS.map(([v, name]) => (
    <a
      key={v}
      href={v === 'queue' ? '/machines#queue' : '/machines'}
      className={`prow pick${view === v ? ' on' : ''}`}
      data-part={v}
      aria-current={view === v}
      onClick={follow(() => setView(v))}
    >
      <span className="pr-n">{name}</span>
    </a>
  ));

  let main: React.ReactNode;
  let side: React.ReactNode;
  if (view === 'queue') {
    main = (
      <>
        <ColHead title="Queue" />
        <div className="colbody pg-body">{machines ? mv.queue : <p className="empty">This service keeps no queue.</p>}</div>
      </>
    );
  } else {
    main = (
      <>
        <ColHead title="Machines" />
        <div className="colbody pg-body">{machines ? mv.list : <p className="empty">This service keeps no machines.</p>}</div>
      </>
    );
    side = mv.detail ?? (
      <>
        <ColHead title="Machine" />
        <div className="colbody pg-body">
          <p className="empty">No machine yet.</p>
        </div>
      </>
    );
  }

  return (
    <PageFrame
      title="Machines"
      current="machines"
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
  );
};
