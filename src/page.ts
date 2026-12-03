// The cockpit's pages, each at its own address: the cockpit at /, the apps
// at /apps and the settings at /settings, each settings tab at its own hash
// (/settings#machines). A page is the path, so Back, reload and a bookmark
// all work; vite serves index.html for each. The old /runners address opens
// /settings#machines.
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';

export type Page = 'cockpit' | 'apps' | 'settings';

export const PAGE_PATHS: Record<Page, string> = {
  cockpit: '/',
  apps: '/apps',
  settings: '/settings',
};

// The Settings tabs, in order; each is its own address, /settings#<tab>.
export const SETTINGS_TABS = ['sandbox', 'agents', 'limits', 'machines', 'context', 'keys', 'advanced'] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

// tabOf is the Settings tab a hash names; none, or a name not known, is
// Sandbox.
export function tabOf(hash: string): SettingsTab {
  const t = hash.replace(/^#/, '');
  return (SETTINGS_TABS as readonly string[]).includes(t) ? (t as SettingsTab) : 'sandbox';
}

// pageOf is the page at path; any other path is the cockpit. /runners, the
// Runners page before it moved into Settings, is Settings.
export function pageOf(path: string): Page {
  const p = path.replace(/\/+$/, '');
  if (p === '/apps') return 'apps';
  if (p === '/settings' || p === '/runners') return 'settings';
  return 'cockpit';
}

// An old /runners link: its address becomes /settings#machines, in place.
function movedRunners(): void {
  if (window.location.pathname.replace(/\/+$/, '') === '/runners') {
    window.history.replaceState(null, '', '/settings#machines');
  }
}

// A page with work not yet saved holds a move away: while it has set a
// guard, the guard gets each move and makes it, or not, once the person has
// answered. One guard at a time.
type LeaveGuard = (leave: () => void) => void;
let guard: LeaveGuard | null = null;

export function setLeaveGuard(g: LeaveGuard | null): void {
  guard = g;
}

// usePage is the page on screen and a way to go to another, which adds an
// entry to the browser's history. A move the leave guard holds does not
// happen until the guard makes it; Back is undone until then.
export function usePage(): [Page, (to: Page, hash?: string) => void] {
  const [page, setPage] = useState<Page>(() => {
    movedRunners();
    return pageOf(window.location.pathname);
  });
  const shown = useRef(page);
  shown.current = page;
  useEffect(() => {
    // Set while a held Back is let go: the browser goes back once more, to
    // where Back went, and that move needs no asking.
    let leaving = false;
    const onPop = () => {
      movedRunners();
      const to = pageOf(window.location.pathname);
      if (leaving) {
        leaving = false;
        setPage(to);
        return;
      }
      if (to !== shown.current && guard) {
        // The page stays: its address goes back on, as one entry after the
        // one Back went to. Leaving goes back over it, adding none.
        window.history.pushState(null, '', PAGE_PATHS[shown.current]);
        guard(() => {
          leaving = true;
          window.history.back();
        });
        return;
      }
      setPage(to);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  // hash, such as '#machines', opens a Settings tab; a page already on
  // screen hears it as a hashchange.
  const go = useCallback((to: Page, hash?: string) => {
    const move = () => {
      const path = PAGE_PATHS[to];
      const url = path + (hash ?? '');
      if (window.location.pathname !== path || (hash !== undefined && window.location.hash !== hash)) {
        window.history.pushState(null, '', url);
        if (to === shown.current) window.dispatchEvent(new HashChangeEvent('hashchange'));
      }
      setPage(to);
    };
    if (to !== shown.current && guard) guard(move);
    else move();
  }, []);
  return [page, go];
}

// follow is a link's click as a move within the cockpit. A click with a
// modifier key, or not the main button, is left to the browser (a new tab).
export function follow(go: () => void) {
  return (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    go();
  };
}
