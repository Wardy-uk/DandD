// Template names. Phase 3 hands naming to the DM; until then every name here
// is stored with named_by = 'template'. Deterministic from the hash given.

export type Theme = 'meadow' | 'old forest' | 'marsh' | 'highlands' | 'lakeland';
export const THEMES: readonly Theme[] = ['meadow', 'old forest', 'marsh', 'highlands', 'lakeland'];

const REGION_STEMS: Record<Theme, readonly string[]> = {
  meadow: ['Ashford', 'Wealding', 'Brightmere', 'Harrow', 'Sallow', 'Thornby', 'Kestle', 'Oxlea'],
  'old forest': ['Greywood', 'Mirkholt', 'Elderwald', 'Hollin', 'Blackthorn', 'Wychwood', 'Darrow', 'Owlden'],
  marsh: ['Greyfen', 'Sedgemoor', 'Mirewater', 'Rushmere', 'Bitterfen', 'Slough', 'Eelholm', 'Murkmere'],
  highlands: ['Cragmoor', 'Highscar', 'Fellbarrow', 'Stonereach', 'Grimfell', 'Hawkridge', 'Cairnholt', 'Windgap'],
  lakeland: ['Silverwater', 'Tarnside', 'Coldmere', 'Lochan', 'Glassmere', 'Wyvern Water', 'Reedholm', 'Mistwater'],
};
const REGION_FORMS = ['The {s}', '{s}', 'The {s} Reach', 'The {s} Marches', '{s} Vale'];

const TOWN_A = ['Brack', 'Hollow', 'Ash', 'Thorn', 'Kettle', 'Mill', 'Wren', 'Hare', 'Elm', 'Crow', 'Stone', 'Wick', 'Fern', 'Oak', 'Dun', 'Har'];
const TOWN_B = ['well', 'ford', 'stead', 'by', 'ham', 'cross', 'bridge', 'mere', 'dale', 'wick', 'holt', 'thorpe', 'field', 'gate'];

const DUNGEON_ADJ = ['Drowned', 'Hollow', 'Sunken', 'Black', 'Weeping', 'Forgotten', 'Gnawed', 'Silent', 'Bone', 'Red'];
const DUNGEON_NOUN = ['Barrow', 'Delve', 'Crypt', 'Warren', 'Pit', 'Vault', 'Undercroft', 'Mine'];
const RUIN_NOUN = ['Keep', 'Chapel', 'Watchtower', 'Manor', 'Abbey', 'Mill', 'Hall'];
const LANDMARK_FORMS = ['The {a} Stone', 'The {a} Oak', "{n}'s Cairn", 'The {a} Shrine', "{n}'s Tower", 'The {a} Arch'];
const LANDMARK_ADJ = ['Whispering', 'Leaning', 'Hanged', 'Old', 'Split', 'Lonely', 'Grey', 'Singing'];
const PEOPLE = ['Agna', 'Bertil', 'Corwen', 'Dalla', 'Edric', 'Freya', 'Gorm', 'Hild', 'Ivo', 'Jory', 'Maud', 'Osric'];

function pick<T>(list: readonly T[], h: number): T {
  return list[h % list.length];
}

export function regionName(theme: Theme, h: number): string {
  const stem = pick(REGION_STEMS[theme], h);
  return pick(REGION_FORMS, Math.floor(h / 7)).replace('{s}', stem);
}

export function settlementName(h: number): string {
  return pick(TOWN_A, h) + pick(TOWN_B, Math.floor(h / 17));
}

export function dungeonName(h: number): string {
  return `The ${pick(DUNGEON_ADJ, h)} ${pick(DUNGEON_NOUN, Math.floor(h / 11))}`;
}

export function ruinName(h: number): string {
  return `Ruins of ${pick(TOWN_A, h)}${pick(TOWN_B, Math.floor(h / 13))} ${pick(RUIN_NOUN, Math.floor(h / 211))}`;
}

