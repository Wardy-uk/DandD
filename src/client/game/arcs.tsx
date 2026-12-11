// Phase 4a: the Arcs panel. Offers (Accept / Not now, with any deadline shown
// at offer time), invitations to join someone's arc at your table, the arcs
// you are on (goal, the current step and its clue, a deadline countdown, who
// is with you, choice and hand-over buttons, Abandon), and the last few you
// finished. A compact strip shows the current step on the main panel.
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { direction, errorText } from './store.ts';
import type { ArcView, WorldStore } from './store.ts';
import { jobProgress } from './town.tsx';

/** "due in 5 hours", "due in 2 days", "overdue". */
export function dueText(iso: string | null, now: number): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso) - now;
  if (ms <= 0) return 'overdue';
  const h = Math.floor(ms / 3_600_000);
  if (h < 1) return `due in ${Math.max(1, Math.round(ms / 60_000))} min`;
  if (h < 48) return `due in ${h} hour${h === 1 ? '' : 's'}`;
  return `due in ${Math.round(h / 24)} days`;
}

/** Re-renders every half minute so countdowns move. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);
  return now;
}

const KIND_NAME: Record<string, string> = { clear: 'Clearing', recover: 'Recovery', errand: 'Errand', defend: 'Defence', avenge: 'Revenge', amends: 'Amends', favour: 'Favour', peace: 'Peace' };

function ArcCard({ store, arc, now, onTalk, onDone }: { store: WorldStore; arc: ArcView; now: number; onTalk: (npcId: number) => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const me = store.myAdvId;
  const act = async (what: string, body: Record<string, unknown> = {}) => {
    if (me === null) return;
    setBusy(true);
    setError(null);
    const r = await api<{ arcs: ArcView[] }>('POST', `adventurers/${me}/arcs/${arc.id}/${what}`, body);
    setBusy(false);
    if (r.status === 200 && r.data) {
      store.arcs = r.data.arcs;
      store.changed();
      onDone();
      return;
    }
    setError(r.status === 0 ? 'Could not reach Quest.' : (r.data?.message ?? errorText(r.data?.error ?? '')));
  };
  const due = dueText(arc.deadline, now);
  const beat = arc.beat;
  const npcHere = beat?.npcId ? store.npcs.find((n) => n.id === beat.npcId) : undefined;
  const live = arc.relation === 'member';
  return (
    <article className={`arc-card arc-${arc.relation}`}>
      <div className="arc-tags">
        <span className="tag">{KIND_NAME[arc.kind] ?? arc.kind}</span>
        <span className="tag">{arc.origin === 'deed' ? 'From your deeds' : 'From a lead'}</span>
        {due ? <span className={`tag${due === 'overdue' || /min|hour/.test(due) ? ' tag-danger' : ''}`}>{due}</span> : null}
        {arc.planning ? <span className="tag">Being planned</span> : null}
      </div>
      <h3 className="arc-goal">{arc.goal}</h3>
      {arc.relation === 'offer' || arc.relation === 'invite' ? <p className="small arc-pitch">{arc.pitch}</p> : null}
      {arc.relation === 'invite' ? <p className="small muted">{arc.owner} has taken this on and you could join them.</p> : null}
      {arc.members.length > 1 ? <p className="small muted">With {arc.members.join(', ')}</p> : null}
      {beat && arc.relation !== 'past' ? (
        <div className="arc-step">
          <span className="arc-step-n">
            Step {arc.step} of {arc.steps}
          </span>
          <span className="arc-step-text">{beat.text}</span>
          <span className="small muted arc-clue">{beat.clue}</span>
        </div>
      ) : null}
      {arc.done.length && live ? (
        <details className="arc-done">
          <summary className="small muted">Done so far ({arc.done.length})</summary>
          <ul className="small muted">
            {arc.done.map((d, i) => (
              <li key={i}>{d}</li>
            ))}
          </ul>
        </details>
      ) : null}
      {arc.relation === 'past' ? <p className="small muted">{arc.status === 'done' ? 'Done.' : arc.status === 'failed' ? `Failed. ${arc.outcome ?? ''}` : `Left. ${arc.outcome ?? ''}`}</p> : null}
      <div className="row-actions arc-actions">
        {arc.relation === 'offer' || arc.relation === 'invite' ? (
          <>
            <button type="button" className="button" disabled={busy} onClick={() => void act('accept')}>
              {arc.relation === 'invite' ? 'Join' : 'Accept'}
            </button>
            <button type="button" className="button button-quiet" disabled={busy} onClick={() => void act(arc.relation === 'offer' ? 'park' : 'decline')}>
              Not now
            </button>
          </>
        ) : null}
        {live && beat?.kind === 'choice'
          ? (beat.options ?? []).map((o) => (
              <button key={o.id} type="button" className="button" disabled={busy} onClick={() => void act('choose', { choice: o.id })}>
                {o.label}
              </button>
            ))
          : null}
        {live && beat?.kind === 'deliver' ? (
          <button type="button" className="button" disabled={busy || !npcHere} title={npcHere ? undefined : `Find ${beat.npcName ?? 'them'} first`} onClick={() => void act('handover')}>
            {beat.gold ? `Pay ${beat.gold} gold` : 'Hand it over'}
            {beat.npcName ? ` to ${beat.npcName.split(' ')[0]}` : ''}
          </button>
        ) : null}
        {live && beat?.kind === 'talk' && beat.npcId ? (
          <button type="button" className="button" disabled={!npcHere} title={npcHere ? undefined : `Find ${beat.npcName ?? 'them'} first`} onClick={() => onTalk(beat.npcId as number)}>
            Talk to {beat.npcName ? beat.npcName.split(' ')[0] : 'them'}
          </button>
        ) : null}
        {live ? (
          confirm ? (
            <>
              <button type="button" className="button button-danger" disabled={busy} onClick={() => void act('abandon')}>
                Abandon it
              </button>
              <button type="button" className="button button-quiet" onClick={() => setConfirm(false)}>
                Keep it
              </button>
            </>
          ) : (
            <button type="button" className="button button-quiet" onClick={() => setConfirm(true)}>
              Abandon
            </button>
          )
        ) : null}
      </div>
      {error ? (
        <p className="error small" role="alert">
          {error}
        </p>
      ) : null}
    </article>
  );
}

export function ArcsView({ store, onClose, onTalk }: { store: WorldStore; onClose: () => void; onTalk: (npcId: number) => void }) {
  const now = useNow();
  useEffect(() => {
    void store.loadArcs();
  }, [store, store.myAdvId]);
  const offers = store.arcs.filter((a) => a.relation === 'offer' || a.relation === 'invite');
  const mine = store.arcs.filter((a) => a.relation === 'member');
  const past = store.arcs.filter((a) => a.relation === 'past');
  const section = (title: string, list: ArcView[], empty: string | null) =>
    list.length || empty ? (
      <section className="arc-section">
        <h3 className="arc-section-head">{title}</h3>
        {list.length === 0 && empty ? <p className="small muted">{empty}</p> : null}
        {list.map((a) => (
          <ArcCard key={a.id} store={store} arc={a} now={now} onTalk={onTalk} onDone={() => void store.loadSheet()} />
        ))}
      </section>
    ) : null;
  return (
    <div className="arcs">
      <div className="sheet-head">
        <button type="button" className="button button-quiet" onClick={onClose}>
          Back
        </button>
        <h2>Arcs</h2>
      </div>
      <p className="small muted">Longer stories. Up to three at a time. People offer them, and so do your deeds; nothing is forced on you.</p>
      {section('Offered to you', offers, null)}
      {section('On it', mine, 'Nothing taken on. Talk to people, read the notices, follow a lead.')}
      {section('Finished', past, null)}
    </div>
  );
}

/**
 * Phase 5a: one pending offer in the story itself. If an offer was parked and
 * the adventurer later reaches its target, prefer that card so it asks again
 * naturally at the place rather than through a global notification.
 */
