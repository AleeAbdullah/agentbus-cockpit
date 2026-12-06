import { describe, expect, it } from 'vitest';

// One look across the cockpit: no default markers, one "+ New" beside the
// header wherever a page creates something, and one Save and Reset pair.
const tsx = import.meta.glob(['../components/*.tsx', '../*.tsx'], { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>;

describe('one look everywhere', () => {
  it('shows no "(default)" marker anywhere', () => {
    for (const [file, src] of Object.entries(tsx)) {
      // Comments may name the rule; screen text may not.
      const code = src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(/\(default[):]/.test(code), file).toBe(false);
    }
  });

  it('makes every create action the one NewButton, never a "+ Thing" button', () => {
    for (const [file, src] of Object.entries(tsx)) {
      if (file.endsWith('Controls.tsx')) continue;
      expect(/>\s*\+ [A-Z][a-z]+\s*</.test(src), `${file} has its own "+ Thing" button`).toBe(false);
    }
    for (const f of ['AppsPage.tsx', 'SessionsColumn.tsx', 'AgentsColumn.tsx']) {
      expect(tsx[`../components/${f}`], f).toMatch(/<NewButton\b/);
    }
  });

  it('labels every page save "Save" and its undo "Reset", from the one SaveReset', () => {
    for (const f of ['SettingsPage.tsx', 'MachinesTab.tsx', 'OpenRouterKey.tsx']) {
      expect(tsx[`../components/${f}`], f).toMatch(/<SaveReset\b/);
    }
    for (const [file, src] of Object.entries(tsx)) {
      expect(/["'`]Save [a-z]+["'`]/.test(src), `${file} has a "Save thing" label`).toBe(false);
    }
  });

  it('takes every icon from Icons.tsx: no inline SVG, no icon library in a screen', () => {
    for (const [file, src] of Object.entries(tsx)) {
      if (file.endsWith('Icons.tsx')) continue;
      expect(/from ['"]lucide-react['"]/.test(src), `${file} imports icons itself`).toBe(false);
      expect(/<svg\b/.test(src), `${file} draws its own icon`).toBe(false);
    }
  });
});
