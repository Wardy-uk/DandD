// Crafting: salvage and the forge, rules and server. Every path conserves
// items, materials and gold (or spends exactly the stated cost).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { applyCraft, craftCost, halfCost, salvageYield, validateCraft } from '../rules/crafting.ts';
import type { Rng } from '../rules/dice.ts';
import { makeRng } from '../rules/dice.ts';
import { SALVAGE_MATERIAL } from '../rules/tuning.ts';
import type { Item } from '../rules/types.ts';
import { insertItem } from './characters.ts';
import { Game } from './game.ts';
import type { Adv } from './game.ts';
import { addPlayer, census, hero, teleport, wildTile } from './phase2-helpers.ts';
import { makeEnv } from './test-helpers.ts';

const item = (over: Partial<Item> = {}): Item => ({ id: 1, base: 'longsword', rarity: 'common', props: [], name: 'Longsword', namedBy: 'base', slot: null, banked: true, ...over });
/** A fixed die: next() always returns v (0.99 rolls a 20, 0 rolls a 1). */
const fixed = (v: number): Rng => ({ next: () => v, state: () => 0 });

describe('crafting rules', () => {
  test('salvage amounts scale with rarity; potions and materials cannot be salvaged', () => {
    for (const r of ['common', 'uncommon', 'rare', 'legendary'] as const) {
      const y = salvageYield({ base: 'longsword', rarity: r });
      assert.equal(y?.metal, SALVAGE_MATERIAL[r]);
      assert.ok((y?.[`ess_${r}`] ?? 0) >= 1);
    }
    assert.ok((salvageYield({ base: 'longsword', rarity: 'legendary' })?.metal ?? 0) > (salvageYield({ base: 'longsword', rarity: 'common' })?.metal ?? 0));
    assert.equal(salvageYield({ base: 'potion', rarity: 'common' }), null);
    assert.equal(salvageYield({ base: 'metal', rarity: 'common' }), null);
  });

  test('the property cap holds at 3; a fourth cannot be combined in', () => {
    const full = item({ rarity: 'legendary', props: [{ p: 'keen', r: 1 }, { p: 'brutal', r: 1 }, { p: 'vicious', r: 1 }] });
    const donor = item({ id: 2, rarity: 'uncommon', props: [{ p: 'quick', r: 2 }] });
    assert.deepEqual(validateCraft('combine', full, donor, 0), { ok: false, error: 'property_cap' });
    // Positive control: a property it already has can be moved in (the higher rank wins).
    const same = item({ id: 3, rarity: 'uncommon', props: [{ p: 'keen', r: 3 }] });
    assert.equal(validateCraft('combine', full, same, 0), null);
    const out = applyCraft(makeRng(1), 'combine', full, same, 0, 3, false);
    assert.equal(out.props.length, 3);
    assert.equal(out.props.find((p) => p.p === 'keen')?.r, 3);
  });

  test('upgrade raises one tier and adds a property; rare to legendary needs a boss heart', () => {
    const rare = item({ rarity: 'rare', props: [{ p: 'keen', r: 1 }, { p: 'brutal', r: 1 }], name: 'Grimfang', namedBy: 'template' });
    assert.equal(craftCost(rare, 'upgrade').materials.bossheart, 1);
    assert.equal(craftCost(item({ rarity: 'uncommon', props: [{ p: 'keen', r: 1 }] }), 'upgrade').materials.bossheart, undefined, 'not for uncommon to rare');
    const up = applyCraft(makeRng(2), 'upgrade', item(), null, null, 2, false);
    assert.equal(up.rarity, 'uncommon');
    assert.equal(up.props.length, 1);
    const toRare = applyCraft(makeRng(2), 'upgrade', item({ rarity: 'uncommon', props: [{ p: 'keen', r: 1 }] }), null, null, 2, false);
    assert.equal(toRare.rarity, 'rare');
    assert.equal(toRare.namedBy, 'template', 'crafted rare gear gets a template name');
    assert.deepEqual(validateCraft('upgrade', item({ rarity: 'legendary' }), null, null), { ok: false, error: 'already_legendary' });
  });

  test('a failure costs half the materials (rounded down)', () => {
    assert.deepEqual(halfCost({ metal: 4, ess_rare: 1, bossheart: 1 }), { metal: 2 });
  });
});

function setup(): { env: ReturnType<typeof makeEnv>; game: Game; a: Adv } {
  const env = makeEnv();
  const game = new Game(env.ctx, { seed: 424242, rngSeed: 71 });
  const pid = addPlayer(env, 'Smith');
  const a = hero(game, pid, 'Ada', { calling: 'arcanist', stats: { might: 0, agility: 2, wits: 3, spirit: 1 }, skills: ['craft', 'lore'], talent: 'arcanist.scholar' });
  game.playerConnection(pid, 1);
  a.gold = 500;
  game.saveChar(a);
  return { env, game, a };
}

