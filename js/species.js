// Plant palette, yard ground covers and reason tags. Numbers are rough planning values, not
// horticultural advice: canopy is the mature crown radius in metres, water is litres a day while
// establishing or in a dry spell, cost is ringgit to buy, plant and look after for two years.

// Geometry kinds, in the order world.js builds its instanced meshes.
export const TREE_KINDS = ['broadleaf', 'conifer', 'palm', 'raintree', 'shrub', 'fruit', 'flowering'];

const kind = (k) => TREE_KINDS.indexOf(k);

// climate: 'tropical' lists below 23.5° latitude, 'temperate' above. 'auto' entries stand in for
// trees from map data and for the Local mix choice; they are never listed in the palette.
// native: true / false within that climate's region, null when it depends on where you are.
export const SPECIES = [
  { id: 'auto-broadleaf', kind: kind('broadleaf'), climate: 'auto', canopy: 4, shade: 2, food: false, native: null, water: 25, cost: 500 },
  { id: 'auto-conifer', kind: kind('conifer'), climate: 'auto', canopy: 3, shade: 1, food: false, native: null, water: 15, cost: 500 },
  { id: 'auto-palm', kind: kind('palm'), climate: 'auto', canopy: 3, shade: 1, food: true, native: null, water: 25, cost: 350 },
  { id: 'auto-raintree', kind: kind('raintree'), climate: 'auto', canopy: 9, shade: 3, food: false, native: null, water: 35, cost: 800 },

  { id: 'raintree', sci: 'Samanea saman', kind: kind('raintree'), scale: 1.1, climate: 'tropical', canopy: 10, shade: 3, food: false, native: false, water: 40, cost: 900, icon: '🌳' },
  { id: 'angsana', sci: 'Pterocarpus indicus', kind: kind('flowering'), scale: 1.15, climate: 'tropical', canopy: 6, shade: 3, food: false, native: true, water: 30, cost: 800, icon: '🌼' },
  { id: 'tembusu', sci: 'Fagraea fragrans', kind: kind('broadleaf'), scale: 1.25, climate: 'tropical', canopy: 4, shade: 2, food: false, native: true, water: 15, cost: 700, icon: '🌲' },
  { id: 'yellowflame', sci: 'Peltophorum pterocarpum', kind: kind('flowering'), scale: 1, climate: 'tropical', canopy: 5, shade: 2, food: false, native: true, water: 20, cost: 600, icon: '🌼' },
  { id: 'ketapang', sci: 'Terminalia catappa', kind: kind('broadleaf'), scale: 1.05, climate: 'tropical', canopy: 6, shade: 3, food: false, native: true, water: 20, cost: 600, icon: '🌳' },
  { id: 'mango', sci: 'Mangifera indica', kind: kind('fruit'), scale: 1, climate: 'tropical', canopy: 5, shade: 2, food: true, native: false, water: 35, cost: 300, icon: '🥭' },
  { id: 'durian', sci: 'Durio zibethinus', kind: kind('fruit'), scale: 1.3, climate: 'tropical', canopy: 5, shade: 2, food: true, native: true, water: 40, cost: 450, icon: '🌰' },
  { id: 'rambutan', sci: 'Nephelium lappaceum', kind: kind('fruit'), scale: 0.8, climate: 'tropical', canopy: 4, shade: 2, food: true, native: true, water: 30, cost: 250, icon: '🍒' },
  { id: 'coconut', sci: 'Cocos nucifera', kind: kind('palm'), scale: 1, climate: 'tropical', canopy: 3, shade: 1, food: true, native: true, water: 30, cost: 350, icon: '🌴' },
  { id: 'pandan', sci: 'Pandanus amaryllifolius', kind: kind('shrub'), scale: 0.7, climate: 'tropical', canopy: 0.8, shade: 0, food: true, native: true, water: 6, cost: 20, icon: '🌿' },
  { id: 'hibiscus', sci: 'Hibiscus rosa-sinensis', kind: kind('shrub'), scale: 1, climate: 'tropical', canopy: 1, shade: 0, food: false, native: false, water: 8, cost: 40, icon: '🌺' },
  { id: 'bougainvillea', sci: 'Bougainvillea spp.', kind: kind('shrub'), scale: 1.1, climate: 'tropical', canopy: 1.2, shade: 0, food: false, native: false, water: 4, cost: 40, icon: '🌸' },

  { id: 'oak', sci: 'Quercus spp.', kind: kind('broadleaf'), scale: 1.3, climate: 'temperate', canopy: 8, shade: 3, food: false, native: null, water: 40, cost: 900, icon: '🌳' },
  { id: 'maple', sci: 'Acer spp.', kind: kind('broadleaf'), scale: 1.1, climate: 'temperate', canopy: 6, shade: 3, food: false, native: null, water: 35, cost: 800, icon: '🍁' },
  { id: 'pine', sci: 'Pinus spp.', kind: kind('conifer'), scale: 1.2, climate: 'temperate', canopy: 3, shade: 1, food: false, native: null, water: 15, cost: 600, icon: '🌲' },
  { id: 'cherry', sci: 'Prunus spp.', kind: kind('flowering'), scale: 0.9, climate: 'temperate', canopy: 4, shade: 2, food: true, native: null, water: 25, cost: 500, icon: '🌸' },
  { id: 'apple', sci: 'Malus domestica', kind: kind('fruit'), scale: 0.8, climate: 'temperate', canopy: 3.5, shade: 1, food: true, native: null, water: 30, cost: 300, icon: '🍎' },
  { id: 'lavender', sci: 'Lavandula spp.', kind: kind('shrub'), scale: 0.6, climate: 'temperate', canopy: 0.6, shade: 0, food: false, native: null, water: 2, cost: 20, icon: '🪻' },
  { id: 'currant', sci: 'Ribes spp.', kind: kind('shrub'), scale: 0.8, climate: 'temperate', canopy: 0.8, shade: 0, food: true, native: null, water: 6, cost: 25, icon: '🫐' },
];

