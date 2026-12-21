import { ruleConflict, type GenerateOptions } from '../engine/generator/generate.ts';
import type { RuleKind } from '../engine/types.ts';

/** All base-game rule kinds supported by the interactive puzzle generator. */
export const RANDOM_GENERATOR_RULES: readonly RuleKind[] = [
  'areaNumber',
  'range',
  'shapeBank',
  'polyomino',
  'gemini',
  'delta',
  'rose',
  'sizeSeparation',
  'solitude',
  'boxy',
  'nonBoxy',
  'inequality',
  'difference',
  'mingle',
  'match',
  'mismatch',
  'fenceShape',
  'compass',
  'watchtower',
  'bricky',
  'loopy',
];

/** Lunar Lights DLC rule kinds supported by the interactive puzzle generator. */
export const DLC_GENERATOR_RULES: readonly RuleKind[] = [
  'replicas',
  'calipers',
  'anchor',
  'balloon',
  'balance',
  'sectioned',
  'submatch',
  'areaAffinity',
  'polyominoAffinity',
  'etchedPrecision',
  'meticulous',
  'crossbridge',
  'etchedBoxy',
  'etchedNonBoxy',
];

const dlcFallback: readonly (readonly RuleKind[])[] = [
  ['areaNumber', 'anchor'], ['areaNumber', 'balance'], ['areaNumber', 'sectioned'],
];
const dlcLargeFallback: readonly (readonly RuleKind[])[] = [
  ['polyomino', 'sectioned'], ['polyomino', 'anchor'],
];
const dlcFamilies: readonly (readonly RuleKind[])[] = [
  ...dlcFallback,
  ['areaNumber', 'calipers'], ['areaNumber', 'balloon'], ['areaNumber', 'areaAffinity'],
  ['areaNumber', 'etchedPrecision'], ['areaNumber', 'etchedBoxy'], ['areaNumber', 'etchedNonBoxy'],
  ['areaNumber', 'polyominoAffinity'], ['areaNumber', 'submatch'],
  ['areaNumber', 'replicas'], ['areaNumber', 'replicas', 'meticulous'],
];
const dlcMediumFamilies: readonly (readonly RuleKind[])[] = [
  ['polyomino', 'anchor'], ['polyomino', 'sectioned'], ['range', 'anchor'], ['range', 'balance'],
  ['polyomino', 'balloon'], ['polyomino', 'calipers'], ['polyomino', 'etchedBoxy'], ['polyomino', 'etchedNonBoxy'],
  ['polyomino', 'areaAffinity'], ['polyomino', 'replicas'], ['polyomino', 'replicas', 'meticulous'],
];
const dlcLargeFamilies: readonly (readonly RuleKind[])[] = [
  ['polyomino', 'sectioned'], ['polyomino', 'anchor'], ['polyomino', 'balloon'], ['polyomino', 'calipers'],
  ['polyomino', 'etchedBoxy'], ['polyomino', 'etchedNonBoxy'], ['polyomino', 'replicas'],
];

/** Build True Random generation options for Lunar Lights DLC rules. */
export function buildDlcRandomOptions(
  stars: readonly [number, number] = [1, 7],
  rand: () => number = Math.random,
  size: RandomSize = 'auto',
  lastRetry = false,
  cycle?: RandomRuleCycle,
): GenerateOptions {
  const a = Math.min(7, Math.max(1, Math.round(stars[0])));
  const b = Math.min(7, Math.max(1, Math.round(stars[1])));
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const side = Number(size);
  const band = Number.isInteger(side) && side >= 4 && side <= 20 ? [side, side] as const
    : size === 'medium' || size === 'small' || size === 'large' ? bands[size] : [4, 6] as const;
  const isLarge = size === 'large' || (Number.isInteger(side) && side >= 10);
  const isMedium = !isLarge && (size === 'medium' || (Number.isInteger(side) && side >= 7));
  const max = size === 'medium' ? (lo >= 6 ? 8 : 9) : size === 'large' ? 13 : band[1];
  const width = randInt(rand, band[0], max);
  const height = randInt(rand, Math.max(band[0], width - 1), Math.min(max, width + 1));
  const families = lastRetry
    ? (isLarge || isMedium ? dlcLargeFallback : dlcFallback)
    : (isLarge ? dlcLargeFamilies : isMedium ? dlcMediumFamilies : dlcFamilies);
  const index = cycle && !lastRetry
    ? cycle.draw('dlc/' + size + '/' + lo + '-' + hi, families.length, rand)
    : randInt(rand, 0, families.length - 1);
  const rules = [...families[index]];
  return {
    width,
    height,
    rules,
    stars: [lo, hi],
    mask: 'rect',
    walls: isLarge || isMedium,
    attempts: 120,
    maxMs: isLarge ? 12_000 : 8_000,
  };
}