function give(game: Game, a: Adv, spec: Partial<Item> & { base: string }, qty = 1): Item {
  const it = insertItem(game.ctx.db, { base: spec.base, rarity: spec.rarity ?? 'common', props: spec.props ?? [], name: spec.name ?? spec.base, namedBy: 'base', qty }, 'adventurer', a.id, null, true, game.ctx.clock().toISOString());
  a.char?.items.push(it);
  return it;
}

function materials(game: Game, a: Adv): Record<string, number> {
  return game.forge.totals(a.char as NonNullable<Adv['char']>) as Record<string, number>;
}

describe('the forge on the server', () => {
  test('salvage: the item becomes materials; outside a fight anywhere; equipped or junk is refused', () => {
    const { env, game, a } = setup();
    try {
      const sword = give(game, a, { base: 'longsword', rarity: 'uncommon', props: [{ p: 'keen', r: 1 }] });
      assert.equal(game.forge.salvage(a.id, 'x').ok, false);
      const worn = a.char?.items.find((i) => i.slot !== null);
      assert.equal(game.forge.salvage(a.id, worn?.id).ok, false, 'equipped');
      const [x, y] = wildTile(game);
      teleport(game, a, x, y);
      const r = game.forge.salvage(a.id, sword.id);
      assert.ok(r.ok);
      assert.equal(a.char?.items.some((i) => i.id === sword.id), false);
      assert.equal(materials(game, a).metal, 2);
      assert.equal(materials(game, a).ess_uncommon, 1);
      assert.equal(game.forge.salvage(a.id, sword.id).ok, false, 'not twice');
      // A second salvage stacks onto the same pile of metal.
      const dagger = give(game, a, { base: 'dagger' });
      game.forge.salvage(a.id, dagger.id);
      assert.equal(materials(game, a).metal, 3);
      assert.equal(a.char?.items.filter((i) => i.base === 'metal').length, 1, 'one stack');
      void env;
    } finally {
      env.cleanup();
    }
  });

  test('combine at a forge: one property moves over, the other item is consumed, the cost is paid exactly', () => {
    const { env, game, a } = setup();
    try {
      const keep = give(game, a, { base: 'longsword', rarity: 'uncommon', props: [{ p: 'keen', r: 1 }] });
      const donor = give(game, a, { base: 'longsword', rarity: 'uncommon', props: [{ p: 'brutal', r: 2 }] });
      give(game, a, { base: 'metal' }, 5);
      give(game, a, { base: 'ess_uncommon' }, 3);
      const cost = craftCost(keep, 'combine');
      const before = { m: materials(game, a), gold: a.gold, items: census(env).items };
      game.rng = fixed(0.6); // d20 13 + 7: success
      const r = game.forge.craft(a.id, 'combine', keep.id, donor.id, 0);
      assert.ok(r.ok, JSON.stringify(r));
      const kept = a.char?.items.find((i) => i.id === keep.id);
      assert.deepEqual(kept?.props.map((p) => p.p).sort(), ['brutal', 'keen']);
      assert.equal(kept?.rarity, 'rare');
      assert.equal(kept?.namedBy, 'template');
      assert.equal(a.char?.items.some((i) => i.id === donor.id), false, 'the sacrificed item is gone');
      assert.equal(a.gold, before.gold - cost.gold);
      assert.equal(materials(game, a).metal, before.m.metal - (cost.materials.metal ?? 0));
      assert.equal(materials(game, a).ess_uncommon, before.m.ess_uncommon - (cost.materials.ess_uncommon ?? 0));
      assert.equal(census(env).items, before.items - 1);
    } finally {
      env.cleanup();
    }
  });

  test('a failed check keeps the item unchanged and loses half the materials; the gold is spent', () => {
    const { env, game, a } = setup();
    try {
      const sword = give(game, a, { base: 'longsword', rarity: 'uncommon', props: [{ p: 'keen', r: 1 }] });
      give(game, a, { base: 'metal' }, 8);
      give(game, a, { base: 'ess_uncommon' }, 4);
      const cost = craftCost(sword, 'upgrade');
      const before = { m: materials(game, a), gold: a.gold };
      game.rng = fixed(0); // a natural 1
      const r = game.forge.craft(a.id, 'upgrade', sword.id, undefined, undefined);
      assert.ok(r.ok);
      assert.equal(r.ok && r.roll.success, false);
      const same = a.char?.items.find((i) => i.id === sword.id);
      assert.equal(same?.rarity, 'uncommon');
      assert.deepEqual(same?.props, [{ p: 'keen', r: 1 }]);
      assert.equal(a.gold, before.gold - cost.gold);
      assert.equal(materials(game, a).metal, before.m.metal - Math.floor((cost.materials.metal ?? 0) / 2));
      // Positive control: the same upgrade succeeding raises it and spends the full cost.
      game.rng = fixed(0.99);
      const mid = { m: materials(game, a), gold: a.gold };
      assert.ok(game.forge.craft(a.id, 'upgrade', sword.id, undefined, undefined).ok);
      assert.equal(a.char?.items.find((i) => i.id === sword.id)?.rarity, 'rare');
      assert.equal(materials(game, a).metal, mid.m.metal - (cost.materials.metal ?? 0));
    } finally {
      env.cleanup();
    }
  });

  test('reforge re-rolls one property; rare to legendary refuses without a boss heart, works with one', () => {
    const { env, game, a } = setup();
    try {
      const ring = give(game, a, { base: 'ring', rarity: 'rare', props: [{ p: 'keen', r: 1 }, { p: 'warding', r: 1 }] });
      give(game, a, { base: 'gem' }, 20);
      give(game, a, { base: 'ess_rare' }, 6);
      game.rng = fixed(0.99);
      assert.ok(game.forge.craft(a.id, 'reforge', ring.id, undefined, 0).ok);
      const after = a.char?.items.find((i) => i.id === ring.id);
      assert.equal(after?.props.length, 2);
      assert.equal(after?.props[1].p, 'warding', 'the other property is untouched');
      const no = game.forge.craft(a.id, 'upgrade', ring.id, undefined, undefined);
      assert.deepEqual(no, { ok: false, error: 'not_enough_materials' });
      give(game, a, { base: 'bossheart' });
      assert.ok(game.forge.craft(a.id, 'upgrade', ring.id, undefined, undefined).ok);
      assert.equal(a.char?.items.find((i) => i.id === ring.id)?.rarity, 'legendary');
      assert.equal(materials(game, a).bossheart ?? 0, 0, 'the heart was used');
    } finally {
      env.cleanup();
    }
  });

  test('only at a forge, only your own items; junk refused', () => {
    const { env, game, a } = setup();
    try {
      const sword = give(game, a, { base: 'longsword', rarity: 'uncommon', props: [{ p: 'keen', r: 1 }] });
      give(game, a, { base: 'metal' }, 8);
      give(game, a, { base: 'ess_uncommon' }, 4);
      assert.equal(game.forge.craft(a.id, 'upgrade', 99999, undefined, undefined).ok, false);
      assert.equal(game.forge.craft(a.id, 'reforge', sword.id, undefined, 7).ok, false);
      assert.equal(game.forge.craft(a.id, 'reforge', sword.id, undefined, 1.5).ok, false);
      assert.equal(game.forge.craft(a.id, 'combine', sword.id, sword.id, 0).ok, false);
      const [x, y] = wildTile(game);
      teleport(game, a, x, y);
      const r = game.forge.craft(a.id, 'upgrade', sword.id, undefined, undefined);
      assert.equal(r.ok, false);
      if (!r.ok) assert.equal(r.error, 'not_at_forge');
    } finally {
      env.cleanup();
    }
  });

  test('a craft racing a trade of the same item: only one wins; nothing is duplicated', () => {
    const { env, game, a } = setup();
    try {
      const b = hero(game, addPlayer(env, 'Buyer'), 'Bea');
      game.playerConnection(b.playerId, 1);
      const sword = give(game, a, { base: 'longsword', rarity: 'uncommon', props: [{ p: 'keen', r: 1 }] });
      give(game, a, { base: 'metal' }, 8);
      give(game, a, { base: 'ess_uncommon' }, 4);
      const before = census(env);
      assert.ok(game.trades.open(a.id, b.id).ok);
      assert.ok(game.trades.offer(a.id, [sword.id], 0).ok);
      const c = game.forge.craft(a.id, 'upgrade', sword.id, undefined, undefined);
      assert.equal(c.ok, false, 'an item on offer cannot be crafted');
      assert.equal(game.forge.salvage(a.id, sword.id).ok, false, 'nor salvaged');
      game.trades.accept(a.id);
      assert.ok(game.trades.accept(b.id).ok, 'the trade wins');
      assert.ok(b.char?.items.some((i) => i.id === sword.id));
      // Now the crafter no longer owns it: refused, nothing spent.
      const gold = a.gold;
      assert.equal(game.forge.craft(a.id, 'upgrade', sword.id, undefined, undefined).ok, false);
      assert.equal(a.gold, gold);
      assert.deepEqual(census(env), before);
      // And a double submit after the first success cannot repeat the effect on a consumed donor.
      const k = give(game, a, { base: 'longsword', rarity: 'uncommon', props: [{ p: 'keen', r: 1 }] });
      const d = give(game, a, { base: 'longsword', rarity: 'uncommon', props: [{ p: 'quick', r: 1 }] });
      game.rng = fixed(0.99);
      assert.ok(game.forge.craft(a.id, 'combine', k.id, d.id, 0).ok);
      assert.equal(game.forge.craft(a.id, 'combine', k.id, d.id, 0).ok, false, 'the donor is gone');
    } finally {
      env.cleanup();
    }
  });
});
