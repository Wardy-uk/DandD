// Phase 5b: the words and times of a What you know line (pure, so they are tested under node).
import { clockText, phaseOf } from '../../rules/clock.ts';
import type { ClockView, KnowledgeLine, ThreadView } from './store.ts';

const DAY: Intl.DateTimeFormatOptions = { timeZone: 'Europe/London', day: 'numeric', month: 'short' };
const CLOCK: Intl.DateTimeFormatOptions = { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit' };

/** "today 18:05", "11 Dec 16:45", "about 11 Dec 16:45" (UK time). */
export function knowTime(iso: string, approx: boolean, now: number): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString('en-GB', DAY);
  const when = `${day === new Date(now).toLocaleDateString('en-GB', DAY) ? 'today' : day} ${d.toLocaleTimeString('en-GB', CLOCK)}`;
  return approx ? `about ${when}` : when;
}

/** "Seen, Marshby · today 17:52"; "Heard on the road · The Whispering Oak · 11 Dec 16:45". */
export function knowMeta(l: Pick<KnowledgeLine, 'source' | 'place' | 'at' | 'approx'>, now: number): string {
  const from = l.place ? (l.source === 'Seen' ? `Seen, ${l.place}` : `${l.source} · ${l.place}`) : l.source;
  return `${from} · ${knowTime(l.at, l.approx, now)}`;
}

/** The button's badge: "2 new", or nothing. */
export function freshText(n: number): string | null {
  return n > 0 ? `${n} new` : null;
}

/** Phase 5c: "23:18 · Night" from the shared clock's epochs, worked out here (no server traffic). */
export function worldTimeText(c: ClockView, now: number): string {
  const game = c.gameMs + (now - Date.parse(c.epochAt)) * c.speed;
  const phase = phaseOf(game);
  return `${clockText(game)} · ${phase[0]!.toUpperCase()}${phase.slice(1)}`;
}

/** "Since the reeds south of Marshby · today 18:40"; "Since today 18:40" with no place. */
export function threadSince(t: Pick<ThreadView, 'origin' | 'at'>, now: number): string {
  return t.origin ? `Since ${t.origin} · ${knowTime(t.at, false, now)}` : `Since ${knowTime(t.at, false, now)}`;
}

/** Open threads first, answered ones after (each in the order they were opened). */
export function threadOrder(threads: ThreadView[]): ThreadView[] {
  return [...threads.filter((t) => !t.answered), ...threads.filter((t) => t.answered)];
}

/** A line under a thread: "Seen · 17:52", "You said · 11 Dec 19:10" (the day only when not today). */
export function threadMeta(who: string, at: string, now: number): string {
  return `${who} · ${knowTime(at, false, now).replace(/^today /, '')}`;
}
