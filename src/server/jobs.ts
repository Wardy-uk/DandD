// The quest board on the live world. Boards come from the pure generator
// (src/rules/jobs.ts) and today's date; this module stores taken jobs,
// counts progress (only after you accept), resolves shared Clear jobs for
// everyone holding them, and pays out on turn-in in one transaction.
import { dayOf, generateBoard } from '../rules/jobs.ts';
import type { Job } from '../rules/jobs.ts';
import { lootItem } from '../rules/items.ts';
import type { FightState } from '../rules/fight.ts';
import { MONSTERS, bandFor } from '../rules/monsters.ts';
import { JOB_FIRST_SHARE, MAX_JOBS } from '../rules/tuning.ts';
import { STANDING_EVENTS } from '../rules/factions.ts';
import { regionDanger } from '../world/regions.ts';
import { regionOfTile } from '../world/tiles.ts';
import { insertItem, loadItems } from './characters.ts';
import { tx } from './db.ts';
import { placeOfPlane } from './dungeons.ts';
import type { Adv, Game, Result } from './game.ts';

export interface TakenJob {
  id: number;
  job: Job;
  progress: number;
  resolved: boolean;
  share: number;
  itemId: number | null;
  takenAt: string;
}

interface Row {
  id: number;
  adventurer_id: number;
  spec: string;
  progress: number;
  resolved_at: string | null;
  share: number;
  item_id: number | null;
  taken_at: string;
}

export class JobManager {
  private game: Game;

  constructor(game: Game) {
    this.game = game;
  }

  private day(): number {
    return dayOf(this.game.ctx.clock().getTime());
  }

  /** Today's board for the settlement an adventurer stands in. */
  boardAt(a: Adv): { settlement: { id: string; name: string }; day: number; jobs: Job[] } | null {
    const s = this.game.settlementAt(a);
    if (!s) return null;
    const rx = regionOfTile(s.x);
    const ry = regionOfTile(s.y);
    const danger = regionDanger(rx, ry);
    const places = this.game.discoveredPlaces();
    const allPlaces = this.game.ctx.db.prepare("SELECT id, name, x, y, kind FROM places WHERE kind = 'dungeon'").all() as Array<{ id: string; name: string; x: number; y: number }>;
    const band = bandFor(danger);
    const day = this.day();
    const jobs = generateBoard({
      seed: this.game.seed,
      settlement: { id: s.id, name: s.name, x: s.x, y: s.y, rx, ry },
      danger,
      day,
      monsters: Object.values(MONSTERS).filter((m) => m.band === band && !m.boss).map((m) => m.id),
      dungeons: allPlaces.filter((p) => Math.abs(regionOfTile(p.x) - rx) <= 1 && Math.abs(regionOfTile(p.y) - ry) <= 1).sort((a, b) => a.id.localeCompare(b.id)),
      destinations: places.filter((p) => p.kind === 'settlement' && p.id !== s.id).map((p) => ({ id: p.id, name: p.name, x: p.x, y: p.y })).sort((a, b) => a.id.localeCompare(b.id)),
      small: s.kind === 'hamlet',
    });
    // Phase 3b: a band marching on a hamlet near here, and revenge for a raid near here.
    return { settlement: { id: s.id, name: s.name }, day, jobs: [...jobs, ...this.game.living.boardJobs(s, day)] };
  }

  private fromRow(r: Row): TakenJob {
    return { id: r.id, job: JSON.parse(r.spec) as Job, progress: r.progress, resolved: r.resolved_at !== null, share: r.share, itemId: r.item_id, takenAt: r.taken_at };
  }

  /** An adventurer's active jobs. */
  list(advId: number): TakenJob[] {
    const rows = this.game.ctx.db.prepare('SELECT * FROM jobs_taken WHERE adventurer_id = ? AND done_at IS NULL AND abandoned_at IS NULL ORDER BY id').all(advId) as unknown as Row[];
    return rows.map((r) => this.fromRow(r));
  }

  takenToday(advId: number): string[] {
    return (this.game.ctx.db.prepare('SELECT job_id FROM jobs_taken WHERE adventurer_id = ?').all(advId) as Array<{ job_id: string }>).map((r) => r.job_id);
  }

