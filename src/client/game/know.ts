// Phase 5b: the words and times of a What you know line (pure, so they are tested under node).
import type { KnowledgeLine } from './store.ts';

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