export function StoryOfferCard({ store }: { store: WorldStore }) {
  const now = useNow();
  const me = store.myAdventurer();
  const offers = store.arcs.filter((a) => a.relation === 'offer' || a.relation === 'invite');
  if (!offers.length) return null;
  const here = (a: ArcView): boolean => {
    if (!me || !a.targetPlaceId) return false;
    if (store.sheet?.settlement?.id === a.targetPlaceId) return true;
    const p = store.places.get(a.targetPlaceId);
    return !!p && Math.hypot(p.x - me.x, p.y - me.y) <= 2;
  };
  const arc = offers.find(here) ?? offers.find((a) => !a.parked) ?? null;
  if (!arc) return null;
  return (
    <div className="story-offer-card">
      <ArcCard store={store} arc={arc} now={now} onTalk={() => undefined} onDone={() => void store.loadSheet()} />
    </div>
  );
}

interface AwarenessItem {
  key: string;
  text: string;
  detail: string;
  kind: 'danger' | 'offer' | 'arc' | 'job' | 'place' | 'quiet';
  placeId?: string;
}

/** Engine-owned, fixed-template situational awareness. No AI call and no menu semantics. */
export function awarenessItems(store: WorldStore): AwarenessItem[] {
  const me = store.myAdventurer();
  if (!me) return [];
  const items: AwarenessItem[] = [];

  const hostile = [...store.roamers.values()]
    .filter((r) => r.hostile)
    .map((r) => ({ r, d: Math.max(Math.abs(r.x - me.x), Math.abs(r.y - me.y)) }))
    .sort((a, b) => a.d - b.d)[0];
  if (hostile) {
    const dx = hostile.r.x - me.x;
    const dy = hostile.r.y - me.y;
    const name = hostile.r.name || hostile.r.label;
    items.push({
      key: `danger:${hostile.r.id}`,
      kind: 'danger',
      text: `${name} ${direction(dx, dy)} of you`,
      detail: `${hostile.d} tile${hostile.d === 1 ? '' : 's'} away`,
    });
  }

  const offer = store.arcs.find((a) => a.relation === 'offer' || a.relation === 'invite');
  if (offer) {
    const due = dueText(offer.offerExpires ?? offer.deadline, Date.now());
    items.push({
      key: `offer:${offer.id}`,
      kind: 'offer',
      text: offer.targetPlaceName ? `${offer.targetPlaceName} is waiting for you` : 'An offer is waiting for you',
      detail: [offer.relation === 'invite' ? 'An adventurer has invited you' : 'Still waiting for your answer', due].filter(Boolean).join(' · '),
      ...(offer.targetPlaceId && offer.targetPlaceName ? { placeId: offer.targetPlaceId } : {}),
    });
  }

  for (const arc of store.arcs.filter((a) => a.relation === 'member').slice(0, 2)) {
    const due = dueText(arc.deadline, Date.now());
    const text = arc.beat?.npcName
      ? `${arc.beat.npcName} is waiting for you`
      : arc.targetPlaceName
        ? `Something at ${arc.targetPlaceName} needs your attention`
        : 'One of your arcs is still moving';
    items.push({
      key: `arc:${arc.id}`,
      kind: 'arc',
      text,
      detail: [`Step ${arc.step} of ${arc.steps}`, due].filter(Boolean).join(' · '),
      ...(arc.targetPlaceId && arc.targetPlaceName ? { placeId: arc.targetPlaceId } : {}),
    });
  }

  for (const t of [...(store.sheet?.jobs ?? [])].sort((a, b) => Number(b.resolved) - Number(a.resolved)).slice(0, 2)) {
    const j = t.job;
    const text =
      t.resolved
        ? `${j.boardName} is waiting for you to hand the job in`
        : j.type === 'delivery'
          ? `${j.target.destName ?? 'The destination'} is waiting for the parcel`
          : `${j.boardName} still has work for you`;
    items.push({ key: `job:${t.id}`, kind: 'job', text, detail: jobProgress(t) });
  }

  const near = [...store.places.values()]
    .filter((p) => p.discoveredAt !== null && !(p.x === me.x && p.y === me.y))
    .map((p) => ({ p, d: Math.round(Math.hypot(p.x - me.x, p.y - me.y)) }))
    .filter((x) => x.d <= 12)
    .sort((a, b) => a.d - b.d)[0];
  if (near) {
    const dx = near.p.x - me.x;
    const dy = near.p.y - me.y;
    items.push({
      key: `place:${near.p.id}`,
      kind: 'place',
      text: `${near.p.name} nearby`,
      detail: `${near.d} tile${near.d === 1 ? '' : 's'} ${direction(dx, dy)}`,
      placeId: near.p.id,
    });
  }

  const unique = items.filter((x, i) => items.findIndex((y) => y.text === x.text) === i).slice(0, 4);
  if (unique.length === 0) {
    unique.push({ key: 'quiet:1', kind: 'quiet', text: 'Nothing urgent is pulling at you', detail: 'The road is open.' });
  }
  if (unique.length === 1) {
    unique.push({ key: 'quiet:2', kind: 'quiet', text: 'There is room to look around', detail: 'Your next move is yours.' });
  }
  return unique;
}