  take(advId: number, jobId: unknown): Result<{ taken: TakenJob }> {
    const a = this.game.adv(advId);
    if (!a || !a.char) return { ok: false, error: 'create_first' };
    if (a.fightId !== null) return { ok: false, error: 'in_fight' };
    if (typeof jobId !== 'string' || jobId.length > 64) return { ok: false, error: 'invalid_job' };
    const board = this.boardAt(a);
    if (!board) return { ok: false, error: 'not_in_settlement' };
    const job = board.jobs.find((j) => j.id === jobId);
    if (!job) return { ok: false, error: 'not_on_board', message: 'That job is not on this board today.' };
    const db = this.game.ctx.db;
    try {
      let row = 0;
      tx(db, () => {
        const active = (db.prepare('SELECT COUNT(*) AS n FROM jobs_taken WHERE adventurer_id = ? AND done_at IS NULL AND abandoned_at IS NULL').get(a.id) as { n: number }).n;
        if (Number(active) >= MAX_JOBS) throw new Error('too_many_jobs');
        // Phase 3b: a band (or a raid's revenge) is posted on many boards and every day: one job per target per player.
        if (job.target.bandId !== undefined || job.target.raidId !== undefined) {
          const held = db
            .prepare('SELECT t.spec FROM jobs_taken t JOIN adventurers x ON x.id = t.adventurer_id WHERE x.player_id = ? AND t.done_at IS NULL AND t.abandoned_at IS NULL')
            .all(a.playerId) as Array<{ spec: string }>;
          for (const h of held) {
            const tg = (JSON.parse(h.spec) as Job).target;
            if ((job.target.bandId !== undefined && tg.bandId === job.target.bandId) || (job.target.raidId !== undefined && tg.raidId === job.target.raidId)) throw new Error('duplicate_target');
          }
        }
        let itemId: number | null = null;
        if (job.type === 'delivery') {
          const parcel = insertItem(db, { base: 'questparcel', rarity: 'common', props: [], name: `Sealed parcel for ${job.target.destName}`, namedBy: 'base' }, 'adventurer', a.id, null, false, this.game.ctx.clock().toISOString());
          itemId = parcel.id;
        }
        row = Number(
          db.prepare('INSERT INTO jobs_taken (adventurer_id, job_id, type, spec, progress, share, item_id, taken_at) VALUES (?, ?, ?, ?, 0, 1, ?, ?)').run(a.id, job.id, job.type, JSON.stringify(job), itemId, this.game.ctx.clock().toISOString()).lastInsertRowid,
        );
      });
      if (a.char) a.char.items = loadItems(db, 'adventurer', a.id);
      this.game.sendSheet(a);
      const taken = this.list(a.id).find((t) => t.id === row) as TakenJob;
      return { ok: true, taken };
    } catch (err) {
      const m = err instanceof Error ? err.message : '';
      if (m === 'too_many_jobs') return { ok: false, error: 'too_many_jobs', message: `You can carry ${MAX_JOBS} jobs at a time.` };
      if (m === 'duplicate_target') return { ok: false, error: 'duplicate_target', message: 'You already hold a job on that.' };
      return { ok: false, error: 'already_taken' };
    }
  }

  abandon(advId: number, takenId: number): Result {
    const a = this.game.adv(advId);
    if (!a) return { ok: false, error: 'unknown_adventurer' };
    const t = this.list(advId).find((x) => x.id === takenId);
    if (!t) return { ok: false, error: 'no_such_job' };
    const db = this.game.ctx.db;
    tx(db, () => {
      db.prepare('UPDATE jobs_taken SET abandoned_at = ? WHERE id = ? AND done_at IS NULL AND abandoned_at IS NULL').run(this.game.ctx.clock().toISOString(), t.id);
      if (t.itemId !== null) {
        db.prepare('DELETE FROM ground WHERE item_id = ?').run(t.itemId);
        db.prepare('DELETE FROM items WHERE id = ?').run(t.itemId);
      }
    });
    if (a.char) a.char.items = loadItems(db, 'adventurer', a.id);
    const board = this.game.placeInfo(t.job.board);
    this.game.chronicle.write('job_failed', board?.x ?? a.x, board?.y ?? a.y, t.job.board, `${a.name} gave up on work posted at ${t.job.boardName}.`, [{ kind: 'adv', ref: String(a.id) }]);
    this.game.sendSheet(a);
    return { ok: true };
  }

