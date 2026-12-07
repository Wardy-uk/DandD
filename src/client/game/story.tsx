// The story panel (phase 3): what the DM, NPCs and others at the table said,
// and a text box that is always there. Type anything: a question, a plan, or
// words for someone. Lines arrive over the WebSocket.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api.ts';
import { ROLE_NAMES, direction, errorText } from './store.ts';
import type { Lead, StoryLine, WorldStore } from './store.ts';

const MAX_CHARS = 500;

function Line({ l }: { l: StoryLine }) {
  if (l.kind === 'npc') {
    return (
      <p className="story-line story-npc">
        <span className="story-speaker">{l.speaker}</span> {l.text}
      </p>
    );
  }
  if (l.kind === 'player') {
    return (
      <p className="story-line story-player">
        <span className="story-speaker">{l.speaker}</span> {l.text}
      </p>
    );
  }
  if (l.kind === 'roll') return <p className="story-line story-roll">{l.text}</p>;
  if (l.kind === 'system') return <p className="story-line story-system">{l.text}</p>;
  return <p className="story-line story-dm">{l.text}</p>;
}

/** Phase 4b: "while you were away", at the top of the story until dismissed. */
function RecapCard({ store }: { store: WorldStore }) {
  const r = store.recap;
  const [open, setOpen] = useState(false);
  if (!r || store.recapFor !== store.myAdvId) return null;
  const told = r.narration !== null;
  return (
    <aside className="recap" aria-label="While you were away">
      <div className="recap-head">
        <h2 className="recap-title">While you were away</h2>
        <button type="button" className="button button-quiet recap-x" onClick={() => void store.dismissRecap()}>
          Got it
        </button>
      </div>
      {told ? <p className="recap-told">{r.narration}</p> : null}
      {r.source === 'pending' ? (
        <p className="story-thinking recap-told">
          The DM is gathering the news<span className="dots" aria-hidden="true" />
        </p>
      ) : null}
      {!told || open ? (
        <ul className="recap-lines">
          {r.lines.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ul>
      ) : (
        <button type="button" className="button button-quiet recap-more" onClick={() => setOpen(true)}>
          What happened, line by line
        </button>
      )}
    </aside>
  );
}

export function StoryPanel({ store, compact, onFocus }: { store: WorldStore; compact?: boolean; onFocus?: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const stick = useRef(true);
  const me = store.myAdventurer();
  const lines = compact ? store.story.slice(-3) : store.story;
  const last = store.story.length ? store.story[store.story.length - 1].id : 0;

  // Keep the newest line in view unless the reader has scrolled back.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [last, store.dmThinking, compact]);

  // A Talk button or a tap on an NPC focuses the box.
  useEffect(() => {
    if (store.talkTo) inputRef.current?.focus();
  }, [store.talkTo]);

  if (!me) return null;
  const created = me.created;
  const len = [...text].length;
  const ok = text.trim() !== '' && len <= MAX_CHARS && !busy && created;

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!ok) return;
    setBusy(true);
    setError(null);
    const body: Record<string, unknown> = { text };
    if (store.talkTo) body.npc = store.talkTo.id;
    const r = await api('POST', `adventurers/${me.id}/say`, body);
    setBusy(false);
    if (r.status === 202) {
      setText('');
      stick.current = true;
      return;
    }
    setError(r.status === 0 ? 'Could not reach Quest.' : errorText(r.data?.error ?? '', r.data?.message));
  };

  return (
    <section className={`story${compact ? ' story-compact' : ''}`} aria-label="Story">
      <RecapCard store={store} />
      <div
        className="story-lines"
        ref={listRef}
        role="log"
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {!compact && store.storyMore ? (
          <button type="button" className="button button-quiet story-earlier" onClick={() => void store.loadStory(true)}>
            Earlier
          </button>
        ) : null}
        {lines.length === 0 ? <p className="story-line story-system">{created ? 'Type to the DM: ask about what you see, say where you want to go, or talk to people.' : 'Finish creating your adventurer to talk to the DM.'}</p> : null}
        {lines.map((l) => (
          <Line key={l.id} l={l} />
        ))}
        {store.dmThinking ? (
          <p className="story-thinking" aria-label="The DM is thinking">
            The DM is thinking<span className="dots" aria-hidden="true" />
          </p>
        ) : null}
      </div>
      <form className="story-form" onSubmit={send}>
        {store.talkTo ? (
          <span className="story-to">
            To {store.talkTo.name} ({ROLE_NAMES[store.talkTo.role] ?? store.talkTo.role})
            <button
              type="button"
              className="story-to-x"
              aria-label="Stop talking to them"
              onClick={() => {
                store.talkTo = null;
                store.changed();
              }}
            >
              ×
            </button>
          </span>
        ) : null}
        <div className="story-row">
          <input
            ref={inputRef}
            className="story-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onFocus={onFocus}
            placeholder={store.talkTo ? `Say something to ${store.talkTo.name.split(' ')[0]}...` : 'What do you do?'}
            aria-label="Type to the DM"
            maxLength={MAX_CHARS + 50}
            disabled={!created}
            autoComplete="off"
            enterKeyHint="send"
          />
          <button type="submit" className="button story-send" disabled={!ok}>
            {busy ? '...' : 'Send'}
          </button>
        </div>
        {len > MAX_CHARS - 60 ? <span className={`story-count${len > MAX_CHARS ? ' is-over' : ''}`}>{len} / {MAX_CHARS}</span> : null}
        {error ? (
          <span className="error story-error" role="alert">
            {error}
          </span>
        ) : null}
      </form>
    </section>
  );
}

/** The leads my adventurer has heard. Each is marked on the map with a "?". */
function roughly(from: { x: number; y: number } | null, l: Lead): string {
  if (l.placeName) return `Points at ${l.placeName}`;
  if (!from) return 'Marked on your map';
  const dx = l.area.x - from.x;
  const dy = l.area.y - from.y;
  const d = Math.round(Math.hypot(dx, dy) / 10) * 10;
  if (d <= l.area.r) return 'Somewhere around here (marked on your map)';
  return `Somewhere ${direction(dx, dy)}, about ${d} tiles (marked on your map)`;
}

export function LeadsList({ leads, from }: { leads: Lead[]; from?: { x: number; y: number } | null }) {
  return (
    <section className="side-section">
      <h2>Leads</h2>
      {leads.length === 0 ? <p className="muted small">None yet. People in the settlements talk, if you ask.</p> : null}
      <ul className="list">
        {leads.map((l) => (
          <li key={l.id}>
            <span className="place-icon place-rumour" aria-hidden="true" />
            <span className="list-main">
              <span className="list-title">{l.text}</span>
              <span className="muted small">{roughly(from ?? null, l)}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