/**
 * "What now" is awareness, never an allowed-action list. The wording is
 * deterministic and immediate; buttons are conveniences only.
 */
export function WhatNow({
  store,
  onOpenArcs,
  onTravel,
  compact = false,
}: {
  store: WorldStore;
  onOpenArcs?: () => void;
  onTravel?: (placeId: string) => void;
  compact?: boolean;
}) {
  const items = awarenessItems(store);
  if (!items.length) return null;
  if (compact) {
    return (
      <div className="what-now-mobile" aria-label="What now ideas">
        <span className="what-now-mobile-label">What now</span>
        <div className="what-now-chips">
          {items.map((item) => {
            const action = item.kind === 'offer' || item.kind === 'arc'
              ? onOpenArcs
              : item.placeId && onTravel
                ? () => onTravel(item.placeId as string)
                : null;
            return action ? (
              <button key={item.key} type="button" className="what-now-chip" onClick={action}>
                {item.text}
              </button>
            ) : (
              <span key={item.key} className="what-now-chip what-now-chip-static">
                {item.text}
              </span>
            );
          })}
        </div>
      </div>
    );
  }
  return (
    <section className="what-now" aria-label="What now">
      <h2>What now?</h2>
      <ul className="what-now-list">
        {items.map((item) => (
          <li key={item.key} className={`what-now-item what-now-${item.kind}`}>
            <span className="what-now-copy">
              <span className="what-now-text">{item.text}</span>
              <span className="small muted">{item.detail}</span>
            </span>
            {item.kind === 'offer' ? (
              <button type="button" className="button button-quiet what-now-action" onClick={onOpenArcs}>
                See
              </button>
            ) : item.kind === 'arc' && item.placeId && onTravel ? (
              <button type="button" className="button button-quiet what-now-action" onClick={() => onTravel(item.placeId as string)}>
                Go
              </button>
            ) : item.kind === 'arc' ? (
              <button type="button" className="button button-quiet what-now-action" onClick={onOpenArcs}>
                Open
              </button>
            ) : item.placeId && onTravel ? (
              <button type="button" className="button button-quiet what-now-action" onClick={() => onTravel(item.placeId as string)}>
                Go
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      <p className="what-now-hint">Ideas, not a menu: type anything below</p>
    </section>
  );
}
