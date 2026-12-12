// Phase 2 panels: character creation, the sheet (with level-up choices),
// the fight HUD, the rest timer, the shop and healer (and courier), and the
// trade window. Shared by the phone (bottom sheet) and desktop (side panel).
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.ts';
import { BASES, PROPS } from '../../rules/items.ts';
import { SKILLS, SKILL_NAMES, SKILL_USES, STATS, STAT_NAMES } from '../../rules/types.ts';
import type { Item, Stat } from '../../rules/types.ts';
import { fightView } from './overlays.ts';
import { chebyshev } from '../../rules/battlemap.ts';
import type { Adventurer, Sheet, WorldStore } from './store.ts';
import { ROLE_NAMES, errorText } from './store.ts';
import { BoardTab, ForgeTab, JobsList } from './town.tsx';
import { isMaterial, salvageYield } from '../../rules/crafting.ts';
import { isQuestItem } from '../../rules/items.ts';

type Send = (msg: Record<string, unknown>) => void;

const RARITY_CLASS: Record<string, string> = { common: '', uncommon: 'r-uncommon', rare: 'r-rare', legendary: 'r-legendary' };

function itemLine(i: Item): string {
  const b = BASES[i.base];
  const bits: string[] = [];
  if (b?.kind === 'weapon') bits.push(`1d${b.die}${b.range > 1 ? `, range ${b.range}` : b.thrown ? `, thrown ${b.thrown}` : ''}${b.twoHanded ? ', two hands' : ''}`);
  if (b?.kind === 'armour') bits.push(`+${b.guard} Guard${b.speed ? `, speed ${b.speed}` : ''}`);
  if (b?.kind === 'shield') bits.push(`+${b.guard} Guard`);
  for (const p of i.props) bits.push(PROPS[p.p].text(p.r));
  if (!i.banked) bits.push('unbanked');
  return bits.join(' · ');
}

// ---------------------------------------------------------------------------
// Creation.

interface CallingInfo {
  id: string;
  name: string;
  blurb: string;
  primary: string[];
  abilityName: string;
  abilityText: string;
  suggested: Record<Stat, number>;
  talents: Array<{ id: string; name: string; text: string }>;
}