export function landmarkName(h: number): string {
  return pick(LANDMARK_FORMS, h)
    .replace('{a}', pick(LANDMARK_ADJ, Math.floor(h / 7)))
    .replace('{n}', pick(PEOPLE, Math.floor(h / 53)));
}

// Settlement folk (phase 3). Template names until the region naming pass.
const NPC_FIRST = [
  'Agna', 'Bertil', 'Corwen', 'Dalla', 'Edric', 'Freya', 'Gorm', 'Hild', 'Ivo', 'Jory', 'Maud', 'Osric',
  'Alys', 'Brand', 'Cuth', 'Dunstan', 'Elga', 'Fulk', 'Gyth', 'Hamo', 'Isolde', 'Joan', 'Kenric', 'Leof',
  'Mabel', 'Nan', 'Odo', 'Petra', 'Rowan', 'Sabin', 'Tibbe', 'Ulf', 'Wat', 'Wynn', 'Ysolt', 'Ziggy',
];
const NPC_LAST = [
  'Hale', 'Cobb', 'Marsh', 'Thatcher', 'Reeve', 'Fenn', 'Tanner', 'Crowe', 'Ashby', 'Pike', 'Lowe', 'Brack',
  'Sallow', 'Wick', 'Dunn', 'Sedge', 'Mattock', 'Grieve', 'Pell', 'Blight', 'Rook', 'Tarrant', 'Hook', 'Mudd',
];

export function npcName(h: number): string {
  return `${pick(NPC_FIRST, h)} ${pick(NPC_LAST, Math.floor(h / 37))}`;
}

// Phase 3b: the smaller places (sites). Template names until the region naming pass.
const HAMLET_B = ['cote', 'end', 'stead', 'wick', 'hithe', 'ley', 'thwaite', 'combe'];
const SAINTS = ['Saint Agna', 'the Weeping Mother', 'Saint Corwen', 'the Drowned Saint', 'Saint Hild', 'the Hooded One', 'the Old Gods', 'Saint Wat'];
const SITE_ADJ = ['Black', 'Grey', 'Crooked', 'Cold', 'Hollow', 'Mossy', 'Broken', 'Windy', 'Old', 'Red'];
const CAMP_FOLK = ["Charcoal Burners'", "Hunters'", "Tinkers'", "Woodcutters'", "Drovers'", "Peat Cutters'"];
const BOATS = ['Maud', 'Grey Heron', 'Lucky Pike', 'Sallow Queen', 'Eel Wife', 'Bitter Rose'];

/** A template name for a site of the given kind. */
export function siteName(kind: string, h: number): string {
  const a = pick(TOWN_A, h);
  const p = pick(PEOPLE, Math.floor(h / 13));
  const adj = pick(SITE_ADJ, Math.floor(h / 7));
  const v = Math.floor(h / 101) % 3;
  switch (kind) {
    case 'hamlet':
      return a + pick(HAMLET_B, Math.floor(h / 17));
    case 'farmstead':
      return [`${p}'s Farm`, `${a} Farm`, `Old ${a} Steading`][v];
    case 'mill':
      return [`${p}'s Mill`, `${a}ford Mill`, 'The Old Mill'][v];
    case 'camp':
      return pick(CAMP_FOLK, Math.floor(h / 11)) + ' Camp';
    case 'shrine':
      return [`Shrine of ${pick(SAINTS, Math.floor(h / 11))}`, 'The Wayside Shrine', `The ${adj} Shrine`][v];
    case 'watchtower':
      return [`${a} Watch`, `The ${adj} Tower`, `${p}'s Watchtower`][v];
    case 'cave':
      return [`The ${adj} Cave`, `${adj} Hole`, `${p}'s Cave`][v];
    case 'wreck':
      return [`Wreck of the ${pick(BOATS, Math.floor(h / 11))}`, 'The Sunken Barge', `The ${adj} Hulk`][v];
    case 'gallows':
      return [`${a} Gallows`, 'Gallows Hill', 'The Hanging Tree'][v];
    case 'stones':
      return ['The Nine Stones', `The ${adj} Stones`, `The ${p} Ring`][v];
    default:
      return `${adj} ${a}`;
  }
}
