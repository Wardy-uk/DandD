import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { checkBonus, derive, spellAttack, weaponAttack } from './character.ts';
import { restMultiplier } from './healing.ts';
import { craftBonus } from './crafting.ts';
import { ABILITIES, CALLING_DEFS, TALENTS, TALENT_CHOICES } from './talents.ts';
import type { Character, Item } from './types.ts';
import { SKILLS } from './types.ts';

const item = (id: number, base: string, slot: Item['slot']): Item => ({ id, base, rarity: 'common', props: [], name: base, namedBy: 'base', slot, banked: true });

/** A probe character: level 10, a light armour and a shield so every condition can show. */
function probe(calling: Character['calling'], talents: string[]): Character {
  return {
    calling,
    stats: { might: 2, agility: 2, wits: 2, spirit: 2 },
    scars: [],
    skills: [],
    talents,
    level: 10,
    items: [item(1, 'mace', 'weapon'), item(2, 'buckler', 'shield'), item(3, 'leather', 'armour')],
  };
}

/** Everything the engine works out for a character, in every situation a talent can touch. */
function fingerprint(c: Character): string {
  const melee = weaponAttack(c, item(10, 'longsword', 'weapon'));
  const ranged = weaponAttack(c, item(11, 'shortbow', 'weapon'));
  const spellWeapon = weaponAttack(c, item(12, 'wand', 'weapon'));
  const spell = spellAttack(c, 'probe', 'spirit', [{ n: 1, d: 6 }], 6);
  return JSON.stringify({
    d: derive(c),
    melee,
    ranged,
    spellWeapon,
    spell,
    checks: SKILLS.map((s) => checkBonus(c, s, 'wits')),
    meditate: restMultiplier(c, 'meditate', true),
    pray: restMultiplier(c, 'pray', true),
    craft: craftBonus(c),
  });
}

describe('talent tables', () => {
  test('every calling offers two talents at each of levels 1 to 10', () => {
    for (const [calling, pairs] of Object.entries(TALENT_CHOICES)) {
      assert.equal(pairs.length, 10, calling);
      for (const [a, b] of pairs) {
        assert.ok(TALENTS[a] && TALENTS[b] && a !== b, `${calling}: ${a} / ${b}`);
        assert.equal(TALENTS[a].calling, calling);
      }
    }
    assert.equal(Object.keys(TALENTS).length, 120);
  });

  test('every talent changes something the engine works out (no placeholders)', () => {
    const dead: string[] = [];
    for (const t of Object.values(TALENTS)) {
      const without = fingerprint(probe(t.calling, []));
      const withIt = fingerprint(probe(t.calling, [t.id]));
      if (without === withIt) dead.push(t.id);
      assert.ok(t.effects.length > 0, t.id);
      assert.ok(t.text.length > 5 && !t.text.includes('\u2014'), t.id);
    }
    assert.deepEqual(dead, [], `talents with no effect: ${dead.join(', ')}`);
  });

  test('positive control: the fingerprint does notice a change (a scar)', () => {
    const c = probe('warrior', []);
    assert.notEqual(fingerprint(c), fingerprint({ ...c, scars: ['agility'] }));
    assert.equal(fingerprint(c), fingerprint(probe('warrior', [])));
  });

  test('every calling has an active ability usable in a fight from level 1', () => {
    for (const def of Object.values(CALLING_DEFS)) {
      const d = derive(probe(def.id, []));
      const own = d.abilities.find((a) => a.id === def.ability);
      assert.ok(own && own.uses > 0, def.id);
      assert.ok(ABILITIES[def.ability], def.id);
    }
  });

  test('a talent granting an ability you lack teaches it; on top of it, it adds a use', () => {
    const one = derive(probe('warrior', ['warrior.whirlwind'])).abilities.find((a) => a.id === 'cleave');
    assert.equal(one?.uses, 1);
    const two = derive(probe('warrior', ['warrior.cleave', 'warrior.whirlwind'])).abilities.find((a) => a.id === 'cleave');
    assert.equal(two?.uses, 2);
    assert.equal(derive(probe('warrior', [])).abilities.find((a) => a.id === 'cleave'), undefined);
  });
});
