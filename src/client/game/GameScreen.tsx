import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api.ts';
import type { Player } from '../api.ts';
import { regionOfTile } from '../../world/tiles.ts';
import { ChartView } from './ChartView.tsx';
import { MapView } from './MapView.tsx';
import { Connection } from './net.ts';
import { WorldStore, direction, timeAgo } from './store.ts';
import type { Adventurer, Place } from './store.ts';

const NAME_RE = /^[\p{L} '’-]+$/u;
const STORAGE_KEY = 'quest.adventurer';

function remembered(): number | null {
  try {
    const v = window.localStorage.getItem(STORAGE_KEY);
    return v && /^[0-9]+$/.test(v) ? Number(v) : null;
  } catch {
    return null;
  }
}

function remember(id: number): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(id));
  } catch {
    // per-viewer convenience only
  }
}

function distanceText(from: { x: number; y: number }, to: { x: number; y: number }): string {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const d = Math.round(Math.hypot(dx, dy));
  if (d <= 1) return 'here';
  return `${d} tiles ${direction(dx, dy)}`;
}

export function GameScreen({ player, onSignedOut }: { player: Player; onSignedOut: () => void }) {
  const store = useMemo(() => new WorldStore(), []);
  const conn = useMemo(() => new Connection(store), [store]);
  const version = useSyncExternalStore(store.subscribe, store.getVersion);
  const [view, setView] = useState<'tiles' | 'chart'>('tiles');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const signedOutRef = useRef(onSignedOut);
  signedOutRef.current = onSignedOut;

  useEffect(() => {
    store.myAdvId = remembered();
    conn.onSignedOut = () => signedOutRef.current();
    conn.open();
    return () => conn.close();
  }, [store, conn]);

  const play = (id: number) => {
    store.myAdvId = id;
    store.myPath = [];
    remember(id);
    conn.send({ t: 'play', id });
    store.refetchAll();
    store.changed();
  };

  // Pick an adventurer automatically when there is exactly one obvious choice.
  const mine = store.mine();
  useEffect(() => {
    if (store.myAdvId === null && mine.length > 0) play(mine[0].id);
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps

  // Notices fade after a few seconds.
  useEffect(() => {
    if (!store.notice) return;
    const t = window.setTimeout(() => {
      store.notice = null;
      store.changed();
    }, 3500);
    return () => window.clearTimeout(t);
  }, [store.notice, store]);

  const signOut = async () => {
    setBusy(true);
    await api('POST', 'logout');
    setBusy(false);
    conn.close();
    signedOutRef.current();
  };

  const me = store.myAdventurer();
  const onTap = (x: number, y: number) => {
    if (!me) return;
    conn.send({ t: 'move', x, y });
  };

  return (
    <div className="game">
      <header className="topbar">
        <span className="wordmark wordmark-small">QUEST</span>
        <div className="view-toggle" role="group" aria-label="Map view">
          <button type="button" className={view === 'tiles' ? 'is-on' : ''} aria-pressed={view === 'tiles'} onClick={() => setView('tiles')}>
            Map
          </button>
          <button type="button" className={view === 'chart' ? 'is-on' : ''} aria-pressed={view === 'chart'} onClick={() => setView('chart')}>
            Chart
          </button>
        </div>
        <div className="topbar-right">
          <span className="username">{player.username}</span>
          <button type="button" className="button button-quiet" onClick={() => void signOut()} disabled={busy}>
            Sign out
          </button>
        </div>
      </header>
      <div className="game-body">
        <main className={`map-area view-${view}`}>
          {view === 'tiles' ? <MapView store={store} onTap={onTap} /> : <ChartView store={store} version={version} />}
          <p className="toast" role="status" aria-live="polite">
            {store.notice ?? (store.connected ? '' : 'Reconnecting...')}
          </p>
          {mine.length === 0 && store.me ? (
            <div className="first-run panel">
              <h1>Name your first adventurer</h1>
              <p className="muted">They will start in the square of the first settlement. The land beyond is made as you walk into it.</p>
              <CreateAdventurer store={store} onCreated={play} />
            </div>
          ) : null}
        </main>
        <aside className={`side ${sheetOpen ? 'is-open' : ''}`} aria-label="Adventurers and places">
          <button type="button" className="sheet-handle" aria-expanded={sheetOpen} onClick={() => setSheetOpen((o) => !o)}>
            <span className="grip" aria-hidden="true" />
            <Readout me={me} store={store} />
          </button>
          <div className="side-content">
            <Readout me={me} store={store} wide />
            <Adventurers store={store} me={me} onPlay={play} />
            <Others store={store} me={me} />
            <Places
              store={store}
              me={me}
              onTravel={(p) => {
                conn.send({ t: 'travel', placeId: p.id });
                setSheetOpen(false);
              }}
            />
          </div>
        </aside>
      </div>
    </div>
  );
}

function Readout({ me, store, wide }: { me: Adventurer | null; store: WorldStore; wide?: boolean }) {
  if (!me) return <span className={wide ? 'readout readout-wide' : 'readout'}>No adventurer chosen</span>;
  const region = store.regions.find((r) => r.rx === regionOfTile(me.x) && r.ry === regionOfTile(me.y));
  const start = [...store.places.values()].find((p) => p.start);
  return (
    <span className={wide ? 'readout readout-wide' : 'readout'}>
      <span className="readout-name">{me.name}</span>
      <span className="readout-pos">
        {me.x}, {me.y}
        {region ? ` · ${region.name} (${region.theme}, danger ${region.danger})` : ''}
      </span>
      {start ? <span className="readout-home">{start.name}: {distanceText(me, start)}</span> : null}
    </span>
  );
}

function Adventurers({ store, me, onPlay }: { store: WorldStore; me: Adventurer | null; onPlay: (id: number) => void }) {
  const mine = store.mine();
  return (
    <section className="side-section">
      <h2>Your adventurers</h2>
      <ul className="list">
        {mine.map((a) => (
          <li key={a.id} className={a.id === me?.id ? 'is-current' : ''}>
            <span className="list-main">
              <span className="list-title">{a.name}</span>
              <span className="muted small">
                {a.x}, {a.y}
              </span>
            </span>
            {a.id === me?.id ? (
              <span className="badge">Playing</span>
            ) : (
              <button type="button" className="button button-quiet" onClick={() => onPlay(a.id)}>
                Play
              </button>
            )}
          </li>
        ))}
      </ul>
      {mine.length > 0 && mine.length < store.maxAdventurers ? <CreateAdventurer store={store} onCreated={onPlay} compact /> : null}
    </section>
  );
}

function CreateAdventurer({ store, onCreated, compact }: { store: WorldStore; onCreated: (id: number) => void; compact?: boolean }) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = [...name].length;
    if (n < 2 || n > 24 || !NAME_RE.test(name) || name.trim() !== name) {
      setError('A name is 2 to 24 characters: letters, spaces, apostrophes or hyphens.');
      return;
    }
    setBusy(true);
    setError(null);
    const r = await api<{ adventurer: Adventurer }>('POST', 'adventurers', { name });
    setBusy(false);
    if (r.status === 201 && r.data?.adventurer) {
      store.advs.set(r.data.adventurer.id, r.data.adventurer);
      setName('');
      onCreated(r.data.adventurer.id);
      return;
    }
    setError(r.data?.message ?? 'Could not create the adventurer. Try again.');
  };
  return (
    <form className={compact ? 'create create-compact' : 'create'} onSubmit={submit} noValidate>
      <div className="field">
        <label htmlFor={compact ? 'adv-name-2' : 'adv-name'}>{compact ? 'New adventurer' : 'Name'}</label>
        <input id={compact ? 'adv-name-2' : 'adv-name'} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" maxLength={40} />
      </div>
      <p className="error" role="alert" aria-live="assertive">
        {error ?? ''}
      </p>
      <button type="submit" className="button" disabled={busy || name === ''}>
        {busy ? 'Creating...' : 'Create'}
      </button>
    </form>
  );
}