export const AUTO_SPECIES = Object.fromEntries(SPECIES.map((s, i) => [s, i]).filter(([s]) => s.climate === 'auto').map(([s, i]) => [s.kind, i]));
export const speciesIndex = (id) => SPECIES.findIndex((s) => s.id === id);

export function paletteFor(lat) {
  const climate = Math.abs(lat) < 23.5 ? 'tropical' : 'temperate';
  return SPECIES.map((s, i) => [i, s]).filter(([, s]) => s.climate === climate).map(([i]) => i);
}

export const isShrub = (s) => s.kind === kind('shrub');

// Yard ground covers, painted on a 2 m grid. runoff is the share of rain that runs off
// (rational-method coefficient), water is litres per m² per day in a dry spell, cost is RM per m²,
// care is RM per m² a year of upkeep after the first two years (placeholders).
export const COVERS = [
  { id: 'lawn', color: '#8fcf6a', runoff: 0.25, water: 4, cost: 15, care: 3, icon: '🟩' },
  { id: 'flowers', color: '#e58bd0', runoff: 0.2, water: 3, cost: 40, care: 6, icon: '🌷' },
  { id: 'veg', color: '#a4823f', runoff: 0.2, water: 5, cost: 30, care: 8, icon: '🥬' },
  { id: 'raingarden', color: '#4fa3a0', runoff: 0.02, water: 0, cost: 120, care: 4, icon: '💧' },
  { id: 'mulch', color: '#7a5a3a', runoff: 0.3, water: 0, cost: 10, care: 2, icon: '🟫' },
  { id: 'paving', color: '#b9b4ab', runoff: 0.9, water: 0, cost: 90, care: 1, icon: '⬜' },
];
export const YARD_CELL = 2; // metres per yard cover cell
export const YARD_CELLS = 20; // cells per yard side (a 40 m square)

// Why players chose what they did. Icons carry the meaning for readers who skip the words.
export const REASONS = [
  { id: 'shade', icon: '🌳' },
  { id: 'cooling', icon: '❄️' },
  { id: 'food', icon: '🍎' },
  { id: 'beauty', icon: '🌸' },
  { id: 'memory', icon: '🏡' },
  { id: 'safety', icon: '🛡️' },
  { id: 'water', icon: '💧' },
  { id: 'wildlife', icon: '🐦' },
  { id: 'play', icon: '⚽' },
  { id: 'walk', icon: '🚶' },
  { id: 'jobs', icon: '💼' },
  { id: 'homes', icon: '🏠' },
];
export const reasonById = Object.fromEntries(REASONS.map((r) => [r.id, r]));
