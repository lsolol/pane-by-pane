import { autoDimensions, ruleConflict, type GenerateOptions } from '../engine/generator/generate.ts';
import { DLC_RULE_KINDS, type RuleKind } from '../engine/types.ts';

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
export const DLC_GENERATOR_RULES: readonly RuleKind[] = DLC_RULE_KINDS;

// Standalone lastRetry callers have no previous draw to adapt. The worker
// race uses retryDlc below and never consumes another bag slot.
const dlcFallback: readonly (readonly RuleKind[])[] = [
  ['areaNumber', 'anchor'], ['areaNumber', 'balance'], ['areaNumber', 'sectioned'],
];
const dlcLargeFallback: readonly (readonly RuleKind[])[] = [
  ['polyomino', 'sectioned'], ['polyomino', 'anchor'],
];

// Reserve a random position in each group of six for an outline. Shuffle
// the two lists separately so every primary rule still appears exactly once.
const outlined: readonly RuleKind[] = ['crossbridge', 'sectioned', 'balloon'];
const other = DLC_RULE_KINDS.filter(k => !outlined.includes(k));

function drawRule(key: string, rand: () => number, cycle?: RandomRuleCycle): RuleKind {
  if (!cycle) return DLC_RULE_KINDS[randInt(rand, 0, DLC_RULE_KINDS.length - 1)];
  const useOutline = cycle.draw(key + '/position', 6, rand) === 0;
  const pool = useOutline ? outlined : other;
  return pool[cycle.draw(key + (useOutline ? '/outline' : '/other'), pool.length, rand)];
}

function recipe(target: number, size: RandomSize, rule: RuleKind): RuleKind[] {
  const local = ['anchor', 'calipers', 'areaAffinity', 'polyominoAffinity', 'balance'].includes(rule);
  const replicas = rule === 'replicas' || rule === 'meticulous';
  const base: RuleKind[] = [];
  if (outlined.includes(rule)) {
    base.push('polyomino');
    if (size === 'auto' && target === 7) base.push('range');
  } else if (size !== 'auto') {
    if (replicas || (local && (target > 3 || rule !== 'balance'))) base.push('areaNumber');
    else base.push('range');
    if (target >= 5 && target < 7 && !local && !replicas) base.push('rose');
  } else if (target <= 3) {
    if (replicas || rule === 'calipers' || rule === 'areaAffinity') base.push('areaNumber');
    else if (rule === 'anchor') base.push('areaNumber', 'watchtower');
    else if (local || rule === 'submatch') base.push('compass');
    else if (target <= 2 && rule.endsWith('Boxy')) base.push('fenceShape');
    else base.push('range');
  } else if (target <= 5) {
    if (replicas || rule === 'anchor' || rule === 'calipers') base.push('areaNumber');
    else if (local || rule === 'submatch') base.push('compass');
    else if (rule.endsWith('Boxy')) base.push('rose');
    else base.push('range');
  } else if (target === 7 && rule === 'calipers') base.push('areaNumber', 'bricky');
  else if (replicas || local) base.push('areaNumber');
  else if (target === 7 || rule === 'etchedPrecision') base.push('range');
  else base.push('rose', 'range');
  if (rule === 'meticulous') base.push('replicas');
  return [...base, rule];
}

// The first recipe is bagged. A miss rotates the other families locally,
// without consuming another player draw or racing faster families first.
const originalCoupled: RuleKind[][] = [
  ['areaNumber'], ['compass', 'solitude'], ['rose', 'range'], ['mismatch', 'range'],
  ['boxy', 'mismatch'], ['fenceShape', 'areaNumber'], ['bricky', 'range'],
  ['loopy', 'range'], ['gemini', 'areaNumber'], ['watchtower', 'areaNumber'],
];
const glassCoupled: RuleKind[][] = [
  ['crossbridge', 'areaNumber'], ['anchor', 'areaNumber'], ['replicas', 'areaNumber'],
  ['balloon', 'areaNumber'], ['calipers', 'areaNumber'], ['areaAffinity', 'areaNumber'],
  ['balance', 'areaNumber'], ['etchedBoxy', 'range'], ['sectioned', 'range'],
  ['submatch', 'range'], ['polyominoAffinity', 'range'], ['meticulous', 'mismatch', 'range'],
  ['etchedRange', 'range'], ['pristineRange', 'range'], ['etchedPrecision', 'range'],
  ['etchedNonBoxy', 'range'], ['pristineNonBoxy', 'range'],
];

