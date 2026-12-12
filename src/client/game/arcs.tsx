// Phase 4a: the Arcs panel. Offers (Accept / Not now / Decline, with any
// deadline shown at offer time), invitations to join someone's arc at your
// table, the arcs you are on (goal, the current step and its clue, a deadline
// countdown, who is with you, choice and hand-over buttons, Abandon), and the
// last few you finished. Phase 5a: an offer is also a card in the story
// (OfferCard), and "What now?" replaced the strip on the main panel.
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { bearing8, tilesBetween } from '../../world/bearing.ts';
import { errorText } from './store.ts';
import type { ArcView, StoryLine, WorldStore } from './store.ts';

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
export function useNow(): number {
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
  const [declining, setDeclining] = useState(false);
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
      {arc.target && arc.relation !== 'past' ? <p className="small muted">At {arc.target.name}: {arc.target.where}</p> : null}
      {arc.relation === 'offer' && arc.offerExpires ? <p className="small muted">Offer ends {ukTime(arc.offerExpires)} ({leftText(Date.parse(arc.offerExpires) - now)} left){arc.parked ? ', put off for now' : ''}</p> : null}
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
            {arc.relation === 'invite' ? (
              <button type="button" className="button button-quiet" disabled={busy} onClick={() => void act('decline')}>
                Turn down
              </button>
            ) : (
              <>
                {!arc.parked ? (
                  <button type="button" className="button button-quiet" disabled={busy} onClick={() => void act('park')}>
                    Not now
                  </button>
                ) : null}
                {/* Phase 5a: declining for good is a deliberate choice, here only. */}
                {declining ? (
                  <>
                    <button type="button" className="button button-danger" disabled={busy} onClick={() => void act('decline')}>
                      Decline for good
                    </button>
                    <button type="button" className="button button-quiet" onClick={() => setDeclining(false)}>
                      Keep it
                    </button>
                  </>
                ) : (
                  <button type="button" className="button button-quiet" onClick={() => setDeclining(true)}>
                    Decline
                  </button>
                )}
              </>
            )}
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

/** "Mon 14 Dec, 16:45" in UK time (deadlines and offers are real time). */
export function ukTime(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', { timeZone: 'Europe/London', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** "2 days 21 h", "5 h", "40 min". */
export function leftText(ms: number): string {
  if (ms <= 60_000) return 'moments';
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24);
  const rest = h % 24;
  return `${d} day${d === 1 ? '' : 's'}${rest ? ` ${rest} h` : ''}`;
}

/**
 * Phase 5a: an offer as a card in the story, where the player is looking.
 * Accept takes it on (the same path as the Arcs panel); Not now parks it (it
 * stays in "What now" with its countdown). The card folds once answered or
 * gone; a card asking again (at its target, or the one reminder) is open.
 */
export function OfferCard({ store, line }: { store: WorldStore; line: StoryLine }) {
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const arc = store.arcs.find((a) => a.id === line.arcId) ?? null;
  const me = store.myAdventurer();
  const waiting = arc && arc.relation === 'offer';
  const parkedHere = waiting && arc.parked && arc.parkedAt !== null && Date.parse(arc.parkedAt) >= Date.parse(line.ts);
  if (!waiting || parkedHere) {
    const state = !arc ? 'no longer offered' : arc.relation === 'member' ? 'taken on' : arc.relation === 'past' ? 'over' : arc.parked ? `put off, ${arc.offerExpires ? `${leftText(Date.parse(arc.offerExpires) - now)} left` : 'still offered'}` : 'no longer offered';
    return (
      <p className="story-line story-card is-folded">
        <span className="story-card-src">{line.speaker}:</span> {line.text} <span className="muted">({state})</span>
      </p>
    );
  }
  const act = async (what: 'accept' | 'park') => {
    if (store.myAdvId === null) return;
    setBusy(true);
    setError(null);
    const r = await api<{ arcs: ArcView[] }>('POST', `adventurers/${store.myAdvId}/arcs/${arc.id}/${what}`, {});
    setBusy(false);
    if (r.status === 200 && r.data) {
      store.arcs = r.data.arcs;
      store.changed();
      return;
    }
    setError(r.status === 0 ? 'Could not reach Quest.' : (r.data?.message ?? errorText(r.data?.error ?? '')));
  };
  const t = arc.target;
  // A found place is placed live from where you stand; one nobody has found only in the engine's words.
  const where = t && t.x !== null && t.y !== null && me && me.plane === 'world'
    ? (() => {
        const d = tilesBetween(me, { x: t.x, y: t.y });
        const b = bearing8(t.x - me.x, t.y - me.y);
        return d === 0 || !b ? 'here' : `${d} tile${d === 1 ? '' : 's'} ${b}`;
      })()
    : (t?.where ?? null);
  const ends = arc.offerExpires ? `${line.card === 'offer' ? `ends ${ukTime(arc.offerExpires)} ` : ''}(${leftText(Date.parse(arc.offerExpires) - now)} left)` : null;
  return (
    <div className="story-card" role="group" aria-label="An offer">
      <span className="story-card-src">{line.speaker}</span>
      <span className="story-card-title">{line.text}</span>
      <span className="story-card-meta">
        {line.card === 'here' ? 'Still waiting for you' : where ? `Target ${where}` : 'See Arcs for where'}
        {ends ? ` · ${ends}` : ''}
      </span>
      <span className="story-card-actions">
        <button type="button" className="button" disabled={busy} onClick={() => void act('accept')}>
          Accept
        </button>
        {!arc.parked || line.card !== 'offer' ? (
          <button type="button" className="button button-quiet" disabled={busy} onClick={() => void act('park')}>
            Not now
          </button>
        ) : null}
      </span>
      {error ? (
        <span className="error small" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}
