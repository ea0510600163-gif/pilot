import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const OUT = join(process.cwd(), 'assets', 'game-stock')
const MANIFEST = join(OUT, 'manifest.json')

const CATEGORY_LABELS = {
  character: 'cartoon character',
  animal: 'animal',
  insect: 'insect',
  nature: 'nature scenery prop',
  food: 'food item',
  furniture: 'furniture piece',
  vehicle: 'vehicle',
  space: 'sci-fi space prop',
  building: 'building structure'
}

const SYNONYMS = {
  king: ['royal', 'crown', 'monarch', 'ruler'],
  queen: ['royal', 'crown', 'monarch'],
  knight: ['warrior', 'armored', 'soldier', 'sword'],
  warrior: ['fighter', 'soldier', 'sword'],
  soldier: ['military', 'army', 'warrior'],
  doctor: ['medical', 'physician', 'health'],
  nurse: ['medical', 'hospital'],
  surgeon: ['medical', 'hospital', 'doctor'],
  patient: ['hospital', 'medical'],
  chef: ['cook', 'kitchen', 'food'],
  cook: ['kitchen', 'food', 'chef'],
  farmer: ['farm', 'agriculture'],
  farm: ['farmer', 'barn', 'agriculture'],
  pirate: ['sailor', 'sea', 'adventure'],
  robot: ['machine', 'sci-fi', 'technology'],
  alien: ['sci-fi', 'space', 'creature'],
  monster: ['creature', 'scary', 'fantasy'],
  dragon: ['fantasy', 'creature', 'mythical'],
  wizard: ['magic', 'fantasy', 'sorcerer'],
  witch: ['magic', 'fantasy', 'halloween'],
  ghost: ['spooky', 'halloween', 'spirit'],
  skeleton: ['spooky', 'halloween', 'bones'],
  zombie: ['spooky', 'monster', 'undead'],
  hero: ['character', 'protagonist'],
  baby: ['child', 'kid', 'cute'],
  kid: ['child', 'boy', 'girl'],
  boy: ['child', 'kid'],
  girl: ['child', 'kid'],
  man: ['male', 'person'],
  woman: ['female', 'person'],
  dog: ['pet', 'canine', 'puppy'],
  puppy: ['dog', 'pet', 'cute'],
  cat: ['pet', 'feline', 'kitten'],
  kitten: ['cat', 'pet', 'cute'],
  dinosaur: ['dino', 'prehistoric', 'reptile'],
  trex: ['dinosaur', 't-rex', 'predator', 'prehistoric'],
  dino: ['dinosaur', 'prehistoric'],
  shark: ['sea', 'ocean', 'predator', 'fish'],
  whale: ['sea', 'ocean', 'mammal'],
  fish: ['sea', 'ocean', 'aquatic'],
  bird: ['avian', 'feather', 'animal'],
  penguin: ['bird', 'antarctica', 'snow'],
  owl: ['bird', 'night'],
  eagle: ['bird', 'predator'],
  duck: ['bird', 'pond'],
  chicken: ['bird', 'farm'],
  rooster: ['bird', 'farm'],
  pig: ['farm', 'piglet'],
  cow: ['farm', 'cattle'],
  horse: ['farm', 'ride', 'mammal'],
  sheep: ['farm', 'wool'],
  goat: ['farm'],
  elephant: ['safari', 'mammal', 'trunk'],
  lion: ['safari', 'wild', 'predator'],
  tiger: ['safari', 'wild', 'predator'],
  bear: ['wild', 'forest'],
  wolf: ['wild', 'forest', 'predator'],
  fox: ['wild', 'forest'],
  deer: ['forest', 'wild'],
  rabbit: ['cute', 'bunny'],
  turtle: ['reptile', 'sea'],
  frog: ['pond', 'amphibian'],
  snake: ['reptile'],
  spider: ['bug', 'arachnid', 'spooky'],
  bee: ['insect', 'honey', 'buzz'],
  butterfly: ['insect', 'garden'],
  ant: ['insect'],
  beetle: ['insect', 'bug'],
  tree: ['plant', 'nature', 'forest'],
  flower: ['plant', 'garden', 'bloom'],
  mushroom: ['fungus', 'plant', 'forest'],
  grass: ['plant', 'ground'],
  rock: ['stone', 'nature'],
  stone: ['rock'],
  mountain: ['landscape', 'nature'],
  cloud: ['sky'],
  car: ['vehicle', 'automobile', 'drive'],
  truck: ['vehicle', 'cargo'],
  bus: ['vehicle', 'transport'],
  boat: ['vessel', 'water', 'nautical'],
  ship: ['vessel', 'sea', 'nautical'],
  train: ['vehicle', 'railway'],
  plane: ['aircraft', 'fly'],
  rocket: ['space', 'vehicle', 'launch'],
  tank: ['military', 'vehicle', 'armored'],
  chair: ['seat', 'furniture'],
  table: ['furniture', 'desk'],
  sofa: ['couch', 'seat', 'furniture'],
  couch: ['sofa', 'seat', 'furniture'],
  bed: ['furniture', 'sleep'],
  lamp: ['light', 'lighting'],
  door: ['building', 'entrance'],
  house: ['building', 'home'],
  castle: ['building', 'fortress', 'medieval'],
  tower: ['building', 'castle'],
  cake: ['food', 'dessert', 'sweet', 'birthday'],
  bread: ['food', 'bakery'],
  burger: ['food', 'fast-food'],
  pizza: ['food', 'italian'],
  apple: ['food', 'fruit'],
  banana: ['food', 'fruit'],
  egg: ['food'],
  cheese: ['food', 'dairy'],
  cupcake: ['food', 'dessert', 'sweet'],
  glass: ['glassware', 'drink'],
  bottle: ['drink', 'container'],
  gun: ['weapon', 'firearm'],
  sword: ['weapon', 'medieval'],
  shield: ['weapon', 'armor'],
  hammer: ['tool', 'weapon'],
  wrench: ['tool'],
  crate: ['box', 'container', 'storage'],
  box: ['crate', 'container'],
  barrel: ['container', 'wooden'],
  vase: ['decor', 'ceramic'],
  guitar: ['music', 'instrument'],
  camera: ['photo', 'video', 'electronics'],
  phone: ['electronics', 'mobile'],
  computer: ['electronics', 'technology'],
  tv: ['electronics', 'television'],
  watch: ['clock', 'time'],
  clock: ['time'],
  helmet: ['armor', 'safety'],
  hat: ['clothing', 'headwear'],
  boot: ['shoe', 'footwear', 'clothing'],
  shoe: ['footwear', 'clothing'],
  fisherman: ['fishing', 'sea'],
  rain: ['weather', 'storm'],
  snow: ['winter', 'weather'],
  fire: ['flame', 'campfire'],
  crystal: ['gem', 'mine', 'fantasy'],
  gem: ['jewel', 'crystal'],
  coin: ['money', 'gold', 'treasure'],
  gold: ['treasure', 'coin'],
  treasure: ['chest', 'gold', 'pirate'],
  chest: ['treasure', 'box']
}