const companions: Partial<Record<RuleKind,RuleKind>> = {
  rose: 'fenceShape', bricky: 'fenceShape', mismatch: 'difference', loopy: 'compass', boxy: 'inequality',
  submatch: 'balance', etchedBoxy: 'calipers', sectioned: 'balance', etchedPrecision: 'balance',
  meticulous: 'calipers', etchedRange: 'areaAffinity', pristineRange: 'areaAffinity',
  etchedNonBoxy: 'compass', pristineNonBoxy: 'compass',
};

function coupledOptions(dlc: boolean, lo: number, hi: number, rand: () => number, cycle = new RandomRuleCycle()): GenerateOptions {
  const list = cycle.queue(dlc, rand);
  // Keep eight of seventeen DLC primaries number-free. Rotate the two
  // extra number variants so every range recipe remains in the bag.
  const variants = dlc && !cycle.limits(dlc).preferUnnumbered
    ? shuffled<RuleKind>(['etchedRange', 'pristineRange', 'etchedNonBoxy', 'pristineNonBoxy'], rand).slice(0, 2) : [];
  const [rules, ...retryFamilies] = list.map(r => {
    if (variants.includes(r[0])) return [r[0], 'areaNumber'] as RuleKind[];
    if (r[0] === 'crossbridge' && rand() < 0.5) return ['crossbridge', 'solitude', 'areaNumber'] as RuleKind[];
    return r.slice();
  });
  if (dlc) {
    for (const k of variants) retryFamilies.push([k, 'range']);
    retryFamilies.push(
      ['meticulous', 'mismatch', 'range'],
      ['calipers', 'meticulous', 'mismatch', 'range'],
      ['submatch', 'balance'],
      ['crossbridge', 'match', 'range'],
      ['balance', 'submatch'],
      ['crossbridge', 'sectioned', 'submatch'],
      ['sectioned', 'balance'],
      ['etchedBoxy', 'areaNumber'],
      ['sectioned', 'areaNumber'],
    );
  } else {
    // Interleave high-yield official 6-7★ variants (both unnumbered and numbered) early in the fallback queue.
    const extraOrig: RuleKind[][] = [
      ['gemini', 'delta', 'range'],
      ['boxy', 'mismatch', 'inequality'],
      ['gemini', 'range', 'areaNumber'],
      ['fenceShape', 'compass'],
      ['rose', 'mismatch', 'range'],
      ['compass', 'areaNumber'],
      ['areaNumber', 'sizeSeparation'],
      ['bricky', 'sizeSeparation', 'range'],
    ];
    retryFamilies.splice(Math.min(3, retryFamilies.length), 0, ...extraOrig);
  }
  for (const family of [rules, ...retryFamilies]) {
    const extra = companions[family[0]];
    if (extra && !family.includes(extra) && (family.includes('range') || family[0] === 'boxy')) {
      if (family[0] === 'meticulous' && family.includes('mismatch')) {
        // Keep the pure meticulous+mismatch+range variant clean; calipers+meticulous+mismatch+range is separate.
        continue;
      }
      family.push(extra);
    }
  }
  return { proofPolicy: 'v4', width: 6, height: 6, autoDimensions: true, mask: 'symmetric', walls: true,
    stars: [lo, hi], rules, retryFamilies, ...cycle.limits(dlc),
    attempts: 5000, maxMs: lo === 7 ? 25000 : lo === 6 ? 15000 : 8000 };
}

