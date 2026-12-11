// Salvage and the settlement forge. The rules (costs, the Craft check,
// outcomes) are in src/rules/crafting.ts; this module checks ownership and
// applies each operation in one transaction that re-reads the database first,
// so a double submit, or a craft racing a trade or courier send of the same
// item, can only ever succeed once.
import { applyCraft, craftCheck, craftCost, halfCost, isMaterial, salvageYield, targetRarity, validateCraft } from '../rules/crafting.ts';
import type { Cost, CraftRoll, MaterialId, Operation } from '../rules/crafting.ts';
import { BASES } from '../rules/items.ts';
import type { Character, Item } from '../rules/types.ts';
import { regionDanger } from '../world/regions.ts';
import { regionOfTile } from '../world/tiles.ts';
import { loadItems } from './characters.ts';
import { tx } from './db.ts';
import type { Adv, Game, Result } from './game.ts';

export class Forge {
  private game: Game;
  /** Test hook: called inside the transaction, after the checks. */
  failPoint: (() => void) | null = null;

  constructor(game: Game) {
    this.game = game;
  }

  /** Materials an adventurer carries, summed over their stacks. */
  totals(c: Character): Partial<Record<MaterialId, number>> {
    const out: Partial<Record<MaterialId, number>> = {};
    for (const i of c.items) if (isMaterial(i.base)) out[i.base as MaterialId] = (out[i.base as MaterialId] ?? 0) + (i.qty ?? 1);
    return out;
  }

  private ready(advId: number, town: boolean): { ok: true; a: Adv; c: Character } | { ok: false; error: string; message?: string } {
    const a = this.game.adv(advId);
    if (!a || !a.char) return { ok: false, error: 'create_first' };
    if (a.fightId !== null) return { ok: false, error: 'in_fight' };
    if (town && !this.game.settlementAt(a)) return { ok: false, error: 'not_at_forge', message: 'The forge is in the settlements.' };
    if (town) {
      // Phase 3: not if you are wanted here, and only while the smith lives.
      const t = this.game.townCheck(advId, 'forge');
      if (!t.ok) return t;
    }
    return { ok: true, a, c: a.char };
  }

  private owned(a: Adv, id: unknown): Item | null {
    if (typeof id !== 'number' || !Number.isInteger(id)) return null;
    return a.char?.items.find((i) => i.id === id) ?? null;
  }

  /** Adds materials to the adventurer's stacks (merging with a stack of the same kind and banked state). */
  private addMaterials(a: Adv, cost: Cost, banked: boolean): void {
    const db = this.game.ctx.db;
    const nowIso = this.game.ctx.clock().toISOString();
    for (const [m, n] of Object.entries(cost) as Array<[MaterialId, number]>) {
      if (!n) continue;
      const stack = db.prepare("SELECT id FROM items WHERE holder = 'adventurer' AND holder_id = ? AND base = ? AND banked = ? ORDER BY id LIMIT 1").get(a.id, m, banked ? 1 : 0) as { id: number } | undefined;
      if (stack) db.prepare('UPDATE items SET qty = qty + ? WHERE id = ?').run(n, stack.id);
      else db.prepare("INSERT INTO items (base, rarity, props, name, named_by, holder, holder_id, slot, banked, qty, created_at) VALUES (?, 'common', '[]', ?, 'base', 'adventurer', ?, NULL, ?, ?, ?)").run(m, BASES[m].name, a.id, banked ? 1 : 0, n, nowIso);
    }
  }

  /** Adds materials to the adventurer's stacks in one transaction and reloads their pack (gathering uses this). */
  give(a: Adv, cost: Cost, banked: boolean): void {
    tx(this.game.ctx.db, () => this.addMaterials(a, cost, banked));
    this.reload(a);
  }

  /** Takes materials from the adventurer's stacks; throws if the database does not hold enough. */
  takeMaterials(a: Adv, cost: Cost): void {
    const db = this.game.ctx.db;
    for (const [m, need] of Object.entries(cost) as Array<[MaterialId, number]>) {
      let left = need;
      const stacks = db.prepare("SELECT id, qty FROM items WHERE holder = 'adventurer' AND holder_id = ? AND base = ? ORDER BY banked DESC, id").all(a.id, m) as Array<{ id: number; qty: number }>;
      for (const s of stacks) {
        if (left <= 0) break;
        const take = Math.min(left, s.qty);
        if (take === s.qty) db.prepare('DELETE FROM items WHERE id = ?').run(s.id);
        else db.prepare('UPDATE items SET qty = qty - ? WHERE id = ?').run(take, s.id);
        left -= take;
      }
      if (left > 0) throw new Error('not_enough_materials');
    }
  }

  private haveMaterials(c: Character, cost: Cost): boolean {
    const t = this.totals(c);
    return (Object.entries(cost) as Array<[MaterialId, number]>).every(([m, n]) => (t[m] ?? 0) >= n);
  }

  private reload(a: Adv): void {
    if (a.char) a.char.items = loadItems(this.game.ctx.db, 'adventurer', a.id);
  }