  /** Turns a finished job in at the right board. One transaction: never twice. */
  turnIn(advId: number, takenId: number): Result<{ gold: number; xp: number; item: string | null }> {
    const a = this.game.adv(advId);
    if (!a || !a.char) return { ok: false, error: 'create_first' };
    if (a.fightId !== null) return { ok: false, error: 'in_fight' };
    const t = this.list(advId).find((x) => x.id === takenId);
    if (!t) return { ok: false, error: 'no_such_job' };
    const here = this.game.settlementAt(a);
    const job = t.job;
    const at = job.type === 'delivery' ? job.target.destId : job.board;
    if (!here || here.id !== at) return { ok: false, error: 'wrong_board', message: job.type === 'delivery' ? `Deliver it at ${job.target.destName}.` : `Turn it in at ${job.boardName}.` };
    if (job.type === 'bounty' && t.progress < (job.target.count ?? 0)) return { ok: false, error: 'not_done', message: `${t.progress} of ${job.target.count} so far.` };
    if (job.type === 'clear' && !t.resolved) return { ok: false, error: 'not_done', message: job.target.bandId !== undefined ? `${job.target.bandName ?? 'The band'} still march.` : `The master of ${job.target.dungeonName} still lives.` };
    if (job.type === 'gather') {
      const have = this.game.forge.totals(a.char)[job.target.material as keyof ReturnType<Game['forge']['totals']>] ?? 0;
      if (have < (job.target.amount ?? 0)) return { ok: false, error: 'not_done', message: `You have ${have} of ${job.target.amount}.` };
    }
    const share = job.type === 'clear' ? t.share : 1;
    const gold = Math.round(job.reward.gold * share);
    const xp = Math.round(job.reward.xp * share);
    const giveItem = job.reward.item && share >= 1;
    const db = this.game.ctx.db;
    let itemName: string | null = null;
    try {
      tx(db, () => {
        const r = db.prepare('UPDATE jobs_taken SET done_at = ? WHERE id = ? AND adventurer_id = ? AND done_at IS NULL AND abandoned_at IS NULL').run(this.game.ctx.clock().toISOString(), t.id, a.id);
        if (Number(r.changes) !== 1) throw new Error('done');
        if (job.type === 'delivery') {
          const gone = db.prepare("DELETE FROM items WHERE id = ? AND holder = 'adventurer' AND holder_id = ?").run(t.itemId, a.id);
          if (Number(gone.changes) !== 1) throw new Error('no_parcel');
        }
        if (job.type === 'gather') this.game.forge.takeMaterials(a, { [job.target.material as string]: job.target.amount ?? 0 });
        a.gold += gold;
        if (giveItem) {
          const spec = lootItem(this.game.rng, job.danger);
          itemName = spec.name;
          insertItem(db, spec, 'adventurer', a.id, null, true, this.game.ctx.clock().toISOString());
        }
        this.game.saveChar(a);
      });
    } catch (err) {
      const m = err instanceof Error ? err.message : '';
      if (a.char) a.char.items = loadItems(db, 'adventurer', a.id);
      if (m === 'no_parcel') return { ok: false, error: 'no_parcel', message: 'You do not have the parcel. If you fell, it is where you fell.' };
      if (m === 'not_enough_materials') return { ok: false, error: 'not_done' };
      return { ok: false, error: 'already_done' };
    }
    a.char.items = loadItems(db, 'adventurer', a.id);
    this.game.notice(a.playerId, `${job.title}: done. ${gold} gold, ${xp} XP${itemName ? `, ${itemName}` : ''}.`);
    // Phase 4a: a fact for the chronicle, and standing with whoever holds the board's place.
    const board = this.game.placeInfo(job.board);
    const holder = this.game.factions.ownerOf(job.board);
    this.game.chronicle.write('job_done', board?.x ?? a.x, board?.y ?? a.y, job.board, `${a.name} did the work posted at ${job.boardName}: ${job.type === 'delivery' ? 'a delivery' : job.type === 'clear' ? 'a clearing' : job.type === 'gather' ? 'a gathering' : 'a bounty'}.`, [
      { kind: 'adv', ref: String(a.id) },
      ...(holder ? [{ kind: 'faction' as const, ref: holder.id }] : []),
    ]);
    if (holder) this.game.factions.change(a, holder.id, STANDING_EVENTS.jobDone, 'job', `work for ${job.boardName}`);
    this.game.gainXp(a, xp);
    this.game.sendSheet(a);
    return { ok: true, gold, xp, item: itemName };
  }

