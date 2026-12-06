import React, { useState } from 'react';
import { AppsNavIcon, CockpitNavIcon, FeedbackNavIcon, MachinesNavIcon, SettingsNavIcon } from './Icons';
import { follow, PAGE_PATHS, type Page } from '../page';
import { FeedbackDialog } from './FeedbackDialog';

interface FootNavProps {
  // The page on screen; its row is shown as the current one.
  current: Page;
  // Each target opens its page; absent means the source does not have it, so
  // the row is not shown. onCockpit is the way back from a page.
  onCockpit?: () => void;
  onApps?: () => void;
  onMachines?: () => void;
  onSettings?: () => void;
  // The AgentBus build, for the Feedback box.
  version?: string;
}

// Each page's icon, before its name in the foot nav.
const NAV_ICONS: Partial<Record<Page, typeof CockpitNavIcon>> = {
  cockpit: CockpitNavIcon,
  apps: AppsNavIcon,
  machines: MachinesNavIcon,
  settings: SettingsNavIcon,
};

// FootNav is the one foot nav list, the same rows in the same order on the
// cockpit and on every page: Cockpit, Apps, Machines, Settings, Feedback. The page you
// are on stays in its place, marked as current rather than left out, so nothing
// moves. A page the source does not have is the only row not shown. Feedback
// opens a small box rather than a page; this owns that box, so the cockpit and
// the pages both open it the same way.
export const FootNav: React.FC<FootNavProps> = ({
  current,
  onCockpit,
  onApps,
  onMachines,
  onSettings,
  version,
}) => {
  const [feedback, setFeedback] = useState(false);
  // One row: the current page as plain marked text, any other as a link.
  const row = (page: Page, label: string, go: (() => void) | undefined) => {
    const Icon = NAV_ICONS[page];
    const icon = Icon ? <Icon className="sl-ic" size={16} strokeWidth={1.8} aria-hidden="true" /> : null;
    if (page === current) {
      return (
        <span className="side-link pick on" aria-current="page">
          {icon}
          <span>{label}</span>
        </span>
      );
    }
    if (!go) return null;
    return (
      <a className="side-link" href={PAGE_PATHS[page]} onClick={follow(go)}>
        {icon}
        <span>{label}</span>
      </a>
    );
  };
  return (
    <>
      <nav className="side-links" aria-label="Pages">
        {row('cockpit', 'Cockpit', onCockpit)}
        {row('apps', 'Apps', onApps)}
        {row('machines', 'Machines', onMachines)}
        {row('settings', 'Settings', onSettings)}
        <button type="button" className="side-link feedback-link" onClick={() => setFeedback(true)}>
          <FeedbackNavIcon className="sl-ic" size={16} strokeWidth={1.8} aria-hidden="true" />
          <span>Feedback</span>
        </button>
      </nav>
      {feedback && <FeedbackDialog version={version} onClose={() => setFeedback(false)} />}
    </>
  );
};
