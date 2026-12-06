// One line of colour per round, from templates. The AI DM replaces this in
// phase 3; until then these keep a fight from reading like a spreadsheet.
// Grim and adult; swearing is fine; nothing sexual.
import type { Rng } from './dice.ts';
import { pick } from './dice.ts';

const OPENING = [
  '{foe} comes out of nowhere, all teeth and bad intentions.',
  'Something moves where nothing should. {foe}, and it has seen you.',
  'The air goes still. Then {foe} is on the move, and it is not running away.',
  '{hero} has about a heartbeat to decide this is a bad idea. Too late.',
  'Bloody hell. {foe}, and it is coming straight for {hero}.',
  'The birds stop singing. {foe} steps into the open.',
];

const EVEN = [
  'Mud, sweat and the stink of fear. Nobody is winning yet.',
  '{foe} circles, looking for the soft spot.',
  'Steel scrapes on steel. {hero} spits blood and grins anyway.',
  'Somewhere a crow settles in to watch. It knows how this ends; you do not.',
  '{foe} snarls something that is definitely an insult.',
  'Breath comes ragged. The ground is churned to slop underfoot.',
  '{hero} mutters a curse that would make a sailor blush.',
];

const HERO_HURT = [
  '{hero} is bleeding badly now. This could go very wrong.',
  'Every breath hurts. {hero} wonders, briefly, if it was worth it.',
  'Blood in the eyes, blood in the mouth. {hero} keeps going.',
  'Fuck. That one hurt. {hero} staggers but stays up.',
  '{foe} can smell it now: {hero} is weakening.',
];

const FOE_HURT = [
  '{foe} is hurt and furious about it.',
  '{foe} limps, leaving a dark trail. It will not last much longer.',
  'There is fear in {foe} now. It is looking for a way out.',
  '{foe} howls. Good. Let it hurt.',
  'One more good hit and {foe} is carrion.',
];

const DOWN = [
  '{down} is down in the dirt and not moving. Someone do something.',
  '{down} lies still. Breathing, maybe. For now.',
  'The world tilts and {down} hits the ground hard.',
];

const AFTERMATH = [
  'Quiet, apart from the flies. {down} still needs help.',
  'The fighting is over. {down} is not getting up on their own.',
];

function fill(t: string, vars: Record<string, string>): string {
  return t.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');
}

export interface RoundSituation {
  round: number;
  hero: string;
  foe: string | null;
  heroHurt: boolean;
  foeHurt: boolean;
  down: string | null;
}

export function roundLine(rng: Rng, s: RoundSituation): string {
  const vars = { hero: s.hero, foe: s.foe ?? 'the enemy', down: s.down ?? s.hero };
  if (s.foe === null && s.down) return fill(pick(rng, AFTERMATH), vars);
  if (s.round === 1) return fill(pick(rng, OPENING), vars);
  if (s.down) return fill(pick(rng, DOWN), vars);
  if (s.heroHurt && (!s.foeHurt || rng.next() < 0.5)) return fill(pick(rng, HERO_HURT), vars);
  if (s.foeHurt) return fill(pick(rng, FOE_HURT), vars);
  return fill(pick(rng, EVEN), vars);
}

/** Every template, for the tests (no em dashes, nothing empty). */
export const ALL_TEMPLATES: readonly string[] = [...OPENING, ...EVEN, ...HERO_HURT, ...FOE_HURT, ...DOWN, ...AFTERMATH];