  /** After a fight: bounty kills for those who took part, and shared Clear jobs resolved for everyone. */
  onFightEnd(s: FightState): void {
    const db = this.game.ctx.db;
    let rx: number;
    let ry: number;
    const placeId = placeOfPlane(s.plane);
    if (placeId) {
      const p = db.prepare('SELECT x, y FROM places WHERE id = ?').get(placeId) as { x: number; y: number } | undefined;
      if (!p) return;
      rx = regionOfTile(p.x);
      ry = regionOfTile(p.y);
    } else {
      rx = regionOfTile(s.cx);
      ry = regionOfTile(s.cy);
    }
    const kills = s.combatants.filter((c) => c.side === 'foe' && c.status === 'dead').map((c) => c.kind as string);
    const fighters = s.combatants.filter((c) => c.side === 'hero' && c.status !== 'fled').map((c) => c.advId as number);
    for (const advId of fighters) {
      for (const t of this.list(advId)) {
        if (t.job.type !== 'bounty' || t.job.target.rx !== rx || t.job.target.ry !== ry) continue;
        const n = kills.filter((k) => k === t.job.target.kind).length;
        if (n === 0) continue;
        db.prepare('UPDATE jobs_taken SET progress = MIN(?, progress + ?) WHERE id = ?').run(t.job.target.count ?? 0, n, t.id);
      }
    }
    // Phase 3b: a band is broken: every Clear on it resolves, for every holder.
    if (s.status === 'won' && s.source.kind === 'roam' && s.source.bandId !== null) {
      const bandId = s.source.bandId;
      // Broken now (living.ts marks it killed right after): never one that already raided or was broken before.
      if (this.game.living.bandStatus(bandId) !== 'roaming') return;
      const rows = db.prepare("SELECT * FROM jobs_taken WHERE type = 'clear' AND done_at IS NULL AND abandoned_at IS NULL AND resolved_at IS NULL").all() as unknown as Row[];
      for (const r of rows) {
        const t = this.fromRow(r);
        if (t.job.target.bandId !== bandId) continue;
        const share = fighters.includes(r.adventurer_id) ? 1 : JOB_FIRST_SHARE;
        db.prepare('UPDATE jobs_taken SET resolved_at = ?, share = ? WHERE id = ?').run(this.game.ctx.clock().toISOString(), share, r.id);
        const holder = this.game.adv(r.adventurer_id);
        if (holder) {
          this.game.notice(holder.playerId, share >= 1 ? `${t.job.target.bandName ?? 'The band'} are broken. Turn the job in at ${t.job.boardName}.` : `Someone else broke ${t.job.target.bandName ?? 'the band'}. ${t.job.boardName} will still pay a little.`);
          this.game.sendSheet(holder);
        }
      }
      return;
    }
    // A boss falls: every Clear on that dungeon resolves, for every holder.
    if (placeId && s.status === 'won' && s.source.kind === 'dungeon') {
      const d = this.game.dungeons.get(placeId);
      const group = d?.groups.find((g) => g.id === (s.source as { group: string }).group);
      if (!group?.boss) return;
      const rows = db.prepare("SELECT * FROM jobs_taken WHERE type = 'clear' AND done_at IS NULL AND abandoned_at IS NULL AND resolved_at IS NULL").all() as unknown as Row[];
      for (const r of rows) {
        const t = this.fromRow(r);
        if (t.job.target.dungeonId !== placeId) continue;
        const share = fighters.includes(r.adventurer_id) ? 1 : JOB_FIRST_SHARE;
        db.prepare('UPDATE jobs_taken SET resolved_at = ?, share = ? WHERE id = ?').run(this.game.ctx.clock().toISOString(), share, r.id);
        const holder = this.game.adv(r.adventurer_id);
        if (holder) {
          this.game.notice(holder.playerId, share >= 1 ? `The master of ${t.job.target.dungeonName} is dead. Turn the job in at ${t.job.boardName}.` : `Someone got to ${t.job.target.dungeonName} first. ${t.job.boardName} will still pay a little.`);
          this.game.sendSheet(holder);
        }
      }
    }
  }
}
