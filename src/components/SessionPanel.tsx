import React, { useState } from 'react';
import { modeOf, SessionDetail, Turn } from '../types';
import { formatDuration, formatTokens, stateLabel, turnStateClass } from '../utils/format';
import { Cost } from './Cost';
import { CopyButton, MODE_TIP, ShieldIcon } from './Icons';
import { PanelHead } from './PanelHead';
import { folderLabel, sessionFolderRef, useFolders } from '../data/folders';
import { Session } from '../words';
import { Button } from './Controls';
import { earlierTurns } from '../data/turnRows';

interface SessionPanelProps {
  session: SessionDetail;
  // From the session's row: the service's figure plus streamed calls.
  costUsd?: number | null;
  costComplete?: boolean;
  agentName: string;
  onSelectTurn: (turn: Turn) => void;
  // How many turns the session has. It may hold only its newest ones: older
  // says more are left, and onLoadOlder reads a page more.
  totalTurns?: number;
  older?: boolean;
  onLoadOlder?: () => Promise<void>;
  onClose?: () => void;
}

// The session level: what the whole session cost and used, and its turns.
export const SessionPanel: React.FC<SessionPanelProps> = ({
  session,
  costUsd,
  costComplete,
  agentName,
  onSelectTurn,
  totalTurns,
  older,
  onLoadOlder,
  onClose,
}) => {
  const turns = session.turnsList;
  const total = totalTurns ?? turns.length;
  const [loading, setLoading] = useState(false);
  const loadOlder = () => {
    if (!onLoadOlder || loading) return;
    setLoading(true);
    onLoadOlder().finally(() => setLoading(false));
  };

  const folder = folderLabel(session.folder, sessionFolderRef(session), useFolders());
  return (
    <section id="right">
      <PanelHead up={[]} onClose={onClose}>
        {Session}
        <span className="ch-sub">
          {total} {total === 1 ? 'turn' : 'turns'}
        </span>
      </PanelHead>

      <div id="d-head">
        <div className="strip first">
          <div>
            <span>Cost</span>
            <b>{costUsd === null || costUsd === undefined ? '—' : <Cost usd={costUsd} complete={costComplete} />}</b>
          </div>
          <div>
            <span>Turns</span>
            <b>{total}</b>
          </div>
          <div>
            <span>Tokens</span>
            <b>{formatTokens(session.usage)}</b>
          </div>
          <div>
            <span>Session</span>
            <b>
              {session.id}
              <CopyButton text={session.id} />
            </b>
          </div>
        </div>
        <div className="kvs sess-kvs">
          <span>Agent</span>
          <span>{agentName}</span>
          <span>Folder</span>
          <span>{folder ? folder : <span className="dim">not known</span>}</span>
          {modeOf(session) !== 'direct' && (
            <>
              <span>Mode</span>
              <span className="s-mode-val" title={MODE_TIP[modeOf(session) as 'copy' | 'sandbox']}>
                <ShieldIcon /> {modeOf(session) === 'sandbox' ? 'Sandbox' : 'Copy'}
              </span>
            </>
          )}
        </div>
      </div>

      <div id="d-body">
        <div className="sub-h first">Turns</div>
        <div className="grid-scroll">
        <table className="grid events turns">
          <thead>
            <tr>
              <th>#</th>
              <th>Prompt</th>
              <th className="r">Time</th>
              <th className="r">Cost</th>
              <th>Outcome</th>
            </tr>
          </thead>
          <tbody>
            {older && (
              // The session's first turns are not read yet: a row says how
              // many, and reads the next page of them.
              <tr className="older">
                <td colSpan={5}>
                  {loading ? (
                    <span className="dim">Loading earlier turns…</span>
                  ) : onLoadOlder ? (
                    <Button kind="link" className="older-load" onClick={loadOlder}>
                      {earlierTurns(turns[0]?.turnNumber)}
                    </Button>
                  ) : (
                    <span className="dim">{earlierTurns(turns[0]?.turnNumber)}</span>
                  )}
                </td>
              </tr>
            )}
            {turns.map((t) => (
              <tr key={t.id} className="ev" onClick={() => onSelectTurn(t)}>
                <td>{t.turnNumber}</td>
                <td>{t.prompt.length > 80 ? `${t.prompt.slice(0, 80)}…` : t.prompt}</td>
                <td className="r">{formatDuration(t.durationMs)}</td>
                <td className="r">
                  <Cost usd={t.costUsd} complete={t.costComplete} />
                </td>
                <td className={turnStateClass(t)}>{stateLabel(t)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </div>
    </section>
  );
};
