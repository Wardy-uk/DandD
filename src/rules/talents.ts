// Callings, active abilities and talent tables. Data only: the engine
// (character.ts and fight.ts) applies every effect listed here. A talent is a
// list of effects from the small vocabulary below; there are no placeholders,
// and talents.test.ts fails if any talent changes nothing.
import type { CallingId, Skill, Stat, Stats } from './types.ts';

export type With = 'melee' | 'ranged' | 'spell' | 'any';

export type Effect =
  | { k: 'hp'; n: number }
  | { k: 'hp_per_level'; n: number }
  | { k: 'guard'; n: number; when?: 'shield' | 'light' | 'in_forest' }
  | { k: 'hit'; n: number; with: With }
  | { k: 'damage'; n: number; with: With; when?: 'wounded' }
  | { k: 'damage_die'; d: number; with: With; when: 'wounded' | 'advantage' | 'boss' }
  | { k: 'speed'; n: number }
  | { k: 'initiative'; n: number }
  | { k: 'crit'; n: number; with: With }
  | { k: 'skill'; skill: Skill }
  | { k: 'check'; skill: Skill; n: number }
  /** +n uses of an ability per fight; if you do not know it yet, you learn it with n uses. */
  | { k: 'uses'; ability: AbilityId; n: number }
  /** The ability hits or heals harder: +n flat, and one extra die of size d if given. */
  | { k: 'power'; ability: AbilityId; n: number; d?: number }
  | { k: 'heal'; n: number }
  | { k: 'soak'; n: number }
  | { k: 'save'; n: number }
  | { k: 'dc'; n: number }
  | { k: 'range'; n: number }
  /** A passed prayer during a rest heals this much faster (added to the x2). */
  | { k: 'prayer'; n: number }
  /** Allies next to you get +n Guard (the best aura counts; auras from two Paladins do not stack). */
  | { k: 'aura'; n: number }
  /** Once a round, take a melee hit meant for an ally next to you. */
  | { k: 'intercept' }
  /** More HP in the Lay on Hands pool. */
  | { k: 'pool'; n: number }
  /** +n to Craft checks at the forge. */
  | { k: 'craft'; n: number };

export type AbilityId =
  | 'challenge' | 'cleave' | 'second_wind'
  | 'aimed_shot' | 'volley' | 'pin_down'
  | 'backstab' | 'vanish' | 'dirty_trick'
  | 'mend' | 'ward' | 'smite'
  | 'burst' | 'frost_snare' | 'blink'
  | 'lay_on_hands' | 'holy_strike';

export interface AbilityDef {
  id: AbilityId;
  name: string;
  text: string;
  /** What you pick when you use it. */
  target: 'foe' | 'ally' | 'self' | 'tile';
  /** Range in tiles; 'weapon' = your weapon's range. */
  range: number | 'weapon';
}