function Others({ store, me }: { store: WorldStore; me: Adventurer | null }) {
  const now = Date.now();
  const others = [...store.advs.values()].filter((a) => a.playerId !== store.me?.id).sort((a, b) => Number(b.online) - Number(a.online));
  return (
    <section className="side-section">
      <h2>In the world</h2>
      {others.length === 0 ? <p className="muted small">Nobody else yet.</p> : null}
      <ul className="list">
        {others.map((a) => (
          <li key={a.id}>
            <span className={`dot ${a.online ? 'dot-on' : ''}`} aria-hidden="true" />
            <span className="list-main">
              <span className="list-title">
                {a.name} <span className="muted small">({a.player})</span>
              </span>
              <span className="muted small">
                {a.online ? 'Online' : `Last here ${timeAgo(a.lastSeenAt, now)}`}
                {me ? ` · ${distanceText(me, a)}` : ''}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const KIND_LABEL: Record<string, string> = { settlement: 'Settlement', dungeon: 'Dungeon', ruin: 'Ruin', landmark: 'Landmark' };

function Places({ store, me, onTravel }: { store: WorldStore; me: Adventurer | null; onTravel: (p: Place) => void }) {
  const places = [...store.places.values()];
  if (me) places.sort((a, b) => Math.hypot(a.x - me.x, a.y - me.y) - Math.hypot(b.x - me.x, b.y - me.y));
  return (
    <section className="side-section">
      <h2>Places found</h2>
      {places.length === 0 ? <p className="muted small">Nothing found yet.</p> : null}
      <ul className="list">
        {places.map((p) => (
          <li key={p.id}>
            <span className={`place-icon place-${p.kind}`} aria-hidden="true" />
            <span className="list-main">
              <span className="list-title">{p.name}</span>
              <span className="muted small">
                {KIND_LABEL[p.kind] ?? p.kind}
                {me ? ` · ${distanceText(me, p)}` : ''}
              </span>
            </span>
            <button type="button" className="button button-quiet" disabled={!me || (me.x === p.x && me.y === p.y)} onClick={() => onTravel(p)}>
              Travel to
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
