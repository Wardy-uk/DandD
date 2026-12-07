// Phase 4a: the Arcs panel. Offers (Accept / Not now, with any deadline shown
// at offer time), invitations to join someone's arc at your table, the arcs
// you are on (goal, the current step and its clue, a deadline countdown, who
// is with you, choice and hand-over buttons, Abandon), and the last few you
// finished. A compact strip shows the current step on the main panel.
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { errorText } from './store.ts';
import type { ArcView, WorldStore } from './store.ts';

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
            <button type="button" className="button button-quiet" disabled={busy} onClick={() => void act('decline')}>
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

/** The current step of my arcs, on the main panel; a tap opens the Arcs panel. */
export function ArcStrip({ store, onOpen }: { store: WorldStore; onOpen: () => void }) {
  const now = useNow();
  const mine = store.arcs.filter((a) => a.relation === 'member');
  const offers = store.arcs.filter((a) => a.relation === 'offer' || a.relation === 'invite').length;
  if (!mine.length && !offers) return null;
  return (
    <button type="button" className="arc-strip" onClick={onOpen} aria-label="Open your arcs">
      {mine.slice(0, 2).map((a) => {
        const due = dueText(a.deadline, now);
        return (
          <span key={a.id} className="arc-strip-row">
            <span className="arc-strip-goal">{a.goal}</span>
            <span className="small muted">
              {a.beat ? `Step ${a.step} of ${a.steps}: ${a.beat.text}` : ''}
              {due ? ` · ${due}` : ''}
            </span>
          </span>
        );
      })}
      {offers ? <span className="small arc-strip-offers">{offers === 1 ? 'Something is offered to you' : `${offers} things are offered to you`}: see Arcs</span> : null}
    </button>
  );
}
