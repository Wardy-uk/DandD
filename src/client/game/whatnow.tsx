// Phase 5a: "What now?" A few ideas from the engine (the current arc step, an
// offer waiting, a job to hand in, somewhere not visited yet, monsters in
// sight, gathering here), never a menu: typing anything below always works.
// Desktop: a block in the side panel directly above the story. Phone: a row
// of chips directly above the story's text box, inside the bottom sheet.
import { useState } from 'react';
import { OFFLINE_MESSAGE, api } from '../api.ts';
import { errorText } from './store.ts';
import type { ArcView, WhatNowItem, WorldStore } from './store.ts';

const ARROW: Record<string, string> = { N: '↑', NE: '↗', E: '→', SE: '↘', S: '↓', SW: '↙', W: '←', NW: '↖' };

/** "1 tile NW", "14 SE", "" (here, or nowhere in particular). */
export function shortDistance(i: Pick<WhatNowItem, 'tiles' | 'bearing'>): string {
  if (i.tiles === null || i.bearing === null || i.tiles === 0) return '';
  return i.tiles === 1 ? `1 tile ${i.bearing}` : `${i.tiles} ${i.bearing}`;
}

const BUTTON: Record<string, string> = { go: 'Go', accept: 'Accept', gather: 'Gather', arcs: 'Arcs' };

/** What a line's button does: walk there (the server works out where), accept the offer, gather, or open the Arcs panel. */
function useAct(store: WorldStore, send: (m: Record<string, unknown>) => void, onArcs: () => void): { busy: boolean; act: (i: WhatNowItem) => void } {
  const [busy, setBusy] = useState(false);
  const act = (i: WhatNowItem): void => {
    const me = store.myAdvId;
    if (me === null || busy) return;
    if (i.action === 'go') {
      send({ t: 'go', key: i.key });
      return;
    }
    if (i.action === 'arcs') {
      onArcs();
      return;
    }
    if (i.action !== 'accept' && i.action !== 'gather') return;
    const path = i.action === 'accept' ? `adventurers/${me}/arcs/${i.arcId}/accept` : `adventurers/${me}/gather`;
    setBusy(true);
    void api<{ arcs?: ArcView[] }>('POST', path, {}).then((r) => {
      setBusy(false);
      if (r.status === 200) {
        if (r.data?.arcs) store.arcs = r.data.arcs;
        store.changed();
        return;
      }
      store.notice = r.status === 0 ? OFFLINE_MESSAGE : errorText(r.data?.error ?? '', r.data?.message);
      store.changed();
    });
  };
  return { busy, act };
}

/** Desktop: the dominant block above the story. */
export function WhatNowBlock({ store, send, onArcs }: { store: WorldStore; send: (m: Record<string, unknown>) => void; onArcs: () => void }) {
  const { busy, act } = useAct(store, send, onArcs);
  const items = store.whatNowFor === store.myAdvId ? store.whatNow : [];
  if (!items.length) return null;
  return (
    <section className="whatnow" aria-label="What now">
      <h2 className="whatnow-head">What now?</h2>
      {items.map((i, n) => (
        <div key={i.key} className="whatnow-row">
          <span className="whatnow-arrow" aria-hidden="true">
            {i.bearing && i.tiles ? ARROW[i.bearing] : '·'}
          </span>
          <span className="whatnow-text">
            <b>{i.headline}</b>
            <span className="whatnow-detail">{i.detail}</span>
          </span>
          {i.action ? (
            <button type="button" className={n === 0 || i.action === 'accept' ? 'button' : 'button button-quiet'} disabled={busy} onClick={() => act(i)}>
              {BUTTON[i.action]}
            </button>
          ) : (
            <span />
          )}
        </div>
      ))}
      <p className="whatnow-note">Ideas, not a menu: type anything below.</p>
    </section>
  );
}

/** Phone: a row of chips above the text box (the first, most immediate, in the accent colour). */
export function WhatNowChips({ store, send, onArcs }: { store: WorldStore; send: (m: Record<string, unknown>) => void; onArcs: () => void }) {
  const { busy, act } = useAct(store, send, onArcs);
  const items = store.whatNowFor === store.myAdvId ? store.whatNow : [];
  if (!items.length) return null;
  return (
    <div className="whatnow-chips" aria-label="What now">
      <span className="whatnow-chips-label">What now</span>
      {items.map((i, n) => {
        const d = shortDistance(i);
        const label = (
          <>
            {i.headline}
            {d ? <span className="whatnow-chip-d">{d}</span> : null}
          </>
        );
        return i.action ? (
          <button key={i.key} type="button" className={`whatnow-chip${n === 0 ? ' is-first' : ''}`} disabled={busy} title={i.detail} onClick={() => act(i)}>
            {label}
          </button>
        ) : (
          <span key={i.key} className="whatnow-chip is-info" title={i.detail}>
            {label}
          </span>
        );
      })}
    </div>
  );
}