/** Rotate a single request without charging a second draw or resetting its caps. */
export function coupledLane(first: GenerateOptions, lane: number): GenerateOptions {
  if (!first.retryFamilies) return first;
  const list = [first.rules, ...first.retryFamilies].sort((a,b) =>
    first.allowNumber === false ? Number(a.includes('areaNumber')) - Number(b.includes('areaNumber')) : 0);
  for (let j = 1; j < Math.min(3,list.length); j++) {
    const distinct = (r: RuleKind[]) => !list.slice(0,j).some(a => a[0] === r[0]);
    const wantNumber = j === 1 && first.allowNumber !== false && !list[0].includes('areaNumber');
    let i = list.findIndex((r,k) => k >= j && distinct(r) &&
      (j === 2 ? !r.includes('areaNumber') : wantNumber ? r.includes('areaNumber') : true));
    if (i < 0) i = list.findIndex((r,k) => k >= j && distinct(r) && (j !== 2 || !r.includes('areaNumber')));
    if (i < 0) i = list.findIndex((r,k) => k >= j && distinct(r));
    if (i >= 0) [list[j],list[i]] = [list[i],list[j]];
  }
  const [rules, ...retryFamilies] = [...list.slice(lane), ...list.slice(0, lane)];
  return { ...first, rules, retryFamilies, lane };
}