export const ABILITIES: Record<AbilityId, AbilityDef> = {
  challenge: { id: 'challenge', name: 'Challenge', target: 'foe', range: 1, text: 'A melee attack. On a hit the foe is taunted until your next turn: it must come for you, and it attacks anyone else with disadvantage.' },
  cleave: { id: 'cleave', name: 'Cleave', target: 'self', range: 0, text: 'Attack every foe next to you, each with its own roll.' },
  second_wind: { id: 'second_wind', name: 'Second Wind', target: 'self', range: 0, text: 'Heal yourself 1d10 + your level.' },
  aimed_shot: { id: 'aimed_shot', name: 'Aimed Shot', target: 'foe', range: 'weapon', text: 'An attack with +2 to hit and +1d6 damage.' },
  volley: { id: 'volley', name: 'Volley', target: 'tile', range: 'weapon', text: 'Shoot every foe within 1 tile of a point in range (up to 3), each with its own roll.' },
  pin_down: { id: 'pin_down', name: 'Pin Down', target: 'foe', range: 'weapon', text: 'An attack; on a hit the foe cannot move on its next turn.' },
  backstab: { id: 'backstab', name: 'Backstab', target: 'foe', range: 'weapon', text: 'An attack that deals +2d6 if you have advantage or an ally is next to the foe, otherwise +1d4.' },
  vanish: { id: 'vanish', name: 'Vanish', target: 'self', range: 0, text: 'You are hidden at once, no check, and gain 2 tiles of movement.' },
  dirty_trick: { id: 'dirty_trick', name: 'Dirty Trick', target: 'foe', range: 1, text: 'Sand in the eyes: the foe next to you attacks with disadvantage until its next turn ends, and you have advantage on your next attack.' },
  mend: { id: 'mend', name: 'Mend', target: 'ally', range: 5, text: 'Heal yourself or an ally within 5 tiles for 1d8 + Spirit. Brings a downed ally back to their feet.' },
  ward: { id: 'ward', name: 'Ward', target: 'ally', range: 5, text: 'You or an ally within 5 tiles gains +2 Guard for 2 rounds.' },
  smite: { id: 'smite', name: 'Smite', target: 'foe', range: 6, text: 'A spell attack (Spirit) at range 6 for 2d6 + Spirit.' },
  burst: { id: 'burst', name: 'Burst', target: 'tile', range: 6, text: 'Everything in a 3 x 3 area within 6 tiles takes 2d4 + Wits, friend or foe; half on a save against 12 + Wits.' },
  frost_snare: { id: 'frost_snare', name: 'Frost Snare', target: 'foe', range: 8, text: 'A spell attack (Wits) for 1d6 + Wits; on a hit the foe cannot move on its next turn.' },
  blink: { id: 'blink', name: 'Blink', target: 'tile', range: 5, text: 'Step through nothing to an empty tile you can see within 5 tiles.' },
  lay_on_hands: { id: 'lay_on_hands', name: 'Lay on Hands', target: 'ally', range: 1, text: 'Touch yourself or an ally next to you and heal them from your pool (5 HP per level, refilled by a full rest). Brings a downed ally back to their feet.' },
  holy_strike: { id: 'holy_strike', name: 'Holy Strike', target: 'foe', range: 1, text: 'A melee attack with +2d8 holy damage, and another +1d8 against a boss.' },
};

/** Uses per fight of an ability when first learned (a calling's own ability, or one granted by a talent). */
export const BASE_USES: Record<AbilityId, number> = {
  challenge: 2, cleave: 1, second_wind: 1,
  aimed_shot: 2, volley: 1, pin_down: 1,
  backstab: 3, vanish: 1, dirty_trick: 1,
  mend: 2, ward: 1, smite: 1,
  burst: 2, frost_snare: 1, blink: 1,
  // Lay on Hands is limited by its pool of HP, not by uses (character.ts).
  lay_on_hands: 0, holy_strike: 1,
};

export interface CallingDef {
  id: CallingId;
  name: string;
  blurb: string;
  /** The stats this calling leans on, for the creation hint. */
  primary: readonly Stat[];
  /** The active ability every adventurer of this calling has from level 1. */
  ability: AbilityId;
  /** Starting gear (bases). The first of each slot is equipped. */
  gear: readonly string[];
  /** A sensible point buy, offered as the default. */
  suggested: Stats;
}

