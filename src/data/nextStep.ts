import { SavedAgent, SubscriptionList } from '../types';
import { signInOf } from '../components/SignInDot';

// Helper class for onboarding logic. Determines next steps and returns the text to be displayed

export type NextStep =
  | { kind: 'add-agent' }
  | { kind: 'connect'; agent: SavedAgent }
  | { kind: 'start'; agent?: SavedAgent };


export function nextStep(
  agents: SavedAgent[] | undefined,
  subs: SubscriptionList | null | undefined,
  sessionCount: number,
): NextStep | null {
  if (sessionCount > 0 || agents === undefined) return null;
  if (agents.length === 0) return { kind: 'add-agent' };
  if (subs === undefined) return null;
  const ready = agents.find((a) => signInOf(a, subs)?.ok !== false);
  if (ready) return { kind: 'start', agent: ready };
  return { kind: 'connect', agent: agents[0] };
}