function humanize(raw) {
  const words = String(raw ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase())
  return words
}

function glbChunks(buf) {
  if (!buf || buf.subarray(0, 4).toString() !== 'glTF') return null
  const jsonLen = buf.readUInt32LE(12)
  if (buf.subarray(16, 20).toString('latin1') !== 'JSON') return null
  try {
    return JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'))
  } catch {
    return null
  }
}

function analyzeGlb(buf) {
  const json = glbChunks(buf)
  if (!json) return { triangles: 0, tokens: [], shapeTags: [] }
  const tokens = []
  const pushNames = (list) => {
    for (const item of list ?? []) {
      if (item && typeof item.name === 'string') tokens.push(...humanize(item.name))
    }
  }
  pushNames(json.meshes)
  pushNames(json.nodes)
  pushNames(json.materials)
  pushNames(json.skins)
  let triangles = 0
  const mins = [Infinity, Infinity, Infinity]
  const maxs = [-Infinity, -Infinity, -Infinity]
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      const pos = json.accessors?.[prim.attributes?.POSITION]
      const posCount = pos?.count ?? 0
      const idxCount = prim.indices !== undefined ? (json.accessors?.[prim.indices]?.count ?? 0) : 0
      triangles += Math.round((idxCount || posCount) / 3)
      if (pos && Array.isArray(pos.min) && Array.isArray(pos.max)) {
        for (let i = 0; i < 3; i++) {
          mins[i] = Math.min(mins[i], pos.min[i])
          maxs[i] = Math.max(maxs[i], pos.max[i])
        }
      }
    }
  }
  const shapeTags = []
  if (Number.isFinite(mins[0])) {
    const size = [maxs[0] - mins[0], maxs[1] - mins[1], maxs[2] - mins[2]]
    const [sx, sy, sz] = size
    if (sy > sx * 1.6 && sy > sz * 1.6) shapeTags.push('tall')
    if (sy < sx * 0.45 && sy < sz * 0.45) shapeTags.push('flat')
    if (sz > sx * 2 && sz > sy * 2) shapeTags.push('long')
    if (sx > sy * 2 && sx > sz * 2) shapeTags.push('wide')
  }
  return { triangles, tokens, shapeTags }
}

