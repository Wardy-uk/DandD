// The settlement forge and quest board screens, and the active jobs list.
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { ESSENCE, craftCost, isMaterial, salvageYield, targetRarity } from '../../rules/crafting.ts';
import type { MaterialId } from '../../rules/crafting.ts';
import type { Job } from '../../rules/jobs.ts';
import { BASES, PROPS } from '../../rules/items.ts';
import { CRAFT_DC, MAX_JOBS } from '../../rules/tuning.ts';
import type { Item } from '../../rules/types.ts';
import type { WorldStore } from './store.ts';
import { errorText } from './store.ts';

export interface Wanted {
  id: number;
  placeId: string;
  placeName: string | null;
  bounty: number;
  since: string;
  clearsAt: string;
}

export interface TakenJob {
  id: number;
  job: Job;
  progress: number;
  resolved: boolean;
  share: number;
  itemId: number | null;
  takenAt: string;
}

const MAT_NAME = (m: string) => BASES[m]?.name ?? m;

function totals(items: Item[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of items) if (isMaterial(i.base)) out[i.base] = (out[i.base] ?? 0) + (i.qty ?? 1);
  return out;
}

function costText(materials: Partial<Record<MaterialId, number>>, gold: number): string {
  const parts = Object.entries(materials).filter(([, n]) => n).map(([m, n]) => `${n} ${MAT_NAME(m)}`);
  parts.push(`${gold} gold`);
  return parts.join(', ');
}

export function jobProgress(t: TakenJob): string {
  const j = t.job;
  if (j.type === 'bounty') return `${t.progress} of ${j.target.count} killed`;
  if (j.type === 'clear') return t.resolved ? (t.share >= 1 ? 'Done: turn it in' : 'Someone got there first: turn it in for a share') : `Kill the master of ${j.target.dungeonName}`;
  if (j.type === 'delivery') return `Carry the parcel to ${j.target.destName}`;
  return `Bring ${j.target.amount} ${MAT_NAME(j.target.material as string).toLowerCase()}`;
}