export const CALLING_DEFS: Record<CallingId, CallingDef> = {
  warrior: {
    id: 'warrior',
    name: 'Warrior',
    blurb: 'Takes the hits and holds the front. A sword and brigandine; buy a shield in town.',
    primary: ['might'],
    ability: 'challenge',
    gear: ['longsword', 'brigandine', 'potion'],
    suggested: { might: 3, agility: 2, wits: 0, spirit: 1 },
  },
  ranger: {
    id: 'ranger',
    name: 'Ranger',
    blurb: 'Fights from range and reads the land. A bow, a blade and leathers.',
    primary: ['agility'],
    ability: 'aimed_shot',
    gear: ['shortbow', 'shortsword', 'leather', 'potion'],
    suggested: { might: 1, agility: 3, wits: 1, spirit: 1 },
  },
  rogue: {
    id: 'rogue',
    name: 'Rogue',
    blurb: 'Hides, picks the moment and hits hard once. Blades and leathers.',
    primary: ['agility', 'wits'],
    ability: 'backstab',
    gear: ['shortsword', 'dagger', 'leather', 'potion'],
    suggested: { might: 1, agility: 3, wits: 2, spirit: 0 },
  },
  mystic: {
    id: 'mystic',
    name: 'Mystic',
    blurb: 'Heals, wards and talks to what should stay buried. A rod, a mace and a buckler.',
    primary: ['spirit'],
    ability: 'mend',
    gear: ['rod', 'mace', 'leather', 'buckler', 'potion'],
    suggested: { might: 1, agility: 1, wits: 1, spirit: 3 },
  },
  arcanist: {
    id: 'arcanist',
    name: 'Arcanist',
    blurb: 'Blows things apart from a distance. A wand, a knife and a padded coat.',
    primary: ['wits'],
    ability: 'burst',
    gear: ['wand', 'dagger', 'padded', 'potion'],
    suggested: { might: 0, agility: 2, wits: 3, spirit: 1 },
  },
  paladin: {
    id: 'paladin',
    name: 'Paladin',
    blurb: 'A holy warrior in heavy armour: protects allies, heals by touch and hits the big ones hard.',
    primary: ['might', 'spirit'],
    ability: 'lay_on_hands',
    gear: ['longsword', 'shield', 'brigandine', 'potion'],
    suggested: { might: 2, agility: 1, wits: 0, spirit: 3 },
  },
};

export interface TalentDef {
  id: string;
  calling: CallingId;
  /** The level whose choice offers it. */
  level: number;
  name: string;
  text: string;
  effects: readonly Effect[];
}

type Row = [string, string, string, Effect[]];

