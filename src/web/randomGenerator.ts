import { ruleConflict, type GenerateOptions } from '../engine/generator/generate.ts';
import type { RuleKind } from '../engine/types.ts';

/** All rule kinds supported by the interactive puzzle generator. */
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

export type RandomSize = 'auto' | 'small' | 'medium' | 'large';
const bands = { small: [4, 6], medium: [7, 8], large: [9, 11] } as const;

/** True Random alone uses these dimension bands. Manual sizes stay exact. */
export function buildTrueRandomOptions(
  stars: readonly [number, number],
  rand: () => number = Math.random,
  size: RandomSize = 'auto',
  lastRetry = false,
): GenerateOptions {
  const a = Math.min(7, Math.max(1, Math.round(stars[0])));
  const b = Math.min(7, Math.max(1, Math.round(stars[1])));
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const band = size === 'auto' ? undefined : bands[size];
  const avg = (lo + hi) / 2;

  // Leave time to prove each clue necessary. A compact board can require
  // deep deductions even when its direct solve has relatively few steps.
  // Choose the backbone before its companion so extra marker combinations
  // don't make polyomino boards more likely than the other families.
  if (lo === 7) {
    // Deletion proofs on large symbol-heavy boards can exhaust every
    // worker. A three-colour Rose has a direct symbol-count proof instead.
    if (lastRetry && size !== 'auto') {
      const side = size === 'large' ? 9 : size === 'medium' ? 7 : 6;
      return { width: side, height: side, rules: ['rose', 'range'], stars: [lo, hi],
        mask: 'rect', walls: false, roseSymbols: 3, attempts: 120, maxMs: 12_000 };
    }
    const families: RuleKind[] = ['compass', 'fenceShape', 'rose', 'polyomino'];
    const first = families[randInt(rand, 0, families.length - 1)];
    const rules: RuleKind[] = [first, 'range'];
    if (first === 'polyomino') rules.push(rand() < 0.5 ? 'difference' : 'inequality');
    return {
      width: randInt(rand, Math.max(6, band?.[0] ?? 6), band?.[1] ?? 7),
      height: randInt(rand, Math.max(6, band?.[0] ?? 6), band?.[1] ?? 7),
      rules, stars: [lo, hi], mask: 'rect', walls: false, roseSymbols: first === 'rose' ? 3 : 2,
      attempts: 120, maxMs: 8_000,
    };
  }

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
  if (rules.includes('loopy')) {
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