const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'))
let missing = 0
const enriched = manifest.map((entry) => {
  const abs = join(OUT, entry.category, entry.file)
  if (!existsSync(abs)) { missing++; return entry }
  const analysis = analyzeGlb(readFileSync(abs))
  const nameWords = humanize(entry.name)
  const idWords = String(entry.id).split('-').filter(Boolean)
  const anims = Array.isArray(entry.animations) ? entry.animations.filter(Boolean) : []
  const tags = new Set()
  const add = (t) => { if (typeof t === 'string' && t.trim()) tags.add(t.trim().toLowerCase()) }
  for (const w of [...nameWords, ...idWords]) {
    add(w)
    for (const syn of SYNONYMS[w] ?? []) add(syn)
  }
  add(entry.category)
  for (const w of humanize(CATEGORY_LABELS[entry.category] ?? entry.category)) add(w)
  for (const w of humanize(entry.source ?? '')) add(w)
  for (const a of anims) { add(a.split(/\s+/)[0]); add('animated') }
  if (entry.rigged) { add('rigged'); add('animated') }
  for (const t of analysis.tokens) {
    if (t.length >= 3) {
      add(t)
      for (const syn of SYNONYMS[t] ?? []) add(syn)
    }
  }
  for (const t of analysis.shapeTags) add(t)
  add('low-poly')
  add('3d')
  add('model')
  if (entry.category === 'character') add('cartoon')
  const human = nameWords.length ? nameWords.join(' ') : entry.id
  const catLabel = CATEGORY_LABELS[entry.category] ?? entry.category
  const animText = anims.length ? `, rigged, animated (${anims.slice(0, 6).join(', ')}${anims.length > 6 ? `, +${anims.length - 6} more` : ''})` : entry.rigged ? ', rigged' : ''
  const triText = analysis.triangles > 0 ? `, low-poly ~${analysis.triangles} triangles` : ''
  const description = `${human} — ${catLabel}${animText}${triText}. Source: ${entry.source}.`
  return { ...entry, description, tags: [...tags].slice(0, 48) }
})

if (missing > 0) {
  console.error(`build-stock-index: ${missing} model file(s) missing on disk — manifest left unchanged`)
  process.exit(1)
}
writeFileSync(MANIFEST, JSON.stringify(enriched, null, 1), 'utf8')
const sample = enriched.find((e) => e.id === 'trex') ?? enriched[0]
console.log(`indexed ${enriched.length} models`)
console.log(JSON.stringify(sample, null, 1))