  private stillMine(a: Adv, ids: number[]): boolean {
    const st = this.game.ctx.db.prepare("SELECT 1 FROM items WHERE id = ? AND holder = 'adventurer' AND holder_id = ? AND slot IS NULL");
    return ids.every((id) => st.get(id, a.id) !== undefined);
  }

  /** Breaks an unequipped item into materials, anywhere outside a fight. */
  salvage(advId: number, itemId: unknown): Result<{ materials: Cost }> {
    const r = this.ready(advId, false);
    if (!r.ok) return r;
    const item = this.owned(r.a, itemId);
    if (!item) return { ok: false, error: 'not_your_item' };
    if (item.slot !== null) return { ok: false, error: 'equipped' };
    if (this.game.trades.isOffered(r.a.id, item.id)) return { ok: false, error: 'in_trade' };
    const yieldOf = salvageYield(item);
    if (!yieldOf) return { ok: false, error: 'not_salvageable' };
    try {
      tx(this.game.ctx.db, () => {
        if (!this.stillMine(r.a, [item.id])) throw new Error('gone');
        this.game.ctx.db.prepare('DELETE FROM items WHERE id = ?').run(item.id);
        this.addMaterials(r.a, yieldOf, item.banked);
      });
    } catch {
      this.reload(r.a);
      return { ok: false, error: 'not_your_item' };
    }
    this.reload(r.a);
    this.game.sendSheet(r.a);
    return { ok: true, materials: yieldOf };
  }

  /** Combine, upgrade or reforge at a forge. The Craft check decides; a failure keeps the item and loses half the materials. */
  craft(advId: number, op: Operation['op'], itemId: unknown, otherId: unknown, prop: unknown): Result<{ roll: CraftRoll; item: Item | null }> {
    const r = this.ready(advId, true);
    if (!r.ok) return r;
    const { a, c } = r;
    const item = this.owned(a, itemId);
    if (!item) return { ok: false, error: 'not_your_item' };
    const other = op === 'combine' ? this.owned(a, otherId) : null;
    if (op === 'combine' && !other) return { ok: false, error: 'not_your_item' };
    if (op !== 'combine' && otherId !== undefined) return { ok: false, error: 'invalid_item' };
    if (op === 'upgrade' && prop !== undefined) return { ok: false, error: 'invalid_property' };
    if (prop !== undefined && (typeof prop !== 'number' || !Number.isInteger(prop) || prop < 0 || prop > 2)) return { ok: false, error: 'invalid_property' };
    const propIndex = typeof prop === 'number' ? prop : null;
    const bad = validateCraft(op, item, other, propIndex);
    if (bad) return bad;
    for (const x of [item, other]) if (x && this.game.trades.isOffered(a.id, x.id)) return { ok: false, error: 'in_trade' };
    const base = craftCost(item, op);
    const town0 = this.game.settlementAt(a);
    const cost = { ...base, gold: town0 ? this.game.discounted(base.gold, this.game.discountPct(a, town0, 'forge')) : base.gold };
    if (!this.haveMaterials(c, cost.materials)) return { ok: false, error: 'not_enough_materials' };
    if (a.gold + a.goldUnbanked < cost.gold) return { ok: false, error: 'not_enough_gold' };
    const town = this.game.settlementAt(a) as { x: number; y: number };
    const danger = regionDanger(regionOfTile(town.x), regionOfTile(town.y));
    const roll = craftCheck(this.game.rng, c, targetRarity(item, op));
    let result: Item | null = null;
    const db = this.game.ctx.db;
    const goldBefore = [a.gold, a.goldUnbanked];
    try {
      tx(db, () => {
        if (!this.stillMine(a, other ? [item.id, other.id] : [item.id])) throw new Error('gone');
        this.takeMaterials(a, roll.success ? cost.materials : halfCost(cost.materials));
        const fromBank = Math.min(a.gold, cost.gold);
        a.gold -= fromBank;
        a.goldUnbanked -= cost.gold - fromBank;
        this.failPoint?.();
        if (roll.success) {
          const changed = applyCraft(this.game.rng, op, item, other, propIndex, danger, roll.great);
          db.prepare('UPDATE items SET rarity = ?, props = ?, name = ?, named_by = ? WHERE id = ?').run(changed.rarity, JSON.stringify(changed.props), changed.name, changed.namedBy, item.id);
          if (other) db.prepare('DELETE FROM items WHERE id = ?').run(other.id);
          result = { ...item, ...changed };
        }
        this.game.saveChar(a);
      });
    } catch (err) {
      [a.gold, a.goldUnbanked] = goldBefore;
      this.reload(a);
      return { ok: false, error: err instanceof Error && err.message === 'not_enough_materials' ? 'not_enough_materials' : 'not_your_item' };
    }
    this.reload(a);
    const verb = op === 'combine' ? 'combine' : op === 'upgrade' ? 'upgrade' : 'reforge';
    this.game.notice(a.playerId, roll.success
      ? `Craft check ${roll.total} against ${roll.dc}: success${roll.great ? ' (a natural 20)' : ''}. ${result ? (result as Item).name : item.name} is ready.`
      : `Craft check ${roll.total} against ${roll.dc}: the ${verb} fails. The item is safe; half the materials and the gold are gone.`);
    this.game.sendSheet(a);
    return { ok: true, roll, item: result };
  }
}
