// Phase 3b: what a site holds. Inhabited sites (farmsteads, mills, camps,
// shrines, watchtowers) have someone there to talk to (npcs.ts siteFolk);
// the others hold a find, once per adventurer: a cave or a wreck a cache
// (gold, maybe an item, from the loot tables, capped by danger), a gallows or
// a ring of stones a piece of lore and a lead to a real place nearby. Rules
// only: no AI cost to generate. Caves, stones, gallows and wrecks may also
// have a guardian on the day (life.ts); a guarded cache pays only once that
// day's guardian has been beaten. Every find is once per PLAYER, so a second
// adventurer of the same player cannot farm it.
/** A guardian beaten this close (tiles) to its site lets the winners at the cache at once. */
const GUARD_NEAR = 4;
import type { FightState } from '../rules/fight.ts';
import { dayOf } from '../rules/jobs.ts';
import { siteGuarded } from '../rules/life.ts';
import { lootItem, makeItem, rollRarity } from '../rules/items.ts';
import type { ItemSpec } from '../rules/items.ts';
import { SITE_CACHE_GOLD_BASE, SITE_CACHE_GOLD_PER_DANGER, SITE_LORE_XP } from '../rules/tuning.ts';
import { regionDanger } from '../world/regions.ts';
import { regionOfTile } from '../world/tiles.ts';
import { insertItem } from './characters.ts';
import { tx } from './db.ts';
import type { Adv, Game } from './game.ts';
import { strHash } from './npcs.ts';

const LORE: Record<string, readonly string[]> = {
  gallows: [
    'Someone has scratched names into the crossbeam, a dozen at least, the newest still pale.',
    'A rope still hangs here, cut, not untied. Whoever was on it was taken down in a hurry.',
    'Crows have the place to themselves. A notice nailed to the post has rotted to a single word: "thief".',
  ],
  stones: [
    'The stones are warm to the touch on the side away from the sun.',
    'Someone has left offerings in the middle of the ring: bones, a child’s shoe, a coin bent double.',
    'Old marks are cut into the tallest stone, worn almost smooth: a ring, a line, and an eye.',
  ],
};

export class SiteManager {
  private game: Game;

  /** Guardians beaten today ("siteId:day"). In memory, like the guardians themselves (a restart brings them back). */
  private beaten = new Set<string>();

  constructor(game: Game) {
    this.game = game;
    game.hooks.arrive.push((a, placeId) => this.onArrive(a, placeId));
    game.hooks.fightEnd.push((s) => this.onFightEnd(s));
  }

  /** Whether any adventurer of this adventurer's player has already had this site's find. */
  found(advId: number, placeId: string): boolean {
    return (
      this.game.ctx.db
        .prepare('SELECT 1 FROM site_finds f JOIN adventurers a ON a.id = f.adventurer_id WHERE f.place_id = ? AND a.player_id = (SELECT player_id FROM adventurers WHERE id = ?)')
        .get(placeId, advId) !== undefined
    );
  }

  /** Whether the site has a guardian today that nobody has beaten yet. */
  guarded(placeId: string): boolean {
    const day = dayOf(this.game.ctx.clock().getTime());
    return siteGuarded(this.game.seed, placeId, day) && !this.beaten.has(`${placeId}:${day}`);
  }

  /** A site's guardian beaten: noted for today, and winners standing by the cache get it now. */
  private onFightEnd(s: FightState): void {
    if (s.source.kind !== 'roam' || s.source.siteId === null || s.status !== 'won') return;
    const siteId = s.source.siteId;
    this.beaten.add(`${siteId}:${dayOf(this.game.ctx.clock().getTime())}`);
    const p = this.game.placeInfo(siteId);
    if (!p) return;
    for (const c of s.combatants) {
      if (c.side !== 'hero' || c.status !== 'up') continue;
      const a = this.game.adv(c.advId as number);
      if (a && a.plane === 'world' && Math.max(Math.abs(a.x - p.x), Math.abs(a.y - p.y)) <= GUARD_NEAR) this.onArrive(a, siteId);
    }
  }