export function JobsList({ jobs }: { jobs: TakenJob[] }) {
  if (jobs.length === 0) return <p className="small muted">No jobs. Quest boards are in the settlements.</p>;
  return (
    <ul className="list">
      {jobs.map((t) => (
        <li key={t.id}>
          <span className="list-main">
            <span className="list-title">{t.job.title}</span>
            <span className="small muted">
              {jobProgress(t)} · from {t.job.boardName}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

export function BoardTab({ store, advId, onChanged }: { store: WorldStore; advId: number; onChanged: () => void }) {
  const [board, setBoard] = useState<{ settlement: { name: string }; jobs: Job[]; taken: string[]; active: TakenJob[]; wanted?: Wanted[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    const r = await api<{ settlement: { name: string }; jobs: Job[]; taken: string[]; active: TakenJob[]; wanted?: Wanted[] }>('GET', `adventurers/${advId}/board`);
    if (r.status === 200 && r.data) setBoard(r.data);
    else setError(r.data?.message ?? errorText(r.data?.error ?? ''));
  };
  useEffect(() => {
    void load();
  }, [advId]); // eslint-disable-line react-hooks/exhaustive-deps
  const post = async (path: string, body?: Record<string, unknown>) => {
    const r = await api('POST', `adventurers/${advId}/${path}`, body ?? {});
    setError(r.status === 200 ? null : (r.data?.message ?? errorText(r.data?.error ?? '')));
    await load();
    await store.loadSheet();
    onChanged();
  };
  if (!board) return <p className={error ? 'error' : 'muted'}>{error ?? 'Reading the board...'}</p>;
  const full = board.active.length >= MAX_JOBS;
  return (
    <div className="board">
      <p className="small muted">
        Pinned to the board at {board.settlement.name} today. You carry {board.active.length} of {MAX_JOBS} jobs.
      </p>
      <ul className="list job-list">
        {board.jobs.map((j) => {
          const taken = board.taken.includes(j.id);
          return (
            <li key={j.id} className="job">
              <span className="list-main">
                <span className="list-title">
                  <span className={`job-type job-${j.type}`}>{j.type}</span> {j.title}
                </span>
                <span className="small">{j.text}</span>
                <span className="small muted">
                  Reward: {j.reward.gold} gold, {j.reward.xp} XP{j.reward.item ? ', and an item' : ''}
                </span>
              </span>
              <button type="button" className="button button-quiet" disabled={taken || full} onClick={() => void post('jobs', { job: j.id })}>
                {taken ? 'Taken' : 'Take'}
              </button>
            </li>
          );
        })}
      </ul>
      {board.wanted && board.wanted.length ? (
        <>
          <h3>Bounties on you</h3>
          <ul className="list">
            {board.wanted.map((w) => (
              <li key={w.id}>
                <span className="list-main">
                  <span className="list-title">Wanted in {w.placeName ?? 'another settlement'}</span>
                  <span className="small muted">
                    {w.bounty} gold, or wait until {new Date(w.clearsAt).toLocaleDateString()}
                  </span>
                </span>
                <button type="button" className="button button-quiet" onClick={() => void post('bounty', { wanted: w.id })}>
                  Pay {w.bounty} g
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <h3>Your jobs</h3>
      {board.active.length === 0 ? <p className="small muted">None yet.</p> : null}
      <ul className="list">
        {board.active.map((t) => (
          <li key={t.id}>
            <span className="list-main">
              <span className="list-title">{t.job.title}</span>
              <span className="small muted">{jobProgress(t)}</span>
            </span>
            <span className="row-actions">
              <button type="button" className="button button-quiet" onClick={() => void post(`jobs/${t.id}/turnin`)}>
                Turn in
              </button>
              <button type="button" className="button button-quiet" onClick={() => void post(`jobs/${t.id}/abandon`)}>
                Abandon
              </button>
            </span>
          </li>
        ))}
      </ul>
      <p className="error" role="alert">
        {error ?? ''}
      </p>
    </div>
  );
}

type Op = 'combine' | 'upgrade' | 'reforge';

export function ForgeTab({ store, advId }: { store: WorldStore; advId: number }) {
  const items = store.sheet?.items ?? [];
  const gear = items.filter((i) => i.slot === null && !isMaterial(i.base) && BASES[i.base] && ['weapon', 'armour', 'shield', 'trinket'].includes(BASES[i.base].kind));
  const [op, setOp] = useState<Op>('upgrade');
  const [itemId, setItemId] = useState<number | null>(gear[0]?.id ?? null);
  const [otherId, setOtherId] = useState<number | null>(null);
  const [prop, setProp] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const item = gear.find((i) => i.id === itemId) ?? null;
  const donors = item ? gear.filter((i) => i.id !== item.id && i.base === item.base) : [];
  const other = donors.find((i) => i.id === otherId) ?? null;
  const have = totals(items);
  const cost = item ? craftCost(item, op) : null;
  const enough = cost ? Object.entries(cost.materials).every(([m, n]) => (have[m] ?? 0) >= (n ?? 0)) && (store.sheet?.gold ?? 0) + (store.sheet?.goldUnbanked ?? 0) >= cost.gold : false;
  const propsFrom = op === 'combine' ? (other?.props ?? []) : op === 'reforge' ? (item?.props ?? []) : [];
  const ready = !!item && enough && (op === 'upgrade' || (prop !== null && (op === 'reforge' || other !== null)));
  const go = async () => {
    if (!item) return;
    const body: Record<string, unknown> = { op, item: item.id };
    if (op === 'combine') body.other = otherId;
    if (op !== 'upgrade') body.prop = prop;
    const r = await api('POST', `adventurers/${advId}/forge`, body);
    setError(r.status === 200 ? null : (r.data?.message ?? errorText(r.data?.error ?? '')));
    await store.loadSheet();
  };
  return (
    <div className="forge">
      <p className="small muted">
        Salvage loot into materials from your sheet (anywhere). Here at the forge, a Craft check (d20 + Wits + Craft) decides each job. A failure never breaks the item: it costs half the materials and the gold.
      </p>
      <div className="mat-row">
        {Object.keys(have).length === 0 ? <span className="small muted">No materials yet.</span> : null}
        {Object.entries(have).map(([m, n]) => (
          <span key={m} className="tag">
            {MAT_NAME(m)} x{n}
          </span>
        ))}
      </div>
      <div className="tabs" role="radiogroup" aria-label="Forge work">
        {(['upgrade', 'combine', 'reforge'] as Op[]).map((o) => (
          <button key={o} type="button" role="radio" aria-checked={op === o} className={op === o ? 'is-on' : ''} onClick={() => (setOp(o), setProp(null), setOtherId(null))}>
            {o === 'upgrade' ? 'Upgrade' : o === 'combine' ? 'Combine' : 'Reforge'}
          </button>
        ))}
      </div>
      <label className="field">
        <span>Item</span>
        <select value={itemId ?? ''} onChange={(e) => (setItemId(e.target.value ? Number(e.target.value) : null), setOtherId(null), setProp(null))}>
          <option value="">Choose from your pack</option>
          {gear.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name} ({i.rarity}{i.props.length ? `: ${i.props.map((p) => PROPS[p.p].name).join(', ')}` : ''})
            </option>
          ))}
        </select>
      </label>
      {op === 'combine' && item ? (
        <label className="field">
          <span>Sacrifice (same kind)</span>
          <select value={otherId ?? ''} onChange={(e) => (setOtherId(e.target.value ? Number(e.target.value) : null), setProp(null))}>
            <option value="">{donors.length ? 'Choose the one to break up' : 'You have no other of the same kind'}</option>
            {donors.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name} ({i.rarity})
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {propsFrom.length ? (
        <div className="chips">
          {propsFrom.map((p, i) => (
            <button key={`${p.p}${i}`} type="button" className={`chip${prop === i ? ' is-on' : ''}`} aria-pressed={prop === i} onClick={() => setProp(i)}>
              {op === 'combine' ? 'Move ' : 'Re-roll '}
              {PROPS[p.p].name} {p.r}
              <span className="chip-note">{PROPS[p.p].text(p.r)}</span>
            </button>
          ))}
        </div>
      ) : op !== 'upgrade' && item ? (
        <p className="small muted">{op === 'reforge' ? 'This item has no property to re-roll.' : 'Pick the item to sacrifice first.'}</p>
      ) : null}
      {item && cost ? (
        <p className="small">
          Cost: {costText(cost.materials, cost.gold)}. Difficulty {CRAFT_DC[targetRarity(item, op)]}.
          {op === 'upgrade' && targetRarity(item, op) === 'legendary' ? ' Needs a boss heart.' : ''}
        </p>
      ) : null}
      {item && salvageYield(item) ? (
        <p className="small muted">
          Salvaging it instead would give {Object.entries(salvageYield(item) ?? {}).map(([m, n]) => `${n} ${MAT_NAME(m).toLowerCase()}`).join(', ')} ({MAT_NAME(ESSENCE[item.rarity]).toLowerCase()} by rarity).
        </p>
      ) : null}
      <button type="button" className="button" disabled={!ready} onClick={() => void go()}>
        {enough || !item ? 'Work the forge' : 'Not enough materials or gold'}
      </button>
      <p className="error" role="alert">
        {error ?? ''}
      </p>
    </div>
  );
}
