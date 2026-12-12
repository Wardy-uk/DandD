// Gathering on the live world (11 Dec 2026, Nick: "make gathering real").
// The ground decides what can be found (src/rules/gather.ts), the engine rolls
// the check and the forge's material stacks take what was found (unbanked,
// like anything picked up out of town). Bounded per adventurer: a few searches
// a region a day and a few more in all, counted whether they find anything or
// not. The counts live in memory, like site guardians: a restart forgives them.
import { GATHER_NAMES, gatherSpot, gatherYield } from '../rules/gather.ts';
import type { GatherMaterial, GatherSpot } from '../rules/gather.ts';
import { dayOf } from '../rules/jobs.ts';
import { rollCheck } from '../rules/talk.ts';
import type { CheckResult } from '../rules/talk.ts';
import { GATHER_MS, GATHER_PER_DAY, GATHER_PER_REGION_DAY } from '../rules/tuning.ts';
import { regionOfTile } from '../world/tiles.ts';
import type { Adv, Game, Result } from './game.ts';

export type GatherOutcome = {
  material: GatherMaterial;
  name: string;
  what: string;
  amount: number;
  check: CheckResult;
  /** Searches this adventurer has left in this region today. */
  left: number;
  /** How much of this material they now carry. */
  carried: number;
};

export class Gathering {
  private game: Game;
  /** Searches made: "advId:day" and "advId:day:rx,ry". */
  private counts = new Map<string, number>();
  /** When each adventurer may search again (ms). */
  private busyUntil = new Map<number, number>();
  private countDay: number | null = null;

  constructor(game: Game) {
    this.game = game;
  }

  /** What the ground where the adventurer stands can give (null: nothing, or not somewhere one can search). */
  spotFor(a: Adv): GatherSpot | null {
    if (a.plane !== 'world' || this.game.settlementAt(a)) return null;
    return gatherSpot(this.game.terrainAt, a.x, a.y, this.game.placeNear(a)?.kind === 'ruin');
  }

  /** Phase 5a: whether a search here would be allowed today (for "what now"; no busy check). */
  searchesLeft(a: Adv): boolean {
    const day = dayOf(this.game.ctx.clock().getTime());
    if (this.countDay !== day) return true;
    const [dayKey, regionKey] = this.keys(a, day);
    return (this.counts.get(dayKey) ?? 0) < GATHER_PER_DAY && (this.counts.get(regionKey) ?? 0) < GATHER_PER_REGION_DAY;
  }

  private keys(a: Adv, day: number): [string, string] {
    return [`${a.id}:${day}`, `${a.id}:${day}:${regionOfTile(a.x)},${regionOfTile(a.y)}`];
  }

  /** One search of the ground. A failed check is still a search (it counts, and finds nothing). */
  gather(advId: number): Result<GatherOutcome> {
    const a = this.game.adv(advId);
    if (!a || !a.char) return { ok: false, error: 'create_first' };
    if (a.fightId !== null) return { ok: false, error: 'in_fight', message: 'Not in the middle of a fight.' };
    if (a.rest) return { ok: false, error: 'resting', message: 'You are resting. Stop first.' };
    if (a.plane !== 'world') return { ok: false, error: 'nothing_here', message: 'Nothing worth carrying down here but dust.' };
    if (this.game.settlementAt(a)) return { ok: false, error: 'in_settlement', message: 'Folk here would not thank you for stripping their fences. Search out in the wilds.' };
    const spot = this.spotFor(a);
    if (!spot) return { ok: false, error: 'nothing_here', message: 'Nothing to gather here: nothing on this ground worth carrying.' };
    const now = this.game.ctx.clock().getTime();
    if ((this.busyUntil.get(a.id) ?? 0) > now) return { ok: false, error: 'too_soon', message: 'You are still searching.' };
    const day = dayOf(now);
    if (this.countDay !== day) {
      this.counts.clear();
      this.countDay = day;
    }
    const [dayKey, regionKey] = this.keys(a, day);
    if ((this.counts.get(dayKey) ?? 0) >= GATHER_PER_DAY) return { ok: false, error: 'gathered_out', message: 'You have searched enough for one day. Your back says so too.' };
    if ((this.counts.get(regionKey) ?? 0) >= GATHER_PER_REGION_DAY) return { ok: false, error: 'gathered_out', message: 'You have picked this country clean for today. Try further afield, or tomorrow.' };
    this.game.stopAdv(a);
    this.counts.set(dayKey, (this.counts.get(dayKey) ?? 0) + 1);
    this.counts.set(regionKey, (this.counts.get(regionKey) ?? 0) + 1);
    this.busyUntil.set(a.id, now + GATHER_MS);
    const check = rollCheck(this.game.rng, a.char, spot.stat, spot.skill, spot.difficulty);
    const amount = gatherYield(spot, check);
    if (amount > 0) this.game.forge.give(a, { [spot.material]: amount }, false);
    const carried = this.game.forge.totals(a.char)[spot.material] ?? 0;
    const left = Math.max(0, Math.min(GATHER_PER_REGION_DAY - (this.counts.get(regionKey) ?? 0), GATHER_PER_DAY - (this.counts.get(dayKey) ?? 0)));
    const name = GATHER_NAMES[spot.material];
    this.game.notice(
      a.playerId,
      amount > 0
        ? `You gather ${amount} ${name} (${spot.what}). You carry ${carried} now.`
        : `You search for ${spot.what} and find nothing worth carrying.`,
    );
    this.game.sendSheet(a);
    return { ok: true, material: spot.material, name, what: spot.what, amount, check, left, carried };
  }
}
