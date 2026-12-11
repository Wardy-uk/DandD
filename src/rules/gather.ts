// Gathering: what the ground where an adventurer stands can give (wood,
// hides, ore, stones), the check that finds it and how much it brings in.
// Pure: the caller supplies the ground, the dice and the caps. Shared with
// the client, which shows the Gather button only where this finds something.
import type { CheckResult, Difficulty } from './talk.ts';
import { GATHER_GREAT_BONUS, GATHER_GREAT_MARGIN, GATHER_YIELD } from './tuning.ts';
import type { Skill, Stat } from './types.ts';
import { T } from '../world/tiles.ts';

export type GatherMaterial = keyof typeof GATHER_YIELD;

export interface GatherSpot {
  material: GatherMaterial;
  /** What is being looked for, in plain words (for the DM and the player). */
  what: string;
  stat: Stat;
  skill: Skill;
  difficulty: Difficulty;
}

/** The materials' names as players see them (the same words as the quest board's gather notices). */
export const GATHER_NAMES: Record<GatherMaterial, string> = { wood: 'seasoned wood', hide: 'leather scraps', metal: 'scrap metal', gem: 'rough gems' };

/**
 * What the ground at (x, y) can give, or null where there is nothing worth
 * carrying (roads, sand, water's edge, paving). Near a ruin: scrap metal from
 * its stones. Among rock: stones worth cutting where it crowds in (a pass, or
 * three or more rock tiles beside you), else ore on stony ground or by a rock
 * face. Woodland: deadwood. Marsh: bog oak. Open grass: game, for hides.
 */
export function gatherSpot(terrainAt: (x: number, y: number) => number, x: number, y: number, nearRuin: boolean): GatherSpot | null {
  const under = terrainAt(x, y);
  if (under === T.VOID || under === T.WATER || under === T.RIVER || under === T.SHALLOWS || under === T.FORD) return null;
  if (nearRuin) return { material: 'metal', what: 'old iron among the ruin stones', stat: 'wits', skill: 'notice', difficulty: 'normal' };
  let rocks = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && terrainAt(x + dx, y + dy) === T.ROCK) rocks++;
  if (under === T.PASS || rocks >= 3) return { material: 'gem', what: 'stones worth cutting in the rock', stat: 'wits', skill: 'notice', difficulty: 'hard' };
  if (under === T.STONY || rocks > 0) return { material: 'metal', what: 'ore in the rock', stat: 'might', skill: 'athletics', difficulty: 'normal' };
  if (under === T.FOREST) return { material: 'wood', what: 'deadwood and fallen branches', stat: 'wits', skill: 'survival', difficulty: 'easy' };
  if (under === T.MARSH) return { material: 'wood', what: 'bog oak in the mire', stat: 'wits', skill: 'survival', difficulty: 'normal' };
  if (under === T.GRASS) return { material: 'hide', what: 'game to snare for hides', stat: 'wits', skill: 'survival', difficulty: 'normal' };
  return null;
}

/** How much a search brings in: nothing on a failed check, more for a check passed well. */
export function gatherYield(spot: GatherSpot, check: Pick<CheckResult, 'passed' | 'total' | 'dc'>): number {
  if (!check.passed) return 0;
  return GATHER_YIELD[spot.material] + (check.total - check.dc >= GATHER_GREAT_MARGIN ? GATHER_GREAT_BONUS : 0);
}
