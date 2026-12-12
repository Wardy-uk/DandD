import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, FormEvent, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, RefObject } from 'react';
import { OFFLINE_MESSAGE, api } from '../api.ts';
import type { Player } from '../api.ts';
import { GATHER_NAMES, gatherSpot } from '../../rules/gather.ts';
import { TERRAIN_WORDS, regionOfTile } from '../../world/tiles.ts';
import { ChartView } from './ChartView.tsx';
import { MapView } from './MapView.tsx';
import { Connection } from './net.ts';
import { ROLE_NAMES, WORLD, WorldStore, direction, errorText, timeAgo } from './store.ts';
import type { Adventurer, ClockView, Place } from './store.ts';
import { CreateCharacter, FightEndCard, FightHud, HpBar, RestBar, RestMini, SheetView, ShopView, TradeView } from './panels.tsx';
import { combatantAt, fightView } from './overlays.ts';
import { chebyshev } from '../../rules/battlemap.ts';
import { LeadsList, StoryPanel } from './story.tsx';
import { ArcsView } from './arcs.tsx';
import { freshText, worldTimeText } from './know.ts';
import { KnowledgeView } from './knowledge.tsx';
import { WhatNowBlock } from './whatnow.tsx';
import type { ShopTab } from './panels.tsx';

const SERVICE_TAB: Record<string, ShopTab> = { shop: 'buy', healer: 'healer', forge: 'forge', board: 'board', courier: 'courier' };