/** Build True Random generation options for Lunar Lights DLC rules. */
export function buildDlcRandomOptions(
  stars: readonly [number, number] = [1, 7],
  rand: () => number = Math.random,
  size: RandomSize = 'auto',
  lastRetry = false,
  cycle?: RandomRuleCycle,
  proofPolicy: GenerateOptions['proofPolicy'] = 'legacy',
): GenerateOptions {
  const a = Math.min(7, Math.max(1, Math.round(stars[0])));
  const b = Math.min(7, Math.max(1, Math.round(stars[1])));
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  if (proofPolicy === 'v4' && size === 'auto' && lo >= 5) return coupledOptions(true, lo, hi, rand, cycle);
  const target = cycle && !lastRetry && lo < hi
    ? lo + cycle.draw('dlc/star/' + lo + '-' + hi, hi - lo + 1, rand) : randInt(rand, lo, hi);
  const side = Number(size);
  const exact = Number.isInteger(side) && side >= 4 && side <= 20;
  const band = exact ? [side, side] as const
    : size === 'medium' || size === 'large' ? bands[size] : bands.small;
  const large = size === 'large' || (exact && side >= 10);
  const medium = size === 'medium' || (exact && side >= 7 && !large);
  const fallback = large || medium ? dlcLargeFallback : dlcFallback;
  const rules = lastRetry && size !== 'auto' ? [...fallback[randInt(rand, 0, fallback.length - 1)]]
    : recipe(target, size, drawRule('dlc/' + size + '/' + lo + '-' + hi, rand, lastRetry ? undefined : cycle));
  // Short numbered regions leave room for coupled deductions without
  // a second deal to place all Rose symbols.
  const compactGlass = size === 'auto' && (target === 6 || (target === 5 && lo < hi)) && rules.includes('rose');
  const repeated = lo === hi && compactGlass && rules.includes('submatch');
  if (compactGlass) rules.splice(0, rules.findIndex(k => DLC_GENERATOR_RULES.includes(k)), repeated ? 'range' : 'areaNumber');
  // Use the bottom of the chosen band on easy boards. Explicit sides
  // remain exact, including on the fourth lane.
  const initial = exact ? side : size === 'large' ? (target === 7 ? 15 : 12)
    : size === 'medium' ? (target <= 4 ? 7 : target === 5 ? 9 : 11) : target <= 3 ? 4 : 6;
  const dims = size === 'auto' ? autoDimensions(target, rules, rand) : { width: initial, height: initial };
  if (size === 'auto' && target >= 4 && !rules.includes('polyomino')) {
    const start = [0, 4, 4, 5, 6, 7, 8, 10][target];
    const limited = rules.includes('submatch') || rules.includes('etchedPrecision');
    dims.width = dims.height = limited ? Math.min(11, start)
      : rules.includes('rose') && target >= 6 ? start + 2 : start;
  }
  if (size === 'auto') {
    if (target === 5 && rules.some(k => k.endsWith('Boxy'))) dims.width = dims.height = compactGlass ? 6 : 9;
    if (target === 7 && rules.includes('polyomino')) dims.width = dims.height = 10;
    if (target === 6 && (rules.includes('sectioned') || (compactGlass && lo === hi))) dims.width = dims.height = 9;
    if (repeated) dims.width = dims.height = 10;
    if (target === 6 && rules.includes('etchedPrecision')) dims.width = dims.height = 7;
  }
  // Exact areas let the player join indivisible pockets without a placement search.
  const pockets = size === 'auto' && target <= 2 && !rules.includes('replicas');
  if (pockets) {
    if (rules.includes('polyomino')) rules.splice(1, 0, 'range');
    else rules.splice(0, rules.findIndex(k => DLC_GENERATOR_RULES.includes(k)), 'range');
    dims.width = dims.height = 4;
  }
  // Spend more of the budget on the three parallel lanes when
  // frame clues or repeated shapes need several placement attempts.
  const longerDeal = size === 'auto' && lo === 7 &&
    (rules.includes('anchor') || rules.includes('balloon') || rules.includes('replicas'));
  const sparse = target >= 5 && rules.includes('areaNumber') && !rules.includes('bricky');
  const preciseRange = target >= 6 && rules.includes('range') && !rules.includes('rose') && !rules.includes('etchedPrecision');
  return {
    ...(size === 'large' && target === 3 && rules.includes('balance') ? { minSize: 3, maxSize: 3 } : {}),
    ...(pockets ? { minSize: 4, maxSize: 4 } : {}),
    ...(sparse ? { numbersPerRegion: 1, minSize: 2, maxSize: 4 } : {}),
    ...(preciseRange ? { minSize: 3, maxSize: 3 } : {}),
    ...dims, autoDimensions: !exact, rules, stars: [lo, hi],
    ...(proofPolicy === 'v4' ? { primary: rules.at(-1) } : {}),
    ...(proofPolicy === 'v4' ? { proofPolicy } : {}),
    ...(proofPolicy === 'v4' && size === 'auto' && lo === 1 && hi === 7 ? { width: pockets ? 4 : 5, height: pockets ? 4 : 5 } : {}),
    ...(size === 'auto' || exact ? {} : { dimensionBounds: band }),
    ...(lo < hi ? { preferStar: target } : {}),
    ...(!pockets && target < 5 && (rules.includes('polyomino') || rules.includes('polyominoAffinity')) ? { maxSize: 6 } : {}),
    walls: pockets || large || medium || target >= 3, mask: 'rect',
    attempts: 120, maxMs: size === 'auto' && hi <= 2 ? (hi === 1 || rules.includes('replicas') ? 430 : 1000)
      : longerDeal ? 7_500 : target === 7 ? 5_500 : target === 6 ? 5_000 : 4_000,
  };
}