  /** @internal Arriving at a site: the find, once per adventurer. */
  onArrive(a: Adv, placeId: string): void {
    if (!a.char) return;
    const p = this.game.placeInfo(placeId);
    if (!p || !['cave', 'wreck', 'gallows', 'stones'].includes(p.kind)) return;
    if (this.found(a.id, placeId)) return;
    if ((p.kind === 'cave' || p.kind === 'wreck') && this.guarded(placeId)) {
      this.game.dm.addLine([a], 'system', null, `Something guards ${p.name}. Whatever is hidden here stays hidden until it is dealt with.`, placeId);
      return;
    }
    const danger = regionDanger(regionOfTile(p.x), regionOfTile(p.y));
    const db = this.game.ctx.db;
    const nowIso = this.game.ctx.clock().toISOString();
    const rng = this.game.rng;
    if (p.kind === 'cave' || p.kind === 'wreck') {
      const gold = SITE_CACHE_GOLD_BASE + SITE_CACHE_GOLD_PER_DANGER * danger + Math.floor(rng.next() * 4 * danger);
      const items: ItemSpec[] = [];
      if (rng.next() < 0.45) items.push(lootItem(rng, danger));
      if (p.kind === 'wreck' && rng.next() < 0.4) items.push(makeItem(rng, 'potion', danger, rollRarity(rng, danger)));
      tx(db, () => {
        db.prepare('INSERT INTO site_finds (adventurer_id, place_id, found_at, what) VALUES (?, ?, ?, ?)').run(a.id, placeId, nowIso, 'cache');
        for (const it of items) a.char?.items.push(insertItem(db, it, 'adventurer', a.id, null, false, nowIso));
        a.goldUnbanked += gold;
        this.game.saveChar(a);
      });
      const what = [`${gold} gold`, ...items.map((i) => i.name)].join(', ');
      this.game.chronicle.write('site_find', p.x, p.y, placeId, `${a.name} found what was hidden at ${p.name}.`, [{ kind: 'adv', ref: String(a.id) }]);
      this.game.dm.addLine([a], 'system', null, p.kind === 'cave' ? `Tucked in a crack at the back of ${p.name}: ${what}.` : `Picking through ${p.name}, you find ${what}.`, placeId);
      this.game.sendSheet(a);
      return;
    }
    // Gallows and stones: a piece of lore, a little XP, and a lead to somewhere real nearby.
    const lore = LORE[p.kind][strHash(`${this.game.seed}:${placeId}`) % LORE[p.kind].length];
    db.prepare('INSERT INTO site_finds (adventurer_id, place_id, found_at, what) VALUES (?, ?, ?, ?)').run(a.id, placeId, nowIso, 'lore');
    this.game.chronicle.write('site_find', p.x, p.y, placeId, `${a.name} read the signs at ${p.name}.`, [{ kind: 'adv', ref: String(a.id) }]);
    this.game.dm.addLine([a], 'system', null, lore, placeId);
    const lead = this.leadFrom(a, p);
    if (lead) this.game.dm.addLine([a], 'system', null, `It puts you in mind of something: ${lead} (see Leads).`, placeId);
    this.game.gainXp(a, SITE_LORE_XP + 2 * danger);
  }

  /** A lead in this region nobody has given this adventurer yet, pointing at a real place; noted as heard. */
  private leadFrom(a: Adv, p: { x: number; y: number; name: string }): string | null {
    const rx = regionOfTile(p.x);
    const ry = regionOfTile(p.y);
    this.game.naming.ensureLore(rx, ry);
    const heard = new Set((this.game.ctx.db.prepare('SELECT lead_id FROM leads_heard WHERE adventurer_id = ?').all(a.id) as Array<{ lead_id: number }>).map((r) => r.lead_id));
    const lead = this.game.naming.leadsNear(rx, ry).find((l) => !heard.has(l.id));
    if (!lead) return null;
    this.game.ctx.db.prepare('INSERT OR IGNORE INTO leads_heard (adventurer_id, lead_id, heard_at, from_npc) VALUES (?, ?, ?, NULL)').run(a.id, lead.id, this.game.ctx.clock().toISOString());
    this.game.emit({ to: 'player', playerId: a.playerId, msg: { t: 'leads', advId: a.id, leads: this.game.dm.leadsOf(a.id) } });
    // Phase 4a: a lore site's lead can be taken up as an arc.
    this.game.arcs.offer(a, { k: 'lead', placeId: lead.placeId, giverNpcId: null, leadId: lead.id });
    return lead.text;
  }
}