export function CreateCharacter({ store, adv, onDone }: { store: WorldStore; adv: Adventurer; onDone: () => void }) {
  const [callings, setCallings] = useState<CallingInfo[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [calling, setCalling] = useState<string>('warrior');
  const [stats, setStats] = useState<Record<Stat, number>>({ might: 3, agility: 2, wits: 0, spirit: 1 });
  const [skills, setSkills] = useState<string[]>([]);
  const [talent, setTalent] = useState<string | null>(null);
  const [deathMode, setDeathMode] = useState<'normal' | 'hardcore' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api<{ callings: CallingInfo[] }>('GET', 'rules').then((r) => {
      if (r.status === 200 && r.data) setCallings(r.data.callings);
      else setLoadError(true);
    });
  }, []);

  const def = callings?.find((c) => c.id === calling) ?? null;
  const total = STATS.reduce((n, s) => n + stats[s], 0);
  const pick = (id: string) => {
    setCalling(id);
    const d = callings?.find((c) => c.id === id);
    if (d) setStats({ ...d.suggested });
    setTalent(null);
  };
  const step = (s: Stat, d: number) => setStats((st) => ({ ...st, [s]: Math.max(0, Math.min(3, st[s] + d)) }));
  const toggleSkill = (s: string) => setSkills((list) => (list.includes(s) ? list.filter((x) => x !== s) : list.length < 2 ? [...list, s] : list));
  const ready = total === 6 && skills.length === 2 && talent !== null && deathMode !== null;

  const submit = async () => {
    setBusy(true);
    setError(null);
    const r = await api('POST', `adventurers/${adv.id}/create`, { calling, stats, skills, talent, deathMode });
    setBusy(false);
    if (r.status === 200) {
      await store.loadSheet();
      onDone();
      return;
    }
    setError(r.data?.message ?? errorText(r.data?.error ?? ''));
  };

  if (loadError) return <p className="error">Could not load the callings. Check your connection and try again.</p>;
  if (!callings) return <p className="muted">Loading the callings...</p>;
  return (
    <div className="create-char">
      <h1>Make {adv.name}</h1>
      <p className="muted small">Choose a calling, spend 6 points across four stats (0 to 3 each), pick two skills and a first talent. The death mode cannot be changed later.</p>
      <h2>Calling</h2>
      <div className="calling-grid" role="radiogroup" aria-label="Calling">
        {callings.map((c) => (
          <button key={c.id} type="button" role="radio" aria-checked={c.id === calling} className={`calling-card${c.id === calling ? ' is-on' : ''}`} onClick={() => pick(c.id)}>
            <span className="calling-name">{c.name}</span>
            <span className="small muted">{c.blurb}</span>
          </button>
        ))}
      </div>
      {def ? (
        <p className="small">
          <strong>{def.abilityName}:</strong> {def.abilityText}
        </p>
      ) : null}
      <h2>
        Stats <span className={`points${total === 6 ? '' : ' points-off'}`}>{total} of 6 points</span>
      </h2>
      <div className="stat-grid">
        {STATS.map((s) => (
          <div key={s} className={`stat-row${def?.primary.includes(s) ? ' is-primary' : ''}`}>
            <span className="stat-name">{STAT_NAMES[s]}</span>
            <button type="button" className="step" aria-label={`Lower ${STAT_NAMES[s]}`} onClick={() => step(s, -1)} disabled={stats[s] === 0}>
              −
            </button>
            <span className="stat-value" aria-live="polite">
              {stats[s]}
            </span>
            <button type="button" className="step" aria-label={`Raise ${STAT_NAMES[s]}`} onClick={() => step(s, 1)} disabled={stats[s] === 3 || total >= 6}>
              +
            </button>
          </div>
        ))}
      </div>
      <p className="small muted">
        HP {10 + 2 * stats.might} · Guard before armour {10 + stats.agility}
      </p>
      <h2>Two skills</h2>
      <div className="chips">
        {SKILLS.map((s) => (
          <button key={s} type="button" className={`chip${skills.includes(s) ? ' is-on' : ''}`} aria-pressed={skills.includes(s)} onClick={() => toggleSkill(s)}>
            {SKILL_NAMES[s]} <span className="chip-note">{SKILL_USES[s]}</span>
          </button>
        ))}
      </div>
      <h2>First talent</h2>
      <div className="talent-grid">
        {def?.talents.map((t) => (
          <button key={t.id} type="button" className={`talent-card${talent === t.id ? ' is-on' : ''}`} aria-pressed={talent === t.id} onClick={() => setTalent(t.id)}>
            <span className="talent-name">{t.name}</span>
            <span className="small">{t.text}</span>
          </button>
        ))}
      </div>
      <h2>Death mode</h2>
      <div className="talent-grid">
        <button type="button" className={`talent-card${deathMode === 'normal' ? ' is-on' : ''}`} aria-pressed={deathMode === 'normal'} onClick={() => setDeathMode('normal')}>
          <span className="talent-name">Normal</span>
          <span className="small">Fall and you wake at your last settlement or shrine with half HP and a scar. What you had not banked is left where you fell.</span>
        </button>
        <button type="button" className={`talent-card is-danger${deathMode === 'hardcore' ? ' is-on' : ''}`} aria-pressed={deathMode === 'hardcore'} onClick={() => setDeathMode('hardcore')}>
          <span className="talent-name">Hardcore</span>
          <span className="small">Dead is dead. A grave marks the spot and anyone can take your gear.</span>
        </button>
      </div>
      <p className="error" role="alert">
        {error ?? ''}
      </p>
      <button type="button" className="button button-wide" disabled={!ready || busy} onClick={() => void submit()}>
        {busy ? 'Making...' : ready ? `Begin as a ${def?.name ?? ''}` : 'Choose everything above first'}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The sheet.

export function HpBar({ hp, max }: { hp: number; max: number }) {
  const f = Math.max(0, Math.min(1, hp / Math.max(1, max)));
  return (
    <span className="hpbar" role="meter" aria-valuemin={0} aria-valuemax={max} aria-valuenow={hp} aria-label="Hit points">
      <span className={`hpbar-fill${f <= 0.25 ? ' is-low' : f <= 0.5 ? ' is-mid' : ''}`} style={{ width: `${f * 100}%` }} />
      <span className="hpbar-text">
        {hp} / {max} HP
      </span>
    </span>
  );
}

export function LevelChoice({ store, sheet }: { store: WorldStore; sheet: Sheet }) {
  const [talent, setTalent] = useState<string | null>(null);
  const [stat, setStat] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const p = sheet.pending;
  if (!p) return null;
  const inFight = sheet.fightId !== null;
  const choose = async () => {
    const r = await api('POST', `adventurers/${sheet.id}/level`, p.stat ? { talent, stat } : { talent });
    if (r.status === 200) {
      setTalent(null);
      setStat(null);
      setError(null);
      await store.loadSheet();
    } else setError(r.data?.message ?? errorText(r.data?.error ?? ''));
  };
  return (
    <section className="level-choice" aria-label="Level-up choice">
      <h3>Level {p.level}: choose a talent{p.stat ? ' and a stat point' : ''}</h3>
      {inFight ? <p className="small muted">Finish the fight first. The choice will wait.</p> : null}
      <div className="talent-grid">
        {p.choices.map((t) => (
          <button key={t.id} type="button" className={`talent-card${talent === t.id ? ' is-on' : ''}`} aria-pressed={talent === t.id} disabled={inFight} onClick={() => setTalent(t.id)}>
            <span className="talent-name">{t.name}</span>
            <span className="small">{t.text}</span>
          </button>
        ))}
      </div>
      {p.stat ? (
        <div className="chips">
          {STATS.map((s) => (
            <button key={s} type="button" className={`chip${stat === s ? ' is-on' : ''}`} aria-pressed={stat === s} disabled={inFight || (sheet.baseStats?.[s] ?? 0) >= 6} onClick={() => setStat(s)}>
              +1 {STAT_NAMES[s]} ({sheet.baseStats?.[s] ?? '?'})
            </button>
          ))}
        </div>
      ) : null}
      <p className="error" role="alert">
        {error ?? ''}
      </p>
      <button type="button" className="button" disabled={inFight || !talent || (p.stat && !stat)} onClick={() => void choose()}>
        Take it
      </button>
    </section>
  );
}

export function SheetView({ store, send, onClose }: { store: WorldStore; send: Send; onClose: () => void }) {
  const sheet = store.sheet;
  const [error, setError] = useState<string | null>(null);
  if (!sheet) return <p className="muted">The sheet has not loaded yet.</p>;
  if (!sheet.created || !sheet.derived) return <p className="muted">{sheet.name} has not been created yet.</p>;
  const d = sheet.derived;
  const inFight = sheet.fightId !== null;
  const post = async (path: string, body: Record<string, unknown>) => {
    const r = await api('POST', `adventurers/${sheet.id}/${path}`, body);
    setError(r.status === 200 ? null : (r.data?.message ?? errorText(r.data?.error ?? '')));
    if (r.status === 200) await store.loadSheet();
  };
  const equipped = (sheet.items ?? []).filter((i) => i.slot !== null);
  const pack = (sheet.items ?? []).filter((i) => i.slot === null);
  return (
    <div className="sheet">
      <div className="sheet-head">
        <button type="button" className="button button-quiet" onClick={onClose}>
          Back
        </button>
        <h2>{sheet.name}</h2>
      </div>
      <p className="sheet-sub">
        Level {sheet.level} {sheet.callingName} · <span className={sheet.deathMode === 'hardcore' ? 'tag tag-danger' : 'tag'}>{sheet.deathMode === 'hardcore' ? 'Hardcore' : 'Normal death'}</span>
      </p>
      <HpBar hp={sheet.hp ?? 0} max={d.maxHp} />
      <p className="small muted">
        XP {sheet.xp}
        {sheet.xpForNext ? ` of ${sheet.xpForNext} for level ${(sheet.level ?? 1) + 1}` : ' (top level)'} · Gold {sheet.gold}
        {sheet.goldUnbanked ? ` + ${sheet.goldUnbanked} unbanked` : ''}
      </p>
      <LevelChoice store={store} sheet={sheet} />
      <div className="stat-boxes">
        {STATS.map((s) => (
          <div key={s} className="stat-box">
            <span className="stat-box-name">{STAT_NAMES[s]}</span>
            <span className="stat-box-value">{d.stats[s]}</span>
            {sheet.scars?.includes(s) ? <span className="scar">scarred</span> : null}
          </div>
        ))}
      </div>
      <dl className="facts">
        <dt>Guard</dt>
        <dd>
          {d.guard.total} <span className="muted small">(10 + {d.guard.agility} Agility + {d.guard.armour} armour + {d.guard.shield} shield{d.guard.talents ? ` + ${d.guard.talents} talents` : ''}{d.guard.items ? ` + ${d.guard.items} items` : ''})</span>
        </dd>
        <dt>Attack</dt>
        <dd>
          {d.attack.name}: +{d.attack.hit} to hit, {d.attack.dice.map((x) => `${x.n}d${x.d}`).join(' + ')} + {d.attack.damage}
          {d.attack.range > 1 ? `, range ${d.attack.range}` : ''}
        </dd>
        <dt>Speed</dt>
        <dd>{d.speed} tiles</dd>
        <dt>Initiative</dt>
        <dd>+{d.initiative}</dd>
        {d.soak ? (
          <>
            <dt>Soak</dt>
            <dd>{d.soak} less from each hit</dd>
          </>
        ) : null}
        {d.pool.max ? (
          <>
            <dt>Lay on Hands</dt>
            <dd>
              {d.pool.left} of {d.pool.max} HP in the pool
            </dd>
          </>
        ) : null}
        {d.aura ? (
          <>
            <dt>Aura</dt>
            <dd>+{d.aura} Guard to allies alongside</dd>
          </>
        ) : null}
        <dt>Skills</dt>
        <dd>{d.skills.map((s) => SKILL_NAMES[s as keyof typeof SKILL_NAMES]).join(', ')}</dd>
        <dt>Scars</dt>
        <dd>{sheet.scars?.length ? sheet.scars.map((s) => `-1 ${STAT_NAMES[s as Stat]}`).join(', ') : 'None'}</dd>
        <dt>Wakes at</dt>
        <dd>{sheet.safePlace ?? 'The start settlement'}</dd>
        <dt>Deeds</dt>
        <dd>
          {sheet.deeds?.fightsWon ?? 0} fights won, {sheet.deeds?.kills ?? 0} kills, {sheet.deeds?.discovered ?? 0} places found first
        </dd>
      </dl>
      <h3>Abilities</h3>
      <ul className="list">
        {(sheet.abilities ?? []).map((a) => (
          <li key={a.id}>
            <span className="list-main">
              <span className="list-title">
                {a.name} <span className="muted small">{a.id === 'lay_on_hands' ? `${a.uses} HP pool` : `${a.uses} per fight`}</span>
              </span>
              <span className="small muted">{a.text}</span>
            </span>
          </li>
        ))}
      </ul>
      <h3>Talents</h3>
      <ul className="list">
        {(sheet.talents ?? []).map((t) => (
          <li key={t.id}>
            <span className="list-main">
              <span className="list-title">
                {t.name} <span className="muted small">level {t.level ?? '?'}</span>
              </span>
              <span className="small muted">{t.text}</span>
            </span>
          </li>
        ))}
      </ul>
      <h3>Standing</h3>
      {(sheet.standing ?? []).length === 0 ? <p className="small muted">You have not dealt with any faction yet.</p> : null}
      <ul className="list">
        {(sheet.standing ?? []).map((s) => (
          <li key={s.factionId}>
            <span className="list-main">
              <span className="list-title">{s.name}</span>
              <span className="small muted">{s.label}</span>
            </span>
            <span className={`tag standing-${s.value < 0 ? 'bad' : s.value > 0 ? 'good' : 'none'}`}>{s.tier}</span>
          </li>
        ))}
      </ul>
      <h3>Jobs</h3>
      <JobsList jobs={sheet.jobs ?? []} />
      <h3>Equipped</h3>
      {equipped.length === 0 ? <p className="small muted">Nothing equipped.</p> : null}
      <ul className="list">
        {equipped.map((i) => (
          <li key={i.id}>
            <span className="slot-tag">{i.slot}</span>
            <span className="list-main">
              <span className={`list-title ${RARITY_CLASS[i.rarity]}`}>{i.name}</span>
              <span className="small muted">{itemLine(i)}</span>
              {i.lore ? <span className="small item-lore">{i.lore}</span> : null}
            </span>
            <button type="button" className="button button-quiet" disabled={inFight} onClick={() => void post('unequip', { item: i.id })}>
              Remove
            </button>
          </li>
        ))}
      </ul>
      <h3>Pack</h3>
      {pack.length === 0 ? <p className="small muted">Empty.</p> : null}
      <ul className="list">
        {pack.map((i) => {
          const kind = BASES[i.base]?.kind;
          return (
            <li key={i.id}>
              <span className="list-main">
                <span className={`list-title ${RARITY_CLASS[i.rarity]}`}>
                  {i.name}
                  {isMaterial(i.base) ? ` x${i.qty ?? 1}` : ''}
                </span>
                <span className="small muted">{isQuestItem(i.base) ? (i.base === 'arcrelic' ? 'For an arc: it stays with you' : 'For a job: it stays with you') : isMaterial(i.base) ? 'Crafting material' : itemLine(i)}</span>
                {i.lore ? <span className="small item-lore">{i.lore}</span> : null}
              </span>
              <span className="row-actions">
                {salvageYield(i) ? (
                  <button type="button" className="button button-quiet" disabled={inFight} onClick={() => void post('salvage', { item: i.id })}>
                    Salvage
                  </button>
                ) : null}
                {kind === 'potion' ? (
                  <button type="button" className="button button-quiet" disabled={inFight} onClick={() => void post('drink', { item: i.id })}>
                    Drink
                  </button>
                ) : kind && kind !== 'kit' && kind !== 'material' && kind !== 'quest' ? (
                  <button type="button" className="button button-quiet" disabled={inFight} onClick={() => void post('equip', { item: i.id })}>
                    Equip
                  </button>
                ) : null}
                {isQuestItem(i.base) ? null : (
                  <button type="button" className="button button-quiet" disabled={inFight} onClick={() => send({ t: 'drop', item: i.id })}>
                    Drop
                  </button>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="error" role="alert">
        {error ?? ''}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Rest.

export function RestBar({ store, send }: { store: WorldStore; send: Send }) {
  const rest = store.sheet?.rest;
  const [now, setNow] = useState(() => Date.now());
  const started = useMemo(() => (rest ? Date.now() - rest.elapsed : 0), [rest?.startedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!rest) return;
    const t = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(t);
  }, [rest]);
  if (!rest) return null;
  const elapsed = Math.max(0, now - started);
  const f = Math.min(1, elapsed / Math.max(1, rest.ms));
  const left = Math.max(0, Math.ceil((rest.ms - elapsed) / 1000));
  const hp = rest.startHp + Math.min(rest.missing, Math.floor(rest.missing * f));
  const how = rest.mode === 'plain' ? 'Resting' : `${rest.mode === 'pray' ? 'Praying' : 'Meditating'}${rest.passed ? ' (faster)' : ' (no luck: an ordinary rest)'}`;
  return (
    <div className="restbar" role="status">
      <div className="restbar-top">
        <span>
          {how}: {hp} HP, {left} s to full
        </span>
        <button type="button" className="button button-quiet" onClick={() => send({ t: 'stopRest' })}>
          Stop
        </button>
      </div>
      <span className="restbar-track">
        <span className="restbar-fill" style={{ width: `${f * 100}%` }} />
      </span>
    </div>
  );
}

/** A small rest timer for the always-visible readout (phone sheet handle). */
export function RestMini({ store }: { store: WorldStore }) {
  const rest = store.sheet?.rest;
  const [now, setNow] = useState(() => Date.now());
  const started = useMemo(() => (rest ? Date.now() - rest.elapsed : 0), [rest?.startedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!rest) return;
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, [rest]);
  if (!rest) return null;
  const elapsed = Math.max(0, now - started);
  const f = Math.min(1, elapsed / Math.max(1, rest.ms));
  const left = Math.max(0, Math.ceil((rest.ms - elapsed) / 1000));
  return (
    <span className="restmini" role="status">
      <span className="restmini-text">
        {rest.mode === 'plain' ? 'Resting' : rest.mode === 'pray' ? 'Praying' : 'Meditating'}: {left} s to full
      </span>
      <span className="restbar-track">
        <span className="restbar-fill" style={{ width: `${f * 100}%` }} />
      </span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// The fight HUD.

export function FightHud({ store, send, compact }: { store: WorldStore; send: Send; compact?: boolean }) {
  const view = fightView(store);
  const [fullLog, setFullLog] = useState(false);
  // End turn with the action unused asks once more (6 Dec 2026: Nick lost a
  // first fight by ending two turns without swinging). Keyed to the turn, so a
  // new turn always starts unconfirmed.
  const [confirmEnd, setConfirmEnd] = useState<string | null>(null);
  // The rarely used actions sit folded under "Other actions" (12 Dec 2026:
  // Nick found ten equal buttons bewildering, with End turn scrolled away).
  const [moreOpen, setMoreOpen] = useState(false);
  if (!view) return null;
  const { fight, meId, myTurn } = view;
  const me = fight.combatants.find((c) => c.id === meId);
  const turnC = fight.combatants.find((c) => c.id === fight.turn?.id);
  const ui = store.fightUi;
  const setUi = (u: typeof ui) => {
    store.fightUi = u;
    store.changed();
  };
  const acted = fight.turn?.acted ?? true;
  const turnKey = `${fight.round}:${fight.turn?.id ?? ''}`;
  // Every foe in reach gets its own button that attacks in one tap (6 Dec
  // 2026: Nick pressed Attack, saw nothing happen because it only armed a
  // "now tap a ringed foe" mode, and ended his turns). Tapping a ringed foe on
  // the map still works too.
  const reachable = view.targets.map((id) => fight.combatants.find((c) => c.id === id)).filter((c): c is NonNullable<typeof c> => !!c);
  const attackOne = (t: (typeof reachable)[number]) => {
    const far = !!(me && chebyshev(t.x, t.y, me.x, me.y) > 1);
    const melee = store.sheet?.derived?.attack.cat === 'melee';
    send({ t: 'fight', a: 'attack', target: t.id, ...(far && melee ? { thrown: true } : {}) });
  };
  const abilities = store.sheet?.abilities ?? [];
  const items = (me?.char?.items ?? []).filter((i) => i.base === 'potion' || (BASES[i.base]?.kind === 'weapon' && i.slot === null));
  const order = fight.order.map((id) => fight.combatants.find((c) => c.id === id)).filter((c): c is NonNullable<typeof c> => !!c);
  const pending = fight.pending.map((id) => fight.combatants.find((c) => c.id === id)).filter((c): c is NonNullable<typeof c> => !!c);
  const log = fight.log.slice(fullLog ? -40 : compact ? -3 : -12);
  const prompt =
    ui.mode === 'attack' ? 'Tap a foe ringed in red to attack.'
    : ui.mode === 'ability' ? (ui.target === 'tile' ? 'Tap a tile in the blue area.' : ui.target === 'self' ? '' : `Tap a ${ui.target === 'foe' ? 'foe' : 'friend'} to use it on.`)
    : ui.mode === 'help' ? 'Tap a friend next to you.'
    : ui.mode === 'stabilise' ? 'Tap a downed friend next to you.'
    : ui.mode === 'item' ? 'Tap yourself or a friend next to you.'
    : myTurn && !acted ? 'Pick one action. You can move (tap a lit tile on the map) before or after it.' : '';
  const moveLeft = fight.turn?.move ?? 0;
  const d = (text: string) => <span className="act-desc">{text}</span>;
  const someoneDown = fight.combatants.some((c) => c.side === 'hero' && c.status === 'down');
  const stabiliseButton = (
    <button type="button" className={`act${ui.mode === 'stabilise' ? ' is-on' : ''}`} onClick={() => setUi(ui.mode === 'stabilise' ? { mode: 'move' } : { mode: 'stabilise' })}>
      Stabilise
      {d('get a downed friend back up')}
    </button>
  );
  const endTurn = (
    <button
      type="button"
      className={`act act-end${acted ? ' act-primary' : confirmEnd === turnKey ? ' act-warn' : ''}`}
      onClick={() => {
        if (!acted && confirmEnd !== turnKey) {
          setConfirmEnd(turnKey);
          return;
        }
        setConfirmEnd(null);
        send({ t: 'fight', a: 'end' });
      }}
    >
      {!acted && confirmEnd === turnKey ? 'Skip your action? Tap again' : 'End turn'}
    </button>
  );
  return (
    <div className={`fight-hud${compact ? ' is-compact' : ''}`}>
      <div className="turn-strip" aria-label="Turn order">
        {order.map((c) => (
          <span key={c.id} className={`turn-chip side-${c.side}${c.id === fight.turn?.id ? ' is-now' : ''}${c.status !== 'up' ? ' is-out' : ''}${c.id === meId ? ' is-me' : ''}`}>
            <span className="turn-name">{c.name}</span>
            <span className="turn-hp">
              <span style={{ width: `${(100 * Math.max(0, c.hp)) / c.maxHp}%` }} />
            </span>
          </span>
        ))}
        {pending.map((c) => (
          <span key={c.id} className="turn-chip side-hero is-pending">
            <span className="turn-name">{c.name}</span>
            <span className="small">next round</span>
          </span>
        ))}
      </div>
      <div className="turn-head">
        <p className="turn-line" aria-live="polite">
          Round {fight.round} ·{' '}
          {myTurn ? (
            <strong className="turn-budget">
              {acted ? (
                <span className="budget-off">Action: used</span>
              ) : (
                <>
                  <span className="budget-on">Action: ready</span>
                  {' · '}
                  <span className={moveLeft > 0 ? 'budget-on' : 'budget-off'}>Move: {moveLeft > 0 ? `${moveLeft} left` : 'none left'}</span>
                </>
              )}
            </strong>
          ) : me?.status === 'down' ? (
            <strong className="danger">You are down. An ally can stabilise you.</strong>
          ) : me?.status === 'fled' ? (
            'You got away.'
          ) : (
            `${turnC?.name ?? 'Someone'} is acting...`
          )}
        </p>
        {myTurn ? endTurn : null}
      </div>
      {myTurn && acted ? (
        <p className="turn-done">
          Your turn is done: tap <strong>End turn</strong>.
          {moveLeft > 0 ? <span className="small muted"> You can still reposition first by tapping a lit tile on the map ({moveLeft} left), but you don't have to.</span> : null}
        </p>
      ) : null}
      {myTurn && !acted ? (
        <>
          {prompt ? <p className={ui.mode === 'move' ? 'small muted prompt' : 'prompt prompt-armed'}>{prompt}</p> : null}
          <div className="action-bar">
            {reachable.length > 0 ? (
              reachable.map((t) => (
                <button key={t.id} type="button" className="act act-primary" onClick={() => attackOne(t)}>
                  Attack {t.name}
                </button>
              ))
            ) : (
              <button type="button" className="act" disabled title="Nothing in reach: move closer first">
                Attack
                {d('nobody in reach: move closer')}
              </button>
            )}
            {abilities.map((a) => (
              <button
                key={a.id}
                type="button"
                className={`act act-ability${ui.mode === 'ability' && ui.ability === a.id ? ' is-on' : ''}`}
                disabled={(me?.uses?.[a.id as keyof typeof me.uses] ?? 0) <= 0}
                title={a.text}
                onClick={() => {
                  if (a.target === 'self') send({ t: 'fight', a: 'ability', ability: a.id });
                  else setUi(ui.mode === 'ability' && ui.ability === a.id ? { mode: 'move' } : { mode: 'ability', ability: a.id, target: a.target });
                }}
              >
                <span>
                  {a.name} <span className="act-uses">{me?.uses?.[a.id as keyof typeof me.uses] ?? 0}</span>
                </span>
                {d(a.text.split(/(?<=\.)\s/)[0].replace(/\.$/, ''))}
              </button>
            ))}
            {items
              .filter((i) => i.base === 'potion')
              .map((i) => (
                <button key={i.id} type="button" className={`act${ui.mode === 'item' && ui.item === i.id ? ' is-on' : ''}`} onClick={() => setUi(ui.mode === 'item' && ui.item === i.id ? { mode: 'move' } : { mode: 'item', item: i.id })}>
                  {i.name.replace(' healing potion', '').replace('Healing potion', 'Potion')}
                  {d('drink, or give to a friend')}
                </button>
              ))}
            {someoneDown ? stabiliseButton : null}
          </div>
          <button type="button" className="button button-quiet small more-toggle" aria-expanded={moreOpen} onClick={() => setMoreOpen((v) => !v)}>
            {moreOpen ? 'Fewer actions ▴' : 'Other actions ▾'}
          </button>
          {moreOpen ? (
            <div className="action-bar action-more">
              {items
                .filter((i) => i.base !== 'potion')
                .map((i) => (
                  <button key={i.id} type="button" className="act" onClick={() => send({ t: 'fight', a: 'item', item: i.id })}>
                    Draw {i.name}
                    {d('swap weapons')}
                  </button>
                ))}
              <button type="button" className="act" onClick={() => send({ t: 'fight', a: 'dash' })}>
                Dash
                {d(`move further this turn (+${store.sheet?.derived?.speed ?? 6})`)}
              </button>
              <button type="button" className="act" onClick={() => send({ t: 'fight', a: 'hide' })}>
                Hide
                {d('if it works, your next attack has advantage')}
              </button>
              <button type="button" className="act" onClick={() => send({ t: 'fight', a: 'brace' })}>
                Brace
                {d('+2 Guard until your next turn')}
              </button>
              <button type="button" className={`act${ui.mode === 'help' ? ' is-on' : ''}`} onClick={() => setUi(ui.mode === 'help' ? { mode: 'move' } : { mode: 'help' })}>
                Help
                {d('a friend next to you attacks with advantage')}
              </button>
              <button type="button" className="act act-warn" onClick={() => send({ t: 'fight', a: 'flee' })}>
                Flee
                {d('run (a check if foes are close)')}
              </button>
            </div>
          ) : null}
        </>
      ) : null}
      <div className="round-log" aria-label="Round log">
        {log.map((l) => (
          <p key={l.n} className={`log-${l.kind}`}>
            {l.kind === 'flavour' ? <em>{l.text}</em> : l.text}
            {l.dice?.map((dd, i) => (
              <span key={i} className={`dice dice-${dd.result ?? 'dmg'}`}>
                {dd.label} [{dd.rolls.join(', ')}]{dd.bonus ? ` ${dd.bonus > 0 ? '+' : '-'} ${Math.abs(dd.bonus)}` : ''} = {dd.total}
                {dd.vs !== undefined ? ` vs ${dd.vs}` : ''}
              </span>
            ))}
          </p>
        ))}
      </div>
      <button type="button" className="button button-quiet small" onClick={() => setFullLog((v) => !v)}>
        {fullLog ? 'Shorter log' : 'Full log'}
      </button>
    </div>
  );
}

export function FightEndCard({ store }: { store: WorldStore }) {
  const end = store.fightEnd;
  if (!end) return null;
  const title = end.status === 'won' ? 'Victory' : end.status === 'lost' ? 'Defeat' : 'Over';
  return (
    <div className="fight-end panel" role="dialog" aria-label="Fight over">
      <h2>{title}</h2>
      {end.results.map((r) => (
        <p key={r.advId}>{r.text}</p>
      ))}
      <button
        type="button"
        className="button"
        onClick={() => {
          store.fightEnd = null;
          store.changed();
        }}
      >
        Carry on
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shop, healer and courier.

export type ShopTab = 'buy' | 'sell' | 'healer' | 'forge' | 'board' | 'courier' | 'news';

interface CounterNpc {
  id: number;
  name: string;
  role: string;
}

interface ShopData {
  settlement: string;
  /** Phase 3b: what kind of place, and the services it offers (empty while burnt out). */
  kind?: string;
  services?: string[];
  gold: number;
  stock: Array<{ base: string; name: string; kind: string; price: number }>;
  sell: Array<{ id: number; name: string; rarity: string; price: number }>;
  healer: { healPrice: number; scarPrice: number; scars: string[]; hp: number; maxHp: number };
  /** Phase 3: who runs each counter, and whether it is open. */
  counters?: Record<'shop' | 'healer' | 'forge' | 'board', { open: boolean; message?: string; npc: CounterNpc | null }>;
  discounts?: { shop: number; healer: number; forge: number };
  /** Phase 4a: who holds this place, and how you stand with them. */
  faction?: { id: string; name: string; kind: string; value: number; tier: string } | null;
}

const TAB_COUNTER: Record<ShopTab, 'shop' | 'healer' | 'forge' | 'board' | null> = { buy: 'shop', sell: 'shop', healer: 'healer', forge: 'forge', board: 'board', courier: null, news: null };
/** Which service each tab needs (news needs none). */
const TAB_SERVICE: Record<ShopTab, string | null> = { buy: 'shop', sell: 'shop', healer: 'healer', forge: 'forge', board: 'board', courier: 'courier', news: null };

/** Phase 3b: today's news and rumours where you stand. */
function NewsView({ advId }: { advId: number }) {
  const [news, setNews] = useState<{ lines: string[]; place: { name: string } } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void api<{ lines: string[]; place: { name: string } }>('GET', `adventurers/${advId}/news`).then((r) => {
      if (r.status === 200 && r.data) setNews(r.data);
      else setError(r.data?.message ?? 'No news here.');
    });
  }, [advId]);
  if (error) return <p className="muted small">{error}</p>;
  if (!news) return <p className="muted small">Listening for news...</p>;
  return (
    <ul className="list news-list">
      {news.lines.map((l, i) => (
        <li key={i} className="news-line">
          {l}
        </li>
      ))}
    </ul>
  );
}

/** The person behind a counter, with a Talk button; or why it is shut. */
function Counter({ shop, tab, onTalk }: { shop: ShopData; tab: ShopTab; onTalk?: (npc: CounterNpc) => void }) {
  const key = TAB_COUNTER[tab];
  const c = key ? shop.counters?.[key] : undefined;
  if (!key || !c) return null;
  const off = key !== 'board' ? (shop.discounts?.[key] ?? 0) : 0;
  if (!c.open) return <p className="counter counter-shut">{c.message ?? 'Shut.'}</p>;
  return (
    <p className="counter">
      <span>
        {c.npc ? (
          <>
            Run by <strong>{c.npc.name}</strong> ({ROLE_NAMES[c.npc.role] ?? c.npc.role})
          </>
        ) : null}
        {off ? <span className="counter-off"> · {off}% off for you today</span> : null}
      </span>
      {c.npc && onTalk ? (
        <button type="button" className="button button-quiet" onClick={() => onTalk(c.npc as CounterNpc)}>
          Talk
        </button>
      ) : null}
    </p>
  );
}

export function ShopView({ store, onClose, initialTab, onTalk }: { store: WorldStore; onClose: () => void; initialTab?: ShopTab; onTalk?: (npc: CounterNpc) => void }) {
  const sheet = store.sheet;
  const [shop, setShop] = useState<ShopData | null>(null);
  const [tab, setTab] = useState<ShopTab>(initialTab ?? 'buy');
  const [error, setError] = useState<string | null>(null);
  const [recipients, setRecipients] = useState<Array<{ id: number; name: string; player: string }> | null>(null);
  const [to, setTo] = useState<number | null>(null);
  const [sendItems, setSendItems] = useState<number[]>([]);
  const [sendGold, setSendGold] = useState('0');
  const id = sheet?.id;
  const reload = async () => {
    if (!id) return;
    const r = await api<{ shop: ShopData }>('GET', `adventurers/${id}/shop`);
    if (r.status === 200 && r.data) setShop(r.data.shop);
    else setError(r.data?.message ?? errorText(r.data?.error ?? ''));
  };
  useEffect(() => {
    void reload();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (tab === 'courier' && !recipients) void api<{ recipients: Array<{ id: number; name: string; player: string }> }>('GET', 'recipients').then((r) => setRecipients(r.data?.recipients ?? []));
  }, [tab, recipients]);
  // Phase 3b: a tab for a service this place does not offer (or a burnt hamlet) falls back to the News.
  useEffect(() => {
    const need = TAB_SERVICE[tab];
    if (shop?.services && need !== null && !shop.services.includes(need)) setTab('news');
  }, [shop, tab]);
  const post = async (path: string, body: Record<string, unknown>) => {
    const r = await api('POST', `adventurers/${id}/${path}`, body);
    setError(r.status === 200 ? null : (r.data?.message ?? errorText(r.data?.error ?? '')));
    await reload();
    await store.loadSheet();
    return r.status === 200;
  };
  if (!shop) {
    return (
      <div className="shop">
        <div className="sheet-head">
          <button type="button" className="button button-quiet" onClick={onClose}>
            Back
          </button>
          <h2>Shop</h2>
        </div>
        <p className={error ? 'error' : 'muted'}>{error ?? 'Loading the shop...'}</p>
      </div>
    );
  }
  const goldOk = /^[0-9]{1,9}$/.test(sendGold);
  return (
    <div className="shop">
      <div className="sheet-head">
        <button type="button" className="button button-quiet" onClick={onClose}>
          Back
        </button>
        <h2>{shop.settlement}</h2>
      </div>
      {shop.faction ? (
        <p className="small muted town-holder">
          Held by {shop.faction.name}. You are <span className={`tag standing-${shop.faction.value < 0 ? 'bad' : shop.faction.value > 0 ? 'good' : 'none'}`}>{shop.faction.tier}</span> to them.
        </p>
      ) : null}
      <p className="small muted">You have {shop.gold} gold.</p>
      <div className="tabs" role="tablist">
        {(['buy', 'sell', 'healer', 'forge', 'board', 'courier', 'news'] as const)
          .filter((t) => TAB_SERVICE[t] === null || !shop.services || shop.services.includes(TAB_SERVICE[t] as string))
          .map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? 'is-on' : ''} onClick={() => setTab(t)}>
              {{ buy: 'Buy', sell: 'Sell', healer: 'Healer', forge: 'Forge', board: shop.kind === 'hamlet' ? 'Notices' : 'Quest board', courier: 'Courier', news: 'News' }[t]}
            </button>
          ))}
      </div>
      {shop.services && shop.services.length === 0 ? <p className="counter counter-shut">{shop.counters?.shop?.message ?? 'Nobody is trading here just now.'}</p> : null}
      {tab === 'news' && id ? <NewsView advId={id} /> : null}
      <Counter shop={shop} tab={tab} onTalk={onTalk} />
      {tab === 'buy' ? (
        <ul className="list">
          {shop.stock.map((s) => (
            <li key={s.base}>
              <span className="list-main">
                <span className="list-title">{s.name}</span>
                <span className="small muted">{itemLine({ id: 0, base: s.base, rarity: 'common', props: [], name: s.name, namedBy: 'base', slot: null, banked: true })}</span>
              </span>
              <button type="button" className="button button-quiet" disabled={shop.gold < s.price} onClick={() => void post('buy', { base: s.base })}>
                {s.price} g
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {tab === 'sell' ? (
        <ul className="list">
          {shop.sell.length === 0 ? <li className="muted small">Nothing in your pack to sell (equipped gear has to come off first).</li> : null}
          {shop.sell.map((s) => (
            <li key={s.id}>
              <span className={`list-main list-title ${RARITY_CLASS[s.rarity]}`}>{s.name}</span>
              <button type="button" className="button button-quiet" onClick={() => void post('sell', { item: s.id })}>
                Sell {s.price} g
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {tab === 'healer' ? (
        <div className="healer">
          <p>
            The healer patches you up at once, safely: {shop.healer.healPrice} gold. ({shop.healer.hp} of {shop.healer.maxHp} HP now.)
          </p>
          <button type="button" className="button" disabled={shop.gold < shop.healer.healPrice || shop.healer.hp >= shop.healer.maxHp} onClick={() => void post('heal', {})}>
            Heal fully
          </button>
          <p className="small muted">Resting in a settlement is free and never interrupted, just slower.</p>
          <h3>Scars</h3>
          {shop.healer.scars.length === 0 ? <p className="small muted">No scars.</p> : null}
          {shop.healer.scars.map((s, i) => (
            <p key={`${s}${i}`}>
              -1 {STAT_NAMES[s as Stat]}{' '}
              <button type="button" className="button button-quiet" disabled={shop.gold < shop.healer.scarPrice} onClick={() => void post('scar', { stat: s })}>
                Remove for {shop.healer.scarPrice} g
              </button>
            </p>
          ))}
        </div>
      ) : null}
      {tab === 'forge' && id ? <ForgeTab store={store} advId={id} /> : null}
      {tab === 'board' && id ? <BoardTab store={store} advId={id} onChanged={() => void reload()} /> : null}
      {tab === 'courier' ? (
        <div className="courier">
          <p className="small muted">Send items or gold to anyone. It arrives when they next walk into a settlement. The courier takes a small fee.</p>
          <label className="field">
            <span>To</span>
            <select value={to ?? ''} onChange={(e) => setTo(e.target.value ? Number(e.target.value) : null)}>
              <option value="">Choose an adventurer</option>
              {(recipients ?? []).filter((r) => r.id !== id).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.player})
                </option>
              ))}
            </select>
          </label>
          <ul className="list">
            {(sheet?.items ?? []).filter((i) => i.slot === null).map((i) => (
              <li key={i.id}>
                <label className="check">
                  <input type="checkbox" checked={sendItems.includes(i.id)} onChange={(e) => setSendItems((l) => (e.target.checked ? [...l, i.id] : l.filter((x) => x !== i.id)))} />
                  <span className={RARITY_CLASS[i.rarity]}>{i.name}</span>
                </label>
              </li>
            ))}
          </ul>
          <label className="field">
            <span>Gold</span>
            <input inputMode="numeric" value={sendGold} onChange={(e) => setSendGold(e.target.value)} />
          </label>
          <button
            type="button"
            className="button"
            disabled={to === null || !goldOk || (sendItems.length === 0 && Number(sendGold) === 0)}
            onClick={() =>
              void post('courier', { to, items: sendItems, gold: Number(sendGold) }).then((ok) => {
                if (ok) {
                  setSendItems([]);
                  setSendGold('0');
                }
              })
            }
          >
            Send
          </button>
        </div>
      ) : null}
      <p className="error" role="alert">
        {error ?? ''}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The trade window.

export function TradeView({ store, send }: { store: WorldStore; send: Send }) {
  const t = store.trade;
  const [gold, setGold] = useState('0');
  if (!t || store.myAdvId === null) return null;
  const mine = t.sides.find((s) => s.advId === store.myAdvId) ?? t.sides[0];
  const theirs = t.sides.find((s) => s.advId !== store.myAdvId) ?? t.sides[1];
  const pack = (store.sheet?.items ?? []).filter((i) => i.slot === null);
  const offered = new Set(mine.items.map((i) => i.id));
  const update = (items: number[], g: number) => send({ t: 'trade', a: 'offer', items, gold: g });
  const goldOk = /^[0-9]{1,9}$/.test(gold);
  return (
    <div className="trade" role="dialog" aria-label="Trade">
      <div className="sheet-head">
        <h2>Trade with {theirs.name ?? 'someone'}</h2>
      </div>
      <div className="trade-cols">
        <section className={`trade-side${mine.accepted ? ' is-accepted' : ''}`}>
          <h3>You give {mine.accepted ? <span className="tag">Accepted</span> : null}</h3>
          <ul className="list">
            {pack.map((i) => (
              <li key={i.id}>
                <label className="check">
                  <input type="checkbox" checked={offered.has(i.id)} onChange={(e) => update(e.target.checked ? [...offered, i.id] : [...offered].filter((x) => x !== i.id), mine.gold)} />
                  <span className={RARITY_CLASS[i.rarity]}>{i.name}</span>
                </label>
              </li>
            ))}
          </ul>
          <label className="field field-inline">
            <span>Gold</span>
            <input inputMode="numeric" value={gold} onChange={(e) => setGold(e.target.value)} />
            <button type="button" className="button button-quiet" disabled={!goldOk} onClick={() => update([...offered], Number(gold))}>
              Set
            </button>
          </label>
          <p className="small muted">Offering {mine.gold} gold.</p>
        </section>
        <section className={`trade-side${theirs.accepted ? ' is-accepted' : ''}`}>
          <h3>You get {theirs.accepted ? <span className="tag">Accepted</span> : null}</h3>
          {theirs.items.length === 0 && theirs.gold === 0 ? <p className="small muted">Nothing offered yet.</p> : null}
          <ul className="list">
            {theirs.items.map((i) => (
              <li key={i.id}>
                <span className="list-main">
                  <span className={`list-title ${RARITY_CLASS[i.rarity]}`}>{i.name}</span>
                  <span className="small muted">{itemLine({ ...i, banked: true })}</span>
                </span>
              </li>
            ))}
          </ul>
          {theirs.gold ? <p>{theirs.gold} gold</p> : null}
        </section>
      </div>
      <p className="small muted">Any change to either side clears both Accepts. Walking apart cancels the trade.</p>
      <div className="row-actions">
        <button type="button" className="button" disabled={mine.accepted} onClick={() => send({ t: 'trade', a: 'accept' })}>
          {mine.accepted ? 'Waiting for them' : 'Accept'}
        </button>
        <button type="button" className="button button-quiet" onClick={() => send({ t: 'trade', a: 'cancel' })}>
          Cancel
        </button>
      </div>
    </div>
  );
}