/** Retry only the backbone. The same DLC feature, size limits and target survive. */
export function retryDlc(first: GenerateOptions, rand: () => number = Math.random): GenerateOptions {
  if (first.retryFamilies) return { ...first, retryFamilies: shuffled(first.retryFamilies, rand) };
  const target = first.preferStar ?? first.stars?.[0] ?? 1;
  const features = first.rules.filter(k => DLC_GENERATOR_RULES.includes(k));
  const outline = first.rules.includes('polyomino');
  const auto = first.autoDimensions && !first.dimensionBounds;
  if (auto && target <= 2) {
    if (features.includes('replicas')) return { ...first, rules: ['watchtower', ...features], walls: true };
    return { ...first, rules: [outline ? 'watchtower' : 'fenceShape', 'range', ...features],
      minSize: target === 1 ? 4 : 2, maxSize: target === 1 ? 4 : 2, walls: true };
  }
  if (auto && target === 7) {
    const precise = first.rules.includes('areaNumber') || outline;
    return { ...first, width: 10, height: 10, walls: true, maxMs: Math.max(3500, 11_000 - (first.maxMs ?? 5500)),
      rules: [precise ? 'range' : 'areaNumber', ...features],
      minSize: precise ? 3 : 2, maxSize: precise ? 3 : 4, numbersPerRegion: 1 };
  }
  if (auto && target === 6 && first.rules.includes('areaNumber') && !features.includes('replicas') && !first.preferStar) {
    return { ...first, width: 10, height: 10, rules: ['range', ...features],
      minSize: 3, maxSize: 3, maxMs: 6000 };
  }
  if (auto && target === 6 && features.includes('replicas')) {
    const { minSize, maxSize, numbersPerRegion, ...options } = first;
    return { ...options, width: 10, height: 10, walls: true, rules: ['loopy', 'range', ...features], maxMs: 6000 };
  }
  if (auto && target === 5) {
    if (!first.rules.includes('areaNumber') && (features.some(k => k.endsWith('Boxy')) || features.includes('polyominoAffinity'))) {
      return { ...first, width: 6, height: 6, rules: ['areaNumber', ...features],
        minSize: 2, maxSize: 4, numbersPerRegion: 1, walls: true };
    }
    const numbered = first.rules.includes('areaNumber');
    return { ...first, width: 8, height: 8, walls: true, maxMs: 6000,
      rules: [numbered ? 'range' : 'areaNumber', ...features], numbersPerRegion: 1,
      minSize: numbered ? 3 : 2, maxSize: numbered ? 3 : 4 };
  }
  // For narrow skill targets, retry with a different source of ambiguity.
  // Small number regions support short contradictions, loops allow deep ones.
  if (auto && target === 6 && !first.rules.includes('areaNumber')) {
    const compact = features.includes('etchedPrecision') || features.includes('sectioned');
    const side = compact ? 7 : 9;
    return { ...first, width: side, height: side, walls: true,
      rules: ['areaNumber', ...features], minSize: 2, maxSize: 4, ...(compact ? {} : { numbersPerRegion: 1 }), maxMs: 6000 };
  }
  const base: RuleKind = outline ? (target >= 5 && features.includes('sectioned') ? 'rose' : 'areaNumber')
    : target >= 5 ? 'polyomino'
    : first.rules.includes('areaNumber') ? 'compass' : 'areaNumber';
  const rules: RuleKind[] = [base];
  if (target === 7 && base === 'polyomino' && features.some(k =>
    k === 'polyominoAffinity' || k === 'etchedRange' || k === 'pristineNonBoxy' || k === 'etchedNonBoxy')) {
    rules.push('bricky');
  }
  rules.push(...features);
  const { minSize, maxSize, numbersPerRegion, ...options } = first;
  const dims: Partial<GenerateOptions> = first.autoDimensions && !first.dimensionBounds ? autoDimensions(target, rules, rand) : {};
  if (base === 'rose' && first.autoDimensions && !first.dimensionBounds) {
    dims.width = dims.height = target === 7 ? 15 : target === 6 ? 12 : 8;
  }
  return {
    ...options, ...dims, rules, walls: true,
    ...(target < 5 && (base === 'polyomino' || features.includes('polyominoAffinity')) ? { maxSize: 6 } : {}),
    maxMs: target === 7 ? 10_000 : 6_000,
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
const expert: readonly Family[] = [
  [['loopy', 'range']],
  [['bricky', 'range', 'sizeSeparation'], ['areaNumber', 'bricky']],
  [['fenceShape', 'range'], ['fenceShape', 'mismatch'], ['fenceShape', 'solitude']],
  [['shapeBank', 'delta'], ['gemini', 'range'], ['delta', 'gemini', 'range']],
  [['areaNumber', 'mismatch'], ['match', 'nonBoxy']],
  [['compass', 'solitude'], ['areaNumber', 'solitude']],
  [['mingle', 'polyomino', 'range'], ['polyomino', 'range']],
  [['areaNumber', 'compass'], ['areaNumber', 'difference'], ['areaNumber', 'inequality']],
  [['rose', 'watchtower'], ['rose', 'range']],
  [['delta', 'range'], ['boxy', 'mismatch']],
];
const intermediate: readonly Family[] = [
  [['loopy', 'range']], [['areaNumber', 'bricky']], [['fenceShape', 'range']],
  [['areaNumber', 'solitude']], [['mismatch', 'range']], [['compass', 'range']],
  [['polyomino', 'range']], [['range', 'sizeSeparation']], [['mingle', 'range']], [['boxy', 'mismatch']],
];
const wide: readonly Family[] = [
  [['loopy', 'range'], ['loopy', 'nonBoxy', 'range'], ['loopy', 'mingle', 'range']],
  [['loopy', 'bricky', 'range']],
  [['polyomino'], ['polyomino', 'range', 'inequality'], ['polyomino', 'range', 'difference']],
  [['rose', 'range'], ['fenceShape', 'range']],
  [['areaNumber'], ['compass'], ['areaNumber', 'watchtower']],
];

/** Session-local shuffle bags. Retries do not consume the next requested draw. */
export class RandomRuleCycle {
  private results = [new Map<RuleKind, number>(), new Map<RuleKind, number>()];
  private numbered = [0, 0];

  limits(dlc: boolean) {
    const i = Number(dlc), results = this.results[i];
    const total = [...results.values()].reduce((a, b) => a + b, 0);
    const next = 1 + total;
    const cap = Math.max(3, Math.ceil(total / 3));
    const overused = total >= 6
      ? [...results.entries()].filter(([, w]) => w >= cap).map(([k]) => k)
      : [];
    return { allowNumber: this.numbered[i] < Math.ceil(.68 * next), allowTower: (results.get('watchtower') ?? 0) < Math.floor(next / 5),
      preferUnnumbered: 5 * this.numbered[i] > 3 * (next - 1), ...(overused.length ? { overused } : {}) };
  }

  recordWinner(dlc: boolean, kinds: RuleKind[], primary?: RuleKind) {
    const i = Number(dlc), results = this.results[i];
    // Coupled winners place the primary first, including retry families.
    primary ??= kinds[0] !== 'areaNumber' ? kinds[0] : undefined;
    const recipe = primary ? [primary] : (dlc ? glassCoupled : originalCoupled)
      .filter(r => kinds.includes(r[0]))
      .sort((a, b) => Number(b[0] === 'boxy') - Number(a[0] === 'boxy') || b.length - a.length)[0];
    if (!recipe) return;
    results.set(recipe[0], (results.get(recipe[0]) ?? 0) + 1);
    if (kinds.includes('areaNumber')) this.numbered[i]++;
  }

  queue(dlc: boolean, rand: () => number) {
    const { allowTower, preferUnnumbered } = this.limits(dlc);
    const recipes = dlc ? glassCoupled : originalCoupled;
    const wins = this.results[Number(dlc)];
    const draw = () => this.draw('coupled/' + dlc + '/' + allowTower, recipes.length, rand);
    let index = draw();
    while (!allowTower && recipes[index].includes('watchtower')) index = draw();
    const shuffledList = [recipes[index], ...shuffled(recipes.filter((_, i) => i !== index), rand)].filter(r => allowTower || !r.includes('watchtower'));
    if (preferUnnumbered) shuffledList.sort((a, b) => Number(a.includes('areaNumber')) - Number(b.includes('areaNumber')));
    return shuffledList.sort((a, b) => (wins.get(a[0]) ?? 0) - (wins.get(b[0]) ?? 0));
  }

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

function hardOptions(lo: number, hi: number, target: number, size: RandomSize, band: readonly [number, number] | undefined,
  exact: boolean, rand: () => number, retry: boolean, cycle?: RandomRuleCycle): GenerateOptions {
  const large = !!band && band[0] >= 10;
  const families = large ? wide : lo === 7 ? expert : lo === 5 && hi === 5 ? intermediate : compact;
  const index = cycle && !retry ? cycle.draw(size + '/' + lo + '-' + hi, families.length, rand)
    : randInt(rand, 0, families.length - 1);
  const family = families[index];
  // Hard races share the initial draw across lanes. Give the independent
  // retry several ways to reach 7★ without relying on plain outlines.
  const largeRetry: readonly RuleKind[][] = size === 'large' && target === 7 ? [
    ['polyomino', 'range', 'difference'], ['areaNumber', 'difference'],
    ['polyomino', 'range', 'inequality'], ['rose', 'range'], ['polyomino'],
  ] : [
    ['polyomino'], size === 'large' ? ['polyomino', 'range'] : ['areaNumber', 'watchtower'],
    ['fenceShape', 'range'], ['rose', 'range'],
  ];
  const retryFamilies: readonly RuleKind[][] = target === 7
    ? [['compass', 'solitude'], ['delta', 'range'], ['gemini', 'range'],
       ['areaNumber', 'solitude'], ['polyomino', 'range'], ['bricky', 'range']]
    : target === 5 ? [['areaNumber', 'bricky'], ['compass', 'range'], ['range', 'sizeSeparation'], ['mismatch', 'range']]
    : [['areaNumber', 'bricky'], ['delta', 'range'], ['gemini', 'range']];
  const rules: RuleKind[] = retry
    ? large ? [...largeRetry[randInt(rand, 0, largeRetry.length - 1)]] : [...retryFamilies[randInt(rand, 0, retryFamilies.length - 1)]]
    : [...family[randInt(rand, 0, family.length - 1)]];
  // Prefer compact boards for costly placement searches. Exact dimensions
  // always win, including 4×4 where Loopy has little space for an island.
  const min = exact ? band![0]
    : large ? (target >= 7 ? 14 : band![0])
    : size === 'medium' ? (target >= 7 ? 10 : target === 6 ? 9 : 8)
    : band ? Math.min(band[1], Math.max(6, band[0])) : 6;
  const max = exact ? band![1]
    : size === 'large' && target === 6 && rules.includes('watchtower') ? 13
    : size === 'large' && target === 7 && (retry || rules.includes('rose')) ? 15
    : large ? (target >= 7 ? 18 : 17)
    : size === 'medium' ? band![1]
    : band ? Math.max(min, Math.min(8, band[1])) : 7;
  let width = randInt(rand, min, max);
  let height = randInt(rand, Math.max(min, width - 2), Math.min(max, width + 2));
  if (!band) ({ width, height } = autoDimensions(target, rules, rand));
  // True Random starts seven-star deals at ten cells per side. Smaller
  // coupled families can still shrink during the adaptive search.
  if (!band && target === 7) {
    width = Math.max(10, width);
    height = Math.max(10, height);
  }
  const preciseRetry = !band && retry && target === 6 && rules.includes('range');
  if (preciseRetry) width = height = 9;
  if (!band && lo === hi) {
    if (target === 5 && rules.includes('polyomino')) width = height = 8;
    if (target === 6 && !retry && (rules.includes('loopy') || rules.includes('fenceShape'))) width = height = 11;
  }
  if (Math.min(width, height) < 5 && rules.includes('loopy')) rules.splice(0, rules.length, 'fenceShape', 'range');
  return {
    width, height, autoDimensions: !exact,
    ...(band && !exact ? { dimensionBounds: band } : {}),
    ...(lo < hi ? { preferStar: target } : {}),
    rules, stars: [lo, hi],
    ...(preciseRetry || !band && target === 7 && rules.includes('range') && !rules.includes('loopy') &&
      !rules.includes('sizeSeparation') && !rules.includes('mingle') && !rules.includes('inequality') &&
      !rules.includes('difference') && !(rules.includes('delta') && rules.includes('gemini')) ? { minSize: 3, maxSize: 3 } : {}),
    ...(!band && target === 7 && rules.includes('areaNumber') && !rules.includes('solitude') && !rules.includes('bricky') &&
      !rules.includes('match') ? { minSize: 2, maxSize: 4, numbersPerRegion: 1 } : {}),
    // A wider choice of rectangle factors leaves more placements to compare.
    ...(rules.includes('boxy') && !rules.includes('polyomino') ? { minSize: 2, maxSize: Math.max(6, Math.min(8, Math.max(width, height) + 1)) } : {}),
    mask: rules.includes('match') ? 'symmetric' : 'rect',
    walls: !band || (large && !rules.includes('loopy')) || size === 'medium',
    roseSymbols: rules.includes('rose') && (band || target !== 7) ? 3 : 2,
    attempts: 120, maxMs: !band && lo === hi && target >= 5 ? (retry ? 6000 : 5200)
      : large || target >= 7 ? 12_000 : 8_000,
  };
}

/** True Random alone uses these dimension bands. Manual sizes stay exact. */
export function buildTrueRandomOptions(
  stars: readonly [number, number],
  rand: () => number = Math.random,
  size: RandomSize = 'auto',
  lastRetry = false,
  cycle?: RandomRuleCycle,
  proofPolicy: GenerateOptions['proofPolicy'] = 'legacy',
): GenerateOptions {
  const a = Math.min(7, Math.max(1, Math.round(stars[0])));
  const b = Math.min(7, Math.max(1, Math.round(stars[1])));
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  if (proofPolicy === 'v4') {
    if (size === 'auto' && lo >= 5) return coupledOptions(false, lo, hi, rand, cycle);
    return { ...buildTrueRandomOptions(stars, rand, size, lastRetry, cycle), proofPolicy };
  }
  const target = randInt(rand, lo, hi);
  const side = Number(size);
  const exact = Number.isInteger(side) && side >= 4 && side <= 20;
  const band = exact ? [side, side] as const
    : size === 'medium' || size === 'small' || size === 'large' ? bands[size] : undefined;
  if (!band && hi === 1) {
    const rules: RuleKind[] = rand() < 0.5 ? ['range'] : [rand() < 0.5 ? 'watchtower' : 'fenceShape', 'range'];
    return { width: 4, height: 4, autoDimensions: true, rules, stars: [lo, hi],
      minSize: 4, maxSize: 4, walls: true, mask: 'rect', attempts: 120, maxMs: 4000 };
  }
  if (lo >= 6 || target >= 6 || (!band && lo === 5)) return hardOptions(lo, hi, target, size, band, exact, rand, lastRetry, cycle);
  if (band && band[0] >= 10) {
    const hiSide = exact ? band[1] : Math.min(band[1], 16);
    const width = randInt(rand, band[0], hiSide);
    const height = randInt(rand, Math.max(band[0], width - 2), Math.min(hiSide, width + 2));
    const pool: RuleKind[] = hi <= 3 ? ['fenceShape', 'areaNumber'] :
      ['polyomino', 'rose', 'compass'];
    const first = lastRetry ? 'rose' : pool[randInt(rand, 0, pool.length - 1)];
    return { width, height, autoDimensions: !exact, ...(exact ? {} : { dimensionBounds: band }),
      ...(lo < hi ? { preferStar: target } : {}),
      rules: first === 'rose' ? ['rose', 'range'] : [first],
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
    if (!band) ({ width, height } = autoDimensions(randInt(rand, lo, hi), rules, rand));
    return { width, height, autoDimensions: !band, rules, stars: [lo, hi], mask: 'rect', walls: hi <= 3,
      ...(rules.includes('polyomino') ? { maxSize: 6 } : {}),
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

  if (!band) ({ width, height } = autoDimensions(randInt(rand, lo, hi), rules, rand));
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
    autoDimensions: !exact,
    ...(band && !exact ? { dimensionBounds: band } : {}),
    ...(lo < hi ? { preferStar: target } : {}),
    seed: undefined,
    ...(rules.includes('polyomino') ? { maxSize: 6 } : {}),
    mask,
    walls,
    roseSymbols,
    attempts: large ? 120 : 220,
    maxMs: 8_000,
  };
}