/** Strong standalone/backbone rules that reliably produce unique puzzles. */
const ANCHOR_RULES: readonly RuleKind[] = [
  'areaNumber',
  'range',
  'shapeBank',
  'polyomino',
  'fenceShape',
  'compass',
  'rose',
  'gemini',
  'delta',
  'inequality',
  'difference',
  'nonBoxy',
  'mingle',
  'watchtower',
  'mismatch',
];

const SYMBOL_BACKBONES: readonly RuleKind[] = ['areaNumber', 'polyomino', 'fenceShape', 'compass'];
const SIZE_BACKBONES: readonly RuleKind[] = ['areaNumber', 'range', 'shapeBank', 'polyomino', 'rose', 'fenceShape', 'compass'];

function randInt(rand: () => number, lo: number, hi: number): number {
  return lo + Math.floor(rand() * (hi - lo + 1));
}

function shuffled<T>(items: readonly T[], rand: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export type RandomSize = 'auto' | 'small' | 'medium' | 'large' | `${number}`;
const bands = { small: [4, 6], medium: [7, 11], large: [12, 20] } as const;

// Put related combinations in a family so adding more variations of a
// rule doesn't increase its share of draws. All use the normal generator,
// including the full-board rating and clue deletion checks.
type Family = readonly (readonly RuleKind[])[];
const compact: readonly Family[] = [
  [['loopy', 'range'], ['loopy', 'areaNumber'], ['loopy', 'nonBoxy', 'range']],
  [['bricky', 'rose'], ['bricky', 'areaNumber'], ['bricky', 'loopy', 'range']],
  [['fenceShape', 'range'], ['watchtower', 'range'], ['watchtower', 'areaNumber']],
  [['shapeBank', 'delta'], ['gemini', 'areaNumber']],
  [['match', 'nonBoxy'], ['mismatch', 'range'], ['mingle', 'range']],
  [['compass', 'range'], ['solitude', 'compass'], ['solitude', 'areaNumber']],
  [['polyomino', 'range', 'difference'], ['polyomino', 'range', 'inequality']],
  [['sizeSeparation', 'range'], ['difference', 'areaNumber'], ['inequality', 'areaNumber']],
  [['rose', 'range'], ['rose', 'sizeSeparation']],
  [['boxy', 'areaNumber'], ['boxy', 'mismatch'], ['boxy', 'range', 'inequality']],
];
const wide: readonly Family[] = [
  [['loopy', 'range'], ['loopy', 'nonBoxy', 'range'], ['loopy', 'mingle', 'range']],
  [['loopy', 'bricky', 'range']],
  [['polyomino']],
  [['rose', 'range']],
  [['areaNumber'], ['compass']],
];

/** Session-local shuffle bags. Retries do not consume the next requested draw. */
export class RandomRuleCycle {
  private bags = new Map<string, number[]>();

  draw(key: string, count: number, rand: () => number): number {
    let bag = this.bags.get(key);
    if (!bag?.length) {
      bag = shuffled(Array.from({ length: count }, (_, i) => i), rand);
      this.bags.set(key, bag);
    }
    return bag.pop()!;
  }
}

function hardOptions(lo: number, hi: number, size: RandomSize, band: readonly [number, number] | undefined,
  rand: () => number, retry: boolean, cycle?: RandomRuleCycle): GenerateOptions {
  const large = !!band && band[0] >= 10;
  const families = large ? wide : compact;
  const index = cycle && !retry ? cycle.draw(size + '/' + lo + '-' + hi, families.length, rand)
    : randInt(rand, 0, families.length - 1);
  const family = families[index];
  const rules: RuleKind[] = retry
    ? large ? ['polyomino'] : lo === 7 ? ['rose', 'range'] : hi === 6 ? ['polyomino'] : ['polyomino', 'range']
    : [...family[randInt(rand, 0, family.length - 1)]];
  // Prefer compact boards for costly placement searches. Exact dimensions
  // always win, including 4×4 where Loopy has little space for an island.
  const min = large ? band[0] : band ? Math.min(band[1], Math.max(6, band[0])) : 6;
  const max = large ? band[1] : band ? Math.max(min, Math.min(8, band[1])) : 7;
  let width = randInt(rand, min, max);
  let height = randInt(rand, Math.max(min, width - 2), Math.min(max, width + 2));
  if (rules.includes('boxy') && rules.includes('mismatch') && (!band || band[0] <= 6)) {
    width = Math.min(width, 6);
    height = Math.min(height, 6);
  }
  if (Math.min(width, height) < 5 && rules.includes('loopy')) rules.splice(0, rules.length, 'fenceShape', 'range');
  return {
    width, height, rules, stars: [lo, hi],
    // A wider choice of rectangle factors leaves more placements to compare.
    ...(rules.includes('boxy') ? { minSize: 2, maxSize: Math.max(6, Math.min(8, Math.max(width, height) + 1)) } : {}),
    mask: rules.includes('match') ? 'symmetric' : 'rect',
    walls: large && rules.length === 1,
    roseSymbols: rules.includes('rose') ? 3 : 2,
    attempts: 120, maxMs: large ? 12_000 : 8_000,
  };
}

/** True Random alone uses these dimension bands. Manual sizes stay exact. */
export function buildTrueRandomOptions(
  stars: readonly [number, number],
  rand: () => number = Math.random,
  size: RandomSize = 'auto',
  lastRetry = false,
  cycle?: RandomRuleCycle,
): GenerateOptions {
  const a = Math.min(7, Math.max(1, Math.round(stars[0])));
  const b = Math.min(7, Math.max(1, Math.round(stars[1])));
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const side = Number(size);
  const band = Number.isInteger(side) && side >= 4 && side <= 20 ? [side, side] as const
    : size === 'medium' || size === 'small' || size === 'large' ? bands[size] : undefined;
  if (lo >= 6) return hardOptions(lo, hi, size, band, rand, lastRetry, cycle);
  if (band && band[0] >= 10) {
    const width = randInt(rand, band[0], band[1]);
    const height = randInt(rand, Math.max(band[0], width - 2), Math.min(band[1], width + 2));
    const pool: RuleKind[] = hi <= 3 ? ['fenceShape', 'areaNumber'] :
      ['polyomino', 'rose', 'compass'];
    const first = lastRetry ? 'rose' : pool[randInt(rand, 0, pool.length - 1)];
    return { width, height, rules: first === 'rose' ? ['rose', 'range'] : [first],
      stars: [lo, hi], mask: 'rect', walls: first !== 'rose',
      roseSymbols: 3, attempts: 120, maxMs: 12_000 };
  }
  const avg = (lo + hi) / 2;

  // Choose a natural random board size range that can actually reach the requested stars.
  let sideLo: number;
  let sideHi: number;
  if (hi <= 2) {
    sideLo = 4;
    sideHi = 6;
  } else if (avg <= 3.5) {
    sideLo = 5;
    sideHi = 8;
  } else if (avg <= 5.2) {
    sideLo = 6;
    sideHi = 9;
  } else {
    sideLo = 7;
    sideHi = 11;
  }

  if (band) [sideLo, sideHi] = band;
  let width = randInt(rand, sideLo, sideHi);
  const heightLo = Math.max(sideLo, width - 2);
  const heightHi = Math.min(sideHi, width + 2);
  let height = randInt(rand, heightLo, heightHi);

  // Keep one dependable draw in reserve when the varied initial draws miss.
  if (lastRetry || (lo === hi && rand() < 0.35)) {
    const choices: RuleKind[][][] = [
      [], [['rose'], ['fenceShape']], [['inequality'], ['fenceShape']],
      [['polyomino'], ['areaNumber']], [['range'], ['compass']],
      [['compass', 'solitude'], ['polyomino', 'range']], [['polyomino'], ['areaNumber']],
    ];
    const rules = choices[lo][randInt(rand, 0, 1)];
    return { width, height, rules, stars: [lo, hi], mask: 'rect', walls: hi <= 3,
      roseSymbols: 2, attempts: 120, maxMs: 8_000 };
  }

  // Choose 1..3 rules (weighted toward 2 rules for rich interactions).
  const roll = rand();
  const targetCount = lo >= 5
    ? (roll < 0.15 ? 1 : roll < 0.65 ? 2 : 3)
    : (roll < 0.25 ? 1 : roll < 0.75 ? 2 : 3);

  const rules: RuleKind[] = [];
  const candidates = shuffled(
    targetCount === 1 ? ANCHOR_RULES : RANDOM_GENERATOR_RULES,
    rand,
  );

  // Pick a first rule that works well on its own or as a seed.
  for (const first of candidates) {
    if (first === 'mismatch' && width * height > 49) continue;
    if (first === 'match' && width * height > 49) continue;
    rules.push(first);
    break;
  }
  if (!rules.length) rules.push('areaNumber');

  // If the first rule requires a companion (solitude, boxy, loopy), add one first.
  const ensureValid = () => {
    const conflict = ruleConflict(rules);
    if (conflict === 'solitude-needs-symbols') {
      const sym = shuffled(SYMBOL_BACKBONES, rand).find((r) => !rules.includes(r) && ruleConflict([...rules, r]) === null);
      if (sym) rules.push(sym);
    } else if (conflict === 'boxy-needs-size' || conflict === 'loopy-needs-size' || conflict === 'match-needs-size') {
      const sz = shuffled(SIZE_BACKBONES, rand).find((r) => !rules.includes(r) && ruleConflict([...rules, r]) === null);
      if (sz) rules.push(sz);
    }
  };
  ensureValid();

  // Fill up to targetCount with compatible, distinct rules.
  for (const cand of shuffled(RANDOM_GENERATOR_RULES, rand)) {
    if (rules.length >= targetCount) break;
    if (rules.includes(cand)) continue;
    if (cand === 'mismatch' && width * height > 49) continue;
    if (cand === 'match' && (width * height > 49 || rules.includes('difference'))) continue;
    if (cand === 'difference' && rules.includes('match')) continue;
    if ((cand === 'nonBoxy' && rules.includes('shapeBank')) || (cand === 'shapeBank' && rules.includes('nonBoxy'))) {
      if (width * height < 30) continue;
    }
    const trial = [...rules, cand];
    if (ruleConflict(trial) === null) rules.push(cand);
  }
  ensureValid();

  // Final safety fallback: never return a conflicting rule set.
  if (ruleConflict(rules) !== null) {
    rules.length = 0;
    rules.push('areaNumber', 'delta');
  }

  // Clamp dimensions if a shape-exhaustive rule was selected.
  if (rules.includes('mismatch') || rules.includes('match')) {
    width = Math.min(width, 7);
    height = Math.min(height, 7);
  }
  if (rules.includes('loopy') && band?.[1] !== 4) {
    width = Math.max(width, 5);
    height = Math.max(height, 5);
  }

  const mask: 'rect' | 'symmetric' = rand() < 0.65 ? 'symmetric' : 'rect';
  const walls = rand() < 0.55;
  const roseSymbols = rules.includes('rose') ? randInt(rand, 2, 3) : 2;
  const large = width * height >= 100;

  return {
    width,
    height,
    rules,
    stars: [lo, hi],
    seed: undefined,
    mask,
    walls,
    roseSymbols,
    attempts: large ? 120 : 220,
    maxMs: 8_000,
  };
}