/** Ten levels, two choices each, per calling. Row: [id, name, text, effects]. */
const TABLE: Record<CallingId, Array<[Row, Row]>> = {
  paladin: [
    [['devotion', 'Devotion', '+5 HP in your Lay on Hands pool.', [{ k: 'pool', n: 5 }]], ['protector', 'Aura of Protection', 'Allies next to you get +1 Guard.', [{ k: 'aura', n: 1 }]]],
    [['holy_strike', 'Holy Strike', 'Learn Holy Strike: +2d8 on a melee hit, +1d8 more against a boss.', [{ k: 'uses', ability: 'holy_strike', n: 1 }]], ['intercept', 'Intercept', 'Once a round, take a melee hit meant for an ally next to you.', [{ k: 'intercept' }]]],
    [['zeal', 'Zeal', '+1 to hit with melee weapons.', [{ k: 'hit', n: 1, with: 'melee' }]], ['bulwark_of_faith', 'Bulwark of Faith', '+1 Guard while you carry a shield.', [{ k: 'guard', n: 1, when: 'shield' }]]],
    [['healing_hands', 'Healing Hands', '+2 to every heal you give.', [{ k: 'heal', n: 2 }]], ['martial_oath', 'Martial Oath', '+1 damage with melee weapons.', [{ k: 'damage', n: 1, with: 'melee' }]]],
    [['fervour', 'Fervour', 'One more Holy Strike per fight (learn it if you have not).', [{ k: 'uses', ability: 'holy_strike', n: 1 }]], ['stalwart', 'Stalwart', 'Take 1 less damage from each hit.', [{ k: 'soak', n: 1 }]]],
    [['faithful', 'Faithful', '+8 max HP.', [{ k: 'hp', n: 8 }]], ['courage', 'Aura of Courage', 'Your aura grows: allies next to you get another +1 Guard.', [{ k: 'aura', n: 1 }]]],
    [['bane', 'Bane of the Mighty', '+1d8 melee damage against a boss.', [{ k: 'damage_die', d: 8, with: 'melee', when: 'boss' }]], ['deep_well', 'Deep Well', '+10 HP in your Lay on Hands pool.', [{ k: 'pool', n: 10 }]]],
    [['radiant_armour', 'Radiant Armour', '+1 Guard.', [{ k: 'guard', n: 1 }]], ['vow', 'Vow of Endurance', '+1 max HP per level.', [{ k: 'hp_per_level', n: 1 }]]],
    [['oath_vengeance', 'Oath of Vengeance', '+1 to hit and melee criticals on 19 or 20.', [{ k: 'hit', n: 1, with: 'melee' }, { k: 'crit', n: 1, with: 'melee' }]], ['oath_devotion', 'Oath of Devotion', 'Your aura grows by +1 Guard and you take 1 less damage from each hit.', [{ k: 'aura', n: 1 }, { k: 'soak', n: 1 }]]],
    [['oath_redemption', 'Oath of Redemption', '+15 HP in your Lay on Hands pool and +3 to every heal you give.', [{ k: 'pool', n: 15 }, { k: 'heal', n: 3 }]], ['avenging_angel', 'Avenging Angel', 'Two more Holy Strikes per fight, each +1d8.', [{ k: 'uses', ability: 'holy_strike', n: 2 }, { k: 'power', ability: 'holy_strike', n: 0, d: 8 }]]],
  ],
  warrior: [
    [['iron_hide', 'Iron Hide', '+4 max HP.', [{ k: 'hp', n: 4 }]], ['shield_wall', 'Shield Wall', '+1 Guard while you carry a shield.', [{ k: 'guard', n: 1, when: 'shield' }]]],
    [['cleave', 'Cleave', 'Learn Cleave: attack every foe next to you.', [{ k: 'uses', ability: 'cleave', n: 1 }]], ['second_wind', 'Second Wind', 'Learn Second Wind: heal yourself 1d10 + level.', [{ k: 'uses', ability: 'second_wind', n: 1 }]]],
    [['weapon_master', 'Weapon Master', '+1 to hit with melee weapons.', [{ k: 'hit', n: 1, with: 'melee' }]], ['heavy_hitter', 'Heavy Hitter', '+1 damage with melee weapons.', [{ k: 'damage', n: 1, with: 'melee' }]]],
    [['stubborn', 'Stubborn', 'Take 1 less damage from each hit.', [{ k: 'soak', n: 1 }]], ['bulwark', 'Bulwark', 'One more Challenge per fight.', [{ k: 'uses', ability: 'challenge', n: 1 }]]],
    [['brutal_crit', 'Brutal Strikes', 'Melee criticals on 19 or 20.', [{ k: 'crit', n: 1, with: 'melee' }]], ['charger', 'Charger', '+1 speed.', [{ k: 'speed', n: 1 }]]],
    [['toughness', 'Toughness', '+8 max HP.', [{ k: 'hp', n: 8 }]], ['sentinel', 'Sentinel', '+1 Guard.', [{ k: 'guard', n: 1 }]]],
    [['whirlwind', 'Whirlwind', 'One more Cleave per fight (learn it if you have not).', [{ k: 'uses', ability: 'cleave', n: 1 }]], ['rally', 'Rally', 'One more Second Wind per fight (learn it if you have not).', [{ k: 'uses', ability: 'second_wind', n: 1 }]]],
    [['executioner', 'Executioner', '+1d6 melee damage against a foe below half HP.', [{ k: 'damage_die', d: 6, with: 'melee', when: 'wounded' }]], ['unbreakable', 'Unbreakable', '+2 max HP per level.', [{ k: 'hp_per_level', n: 2 }]]],
    [['veteran', 'Veteran', '+1 to hit with everything.', [{ k: 'hit', n: 1, with: 'any' }]], ['iron_skin', 'Iron Skin', 'Take 1 less damage from each hit.', [{ k: 'soak', n: 1 }]]],
    [['warlord', 'Warlord', 'Challenge deals +3 damage and you get one more use.', [{ k: 'power', ability: 'challenge', n: 3 }, { k: 'uses', ability: 'challenge', n: 1 }]], ['titan', 'Titan', '+2 Guard.', [{ k: 'guard', n: 2 }]]],
  ],
  ranger: [
    [['tracker', 'Tracker', 'Trained in Survival and Notice.', [{ k: 'skill', skill: 'survival' }, { k: 'skill', skill: 'notice' }]], ['steady_aim', 'Steady Aim', '+1 to hit with ranged weapons.', [{ k: 'hit', n: 1, with: 'ranged' }]]],
    [['volley', 'Volley', 'Learn Volley: shoot every foe around a point.', [{ k: 'uses', ability: 'volley', n: 1 }]], ['pin_down', 'Pin Down', 'Learn Pin Down: a shot that roots a foe.', [{ k: 'uses', ability: 'pin_down', n: 1 }]]],
    [['fleet', 'Fleet', '+1 speed.', [{ k: 'speed', n: 1 }]], ['eagle_eye', 'Eagle Eye', '+4 range with ranged weapons.', [{ k: 'range', n: 4 }]]],
    [['practised', 'Practised Shot', 'One more Aimed Shot per fight.', [{ k: 'uses', ability: 'aimed_shot', n: 1 }]], ['skirmisher', 'Skirmisher', '+1 Guard in light armour or none.', [{ k: 'guard', n: 1, when: 'light' }]]],
    [['deadly_aim', 'Deadly Aim', '+1 damage with ranged weapons.', [{ k: 'damage', n: 1, with: 'ranged' }]], ['keen_eye', 'Keen Eye', 'Ranged criticals on 19 or 20.', [{ k: 'crit', n: 1, with: 'ranged' }]]],
    [['weathered', 'Weathered', '+6 max HP.', [{ k: 'hp', n: 6 }]], ['quick_draw', 'Quick Draw', '+3 initiative.', [{ k: 'initiative', n: 3 }]]],
    [['hail', 'Hail of Arrows', 'One more Volley per fight (learn it if you have not).', [{ k: 'uses', ability: 'volley', n: 1 }]], ['snare_shot', 'Snare Shot', 'One more Pin Down per fight (learn it if you have not).', [{ k: 'uses', ability: 'pin_down', n: 1 }]]],
    [['hunter', 'Hunter', '+1d6 ranged damage against a foe below half HP.', [{ k: 'damage_die', d: 6, with: 'ranged', when: 'wounded' }]], ['forest_ghost', 'Forest Ghost', '+2 Guard while standing in forest.', [{ k: 'guard', n: 2, when: 'in_forest' }]]],
    [['marksman', 'Marksman', '+1 to hit with ranged weapons.', [{ k: 'hit', n: 1, with: 'ranged' }]], ['evasion', 'Evasion', 'Take 1 less damage from each hit.', [{ k: 'soak', n: 1 }]]],
    [['master_hunter', 'Master Hunter', 'Aimed Shot deals another +1d8.', [{ k: 'power', ability: 'aimed_shot', n: 0, d: 8 }]], ['storm', 'Arrow Storm', 'Two more Volleys per fight (learn it if you have not).', [{ k: 'uses', ability: 'volley', n: 2 }]]],
  ],
  rogue: [
    [['shadow', 'Shadow', '+3 to Stealth checks.', [{ k: 'check', skill: 'stealth', n: 3 }]], ['cutpurse', 'Silver Tongue', 'Trained in Persuade and Notice.', [{ k: 'skill', skill: 'persuade' }, { k: 'skill', skill: 'notice' }]]],
    [['vanish', 'Vanish', 'Learn Vanish: hide at once, no check.', [{ k: 'uses', ability: 'vanish', n: 1 }]], ['dirty_trick', 'Dirty Trick', 'Learn Dirty Trick: blind a foe for a round.', [{ k: 'uses', ability: 'dirty_trick', n: 1 }]]],
    [['quick', 'Quick Feet', '+1 speed.', [{ k: 'speed', n: 1 }]], ['finesse', 'Finesse', '+1 to hit with melee weapons.', [{ k: 'hit', n: 1, with: 'melee' }]]],
    [['knife_work', 'Knife Work', 'One more Backstab per fight.', [{ k: 'uses', ability: 'backstab', n: 1 }]], ['slippery', 'Slippery', '+3 to Athletics checks (fleeing).', [{ k: 'check', skill: 'athletics', n: 3 }]]],
    [['assassin', 'Assassin', 'Backstab deals another +1d6.', [{ k: 'power', ability: 'backstab', n: 0, d: 6 }]], ['keen_blade', 'Keen Blade', 'Melee criticals on 19 or 20.', [{ k: 'crit', n: 1, with: 'melee' }]]],
    [['wiry', 'Wiry', '+5 max HP.', [{ k: 'hp', n: 5 }]], ['acrobat', 'Acrobat', '+1 Guard in light armour or none.', [{ k: 'guard', n: 1, when: 'light' }]]],
    [['ghost', 'Ghost', 'One more Vanish per fight (learn it if you have not).', [{ k: 'uses', ability: 'vanish', n: 1 }]], ['cheap_shot', 'Cheap Shot', 'One more Dirty Trick per fight (learn it if you have not).', [{ k: 'uses', ability: 'dirty_trick', n: 1 }]]],
    [['opportunist', 'Opportunist', '+1d6 damage on any attack made with advantage.', [{ k: 'damage_die', d: 6, with: 'any', when: 'advantage' }]], ['cruel', 'Cruel', '+2 damage against a foe below half HP.', [{ k: 'damage', n: 2, with: 'any', when: 'wounded' }]]],
    [['uncanny_dodge', 'Uncanny Dodge', 'Take 1 less damage from each hit.', [{ k: 'soak', n: 1 }]], ['first_blood', 'First Blood', '+4 initiative.', [{ k: 'initiative', n: 4 }]]],
    [['deathblow', 'Deathblow', 'Your critical range grows by 2 with everything.', [{ k: 'crit', n: 2, with: 'any' }]], ['shadowmaster', 'Shadowmaster', 'Two more Backstabs per fight.', [{ k: 'uses', ability: 'backstab', n: 2 }]]],
  ],
  mystic: [
    [['healer', 'Healer', '+2 to every heal you give.', [{ k: 'heal', n: 2 }]], ['warden', 'Warden', '+1 Guard.', [{ k: 'guard', n: 1 }]]],
    [['ward', 'Ward', 'Learn Ward: +2 Guard on an ally for 2 rounds.', [{ k: 'uses', ability: 'ward', n: 1 }]], ['smite', 'Smite', 'Learn Smite: a ranged spell for 2d6 + Spirit.', [{ k: 'uses', ability: 'smite', n: 1 }]]],
    [['devout', 'Devout', 'One more Mend per fight.', [{ k: 'uses', ability: 'mend', n: 1 }]], ['faith_shield', 'Faith Shield', 'Take 1 less damage from each hit.', [{ k: 'soak', n: 1 }]]],
    [['restoration', 'Restoration', '+2 to every heal you give.', [{ k: 'heal', n: 2 }]], ['spirit_lash', 'Spirit Lash', '+1 damage with spells.', [{ k: 'damage', n: 1, with: 'spell' }]]],
    [['bastion', 'Bastion', 'One more Ward per fight (learn it if you have not).', [{ k: 'uses', ability: 'ward', n: 1 }]], ['wrath', 'Wrath', 'One more Smite per fight (learn it if you have not).', [{ k: 'uses', ability: 'smite', n: 1 }]]],
    [['vitality', 'Vitality', '+6 max HP.', [{ k: 'hp', n: 6 }]], ['serene', 'Serene', '+3 initiative, and a passed prayer during a rest heals x2.5 instead of x2.', [{ k: 'initiative', n: 3 }, { k: 'prayer', n: 0.5 }]]],
    [['miracle', 'Miracle', 'Mend heals another 1d8.', [{ k: 'power', ability: 'mend', n: 0, d: 8 }]], ['zealot', 'Zealot', '+1 to hit with everything.', [{ k: 'hit', n: 1, with: 'any' }]]],
    [['sanctuary', 'Sanctuary', '+1 Guard.', [{ k: 'guard', n: 1 }]], ['martyr', 'Martyr', '+1 max HP per level.', [{ k: 'hp_per_level', n: 1 }]]],
    [['radiance', 'Radiance', 'Smite deals another 1d6, and you get one more Smite per fight (learn it if you have not).', [{ k: 'power', ability: 'smite', n: 0, d: 6 }, { k: 'uses', ability: 'smite', n: 1 }]], ['blessed', 'Blessed', '+3 to saves.', [{ k: 'save', n: 3 }]]],
    [['saint', 'Saint', 'Two more Mends per fight.', [{ k: 'uses', ability: 'mend', n: 2 }]], ['avatar', 'Avatar', 'Spell criticals on 19 or 20.', [{ k: 'crit', n: 1, with: 'spell' }]]],
  ],
  arcanist: [
    [['scholar', 'Scholar', 'Trained in Lore and Craft, and +2 to Craft checks at the forge.', [{ k: 'skill', skill: 'lore' }, { k: 'skill', skill: 'craft' }, { k: 'craft', n: 2 }]], ['focus', 'Focus', '+1 to hit with spells.', [{ k: 'hit', n: 1, with: 'spell' }]]],
    [['frost_snare', 'Frost Snare', 'Learn Frost Snare: a cold spell that roots a foe.', [{ k: 'uses', ability: 'frost_snare', n: 1 }]], ['blink', 'Blink', 'Learn Blink: step to a tile within 5.', [{ k: 'uses', ability: 'blink', n: 1 }]]],
    [['reserves', 'Deep Reserves', 'One more Burst per fight.', [{ k: 'uses', ability: 'burst', n: 1 }]], ['arcane_armour', 'Arcane Armour', '+1 Guard.', [{ k: 'guard', n: 1 }]]],
    [['empower', 'Empower', 'Burst deals +2 damage.', [{ k: 'power', ability: 'burst', n: 2 }]], ['quickened', 'Quickened', '+3 initiative.', [{ k: 'initiative', n: 3 }]]],
    [['potent', 'Potent', '+1 damage with spells.', [{ k: 'damage', n: 1, with: 'spell' }]], ['keen_mind', 'Keen Mind', 'Spell criticals on 19 or 20.', [{ k: 'crit', n: 1, with: 'spell' }]]],
    [['resilience', 'Resilience', '+6 max HP.', [{ k: 'hp', n: 6 }]], ['mirror_image', 'Mirror Image', 'Take 1 less damage from each hit.', [{ k: 'soak', n: 1 }]]],
    [['rime', 'Rime', 'One more Frost Snare per fight (learn it if you have not).', [{ k: 'uses', ability: 'frost_snare', n: 1 }]], ['phase', 'Phase', 'One more Blink per fight (learn it if you have not).', [{ k: 'uses', ability: 'blink', n: 1 }]]],
    [['overload', 'Overload', 'Burst deals another 1d6.', [{ k: 'power', ability: 'burst', n: 0, d: 6 }]], ['focused_burst', 'Focused Burst', 'Saves against your Burst are 2 harder.', [{ k: 'dc', n: 2 }]]],
    [['arcane_mastery', 'Arcane Mastery', '+1 to hit with spells.', [{ k: 'hit', n: 1, with: 'spell' }]], ['swift_step', 'Swift Step', '+1 speed.', [{ k: 'speed', n: 1 }]]],
    [['archmage', 'Archmage', 'Two more Bursts per fight.', [{ k: 'uses', ability: 'burst', n: 2 }]], ['spellward', 'Spellward', '+3 to saves.', [{ k: 'save', n: 3 }]]],
  ],
};

export const TALENTS: Record<string, TalentDef> = {};
export const TALENT_CHOICES: Record<CallingId, Array<[string, string]>> = { warrior: [], ranger: [], rogue: [], mystic: [], arcanist: [], paladin: [] };

for (const calling of Object.keys(TABLE) as CallingId[]) {
  TABLE[calling].forEach((pair, i) => {
    const ids = pair.map(([slug, name, text, effects]) => {
      const id = `${calling}.${slug}`;
      if (TALENTS[id]) throw new Error(`duplicate talent ${id}`);
      TALENTS[id] = { id, calling, level: i + 1, name, text, effects };
      return id;
    }) as [string, string];
    TALENT_CHOICES[calling].push(ids);
  });
}

/** The two talents offered at a level for a calling. */
export function talentChoices(calling: CallingId, level: number): readonly [string, string] | null {
  return TALENT_CHOICES[calling][level - 1] ?? null;
}