const NAME_RE = /^[\p{L} '’-]+$/u;
const STORAGE_KEY = 'quest.adventurer';

// Keyed by player: two people signing in on one browser must never pick up
// each other's adventurer (6 Dec 2026: a second account showed the first
// account's adventurer in its panel).
function remembered(playerId: number): number | null {
  try {
    const v = window.localStorage.getItem(`${STORAGE_KEY}.${playerId}`);
    return v && /^[0-9]+$/.test(v) ? Number(v) : null;
  } catch {
    return null;
  }
}

function remember(playerId: number, id: number): void {
  try {
    window.localStorage.setItem(`${STORAGE_KEY}.${playerId}`, String(id));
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
  // Desktop: the story box's height, dragged by the player (7 Dec 2026, Nick: "need to be able to resize these").
  const asideRef = useRef<HTMLElement>(null);
  const [storyH, setStoryH] = useState<number | null>(readStoryHeight);
  const [sideW, setSideW] = useState<number | null>(() => readSize(SIDE_KEY, SIDE_MIN));
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<'main' | 'sheet' | 'shop' | 'arcs' | 'know'>('main');
  const [shopTab, setShopTab] = useState<ShopTab>('buy');

  const signedOutRef = useRef(onSignedOut);
  signedOutRef.current = onSignedOut;

  useEffect(() => {
    store.myAdvId = remembered(player.id);
    conn.onSignedOut = () => signedOutRef.current();
    conn.open();
    return () => conn.close();
  }, [store, conn]);

  const play = (id: number) => {
    store.myAdvId = id;
    store.myPath = [];
    remember(player.id, id);
    conn.send({ t: 'play', id });
    store.refetchAll();
    store.sheet = null;
    store.story = [];
    store.storyFor = null;
    store.talkTo = null;
    store.dmThinking = false;
    store.arcs = [];
    store.arcsFor = null;
    store.recap = null;
    store.recapFor = null;
    store.whatNow = [];
    store.whatNowFor = null;
    store.knowledge = [];
    store.knowledgeFresh = 0;
    store.knowledgeFor = null;
    void store.loadSheet();
    void store.loadStory();
    void store.loadLeads();
    void store.loadArcs();
    void store.loadWhatNow();
    void store.loadKnowledge();
    store.changed();
  };

  // The story and leads follow the adventurer being played (and reload after a reconnect).
  useEffect(() => {
    if (store.myAdvId !== null && store.storyFor !== store.myAdvId) {
      store.storyFor = store.myAdvId;
      void store.loadStory();
      void store.loadLeads();
    }
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps

  // Phase 4a: the arcs follow the adventurer being played (4b: and "while you were away").
  useEffect(() => {
    if (store.myAdvId !== null && store.arcsFor !== store.myAdvId) void store.loadArcs();
    if (store.myAdvId !== null && store.recapFor !== store.myAdvId) void store.loadRecap();
    // Phase 5a: so does "What now?" (pushed live after this first load).
    if (store.myAdvId !== null && store.whatNowFor !== store.myAdvId) void store.loadWhatNow();
    // Phase 5b: and What you know (for the "N new" badge; nudged live after this).
    if (store.myAdvId !== null && store.knowledgeFor !== store.myAdvId) void store.loadKnowledge();
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps

  // The DM opened a service: show the town panel on that tab.
  useEffect(() => {
    if (!store.openTab) return;
    setShopTab(SERVICE_TAB[store.openTab] ?? 'buy');
    store.openTab = null;
    setPanel('shop');
    setSheetOpen(true);
  }, [store.openTab, store]);

  // The sheet follows the adventurer being played (and reloads after a reconnect).
  useEffect(() => {
    if (store.myAdvId !== null && (!store.sheet || store.sheet.id !== store.myAdvId)) void store.loadSheet();
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const send = (msg: Record<string, unknown>) => conn.send(msg);
  const inFight = me?.fightId != null && store.myFight() !== null;
  useEffect(() => {
    if (store.plane !== WORLD && view === 'chart') setView('tiles');
  }, [store.plane, view]);

  const onTap = (x: number, y: number) => {
    if (!me) return;
    const fv = fightView(store);
    if (!fv) {
      // Tapping someone in a settlement: walk over, and address the next line to them.
      const npc = me.plane === WORLD ? store.npcs.find((n) => n.x === x && n.y === y) : undefined;
      if (npc) {
        store.talkTo = npc;
        store.notice = `${npc.name}, the ${npc.title ?? ROLE_NAMES[npc.role] ?? npc.role}. Type to talk.`;
        store.changed();
      }
      // Phase 3b: tapping a roamer names it; road folk close enough are hailed (talk to them next).
      const r = !npc && me.plane === WORLD ? store.roamerAt(x, y) : null;
      if (r) {
        const d = Math.max(Math.abs(r.x - me.x), Math.abs(r.y - me.y));
        if (r.temper === 'peaceful' && d <= 3) conn.send({ t: 'hail', entity: r.id });
        else {
          const what = r.band ? `${r.name}, a war band (${r.count} strong)` : r.temper === 'peaceful' ? `${r.name}. Walk closer and tap to hail them.` : `${r.label[0].toUpperCase()}${r.label.slice(1)}${r.count > 1 ? ` (${r.count})` : ''}`;
          const mood: Record<string, string> = { chase: 'They hunt anything they spot.', guard: 'They guard this spot.', ignore: 'Leave it be and it will likely leave you be.', flee: 'Skittish: they bolt if you come close.' };
          store.notice = `${what}${r.temper !== 'peaceful' ? `. ${mood[r.temper] ?? ''}` : ''}`;
        }
        store.changed();
        if (r.temper !== 'peaceful' || d > 3) conn.send({ t: 'move', x, y });
        return;
      }
      conn.send({ t: 'move', x, y });
      return;
    }
    if (!fv.myTurn) {
      store.notice = 'Wait for your turn.';
      store.changed();
      return;
    }
    const ui = store.fightUi;
    const c = combatantAt(fv.fight, x, y);
    const meC = fv.fight.combatants.find((k) => k.id === fv.meId);
    const reset = () => {
      store.fightUi = { mode: 'move' };
      store.changed();
    };
    const attack = (id: string) => {
      const t = fv.fight.combatants.find((k) => k.id === id);
      const far = !!(t && meC && chebyshev(t.x, t.y, meC.x, meC.y) > 1);
      const melee = store.sheet?.derived?.attack.cat === 'melee';
      conn.send({ t: 'fight', a: 'attack', target: id, ...(far && melee ? { thrown: true } : {}) });
    };
    if (ui.mode === 'attack') {
      if (c && fv.targets.includes(c.id)) attack(c.id);
      reset();
      return;
    }
    if (ui.mode === 'ability') {
      if (ui.target === 'tile') conn.send({ t: 'fight', a: 'ability', ability: ui.ability, x, y });
      else if (c) conn.send({ t: 'fight', a: 'ability', ability: ui.ability, target: c.id });
      reset();
      return;
    }
    if (ui.mode === 'help' || ui.mode === 'stabilise') {
      if (c) conn.send({ t: 'fight', a: ui.mode, target: c.id });
      reset();
      return;
    }
    if (ui.mode === 'item') {
      if (c) conn.send({ t: 'fight', a: 'item', item: ui.item, ...(c.id === fv.meId ? {} : { target: c.id }) });
      reset();
      return;
    }
    if (c && fv.targets.includes(c.id)) attack(c.id);
    else if (fv.stops.some(([sx, sy]) => sx === x && sy === y)) conn.send({ t: 'fight', a: 'move', x, y });
    else {
      store.notice = 'Out of reach this turn.';
      store.changed();
    }
  };

  return (
    <div className="game">
      <header className="topbar">
        <span className="wordmark wordmark-small">QUEST</span>
        <div className="view-toggle" role="group" aria-label="Map view">
          <button type="button" className={view === 'tiles' ? 'is-on' : ''} aria-pressed={view === 'tiles'} onClick={() => setView('tiles')}>
            Map
          </button>
          <button type="button" className={view === 'chart' ? 'is-on' : ''} aria-pressed={view === 'chart'} disabled={store.plane !== WORLD} title={store.plane !== WORLD ? 'No chart below ground' : undefined} onClick={() => setView('chart')}>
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
      {store.updateAvailable ? (
        <div className="update-banner" role="status">
          Quest has been updated.
          <button type="button" className="button" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      ) : null}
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
          {me && !me.created ? (
            <div className="overlay-panel panel">
              <CreateCharacter store={store} adv={me} onDone={() => store.changed()} />
            </div>
          ) : null}
          <FightEndCard store={store} />
          {store.trade ? (
            <div className="trade-wrap panel">
              <TradeView store={store} send={send} />
            </div>
          ) : null}
        </main>
        <aside
          ref={asideRef}
          className={`side ${sheetOpen || inFight ? 'is-open' : ''}${panel !== 'main' ? ' is-full' : ''}${inFight ? ' in-fight' : ''}${storyH !== null ? ' has-split' : ''}`}
          style={
            storyH !== null || sideW !== null
              ? ({ ...(storyH !== null ? { '--story-h': `${storyH}px` } : {}), ...(sideW !== null ? { '--side-w': `${sideW}px` } : {}) } as CSSProperties)
              : undefined
          }
          aria-label="Adventurers and places"
        >
          <SideWidth asideRef={asideRef} width={sideW} onChange={setSideW} />
          <button type="button" className="sheet-handle" aria-expanded={sheetOpen} onClick={() => setSheetOpen((o) => !o)}>
            <span className="grip" aria-hidden="true" />
            <Readout me={me} store={store} />
          </button>
          <div className="side-content">
            {panel === 'sheet' ? (
              <SheetView store={store} send={send} onClose={() => setPanel('main')} />
            ) : panel === 'arcs' ? (
              <ArcsView
                store={store}
                onClose={() => setPanel('main')}
                onTalk={(npcId) => {
                  const n = store.npcs.find((x) => x.id === npcId);
                  if (!n) return;
                  store.talkTo = n;
                  setPanel('main');
                  store.changed();
                }}
              />
            ) : panel === 'know' ? (
              <KnowledgeView store={store} onClose={() => setPanel('main')} />
            ) : panel === 'shop' ? (
              <ShopView
                key={shopTab}
                store={store}
                initialTab={shopTab}
                onClose={() => setPanel('main')}
                onTalk={(npc) => {
                  store.talkTo = { ...npc, placeId: null, x: 0, y: 0, ...(store.npcs.find((n) => n.id === npc.id) ?? {}) };
                  setPanel('main');
                  store.changed();
                }}
              />
            ) : inFight ? (
              <>
                <Readout me={me} store={store} wide />
                <FightHud store={store} send={send} />
                <button type="button" className="button button-quiet" onClick={() => setPanel('sheet')}>
                  Character sheet
                </button>
              </>
            ) : (
              <>
            <Readout me={me} store={store} wide />
            {me?.created ? <Actions store={store} me={me} send={send} onPanel={(p) => {
              if (p === 'shop') setShopTab('buy');
              setPanel(p);
            }} /> : null}
            <MoreLists
              store={store}
              me={me}
              onPlay={play}
              onTravel={(p) => {
                conn.send({ t: 'travel', placeId: p.id });
                setSheetOpen(false);
              }}
            />
              </>
            )}
          </div>
          {me?.created && !inFight && panel === 'main' ? <WhatNowBlock store={store} send={send} onArcs={() => setPanel('arcs')} /> : null}
          {me && !inFight ? <SideSplit asideRef={asideRef} height={storyH} onChange={setStoryH} /> : null}
          {me ? (
            <StoryPanel
              store={store}
              compact={inFight}
              send={send}
              onArcs={() => {
                setPanel('arcs');
                setSheetOpen(true);
              }}
            />
          ) : null}
        </aside>
      </div>
    </div>
  );
}

const STORY_KEY = 'quest.storyHeight';
const STORY_MIN = 180; // px: the story's own minimum (7rem of lines + the text box)
const ABOVE_MIN = 140; // px: the readout and a row of actions stay visible above it

const SIDE_KEY = 'quest.sideWidth';
const SIDE_MIN = 300; // px: the narrowest the side panel's buttons still read well
const SIDE_MAX = 820;
const MAP_MIN = 320; // px: the map always keeps at least this much

/** A saved size, or null for the default layout. Storage can be missing or blocked. */
function readSize(key: string, min: number): number | null {
  try {
    const v = Number(localStorage.getItem(key));
    return Number.isFinite(v) && v >= min ? v : null;
  } catch {
    return null;
  }
}

function saveSize(key: string, v: number | null): void {
  try {
    if (v === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(v));
  } catch {
    // A per-browser convenience only: the layout still works without it.
  }
}

function readStoryHeight(): number | null {
  return readSize(STORY_KEY, STORY_MIN);
}

function saveStoryHeight(h: number | null): void {
  saveSize(STORY_KEY, h);
}

/**
 * The drag handle on the side panel's left edge (desktop only; hidden on
 * phones by CSS): drag it to widen or narrow the panel, or focus it and use
 * the left and right arrow keys; double-click or Escape resets it.
 */
function SideWidth({ asideRef, width, onChange }: { asideRef: RefObject<HTMLElement | null>; width: number | null; onChange: (w: number | null) => void }) {
  const clamp = (w: number): number => Math.round(Math.max(SIDE_MIN, Math.min(SIDE_MAX, window.innerWidth - MAP_MIN, w)));
  const current = (): number => width ?? asideRef.current?.offsetWidth ?? 360;
  const set = (w: number | null) => {
    onChange(w);
    saveSize(SIDE_KEY, w);
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const startX = e.clientX;
    const startW = current();
    let last = startW;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      last = clamp(startW + (startX - ev.clientX));
      onChange(last);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      set(last);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      set(clamp(current() + (e.key === 'ArrowLeft' ? 40 : -40)));
    } else if (e.key === 'Escape') {
      set(null);
    }
  };
  return (
    <div
      className="side-width"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the side panel. Drag, or use the left and right arrow keys; double-click or Escape resets it."
      title="Drag to widen the side panel. Double-click to reset."
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => set(null)}
    />
  );
}

/**
 * The drag handle between the side panel's actions and the story (desktop
 * only; hidden on phones by CSS). Drag it, or focus it and use the arrow
 * keys; double-click puts the default layout back.
 */
function SideSplit({ asideRef, height, onChange }: { asideRef: RefObject<HTMLElement | null>; height: number | null; onChange: (h: number | null) => void }) {
  const clamp = (h: number): number => {
    const total = asideRef.current?.clientHeight ?? 800;
    return Math.round(Math.max(STORY_MIN, Math.min(total - ABOVE_MIN, h)));
  };
  const current = (): number => height ?? (asideRef.current?.querySelector('.story') as HTMLElement | null)?.offsetHeight ?? 300;
  const set = (h: number | null) => {
    onChange(h);
    saveStoryHeight(h);
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const startY = e.clientY;
    const startH = current();
    let last = startH;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      last = clamp(startH + (startY - ev.clientY));
      onChange(last);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      set(last);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      set(clamp(current() + (e.key === 'ArrowUp' ? 40 : -40)));
    } else if (e.key === 'Escape') {
      set(null);
    }
  };
  return (
    <div
      className="side-split"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize the story. Drag, or use the up and down arrow keys; double-click or Escape resets it."
      title="Drag to resize the story. Double-click to reset."
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => set(null)}
    />
  );
}

type MoreTab = 'places' | 'leads' | 'adventurers' | 'world';
const MORE_KEY = 'quest.more';

/**
 * The secondary lists (places, leads, your adventurers, who else is in the
 * world), folded away under one heading so the story gets the room. Open or
 * closed, and which tab, is remembered per viewer.
 */
function MoreLists({ store, me, onPlay, onTravel }: { store: WorldStore; me: Adventurer | null; onPlay: (id: number) => void; onTravel: (p: Place) => void }) {
  const saved = (() => {
    try {
      return JSON.parse(window.localStorage.getItem(MORE_KEY) ?? 'null') as { open: boolean; tab: MoreTab } | null;
    } catch {
      return null;
    }
  })();
  const [open, setOpen] = useState(saved?.open ?? false);
  const [tab, setTab] = useState<MoreTab>(saved?.tab ?? 'places');
  const keep = (o: boolean, t: MoreTab) => {
    try {
      window.localStorage.setItem(MORE_KEY, JSON.stringify({ open: o, tab: t }));
    } catch {
      // per-viewer convenience only
    }
  };
  const labels: Record<MoreTab, string> = { places: 'Places', leads: `Leads${store.leads.length ? ` (${store.leads.length})` : ''}`, adventurers: 'Adventurers', world: 'In the world' };
  return (
    <section className={`side-more${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="side-more-toggle"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          keep(!open, tab);
        }}
      >
        <span>Places, leads and adventurers</span>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
      </button>
      {open ? (
        <>
          <div className="tabs side-more-tabs" role="tablist">
            {(Object.keys(labels) as MoreTab[]).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                className={tab === t ? 'is-on' : ''}
                onClick={() => {
                  setTab(t);
                  keep(true, t);
                }}
              >
                {labels[t]}
              </button>
            ))}
          </div>
          {tab === 'places' ? <Places store={store} me={me} onTravel={onTravel} /> : null}
          {tab === 'leads' ? <LeadsList leads={store.leads} from={me && me.plane === WORLD ? me : null} /> : null}
          {tab === 'adventurers' ? <Adventurers store={store} me={me} onPlay={onPlay} /> : null}
          {tab === 'world' ? <Others store={store} me={me} /> : null}
        </>
      ) : null}
    </section>
  );
}

function Readout({ me, store, wide }: { me: Adventurer | null; store: WorldStore; wide?: boolean }) {
  if (!me) return <span className={wide ? 'readout readout-wide' : 'readout'}>No adventurer chosen</span>;
  const region = store.regions.find((r) => r.rx === regionOfTile(me.x) && r.ry === regionOfTile(me.y));
  const start = [...store.places.values()].find((p) => p.start);
  const sheet = store.sheet && store.sheet.id === me.id ? store.sheet : null;
  const below = me.plane !== WORLD;
  const settled = below ? null : (sheet?.settlement ?? null);
  // The ground they stand on (7 Dec 2026: the panel said "meadow" with Wardy deep in a wood); the theme if the chunk is not loaded.
  const underfoot = below ? null : (TERRAIN_WORDS[store.terrainAt(me.x, me.y)] ?? null);
  const fv = fightView(store);
  return (
    <span className={wide ? 'readout readout-wide' : 'readout'}>
      <span className="readout-name">
        {me.name}
        <span className="readout-sub">{me.created ? ` Level ${me.level} ${sheet?.callingName ?? me.calling ?? ''}` : ' Not created yet'}</span>
      </span>
      {me.created && me.hp !== null && me.maxHp !== null ? <HpBar hp={me.hp} max={me.maxHp} /> : null}
      {fv ? (
        <span className="readout-pos">{fv.myTurn ? <strong className="your-turn">Your turn</strong> : `Fighting, round ${fv.fight.round}`}</span>
      ) : (
        <span className="readout-pos">
          {below ? `Below ground: ${store.dungeon?.name ?? 'a dungeon'} (danger ${store.dungeon?.danger ?? 'not known yet'})` : `${me.x}, ${me.y}${settled ? ` · in ${settled.name}${region ? `, ${region.name}` : ''}` : region ? ` · ${underfoot ? `${underfoot}, ${region.name} (danger ${region.danger})` : `${region.name} (${region.theme}, danger ${region.danger})`}` : ''}`}
          {store.clock ? <WorldTime clock={store.clock} /> : null}
        </span>
      )}
      {!fv && start && !below && wide && settled?.id !== start.id ? <span className="readout-home">{start.name}: {distanceText(me, start)}</span> : null}
      {sheet?.rest && !wide ? <RestMini store={store} /> : null}
      {sheet?.pending && !fv ? <span className="level-banner">Level {sheet.pending.level}: a talent to choose</span> : null}
    </span>
  );
}

/** Phase 5c: " · 23:18 · Night" from the shared clock, run locally and redrawn about once a game minute. */
function WorldTime({ clock }: { clock: ClockView }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(t);
  }, []);
  return (
    <>
      {' · '}
      <b>{worldTimeText(clock, now)}</b>
    </>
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
                {a.created ? `Level ${a.level} ${a.calling}` : 'Not created yet'}
                {a.plane !== WORLD ? ' · below ground' : ` · ${a.x}, ${a.y}`}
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
      {store.fallen.length ? (
        <>
          <h3 className="fallen-head">Fallen</h3>
          <ul className="list">
            {store.fallen.map((f) => (
              <li key={f.id}>
                <span className="list-main">
                  <span className="list-title muted">{f.name}</span>
                  <span className="small muted">
                    Level {f.level ?? '?'} {f.calling ?? ''}, died {timeAgo(f.diedAt, Date.now())}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

/** What you can do where you stand: rest, the town, dungeons, loot, trade, join a fight. */
function Actions({ store, me, send, onPanel }: { store: WorldStore; me: Adventurer; send: (m: Record<string, unknown>) => void; onPanel: (p: 'sheet' | 'shop' | 'arcs' | 'know') => void }) {
  const sheet = store.sheet && store.sheet.id === me.id ? store.sheet : null;
  const near = (x: number, y: number, plane: string) => plane === me.plane && chebyshev(x, y, me.x, me.y) <= 1;
  const dungeonHere = me.plane === WORLD ? [...store.places.values()].find((p) => p.kind === 'dungeon' && near(p.x, p.y, WORLD)) : undefined;
  const atExit = store.dungeon && me.plane !== WORLD && chebyshev(store.dungeon.exit[0], store.dungeon.exit[1], me.x, me.y) <= 1;
  const piles = store.piles.filter((p) => near(p.x, p.y, p.plane));
  const graves = store.graves.filter((g) => near(g.x, g.y, g.plane) && (g.items > 0 || g.gold > 0));
  const chests = store.dungeon ? store.dungeon.chests.filter((c) => !c.opened && near(c.x, c.y, me.plane)) : [];
  const ground = store.ground.filter((g) => near(g.x, g.y, g.plane));
  const traders = [...store.advs.values()].filter((a) => a.id !== me.id && a.created && a.online && a.fightId === null && a.plane === me.plane && (chebyshev(a.x, a.y, me.x, me.y) <= 1 || (sheet?.settlement && chebyshev(a.x, a.y, me.x, me.y) <= 14)));
  const fights = [...store.fights.values()].filter((f) => f.status === 'active' && f.plane === me.plane && f.combatants.some((c) => c.status === 'up' && chebyshev(c.x, c.y, me.x, me.y) <= 10));
  const full = me.hp !== null && me.maxHp !== null && me.hp >= me.maxHp && (sheet?.derived?.pool.left ?? 0) >= (sheet?.derived?.pool.max ?? 0);
  const canPray = sheet?.calling === 'mystic' || sheet?.calling === 'paladin';
  // The Town button only in a settlement or hamlet that offers something, and only while you are in its grounds (3a gap).
  const s = sheet?.settlement ?? null;
  const town = s && (s.services?.length ?? 0) > 0 && me.plane === WORLD && (s.x === undefined || s.y === undefined || Math.hypot(me.x - s.x, me.y - s.y) <= (s.r ?? 14) + 0.5) ? { name: s.name, kind: s.kind ?? 'settlement' } : null;
  const happening = store.happening && me.plane === WORLD && chebyshev(store.happening.x, store.happening.y, me.x, me.y) <= 2 ? store.happening : null;
  // 11 Dec 2026: gathering is real. Only out in the wilds, not in a fight or a rest, where the ground has something to give (the server decides the same way).
  const inGrounds = !!s && me.plane === WORLD && (s.x === undefined || s.y === undefined || Math.hypot(me.x - s.x, me.y - s.y) <= (s.r ?? 14) + 0.5);
  const nearRuin = [...store.places.values()].some((p) => p.kind === 'ruin' && chebyshev(p.x, p.y, me.x, me.y) <= 2);
  const spot = me.plane === WORLD && me.created && me.fightId === null && !sheet?.rest && !inGrounds ? gatherSpot(store.terrainAt, me.x, me.y, nearRuin) : null;
  const gather = async () => {
    const r = await api('POST', `adventurers/${me.id}/gather`, {});
    if (r.status === 200) return; // the server's notice says what was found
    store.notice = r.status === 0 ? OFFLINE_MESSAGE : errorText(r.data?.error ?? '', r.data?.message);
    store.changed();
  };
  return (
    <section className="side-section actions">
      <RestBar store={store} send={send} />
      <div className="action-grid">
        <button type="button" className="button button-quiet" onClick={() => onPanel('sheet')}>
          Sheet{sheet?.pending ? ' (level up!)' : ''}
        </button>
        <button type="button" className="button button-quiet" onClick={() => onPanel('arcs')}>
          Arcs
        </button>
        <button type="button" className={`button button-quiet know-button${store.knowledgeFresh > 0 ? ' has-fresh' : ''}`} onClick={() => onPanel('know')}>
          What you know
          {freshText(store.knowledgeFresh) ? <span className="fresh-badge">{freshText(store.knowledgeFresh)}</span> : null}
        </button>
        {town ? (
          <button type="button" className="button button-quiet" onClick={() => onPanel('shop')}>
            {town.kind === 'hamlet' ? `${town.name}: trader, notices, news` : `${town.name}: shop, forge, board, news`}
          </button>
        ) : null}
        {happening && happening.reached
          ? happening.options.map((o) => (
              <button key={`h${o.id}`} type="button" className={o.id === 'leave' ? 'button button-quiet' : 'button'} onClick={() => send({ t: 'happening', id: happening.id, choice: o.id })}>
                {o.label}
              </button>
            ))
          : null}
        {!sheet?.rest ? (
          <>
            <button type="button" className="button button-quiet" disabled={full} onClick={() => send({ t: 'rest', mode: 'plain' })}>
              Rest
            </button>
            <button type="button" className="button button-quiet" disabled={full} onClick={() => send({ t: 'rest', mode: 'meditate' })}>
              Meditate
            </button>
            {canPray ? (
              <button type="button" className="button button-quiet" disabled={full} onClick={() => send({ t: 'rest', mode: 'pray' })}>
                Pray
              </button>
            ) : null}
          </>
        ) : null}
        {spot ? (
          <button type="button" className="button button-quiet" title={`Search for ${spot.what}`} onClick={() => void gather()}>
            Gather {GATHER_NAMES[spot.material]}
          </button>
        ) : null}
        {dungeonHere ? (
          <button type="button" className="button" onClick={() => send({ t: 'enter' })}>
            Enter {dungeonHere.name}
          </button>
        ) : null}
        {atExit ? (
          <button type="button" className="button" onClick={() => send({ t: 'leave' })}>
            Climb out
          </button>
        ) : null}
        {piles.map((p) => (
          <button key={`p${p.id}`} type="button" className="button" onClick={() => send({ t: 'loot', kind: 'pile', id: p.id })}>
            Pick up what you dropped ({p.gold} gold, {p.items} items)
          </button>
        ))}
        {graves.map((g) => (
          <button key={`g${g.id}`} type="button" className="button" onClick={() => send({ t: 'loot', kind: 'grave', id: g.id })}>
            Search the body of {g.name}
          </button>
        ))}
        {chests.map((c) => (
          <button key={c.id} type="button" className="button" onClick={() => send({ t: 'chest', id: c.id })}>
            Open the {c.boss ? 'great ' : ''}chest
          </button>
        ))}
        {ground.map((g) => (
          <button key={`i${g.id}`} type="button" className="button button-quiet" onClick={() => send({ t: 'pickup', item: g.id })}>
            Pick up {g.name}
          </button>
        ))}
        {traders.map((a) => (
          <button key={`t${a.id}`} type="button" className="button button-quiet" onClick={() => send({ t: 'trade', a: 'open', with: a.id })}>
            Trade with {a.name}
          </button>
        ))}
        {fights.map((f) => (
          <button key={`f${f.id}`} type="button" className="button button-danger" onClick={() => send({ t: 'join', fight: f.id })}>
            Join the fight nearby
          </button>
        ))}
      </div>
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
                {a.fightId !== null ? ' · fighting' : ''}
                {me ? (a.plane !== me.plane ? (a.plane === WORLD ? ' · above ground' : ' · below ground') : ` · ${distanceText(me, a)}`) : ''}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const KIND_LABEL: Record<string, string> = {
  settlement: 'Settlement',
  dungeon: 'Dungeon',
  ruin: 'Ruin',
  landmark: 'Landmark',
  hamlet: 'Hamlet',
  farmstead: 'Farmstead',
  mill: 'Mill',
  camp: 'Camp',
  shrine: 'Shrine',
  watchtower: 'Watchtower',
  cave: 'Cave',
  wreck: 'Wreck',
  gallows: 'Gallows',
  stones: 'Standing stones',
};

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
                {store.holderOf(p.id) ? ` · ${store.holderOf(p.id)?.name}` : ''}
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
