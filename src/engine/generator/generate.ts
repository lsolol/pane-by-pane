import { CoreRule } from '../rules/core.ts';
import { candidateSupport } from '../outlineSupport.ts';
import { pivotOrder } from '../v4.ts';
import type { Deduction } from '../rules/rule.ts';
import { apply, createEngine, initialState, propagate, verify, type Engine } from '../engine.ts';
import { patch } from '../difficultyFeatures.ts';
import { edgeBetween, makeGrid, type Grid } from '../grid.ts';
import { solveLogically, type LogicalResult } from '../logical.ts';
import { Rng } from '../random.ts';
import { buildRules } from '../rules/index.ts';
import type { ShapeKey } from '../shape.ts';
import { solve } from '../solver.ts';
import { DLC_RULE_KINDS, ETCHED_RULE_KINDS, type Clue, type EdgeRef, type Labels, type Puzzle, type RuleKind } from '../types.ts';
import { crossStrips, dealGlass } from './glass.ts';
import { deriveClueUnits, flatten, frameCandidates, sampleClues, type ClueUnit } from './clues.ts';
import { isNice, punchToAtMost, punchToMultiple, randomMask, type Symmetry } from './mask.ts';
import { adjacentRegions, regionsOf, catalogBank, cornerPair, exactPartition, growPartition, loopMosaic, loopyPartition, mismatchPartition, pairPartition, rectangleBank, relabel, tilePartition, tileWithHoles } from './partition.ts';
import { allPolyominoes, regionKey, shapeSize } from '../shape.ts';
import { regionsFromLabels } from '../state.ts';

/**
 * Solution-first pipeline (docs/IDEA.md §3):
 *
 *   ① random partition               (partition.ts)
 *   ② derive all true clues          (clues.ts)
 *   ③ full clue set must be unique   (solver.ts) – otherwise new solution
 *   ④⑤⑥ remove clues one at a time while the puzzle stays *acceptable*
 *   ⑦ logical solver → difficulty    (logical.ts)
 *   ⑧ retry until target difficulty
 *
 * Direct deductions prune batches cheaply. Exact deletion checks then
 * establish necessity before an independent solve rates the final board.
 */
export interface GenerateOptions {
  proofPolicy?: 'legacy' | 'v4';
  /** True Random may rotate these recipes after an unsuccessful deal. */
  retryFamilies?: RuleKind[][];
  lane?: number;
  allowTower?: boolean;
  allowNumber?: boolean;
  primary?: RuleKind;
  /** Reserve search time for number-free recipes after a run of numbered wins. */
  preferUnnumbered?: boolean;
  width: number;
  height: number;
  /** True Random's initial dimensions may be tuned within the request. */
  autoDimensions?: boolean;
  /** Optional [min, max] side bounds for adaptive resizing (e.g. Small/Medium/Large bands). */
  dimensionBounds?: readonly [number, number];
  /** Preferred target star inside `stars` to try first before accepting any in-range hit. */
  preferStar?: number;
  rules: RuleKind[];
  seed?: number;
  /**
   * Region area bounds for the random partition. Default: chosen from the
   * board size and the target stars (larger regions make harder puzzles) and
   * varied a little per solution — see `autoSizeBand`. Ignored with Shape
   * Bank: regions are the bank's shapes.
   */
  minSize?: number;
  maxSize?: number;
  /** Shape Bank: number of shapes in the bank (default: original game's 1–3 distribution) */
  bankSize?: number;
  /** Shape Bank: restrict catalogue shapes to this cell-count range (default: whole catalogue) */
  bankShapeSizes?: [number, number];
  /** Shape Bank: number of decoy shapes added to the bank */
  bankDecoys?: number;
  /** Rose: symbol kinds (1 = a one-symbol rose window) */
  roseSymbols?: number;
  /** board shape: 'rect' (default) or 'symmetric' (holes: mirror-symmetric base + a few asymmetric tweaks) */
  mask?: 'rect' | 'symmetric';
  /** fraction of cells removed when mask is 'symmetric' (default: random 0.08..0.22) */
  holeRatio?: number;
  /** symmetry of the base mask (default random) */
  symmetry?: Symmetry;
  /** number of asymmetric tweaks (cells punched or restored) after the symmetric base (default random 0..3) */
  asymmetry?: number;
  /**
   * Fixed walls: borders that belong to the board (the window's leading).
   * Fraction of the solution's border edges to fix, drawn as short straight
   * runs (default 0 = none; true = random 0.1..0.3).
   */
  walls?: number | boolean;
  /**
   * Shape Bank on an irregular board: when the bank alone does not pin the
   * tiling, remove whole regions of the solution from the board (they become
   * holes) until it does. Max removals per attempt (default 4, 0 = off).
   */
  repairs?: number;
  /** Area Number: max number candidates per region (default: every cell) */
  numbersPerRegion?: number;
  /** Polyomino: max candidates per region (default 1) */
  polyominoesPerRegion?: number;
  /** Gemini/Delta: max marker candidates per bordering pair (default 2) */
  markersPerPair?: number;
  /** Palisade: max tile candidates per region (default: every cell, like numbers) */
  palisadesPerRegion?: number;
  /** star rating range to accept (1..7) */
  stars?: [number, number];
  /**
   * Require the puzzle to be solvable by the human-style solver (default
   * true). With false, clues are minimised for uniqueness only and the
   * puzzle may need deeper guessing.
   */
  requireLogical?: boolean;
  /**
   * Attempts: each is one minimisation run (the attempt budget also bounds
   * the total work). A solution is reused for up to `ordersPerSolution`
   * consecutive attempts, each removing clues in a different order, before a
   * new solution is drawn. Default 200 attempts, 8 orders per solution.
   */
  attempts?: number;
  ordersPerSolution?: number;
  /** Families already over-represented in the current session (deprioritized early). */
  overused?: RuleKind[];
  /** optional wall-clock time budget in milliseconds before returning the best puzzle found so far */
  maxMs?: number;
  /** Probability of deferring a removal to the exact pass (default 0). */
  keepRedundant?: number;
  /** reject puzzles with more clues than this (default: half the cell count) */
  maxClues?: number;
  /** diagnostics: called once per attempt with the reason it was rejected (or 'ok') */
  onAttempt?: (info: AttemptInfo) => void;
  /**
   * Supply the solution partition yourself (experiments, tests): called for
   * every new solution with the board and the generator's rng; return null
   * to skip it. Replaces the built-in partition strategies.
   */
  partition?: (g: Grid, rng: Rng) => Labels | null;
}

export interface AttemptInfo {
  spare?: number;
  witness?: number[] | 'structural';
  family?: RuleKind;
  attempt: number;
  reason: 'no-partition' | 'no-clues' | 'not-unique' | 'not-logical' | 'too-many-clues' | 'stars' | 'ok' | 'unverified';
  stars?: number;
  clues?: number;
  /** regions removed from the board to make the tiling unique */
  repairs?: number;
  /** which removal order on the current solution this attempt was (1 = fresh solution) */
  order?: number;
  ms: number;
  width?: number;
  height?: number;
  active?: number;
  walls?: number;
  detail?: string;
  remainingMs?: number;
  exactNodes?: number;
  witnessHits?: number;
  /** Cumulative milliseconds after preparation, bulk pruning and exact deletions. */
  phases?: number[];
  marks?: number;
  maxOutline?: number;
}

export interface GeneratedPuzzle {
  primary?: RuleKind;
  baseWalls?: EdgeRef[];
  witness?: number[] | 'structural';
  puzzle: Puzzle;
  solution: Labels;
  analysis: LogicalResult;
  seed: number;
  attempts: number;
  /**
   * The requested star range was not reached within the attempt budget and
   * this is the closest the generator got. Callers should say so rather than
   * present the puzzle as what was asked for.
   */
  missed?: boolean;
}

/** Search budget for uniqueness checks inside the generator. A puzzle whose
 *  uniqueness cannot be settled quickly is treated as not unique. */
const GEN_NODE_LIMIT = 30_000;

/**
 * Rule combinations that cannot make a puzzle. Callers (the web form, the CLI)
 * show the reason; `generate` throws on them.
 */
export type RuleConflict = PairwiseRuleConflict | 'meticulous-needs-replicas' | 'solitude-needs-symbols' | 'boxy-needs-size' | 'match-needs-size' | 'loopy-needs-size';

export type PairwiseRuleConflict = 'etched-boxy-nonboxy' | 'boxy-etched-nonboxy' | 'gemini-sizeSeparation' | 'rose-solitude' | 'boxy-nonBoxy' | 'gemini-mingle' | 'match-mismatch' | 'match-shapes' | 'mismatch-gemini';

/**
 * Returns a mutual-exclusion conflict if adding `candidate` directly contradicts
 * any rule already in `selected` (independent of "needs companion" rules).
 */
export function pairwiseRuleConflict(selected: readonly RuleKind[], candidate: RuleKind): PairwiseRuleConflict | null {
  if (selected.includes(candidate)) return null;
  const combined = [...selected, candidate];
  const has = (k: RuleKind) => combined.includes(k);
  if (has('gemini') && has('sizeSeparation')) return 'gemini-sizeSeparation';
  if (has('rose') && has('solitude')) return 'rose-solitude';
  if (has('gemini') && has('mingle')) return 'gemini-mingle';
  if (has('match') && has('mismatch')) return 'match-mismatch';
  if (has('match') && (has('mingle') || has('delta') || has('sizeSeparation') || has('inequality'))) return 'match-shapes';
  if (has('mismatch') && has('gemini')) return 'mismatch-gemini';
  if (has('etchedBoxy') && has('etchedNonBoxy')) return 'etched-boxy-nonboxy';
  if (has('boxy') && has('etchedNonBoxy')) return 'boxy-etched-nonboxy';
  if (has('boxy') && has('nonBoxy')) return 'boxy-nonBoxy';
  return null;
}

export function ruleConflict(rules: readonly RuleKind[]): RuleConflict | null {
  const has = (k: RuleKind) => rules.includes(k);
  if (has('meticulous') && !['replicas', 'mismatch', 'match', 'mingle', 'gemini', 'delta'].some((k) => has(k as RuleKind))) return 'meticulous-needs-replicas';
  // Twin regions have the same shape, hence the same area: size separation forbids exactly that.
  if (has('gemini') && has('sizeSeparation')) return 'gemini-sizeSeparation';
  // Solitude counts every symbol; a rose window wants several per region.
  if (has('rose') && has('solitude')) return 'rose-solitude';
  // Mingle forbids same-shaped neighbours, which is what a twin marker asserts.
  if (has('gemini') && has('mingle')) return 'gemini-mingle';
  if (has('match') && has('mismatch')) return 'match-mismatch';
  // Match makes every region the same shape and size: nothing may ask for different ones.
  // (Non-Boxy is compatible: every region can share the same non-rectangular shape.)
  if (has('match') && (has('mingle') || has('delta') || has('sizeSeparation') || has('inequality'))) return 'match-shapes';
  // Match alone (even with fixed walls) is always satisfied by splitting every cell into 1x1 squares,
  // so it needs a companion rule that prevents trivial 1x1 regions.
  if (has('match') && !['areaNumber', 'range', 'shapeBank', 'polyomino', 'rose', 'solitude', 'nonBoxy', 'palisade', 'fenceShape', 'compass', 'watchtower'].some((k) => has(k as RuleKind))) return 'match-needs-size';
  if (has('mismatch') && has('gemini')) return 'mismatch-gemini';
  // Loopy islands are pinned only by what bounds their area or shape.
  if (has('loopy') && !['areaNumber', 'range', 'shapeBank', 'polyomino', 'rose', 'solitude', 'palisade', 'fenceShape', 'compass', 'match', 'boxy'].some((k) => has(k as RuleKind))) return 'loopy-needs-size';
  if (has('etchedBoxy') && has('etchedNonBoxy')) return 'etched-boxy-nonboxy';
  if (has('boxy') && has('etchedNonBoxy')) return 'boxy-etched-nonboxy';
  if (has('boxy') && has('nonBoxy')) return 'boxy-nonBoxy';
  // The symbols Solitude counts come from other rules (as in the original, it never stands alone).
  if (has('solitude') && !has('areaNumber') && !has('polyomino') && !has('palisade') && !has('fenceShape') && !has('compass')) return 'solitude-needs-symbols';
  // A rectangle can always be cut into two rectangles, so Boxy needs a rule
  // that bounds regions from below (markers alone never do).
  if (has('boxy') && !['areaNumber', 'range', 'shapeBank', 'polyomino', 'rose', 'solitude', 'mismatch', 'palisade', 'fenceShape', 'compass', 'watchtower'].some((k) => has(k as RuleKind))) return 'boxy-needs-size';
  return null;
}

type AutoOptions = Omit<GenerateOptions, 'width' | 'height'> & { width?: never; height?: never };

/** Pick dimensions after choosing a family. Placement rules often settle
 * whole regions at once, so give them a little more room. */
export function autoDimensions(target: number, rules: readonly RuleKind[], rand: () => number) {
  // Leave time for global deductions and deletion proofs on compact boards.
  if (target === 7 && !rules.includes('match') && !rules.includes('shapeBank')) {
    const fence = rules.includes('fenceShape');
    const small = fence && (rules.includes('mismatch') || rules.includes('mingle'));
    const min = small ? 6 : rules.includes('solitude') || rules.includes('mismatch') ? 7 : 8;
    const max = small ? 8 : rules.includes('rose') && rules.includes('range') ? 11
      : min === 7 && !fence ? 9 : 10;
    const side = min + Math.floor(rand() * (max - min + 1));
    return { width: side, height: side };
  }
  if (target === 4 && rules.includes('polyomino') && rules.includes('sectioned')) return { width: 8, height: 8 };
  if (target === 3 && rules.includes('replicas')) return { width: 5, height: 5 };
  const rigid = rules.some(k => k === 'match' || k === 'boxy' || k === 'loopy');
  const outlines = rules.includes('polyomino') || rules.includes('shapeBank');
  const side = [0, 4, 4, 5, 6, 8, 9, 12][target]
    + (rigid ? (target >= 4 ? 2 : Number(target !== 1)) : outlines && target >= 4 ? 1 : 0);
  if (target >= 6 && rules.includes('loopy')) return { width: 14, height: target === 6 ? 13 : 14 };
  if (target === 6 && rules.includes('mismatch')) return { width: 10, height: 9 };
  // Both rectangles admit bent triominoes and tetrominoes.
  if (target >= 6 && rules.includes('match')) return target === 7 ? { width: 18, height: 16 } : { width: 14, height: 12 };
  if (target === 5 && rules.includes('mismatch')) return { width: 7, height: 6 };
  if (target === 5 && rules.includes('watchtower')) return { width: 9, height: 9 };
  if (target === 5 && rules.includes('replicas')) return { width: 9, height: 8 };
  if (target === 6 && rules.includes('solitude')) return { width: 13, height: 12 };
  if (target === 6 && rules.some(k => k === 'etchedPrecision' || k === 'nonBoxy')) return { width: 11, height: 11 };
  if (target === 6 && rules.some(k => k === 'difference' || k === 'inequality' || k === 'delta' || k === 'mingle')) return { width: 11, height: 10 };
  if (target === 6 && rules.includes('replicas')) return { width: 11, height: 11 };
  const extra = target > 1 && rand() < (target === 4 && !outlines ? 0.8 : 0.45) ? 1 : 0;
  return { width: side + extra, height: side + (extra && rand() < 0.5 ? 1 : 0) };
}

export function generate(input: GenerateOptions | AutoOptions): GeneratedPuzzle | null {
  if ((input.width === undefined) !== (input.height === undefined)) throw new Error('Supply both width and height or neither');
  const seed = input.seed ?? Math.floor(Math.random() * 0xffffffff);
  const rng = new Rng(seed);
  const [lo, hi] = input.stars ?? [1, 7];
  // A shuffled DLC preference is a target, including the lowest star in
  // the range. Keep the remaining budget for the full range as a fallback.
  const focusDlc = lo < hi && !input.dimensionBounds && input.autoDimensions &&
    DLC_RULE_KINDS.some(k => input.rules.includes(k));
  const pref = input.proofPolicy !== 'v4' && input.preferStar !== undefined && input.preferStar <= hi &&
    (input.preferStar > lo || (focusDlc && input.preferStar === lo)) ? input.preferStar : undefined;
  const automatic = input.width === undefined || input.autoDimensions;
  let dims = input.width === undefined ? autoDimensions(pref ?? rng.range(lo, hi), input.rules, () => rng.next())
    : { width: input.width, height: input.height };
  const start = Date.now();
  const end = input.maxMs === undefined ? undefined : start + input.maxMs;
  const attempts = input.attempts ?? 200;
  if (input.proofPolicy === 'v4' && lo >= 5 && input.retryFamilies && automatic && !input.dimensionBounds && !input.partition) {
    return coupledSearch({ ...input, ...dims }, seed, rng, end ?? Infinity);
  }
  const compactExpert = automatic && !input.dimensionBounds && lo === 7 && dims.width <= 10 && dims.height <= 10;
  const [minSide, maxSide] = input.dimensionBounds ?? (compactExpert ? [6, 10] : [4, 20]);
  let used = 0, best: GeneratedPuzzle | null = null, rangeBest: GeneratedPuzzle | null = null;
  const distance = (n: number) => Math.max(0, lo - n, n - hi);
  const runStages = (goalLo: number, goalHi: number, phaseEnd: number | undefined, phaseBudget: number): GeneratedPuzzle | null => {
    const startUsed = used;
    for (let stage = 0; used - startUsed < phaseBudget && used < attempts && (phaseEnd === undefined || Date.now() < phaseEnd); stage++) {
      const adaptive = automatic && stage < 6 && !input.partition && !(goalLo >= 6 && input.rules.includes('match'));
      const canGrow = dims.width < maxSide || dims.height < maxSide;
      const narrow = !input.dimensionBounds && goalLo === goalHi && (goalLo === 5 || goalLo === 6);
      // Small mixed outlines often resolve by subset propagation alone.
      const floor = narrow && goalLo === 5 && input.rules.includes('polyomino') &&
        input.rules.includes('difference') && input.rules.includes('range') ? 9 : minSide;
      const canShrink = dims.width > floor || dims.height > floor;
      let under = 0, over = 0, stalled = 0, count = 0;
      // A single slow deletion can exhaust the remaining retries. When there
      // is no verified result yet, shrink early enough for another full audit.
      const urgent = () => goalLo >= 6 && !best && !under && !over && stalled > 0 &&
        phaseEnd !== undefined && phaseEnd - Date.now() < 4500;
      const resize = () => !!adaptive && ((under >= 3 && canGrow) || ((over >= (narrow ? 1 : 3) || stalled >= 3 || urgent()) && canShrink));
      const result = generateSized({ ...input, ...dims, stars: [goalLo, goalHi], autoDimensions: automatic, seed, attempts: Math.min(attempts - used, phaseBudget - (used - startUsed)), onAttempt: a => {
        count = a.attempt;
        if (a.reason === 'stars' && a.stars !== undefined) {
          if (a.stars < goalLo) under++;
          else over++;
        } else if (a.reason === 'not-logical' || a.detail?.includes('timeout')) stalled++;
        input.onAttempt?.({ ...a, attempt: used + count, ...dims });
      } }, rng, phaseEnd, resize);
      if (result) {
        result.attempts += used;
        if (!result.missed) return result;
        const st = result.analysis.stars;
        if (st >= lo && st <= hi && (!rangeBest || Math.abs(st - goalLo) < Math.abs(rangeBest.analysis.stars - goalLo))) {
          rangeBest = { ...result, missed: undefined };
        }
        if (!best || distance(st) < distance(best.analysis.stars)) best = result;
      }
      if (!resize() || !count) break;
      used += count;
      // Avoid skipping the usable sizes just below a stalled 6★ deal.
      const divisor = goalLo === 6 && !input.dimensionBounds ? 9 : 5;
      const step = under >= 3 ? 1 : urgent() ? -Math.ceil(Math.min(dims.width, dims.height) / divisor) : -1;
      const adjust = (n: number) => Math.min(maxSide, Math.max(floor, n + step));
      dims = { width: adjust(dims.width), height: adjust(dims.height) };
    }
    return null;
  };
  if (pref !== undefined) {
    const prefEnd = end === undefined ? undefined : start + Math.floor((end - start) * 0.65);
    const prefAttempts = Math.max(1, Math.floor(attempts * 0.65));
    const hit = runStages(pref, focusDlc ? pref : hi, prefEnd, prefAttempts);
    if (hit) return hit;
    if (rangeBest) return rangeBest;
  }
  const hit = runStages(lo, hi, end, attempts - used);
  return hit ?? rangeBest ?? best;
}

function generateSized(opt: GenerateOptions, rng: Rng, endMs: number | undefined, resize: () => boolean): GeneratedPuzzle | null {
  const conflict = ruleConflict(opt.rules);
  if (conflict) throw new Error(`rules cannot be combined: ${conflict}`);
  const seed = opt.seed!;
  const rect = makeGrid(opt.width, opt.height);
  const attempts = opt.attempts ?? 200;
  let best: GeneratedPuzzle | null = null;
  let deadlineMs = endMs;
  const largeBoard = opt.width * opt.height >= 144;
  const requireLogical = opt.requireLogical ?? true;
  const [starLo, starHi] = opt.stars ?? [1, 7];
  const lowWall = opt.proofPolicy === 'v4' && starLo >= 5;
  if (!lowWall && !(opt.autoDimensions && starLo === 7 && opt.rules.length === 1) && attempts > 0 && !opt.partition && opt.mask !== 'symmetric' && opt.minSize === undefined &&
      opt.maxSize === undefined && Math.min(rect.w,rect.h) >= 10 && (
        (opt.roseSymbols === 3 && opt.rules.length === 2 && opt.rules.includes('rose') && opt.rules.includes('range')) ||
        (opt.walls === true && opt.rules.length === 1 && ['polyomino','compass','areaNumber','fenceShape'].includes(opt.rules[0]) &&
          opt.numbersPerRegion === undefined && opt.polyominoesPerRegion === undefined && opt.palisadesPerRegion === undefined)
      )) {
    const tiledEnd = endMs === undefined ? undefined : Date.now() + Math.floor((endMs - Date.now()) * (starLo >= 5 ? 0.22 : 0.6));
    const started = Date.now();
    const candidate = generateLarge(rect, rng, seed, opt, tiledEnd);
    if (candidate && !candidate.missed) {
      opt.onAttempt?.({ attempt: 1, reason: 'ok', detail: 'joined-windows', active: rect.activeCount,
        stars: candidate.analysis.stars, clues: candidate.puzzle.clues.length, walls: candidate.puzzle.walls?.length,
        ms: Date.now() - started });
      return candidate;
    }
    best = candidate;
  }
  const freeAuto = opt.autoDimensions && !opt.dimensionBounds;
  const useBank = opt.rules.includes('shapeBank');
  const sizeSep = opt.rules.includes('sizeSeparation');
  const boxy = opt.rules.includes('boxy');
  const mingle = opt.rules.includes('mingle');
  const match = opt.rules.includes('match');
  const bricky = opt.rules.includes('bricky');
  const loopy = opt.rules.includes('loopy');
  // Palisade tiles outline their cell's sides, which pins regions like numbers do.
  const palisade = opt.rules.includes('palisade');
  const nonBoxy = opt.rules.includes('nonBoxy');
  const mismatch = opt.rules.includes('mismatch');
  // Rose: every region holds one of each symbol kind, so regions need at least that many cells.
  const roseK = opt.rules.includes('rose') ? Math.max(1, opt.roseSymbols ?? 2) : 0;
  // Rose on its own (or with markers / size separation, which only constrain
  // regions something else outlines): the symbols must pin every region by
  // themselves, which needs small, path-like regions (see roseSymbolCells).
  // Solitude allows one symbol per region, too few for the numbers or tiles to
  // outline the regions by themselves: it goes through wall mode, as its
  // windows in the original lean on Palisade tiles and leads.
  const solitude = opt.rules.includes('solitude');
  // Mismatch and Match alone have no local cell clues, so without an outlining rule they use wall mode.
  const outlining = !solitude && !mismatch && opt.rules.some((r) => r === 'areaNumber' || r === 'shapeBank' || r === 'polyomino' || r === 'palisade' || r === 'fenceShape' || r === 'compass');
  const roseOnly = roseK >= 2 && !outlining;
  // Range, twin/unlike markers, size separation and rose cannot outline
  // regions by themselves. Like the original's lead lines, the board's fixed
  // walls then serve as the clue: start from every border of the solution and
  // take walls away while the rule still pins it. (Rose-only puzzles usually
  // end up with few or no walls, but on a plain rectangle two dominoes in a
  // 2x2 block with diagonal symbols can be paired either way, and only a wall
  // settles that.)
  // With exactly one area number per pane we can pin a sparse deal directly.
  // Other Solitude combinations still start with the complete partition.
  const soloNumbers = opt.autoDimensions && starLo >= 6 && solitude && opt.rules.length === 2 &&
    opt.rules.includes('areaNumber') && opt.walls === true && !opt.partition && opt.minSize === undefined && opt.maxSize === undefined;
  const wallMode = !soloNumbers && !outlining && !(mismatch && opt.rules.includes('areaNumber') && starLo >= 5 && opt.walls === true);
  const [autoLo, autoHi] = autoSizeBand(opt.width, opt.height, starLo, starHi);
  const explicitSize = opt.minSize !== undefined || opt.maxSize !== undefined;
  // Big outlines often fit in only one place. Keep automatically sized
  // polyominoes small while respecting explicit region sizes in saved links.
  const polyLimit = !explicitSize && starHi >= 5 && (opt.rules.includes('polyomino') || opt.rules.includes('polyominoAffinity')) ? 6 : undefined;
  // Short outlines admit several rotations and leave a large coupled
  // patch even after printing enough borders to pin a dense tiling.
  // No-cross tilings also benefit from short pieces. Leave room for
  // tetrominoes where a crowded junction cannot take a smaller piece.
  const shortOutlines = starLo === 7 && polyLimit && opt.autoDimensions && !roseK &&
    !nonBoxy && !wallMode && !sizeSep;
  /** Precision: every region has exactly this many cells */
  const precisionN = opt.rules.includes('range') && opt.minSize !== undefined && opt.minSize === opt.maxSize ? opt.minSize : undefined;
  // Rose with four or more symbols and nothing else: the original's hard rose
  // windows are a few large regions (two to five times the symbol count)
  // pinned by the symbols and the leads, not the small path-like regions the
  // tip placement needs. Symbols go on random cells and the walls carry it.
  const bigRose = roseOnly && roseK >= 4 && !explicitSize;
  // Markers only (twin / unlike / size separation, with no area rule): nothing
  // bounds a region from below, so a region can always be cut in two unless a
  // marker forbids it. As in the original's marker windows, the regions are
  // therefore small (single cells included) so that every cut breaks a marker:
  // measured on masked boards, "all walls + all markers" pins the solution for
  // about half of the partitions with regions of 1-3 cells, a tenth with 1-4,
  // and never with 1-5.
  // (Boxy / Non-Boxy shape the regions themselves and keep the normal sizes.)
  const markerOnly = wallMode && !opt.rules.includes('range') && roseK === 0 && !boxy && !nonBoxy && !solitude && !mismatch && !match && !loopy && !bricky;
  // Twin markers asked for high stars: small regions settle every what-if in
  // a couple of cells and top out around 5★. Building the partition around
  // bordering pairs of congruent 3-4-cell shapes (twins the solver has to
  // work out together), with the rest cut small, reaches 6-7★ two to three
  // times as often, in less time (see pairPartition).
  const twinPairs = markerOnly && opt.rules.includes('gemini') && !sizeSep && !explicitSize && starLo >= 6;
  // Numbers outline the regions (no shapes to pin them): two bordering regions
  // of equal area can usually trade cells without changing any number, so on
  // a large plain board the full clue set is rarely unique (9x9: one solution
  // in twenty; with rose symbols taking cells away from the numbers, fewer).
  // Partitions whose bordering regions all differ in area are unique almost
  // every time, but they are a visible trait, so the generator only switches
  // to them after the free partitions have failed twice in a row.
  const numbersOutline = opt.rules.includes('areaNumber') && !useBank && !opt.rules.includes('polyomino') && !solitude;
  let distinctSizes = largeBoard && opt.walls !== true && numbersOutline && !boxy && !opt.rules.includes('gemini');
  let distinctShapesAdj = false;
  // Non-Boxy with only the walls to pin the regions: a non-rectangle of at
  // most five cells cannot be cut into two pieces of three or more, so small
  // regions are pinned by construction; larger ones give more difficult
  // windows when they happen to be pinned, so they are tried first.
  const nonBoxyOnly = nonBoxy && wallMode && !opt.rules.includes('range') && roseK === 0 && !explicitSize;
  let smallNonBoxy = false;
  let notUniqueRun = 0;
  /** region size bounds for the next solution */
  const sizeBand = (): [number, number] => {
    let lo = opt.minSize ?? autoLo;
    let hi = opt.maxSize ?? autoHi;
    // Keep the common glass quota feasible without overriding explicit sizes.
    if (opt.autoDimensions && !explicitSize && opt.rules.includes('etchedPrecision') &&
        opt.rules.length === 2 && !roseK && !nonBoxy) {
      const min = opt.rules.includes('etchedNonBoxy') ? 3 : 2;
      return [min, min + 2];
    }
    if (soloNumbers) return [2, freeAuto && starLo === 7 ? 4 : 6];
    // Adjacent areas must differ. Offer enough sizes to finish the last pockets.
    if (starLo === 7 && opt.autoDimensions && !explicitSize && sizeSep && numbersOutline && !roseK && !nonBoxy) return [2, 9];
    if (mismatch && numbersOutline && starLo >= 5 && !explicitSize) return [4, 9];
    if (starLo === 7 && !explicitSize && !roseOnly && numbersOutline && !sizeSep && !boxy && !loopy) {
      // More small panes give Delta more candidate edges for relocation.
      if (freeAuto && opt.rules.length === 2 && opt.rules.includes('delta')) return [3, 5];
      return [Math.max(3, roseK), 6 + rng.int(2)];
    }
    if (freeAuto && polyLimit && (starLo === 5 || shortOutlines) && !roseK && !nonBoxy && g.activeCount <= 100) return [2, 5];
    if (shortOutlines) {
      // Short pieces leave more placements, but proving each outline
      // necessary under an exact quota can consume a whole request.
      if (opt.rules.includes('etchedPrecision')) return freeAuto && best ? [2, 4] : [3, 6];
      if (bricky) return [2, 4];
      return [2, 3];
    }
    if (starLo === 7 && polyLimit && g.activeCount >= 240) return [Math.max(2, roseK, nonBoxy ? 3 : 2), 6];
    if (!explicitSize && numbersOutline && opt.rules.includes('delta') && starLo <= 4 && !roseK && g.activeCount < 64)
      return [opt.rules.includes('gemini') ? 2 : 3, opt.rules.includes('gemini') ? 6 : 5];
    if (markerOnly && !explicitSize) return [1, (sizeSep ? 4 : 3) + rng.int(2)];
    // automatic band: vary it a little per solution so windows differ in grain,
    // and keep room for at least four regions on a small board
    if (!explicitSize) {
      if (starLo >= 5 && !roseOnly && !loopy) {
        lo = polyLimit ? 3 : rng.range(2, 3);
        hi = rng.chance(0.7) ? 6 : rng.range(7, 9);
      } else if (boxy && numbersOutline) lo = 2;
      else lo += rng.int(2);
      hi += rng.int(3) - 1;
      lo = Math.min(lo, Math.max(2, Math.floor(g.activeCount / 4)));
      if (hi < lo + 2) hi = lo + 2;
    }
    // No region of one or two cells escapes being a rectangle. With nothing
    // else bounding areas (walls carry the puzzle), regions stay at 3-5 cells:
    // a non-rectangle of at most five cells cannot be cut into two pieces of
    // three or more, so the walls alone pin it, while larger regions can.
    if (nonBoxy) {
      lo = Math.max(lo, 3);
      if (smallNonBoxy) hi = Math.min(hi, 5);
      hi = Math.max(hi, lo + 1);
    }
    if (bigRose) {
      const sizeHi = Math.max(roseK + 2, Math.min(5 * roseK, Math.floor(g.activeCount / 3)));
      return [Math.min(2 * roseK, sizeHi - 1), sizeHi];
    }
    if (roseOnly && mismatch) return [Math.max(2, roseK), Math.max(roseK + 2, 7)];
    if (roseOnly && !boxy) {
      // Rose-only regions are small by construction: at most k+2 cells (k+3
      // with size separation), and from k cells up unless the caller says
      // otherwise: a region with more tips than symbols cannot be pinned by
      // its symbols (see roseSymbolCells), and the smallest regions have the
      // fewest tips. The lower bound stays below the upper one so that at
      // least two sizes remain, or one region size would have to divide the board.
      const sizeHi = Math.max(roseK, Math.min(hi, roseK + (sizeSep ? 3 : 2)));
      const sizeLo = Math.max(roseK, Math.min(explicitSize ? lo : roseK, sizeHi - 1));
      return [sizeLo, sizeHi];
    }
    const rLo = Math.max(lo, roseK);
    const rHi = Math.max(hi, explicitSize ? roseK : rLo + 2);
    if (polyLimit && rHi > polyLimit) return [Math.max(roseK, Math.min(rLo, 3)), polyLimit];
    return [rLo, rHi];
  };
  // Dense number deals need more temporary borders for tractable
  // deletion proofs. openBorders later relaxes them without losing
  // alternative partitions. A caller's numeric ratio is never tuned.
  function initialWalls(): number {
    if (opt.walls !== true) return typeof opt.walls === 'number' ? opt.walls : 0;
    if (opt.autoDimensions && starLo >= 6) {
      if (soloNumbers) return 0.65 + rng.next() * 0.1;
      if (freeAuto && match) return (starLo === 6 ? 0.35 : 0.42) + rng.next() * 0.09;
      if (match) return (starLo === 6 ? 0.31 : 0.35) + rng.next() * 0.09;
      if (useBank && opt.rules.includes('areaNumber')) return (starLo === 7 ? 0.46 : 0.39) + rng.next() * 0.13;
      if (freeAuto && loopy && numbersOutline) return (starLo === 6 ? 0.32 : 0.30) + rng.next() * 0.1;
      if (loopy && numbersOutline) return (starLo === 6 ? 0.29 : 0.33) + rng.next() * 0.1;
      if (starLo === 7 && sizeSep) return 0.76 + rng.next() * 0.08;
      if (mismatch || opt.rules.includes('delta')) return 0.78 + rng.next() * 0.09;
      if (boxy) return (freeAuto && starLo === 7 ? 0.25 : 0.33) + rng.next() * 0.09;
      if (numbersOutline && opt.rules.some(k => k === 'difference' || k === 'inequality' || k === 'gemini')) {
        return (starLo === 7 ? 0.75 : 0.63) + rng.next() * 0.08;
      }
      if (freeAuto && starLo === 6 && numbersOutline && (nonBoxy || mingle)) return 0.65 + rng.next() * 0.08;
      if (starLo === 6 && numbersOutline && !sizeSep) return 0.56 + rng.next() * 0.1;
      if (starLo === 7 && numbersOutline && nonBoxy) return freeAuto ? 0.78 + rng.next() * 0.06 : 0.71 + rng.next() * 0.09;
      if (starLo === 7 && numbersOutline && opt.rules.includes('compass')) return 0.65 + rng.next() * 0.11;
      if (starLo === 7 && numbersOutline && !sizeSep) {
        return 0.69 + rng.next() * 0.1;
      }
      if (freeAuto && starLo === 6 && polyLimit && opt.rules.includes('areaNumber')) return 0.24 + rng.next() * 0.1;
      if (shortOutlines) {
        // A companion on a short outline needs a pinned tiling before it can
        // rule out a local swap. Give these dense deals a stronger frame.
        if (opt.rules.includes('areaNumber')) return freeAuto ? 0.43 + rng.next() * 0.07 : 0.41 + rng.next() * 0.08;
        if (opt.rules.includes('replicas') && !opt.rules.includes('meticulous')) return 0.44 + rng.next() * 0.08;
        if (opt.rules.includes('anchor') || opt.rules.includes('balloon')) return 0.35 + rng.next() * 0.06;
        if (opt.rules.includes('etchedPrecision')) return freeAuto && best
          ? 0.23 + rng.next() * 0.06 : 0.32 + rng.next() * 0.08;
        return 0.39 + rng.next() * 0.08;
      }
    }
    if (opt.autoDimensions && starLo === 5 && opt.rules.includes('watchtower') && numbersOutline) return 0.48 + rng.next() * 0.12;
    if (opt.autoDimensions && starLo === 5 && opt.rules.includes('delta') && numbersOutline) return 0.56 + rng.next() * 0.1;
    if (opt.autoDimensions && starLo === 5 && (nonBoxy || mingle) && numbersOutline) return 0.49 + rng.next() * 0.15;
    if (match) return 0.28 + rng.next() * 0.28;
    if (starLo >= 6 && loopy) return 0.62 + rng.next() * 0.2;
    if (starLo >= 6 && (mismatch || sizeSep)) return 0.69 + rng.next() * 0.13;
    if (starLo === 7 && numbersOutline) {
      const dense = opt.rules.some(k => k === 'range' || k === 'watchtower' || k === 'inequality');
      return dense ? 0.72 + rng.next() * 0.09 : 0.53 + rng.next() * 0.18;
    }
    if (starLo === 6 && opt.rules.some(k => k === 'difference' || k === 'inequality')) return 0.47 + rng.next() * 0.09;
    if (starLo >= 4 && numbersOutline) return 0.28 + rng.next() * 0.23;
    if (starLo === 7 && (opt.rules.includes('sectioned') || opt.rules.includes('etchedPrecision'))) return 0.26 + rng.next() * 0.09;
    if (starLo === 7 && opt.rules.includes('polyomino')) return 0.19 + rng.next() * 0.06;
    return starLo >= 4 ? 0.05 + rng.next() * 0.11 : 0.1 + rng.next() * 0.2;
  }
  let g = rect;
  let walls: EdgeRef[] = []; // independent base walls only
  let currentSolution: Labels | undefined;
  let witnessStore: WitnessStore | null = null;
  const maxClues = () => opt.maxClues ?? Math.ceil(g.activeCount * (largeBoard && opt.rules.includes('fenceShape') ? 0.62 : 0.5));
  const needsEtched = opt.rules.some((r) => (ETCHED_RULE_KINDS as readonly RuleKind[]).includes(r));
  let etchedCells: number[] = [];
  const mkEtched = (sol: Labels) => needsEtched ? dealGlass(g, sol, opt.rules, rng) : [];
  const mkPuzzle = (clues: Clue[]): Puzzle => {
    const p: Puzzle = { width: g.w, height: g.h, clues };
    if (g.holes.length) p.holes = g.holes.slice();
    const fixed = withMarkerWalls(clues, walls);
    if (fixed.length) p.walls = fixed;
    if (needsEtched && etchedCells.length) p.etched = etchedCells.slice();
    return p;
  };

  /**
   * Star cap for the current solution. Normally the requested upper bound;
   * when even the full clue set rates above it (a rule set that never gets
   * that easy) the cap is lifted to the full set's rating, so the minimiser
   * keeps the puzzle as easy as it can be and the result is reported as a miss.
   */
  let cap = starHi;
  const callDeadline = (sliceMs: number): number | undefined => {
    const slice = Date.now() + sliceMs;
    return deadlineMs !== undefined ? Math.min(deadlineMs, slice) : (largeBoard ? slice : undefined);
  };
  /** Fast direct-propagation-only oracle (no lookahead/bifurcation): ~1-3ms even on 20x20. */
  const acceptFast = (clues: Clue[]): LogicalResult | null => {
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) return null;
    const puzzle = mkPuzzle(clues);
    if (starLo >= 5 && prepared && currentSolution) {
      const state = initialState(createEngine(puzzle, g, true), { small: true });
      return state?.isComplete() && sameLabels(state.labels(), currentSolution) ? prepared.fullAnalysis : null;
    }
    const a = solveLogically(createEngine(puzzle, g, true), { allowLookahead: false, allowBifurcation: false, deadlineMs });
    if (!a.solved) return null;
    return a.stars <= cap ? a : null;
  };
  /** The oracle: is this clue set an acceptable puzzle? Returns its analysis. */
  const accept = (clues: Clue[]): LogicalResult | null => {
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) return null;
    const puzzle = mkPuzzle(clues);
    const engine = createEngine(puzzle, g, true);
    // Match has a large symmetric search space. Keep the cheap deletion
    // probe there and always use canonical proof order for the final audit.
    const consistentProof = freeAuto && starLo >= 5 && !match;
    const compactProbe = consistentProof && starLo >= 6 && g.activeCount <= 100;
    const stepDeadline = callDeadline(compactProbe ? 360 : consistentProof ? 240 : starLo >= 5 ? 180 : largeBoard ? 1200 : 5000);
    if (!requireLogical && !isUniqueFast(puzzle, stepDeadline, engine)) return null;
    const active = g.activeCount;
    const maxBifurcations = largeBoard
      ? (cap <= 2 ? 1 : cap <= 3 ? 4 : cap <= 4 ? 8 : cap <= 5 ? 14 : 24)
      : active >= 64
        ? (cap <= 2 ? 1 : cap <= 3 ? 5 : cap <= 4 ? 12 : cap <= 5 ? 20 : 32)
        : undefined;
    const a = solveLogically(engine, { consistentProof, maxBifurcations, deadlineMs: stepDeadline, knownSolution: currentSolution });
    if (a.altSolution && witnessStore) witnessStore.add(a.altSolution);
    if (requireLogical && !a.solved) return null;
    return a.stars <= cap ? a : null;
  };

  /**
   * Wall minimisation (wall mode): take walls away, in chunks then singly,
   * while the puzzle with `clues` stays acceptable. Returns the analysis of
   * what is left. What is minimised first is what gets removed, and what
   * stays carries the puzzle: walls carry it plainly (easier), markers and
   * symbols make the solver work for it (harder). So a hard target takes the
   * walls away first, once per solution, since with every clue present the
   * outcome barely depends on the order; otherwise the clues go first and the
   * walls are trimmed per order, which also keeps the marker count down
   * (walls are board, not clues, and the original's marker windows keep many
   * leads and few markers).
   */
  const minimiseWalls = (
    clues: Clue[],
    start: LogicalResult,
    activeUnits?: ReadonlySet<ClueUnit>,
  ): LogicalResult => {
    let analysis = start;
    const protectedKeys = new Set(withMarkerWalls(clues, []).map(edgeKey));
    let wallsKept = rng.shuffle(walls.slice());
    const removable = (w: EdgeRef) => !protectedKeys.has(edgeKey(w)) &&
      (!lowWall || !opt.rules.includes('crossbridge') || wallsKept.length > Math.ceil(g.edges * 0.12));
    const withoutWith = (drop: EdgeRef[], oracle: (c: Clue[]) => LogicalResult | null): boolean => {
      if (!drop.every(removable)) return false;
      const before = walls;
      if (drop.length === 1) {
        const w0 = drop[0];
        walls = wallsKept.filter((w) => w !== w0);
      } else {
        const dropSet = new Set(drop);
        walls = wallsKept.filter((w) => !dropSet.has(w));
      }
      if (witnessStore && activeUnits && witnessStore.allows(activeUnits, withMarkerWalls(clues, walls))) {
        walls = before;
        return false;
      }
      const a = oracle(clues);
      if (a) {
        wallsKept = walls;
        analysis = a;
        return true;
      }
      walls = before;
      return false;
    };
    const without = (drop: EdgeRef[]): boolean => withoutWith(drop, accept);
    const settled = new Set<EdgeRef>();
    // Stage 1: fast direct-propagation-only chunk pruning strips bulk redundant walls
    // in ~1-3ms/call before any expensive lookahead/bifurcation calls run.
    const canFastWalls =
      requireLogical &&
      wallsKept.length >= 16 &&
      !start.techniques['lookahead'] &&
      !start.techniques['bifurcation'];
    let ranSingleFastWalls = false;
    if (canFastWalls) {
      const fastChunks = wallsKept.length >= 120 ? [32, 16, 8, 4] : wallsKept.length >= 48 ? [16, 8, 4] : [8, 4];
      for (const chunkSize of fastChunks) {
        if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
        const remaining = wallsKept.filter((w) => removable(w) && !settled.has(w));
        for (let i = 0; i + chunkSize <= remaining.length; i += chunkSize) {
          if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
          const chunk = remaining.slice(i, i + chunkSize);
          if (withoutWith(chunk, acceptFast)) for (const w of chunk) settled.add(w);
        }
      }
      if (wallsKept.length >= 32 || (largeBoard && prefer === 'hard')) {
        ranSingleFastWalls = true;
        for (const w of wallsKept.slice()) {
          if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
          if (!settled.has(w) && withoutWith([w], acceptFast)) settled.add(w);
        }
      }
    }
    const skipWallChunks = ranSingleFastWalls && g.activeCount >= 56;
    const chunkSizes = skipWallChunks
      ? []
      : wallsKept.length >= 160 ? [32, 16, 8, 4] : wallsKept.length >= 64 ? [16, 8, 4] : wallsKept.length >= 24 ? [8, 4] : [4];
    for (const chunkSize of chunkSizes) {
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
      const remaining = wallsKept.filter((w) => removable(w) && !settled.has(w));
      for (let i = 0; i + chunkSize <= remaining.length; i += chunkSize) {
        if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
        const chunk = remaining.slice(i, i + chunkSize);
        if (without(chunk)) for (const w of chunk) settled.add(w);
      }
    }
    for (const w of wallsKept.slice()) {
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
      if (!settled.has(w)) without([w]);
    }
    walls = wallsKept;
    return analysis;
  };

  // Difficulty comes far more from *which* clues survive minimisation than
  // from the solution itself: one solution minimised in different orders
  // spans 2-7 stars. Preparing a solution (partition, clue derivation,
  // uniqueness) is the expensive part, so each one is minimised in several
  // orders before a new one is drawn.
  interface Prepared {
    g: Grid;
    solution: Labels;
    /** fixed walls (in wall mode: every border, minimised per order) */
    walls: EdgeRef[];
    units: ClueUnit[];
    fullAnalysis: LogicalResult;
    repairs: number;
    witnesses: WitnessStore | null;
    bestStars: number;
    startedMs: number;
    branches: { puzzle: Puzzle; baseWalls: EdgeRef[] }[];
  }
  let prepared: Prepared | null = null;
  let order = 0;
  const ordersPerSolution = Math.max(1, opt.ordersPerSolution ?? (starLo >= 5 ? 3 : largeBoard ? 3 : 8));
  /** clue sets already produced from the current solution: a repeat means the order no longer matters */
  const seen = new Set<string>();
  // Asked for a hard puzzle: minimise clue by clue for more varied outcomes
  // (the cap at starHi still holds).
  const prefer = starLo >= 3 ? 'hard' : undefined;
  const wallsFirst = lowWall || (wallMode && !markerOnly && prefer === 'hard');
  for (let attempt = 1; attempt <= attempts && !resize(); attempt++) {
    deadlineMs = endMs;
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
    const t0 = Date.now();
    let repairs = 0;
    const stats: Partial<AttemptInfo> = { phases: [], witnessHits: 0, exactNodes: 0 };
    const report = (reason: AttemptInfo['reason'], stars?: number, clues?: number) =>
      opt.onAttempt?.({ ...stats, attempt, reason, stars, clues, repairs, active: g.activeCount,
        walls: stats.walls ?? walls.length, order: order || undefined, ms: Date.now() - t0,
        remainingMs: endMs === undefined ? undefined : endMs - Date.now() });
    const phase = (fraction: number) => endMs === undefined ? undefined : t0 + Math.floor((endMs - t0) * fraction);
    if (endMs !== undefined && endMs - t0 < 20) break;
    if (endMs !== undefined) deadlineMs = phase(0.2);

    if (!prepared || order >= ordersPerSolution) {
      prepared = null;
      order = 0;
      // ① board + solution
      g = opt.mask === 'symmetric' ? makeGrid(rect.w, rect.h, randomMask(rect.w, rect.h, rng, { light: starLo >= 5, ratio: opt.holeRatio, symmetry: opt.symmetry, asymmetry: opt.asymmetry })) : rect;
      let solution: Labels | null = null;
      let decoys: ShapeKey[] = [];
      let bank: ShapeKey[] = [];
      if (useBank && !loopy) {
        const rectangles = boxy ? true : nonBoxy ? false : undefined;
        const sizes = { minSize: Math.max(opt.bankShapeSizes?.[0] ?? 1, roseK, nonBoxy ? 3 : 1), maxSize: opt.bankShapeSizes?.[1] ?? polyLimit, rectangles };
        if (match) {
          // Match + Shape Bank: tile with 1 shape so every region matches, and always include
          // at least 1 decoy shape in the bank so the Match rule stays meaningful (> 1 shape).
          const minS = Math.max(2, sizes.minSize, precisionN ?? opt.minSize ?? 3);
          const maxS = Math.max(minS, sizes.maxSize ?? precisionN ?? opt.maxSize ?? 6);
          bank = catalogBank(rng, { count: 1, minSize: minS, maxSize: maxS, rectangles });
          const decoyCount = Math.max(1, opt.bankDecoys ?? (1 + rng.int(2)));
          decoys = catalogBank(rng, { count: decoyCount, minSize: sizes.minSize, maxSize: sizes.maxSize ?? maxS, rectangles, exclude: bank });
          if (!decoys.length) {
            decoys = catalogBank(rng, { count: 1, minSize: nonBoxy ? 3 : 2, maxSize: 6, rectangles, exclude: bank });
          }
        } else {
          // Mingle needs at least two shapes to alternate between
          const shortBank = opt.autoDimensions && starLo >= 6 && opt.rules.includes('areaNumber') &&
            !opt.bankShapeSizes && !opt.bankSize && !roseK;
          bank = shortBank ? catalogBank(rng, { count: 3, minSize: 2, maxSize: 5, rectangles })
            : catalogBank(rng, { count: opt.bankSize ?? (mingle ? 2 + rng.int(2) : undefined), ...sizes });
          if (opt.bankDecoys) decoys = catalogBank(rng, { count: opt.bankDecoys, ...sizes, exclude: bank });
        }
      }
      // Every region the same size (Precision), or bank shapes whose sizes
      // share a factor: the board's cell count must be a multiple of it. The
      // original cuts its boards to size; so do we, from the outside in.
      const unit = precisionN ?? (useBank && !loopy && bank.length ? bank.map(shapeSize).reduce(gcd) : 1);
      // Match: every region one shape, so one shape from the catalogue tiles the board.
      // Respect boxy/nonBoxy constraints when picking the single shape.
      if (match && !useBank) {
        const rectangles = boxy ? true : nonBoxy ? false : undefined;
        const minS = Math.max(2, roseK, nonBoxy ? 3 : 2, precisionN ?? opt.minSize ?? (starHi <= 2 ? 2 : 3));
        const maxS = Math.max(minS, precisionN ?? opt.maxSize ?? 6);
        const divisible = Array.from({ length: maxS - minS + 1 }, (_, i) => minS + i)
          .filter(n => g.activeCount % n === 0);
        // A bent triomino tiles these rectangles in multiple orientations.
        const bent = opt.autoDimensions && starLo >= 6 && !explicitSize && !boxy && divisible.includes(3);
        // Mix in larger congruent tiles when the rectangle fits them.
        const alternate = bent && starLo === 7 && divisible.includes(4) && attempt % 4 === 0;
        const tile = alternate ? 4 : bent ? 3 : divisible.length && starHi > 2 ? rng.pick(divisible) : undefined;
        bank = catalogBank(rng, { count: 1, minSize: tile ?? minS, maxSize: tile ?? maxS, rectangles: bent ? false : rectangles });
      }
      if (mismatch && precisionN !== undefined && precisionN <= 8) {
        const maxCells = allPolyominoes(precisionN).length * precisionN;
        if (g.activeCount > maxCells) {
          const holes = punchToAtMost(g.w, g.h, g.holes, maxCells, precisionN, rng);
          if (!holes) {
            report('no-partition');
            continue;
          }
          g = makeGrid(g.w, g.h, holes);
        }
      } else if (useBank && mismatch && !loopy && bank.length && !wallMode) {
        const maxCells = bank.reduce((sum, k) => sum + shapeSize(k), 0);
        if (g.activeCount > maxCells) {
          const holes = punchToAtMost(g.w, g.h, g.holes, maxCells, Math.max(1, unit), rng);
          if (!holes) {
            report('no-partition');
            continue;
          }
          g = makeGrid(g.w, g.h, holes);
        }
      }
      if (unit > 1 && g.activeCount % unit !== 0) {
        const holes = punchToMultiple(g.w, g.h, g.holes, unit, rng);
        if (!holes) {
          report('no-partition');
          continue;
        }
        g = makeGrid(g.w, g.h, holes);
      }
      const matchUnit = match && !useBank && bank.length ? shapeSize(bank[0]) : 1;
      // With an unbroken rectangular frame, rotations frequently give a
      // second congruent tiling. Vary the frame when Auto allows it.
      if (matchUnit > 1 && opt.autoDimensions && !opt.mask && !opt.walls && !opt.partition) {
        const holes = punchToAtMost(g.w, g.h, g.holes, g.activeCount - 1, matchUnit, rng);
        if (holes) g = makeGrid(g.w, g.h, holes);
      }
      if (matchUnit > 1 && g.activeCount % matchUnit !== 0) {
        const holes = punchToMultiple(g.w, g.h, g.holes, matchUnit, rng);
        if (!holes) {
          report('no-partition');
          continue;
        }
        g = makeGrid(g.w, g.h, holes);
      }
      if (opt.partition) solution = opt.partition(g, rng);
      else if (match && !useBank) {
        solution = tilePartition(g, bank, rng, { deadlineMs, noCross: bricky });
        if (!solution && opt.mask === 'symmetric') {
          const t = tileWithHoles(g, bank, rng, Math.ceil(g.activeCount * 0.2), 40000, { deadlineMs, noCross: bricky });
          if (t) {
            g = makeGrid(g.w, g.h, [...g.holes, ...t.holes]);
            solution = t.labels;
          }
        }
      } else if (loopy) {
        const [sizeLo, sizeHi] = explicitSize || starLo < 5 ? sizeBand() : [3, 6];
        const nested = opt.autoDimensions && !explicitSize && starLo >= 5 && numbersOutline &&
          opt.rules.length === 2 && !g.holes.length;
        solution = nested ? loopMosaic(g, rng) : loopyPartition(g, rng, {
          deadlineMs, minSize: sizeLo,
          maxSize: sizeHi,
          noCross: bricky,
          noRectangles: nonBoxy,
          sizeSeparation: sizeSep || distinctSizes,
          distinctNeighbours: mingle,
          distinctShapes: mismatch,
        });
        // A bank containing only the exact island and surrounding sea can
        // reveal every area difference. Offer a second legal outline too.
        if (solution && useBank && opt.rules.includes('difference') && opt.bankDecoys === undefined) {
          const other = loopyPartition(g, rng, { minSize: 2, maxSize: 4, noCross: bricky, deadlineMs });
          if (other) decoys = regionsFromLabels(other).map(cells => regionKey(g.w, cells));
        }
      } else if (mismatch && wallMode && !explicitSize && !boxy && roseK === 0) {
        // Mismatch with only the walls to pin it: use up every small shape so no region can be cut
        solution = mismatchPartition(g, rng, { deadlineMs });
      } else if (twinPairs) {
        // pairs of 3-4 cells over about three quarters of the board, the rest in 1-2-cell regions
        const pairs = Math.max(2, Math.ceil((0.75 * g.activeCount) / 7));
        solution = pairPartition(g, rng, { pairs, sizeLo: 3, sizeHi: 4, restLo: 1, restHi: 2, rest: { deadlineMs } });
      } else if (mingle && markerOnly) {
        // Mingle alone: the original's boards mix single cells, dominoes and
        // small shapes (0157: 26 regions of 1-4 cells on 54). Only regions that
        // small are pinned by the walls under Mingle (a bigger one splits into
        // two different shapes), yet a random partition of them has many
        // same-shape neighbours, so this rarely succeeds beyond 6x6.
        solution = growPartition(g, rng, { minSize: 1, maxSize: 3 + rng.int(2), distinctNeighbours: true, deadlineMs }, 600);
      } else if (useBank) {
        solution = tilePartition(g, bank, rng, { deadlineMs, sizeSeparation: sizeSep, distinctNeighbours: mingle || distinctShapesAdj, distinctShapes: mismatch, noCross: bricky });
        // The bank does not tile this outline: tile the board and leave the
        // uncovered cells out, as the original's big bank boards do.
        if (!solution && opt.mask === 'symmetric' && !sizeSep && !mismatch) {
          const t = tileWithHoles(g, bank, rng, Math.ceil(g.activeCount * 0.2), 40000, { deadlineMs, distinctNeighbours: mingle, noCross: bricky });
          if (t) {
            g = makeGrid(g.w, g.h, [...g.holes, ...t.holes]);
            solution = t.labels;
          }
        }
      } else if (boxy) {
        // Boxy: tile with every rectangle of the size band
        const [sizeLo, sizeHi] = sizeBand();
        const rects = rectangleBank(mismatch ? 1 : sizeLo, mismatch ? Math.max(sizeHi, 12) : sizeHi);
        solution = tilePartition(g, rects, rng, { deadlineMs, sizeSeparation: sizeSep || distinctSizes, distinctShapes: mismatch, noCross: bricky });
        if (!solution && opt.mask === 'symmetric' && !mismatch && !sizeSep) {
          const t = tileWithHoles(g, rects, rng, Math.ceil(g.activeCount * 0.2), 40000, { deadlineMs, noCross: bricky });
          if (t) {
            g = makeGrid(g.w, g.h, [...g.holes, ...t.holes]);
            solution = t.labels;
          }
        }
      } else {
        const [sizeLo, sizeHi] = sizeBand();
        const growOpts = { deadlineMs, turnBias: starLo >= 5 && rng.chance(0.6), sizeSeparation: sizeSep || distinctSizes, distinctNeighbours: mingle || distinctShapesAdj, distinctShapes: mismatch, noCross: bricky, maxTips: roseOnly && !bigRose && !mismatch ? roseK : undefined, noRectangles: nonBoxy };
        const grow = (lo: number, hi: number) => growPartition(g, rng, { ...growOpts, minSize: lo, maxSize: hi });
        // Twin markers were asked for: a random partition of larger regions
        // rarely repeats a shape next to itself, so seed a few bordering pairs
        // of one shape first and grow the rest around them.
        if (precisionN !== undefined) {
          // every region the same size: an exact tiling, not growth
          solution = exactPartition(g, precisionN, rng, growOpts);
        } else if (bricky && polyLimit && starLo >= 5 && !roseK && !nonBoxy) {
          // Backtrack as soon as four different panes meet. Rejecting
          // whole grown boards for one crossing rarely works at this size.
          const tiles: ShapeKey[] = [];
          for (let n = sizeLo; n <= sizeHi; n++) tiles.push(...allPolyominoes(n));
          solution = tilePartition(g, tiles, rng, growOpts, 3000);
        } else if (opt.rules.includes('replicas') && !explicitSize && !sizeSep && !mismatch && !mingle) {
          solution = pairPartition(g, rng, { translated: true, pairs: 2, minPairs: 1,
            sizeLo: Math.max(2, roseK), sizeHi: Math.min(5, sizeHi), restLo: sizeLo, restHi: sizeHi, rest: growOpts }, 8);
        } else if (opt.rules.includes('gemini') && !roseOnly) {
          // Keep one deliberate twin pair, but avoid accidental equal-area
          // neighbours elsewhere that can trade cells without changing numbers.
          const expertNumbers = numbersOutline && !explicitSize && !roseK && !opt.walls;
          if (expertNumbers && g.activeCount >= 64 && opt.rules.includes('delta') && !nonBoxy && !bricky) {
            solution = cornerPair(g, rng, deadlineMs);
          }
          solution ??= pairPartition(g, rng, {
            pairs: expertNumbers ? 1 : 2 + rng.int(2), minPairs: 1,
            sizeLo: expertNumbers ? 2 : sizeLo, sizeHi: expertNumbers ? 3 : sizeHi,
            restLo: expertNumbers ? 2 : sizeLo, restHi: expertNumbers ? 6 : sizeHi,
            rest: expertNumbers ? { ...growOpts, sizeSeparation: true } : growOpts,
          });
        }
        solution ??= grow(sizeLo, sizeHi);
        // Distinct areas everywhere need more sizes to choose from than a
        // narrow band offers: widen it a little before giving up.
        if (!solution && (distinctSizes || sizeSep) && !explicitSize && !polyLimit) {
          solution = grow(sizeLo, sizeHi + 1)
            ?? grow(Math.max(3, roseK, sizeLo - 1), sizeHi + 2)
            ?? (largeBoard ? grow(Math.max(3, roseK, sizeLo - 2), sizeHi + 3) : null);
        }
      }
      if (!solution) {
        report('no-partition');
        continue;
      }
      if (opt.rules.includes('crossbridge') && !opt.partition) {
        const crossing = crossStrips(g, solution, rng);
        if (!crossing) { report('no-partition'); continue; }
        g = crossing.grid;
        solution = crossing.solution;
      }
      // Give Delta a genuine choice: splitting the domino would put
      // identical singletons across the marker. Keep the printed border
      // during the deletion audit to prove the symbol itself matters.
      let deltaPair: EdgeRef | undefined;
      if (opt.autoDimensions && !explicitSize && !opt.partition && starLo >= 5 && opt.walls === true &&
          numbersOutline && opt.rules.length === 2 && opt.rules.includes('delta')) {
        const three = rng.shuffle(regionsFromLabels(solution)).find(cells => cells.length === 3);
        if (three) {
          const tip = three.find(c => g.adj[c].filter(n => three.includes(n)).length === 1)!;
          const next = g.adj[tip].find(n => three.includes(n))!;
          solution[tip] = g.cells;
          solution = relabel(solution);
          deltaPair = { a: tip, b: next };
        }
      }
      if (lowWall && !balanced(solution, g.activeCount, opt.rules.includes('loopy'))) {
        stats.detail = 'partition-balance';
        report('no-partition');
        continue;
      }
      // If pinning repeatedly stalls, guarantee a fully bordered starting deal.
      const fullFrame = soloNumbers && attempt % 5 === 0;
      // A loop deletion can be expensive even on a pinned deal. Alternate
      // with a stronger frame to make counterexamples local.
      const wallRatio = loopy && numbersOutline && opt.autoDimensions && starLo === 7 && opt.walls === true &&
        attempt % 2 === 0 ? 0.53 + rng.next() * 0.09 : initialWalls();
      walls = shortOutlines && opt.walls === true
        ? frameWalls(g, solution, rng, wallRatio) : wallMode || fullFrame ? allBorders(g, solution) : wallRatio > 0 ? pickWalls(g, solution, rng, wallRatio) : [];
      if (lowWall) {
        // Fixed dimensions and explicit rule sets use the same low-wall
        // start. Marker borders are still attached by mkPuzzle.
        walls = opt.rules.includes('crossbridge')
          ? rng.shuffle(allBorders(g, solution)).slice(0, Math.ceil(g.edges * 0.18)) : [];
      }
      if (deltaPair && !walls.some(w => edgeKey(w) === edgeKey(deltaPair!))) walls.push(deltaPair);
      etchedCells = mkEtched(solution);
      if (needsEtched && !etchedCells.length) { report('no-clues'); continue; }

      // Start with one number per pane. Extra numbers would also need
      // deletion proofs. Instead, distinguish competing tilings with a
      // companion or border, periodically trying a denser deal as well.
      const complement = opt.rules.find(k => k === 'watchtower' || k === 'compass' || k === 'difference');
      const oneNumber = starLo === 7 && opt.autoDimensions && !opt.partition && opt.walls === true &&
        !explicitSize && numbersOutline && opt.numbersPerRegion === undefined && (!complement || attempt % 3 !== 0) &&
        opt.rules.every(k => k === 'areaNumber' || k === 'mingle' || k === 'sizeSeparation' || k === complement);
      const sparseCompanion = oneNumber && complement;

      // ② all true clues
      const derive = () => {
        const candidates = deriveClueUnits(g, solution!, rng, {
          rules: opt.rules,
          roseSymbols: opt.roseSymbols,
          // rectangles cannot be cut without leaving a piece short of symbols, so Boxy needs no tip placement
          roseForced: roseOnly && !bigRose && !boxy && !mismatch,
          bankDecoys: decoys,
          numbersPerRegion: oneNumber ? 1 : opt.numbersPerRegion ?? (loopy && starLo >= 6 ? 4 : undefined),
          polyominoesPerRegion: opt.polyominoesPerRegion,
          markersPerPair: opt.markersPerPair ?? (largeBoard && starLo === 7 && numbersOutline ? 1 : undefined),
          palisadesPerRegion: opt.palisadesPerRegion,
          etched: etchedCells,
        });
        // Special partitions (e.g. Shape Bank) can bypass sizeBand. Reject
        // the deal intact rather than removing a required Solitude symbol.
        const outlineCap = polyLimit ?? (opt.maxSize === 6 ? 6 : undefined);
        if (outlineCap && candidates.some(u => u.clues.some(c =>
          (c.type === 'polyomino' || c.type === 'polyominoAffinity') && shapeSize(c.shape) > outlineCap))) return [];
        if (starLo >= 5 && polyLimit && !explicitSize && opt.rules.includes('range')) {
          for (const u of candidates) {
            const c = u.clues[0];
            if (c.type === 'range' && c.min !== c.max) {
              u.clues = [{ type: 'range', max: c.max }];
              u.weaker = [];
            }
          }
        }
        if (deltaPair) {
          const pair = deltaPair;
          const numbers = candidates.filter(({ clues: [c] }) => c.type === 'areaNumber' &&
            solution![c.cell] !== solution![pair.b]);
          numbers.push({ kind: 'delta', clues: [{ type: 'delta', edge: pair }] });
          return numbers;
        }
        if (numbersOutline && !wallMode && candidates.some(u => 'edge' in u.clues[0])) {
          // A marker must contribute information even with its printed
          // border in place. Prefer edges selected independently as walls.
          const fixed = new Set(walls.map(edgeKey));
          const covered = new Set(candidates.filter(u => {
            const c = u.clues[0];
            return 'edge' in c && fixed.has(edgeKey(c.edge));
          }).map(u => u.kind));
          const selected = new Set<RuleKind>();
          const ranked = rng.shuffle(candidates);
          if (opt.rules.includes('delta') && (!opt.rules.includes('gemini') || g.activeCount >= 64)) {
            // Next to a singleton, Delta rules out the otherwise legal
            // split into more singletons. Prefer that informative location.
            const sizes = new Map(regionsFromLabels(solution!).map(a => [solution![a[0]], a.length]));
            const cost = (u: ClueUnit) => {
              const c = u.clues[0];
              if (c.type !== 'delta') return Infinity;
              const a = sizes.get(solution![c.edge.a])!, b = sizes.get(solution![c.edge.b])!;
              if (Math.min(a, b) === 1) return Math.max(a, b);
              return (a === b ? 1 : 2) * g.cells + a + b;
            };
            ranked.sort((a, b) => cost(a) - cost(b));
          }
          // An equal-area neighbour can change shape without changing
          // either number. Give Delta a chance to disambiguate those pairs.
          if (!explicitSize && starLo <= 4) covered.delete('delta');
          return ranked.filter(u => {
            const c = u.clues[0];
            if (!('edge' in c)) return true;
            if (covered.has(u.kind)) {
              if (!fixed.has(edgeKey(c.edge))) return false;
              if (opt.autoDimensions && starLo >= 6 && (c.type === 'difference' || c.type === 'inequality')) {
                if (selected.has(u.kind) && rng.chance(0.72)) return false;
                selected.add(u.kind);
              }
              return true;
            }
            if (selected.has(u.kind)) return false;
            selected.add(u.kind);
            return true;
          });
        }
        // A single occurrence cannot require a translation. Start with
        // a few repeated groups and audit every retained symbol as usual.
        if (opt.autoDimensions && starLo >= 5 && polyLimit && opt.rules.includes('replicas')) {
          const ids = new Map<number, number>();
          for (const { clues: [c] } of candidates) if (c.type === 'replicas') ids.set(c.symbol, (ids.get(c.symbol) ?? 0) + 1);
          const pairs = rng.shuffle([...ids.keys()].filter(k => ids.get(k)! > 1)).slice(0, 3);
          return candidates.filter(({ clues: [c] }) => c.type !== 'replicas' || pairs.includes(c.symbol));
        }
        if (match && opt.rules.length === 2 && numbersOutline && candidates.length > 1) {
          // Match already propagates the same area to every other pane.
          const numbers = candidates.filter(u => u.kind === 'areaNumber');
          if (numbers.length) return [rng.pick(numbers), ...candidates.filter(u => u.kind !== 'areaNumber')];
        }
        return candidates;
      };
      let units = derive();
      // Every rule the puzzle was asked for must be derivable from this solution
      // (twin markers need two same-shaped neighbours, rose needs big enough regions, …).
      if (opt.rules.some((k) => !units.some((u) => u.kind === k))) {
        report('no-clues');
        continue;
      }

      // ③ the full clue set must pin this solution (and be acceptable itself).
      // On an irregular Shape Bank board we may carve the board instead of
      // giving up: removing a whole region keeps the solution valid and often
      // kills the alternative tilings.
      // Keep the entire backbone when selecting a distinguishing local clue.
      // A later sparse refill could otherwise occupy the same frame cell.
      const local = opt.rules.find(k => k === 'anchor' || k === 'balloon' || k === 'calipers' ||
        k === 'balance' || k === 'areaAffinity' || k === 'polyominoAffinity');
      const reserveLocal = opt.autoDimensions && opt.walls === true && !opt.partition && local &&
        opt.rules.length === 2 && attempt % 4 !== 0 &&
        opt.rules.some(k => k === 'areaNumber' || k === 'compass' || k === 'fenceShape' || k === 'range');
      const sparse = !reserveLocal && !oneNumber && starLo >= 5 && !solitude && !roseK && numbersOutline && !wallMode
        ? sampleClues(units, solution, rng) : undefined;
      if (sparse) units = sparse.main;
      // Try the outlines alone first. With a weak local companion, pick
      // a truthful clue that demonstrably excludes a competing tiling.
      const targeted = reserveLocal || (opt.walls === true && opt.rules.includes('polyomino') && opt.rules.length === 2 &&
        (local || (starLo === 7 && opt.rules.includes('areaNumber'))) && !opt.partition && attempt % 4 !== 0);
      const compare = opt.walls === true && starLo >= 5 && opt.rules.includes('polyomino') &&
        opt.rules.some(k => k === 'inequality' || k === 'difference') && !opt.partition;
      const reserve = (u: ClueUnit) => (sparseCompanion && u.kind === sparseCompanion) || (targeted && u.kind === (local ?? 'areaNumber')) ||
        (compare && (u.kind === 'inequality' || u.kind === 'difference'));
      let pool = targeted || compare || sparseCompanion ? rng.shuffle(units.filter(reserve)) : [];
      if (pool.length) units = units.filter(u => !reserve(u));
      const frame = opt.rules.find(k => k === 'anchor' || k === 'balloon');
      if (targeted && frame && (reserveLocal || starLo >= 7)) pool = rng.shuffle(frameCandidates(g, solution, units, frame));
      // Range starts fully bordered. Open a few real borders so a local
      // clue can distinguish a competing tiling before restoring walls.
      if (!lowWall && reserveLocal && wallMode) walls = rng.shuffle(walls).slice(Math.min(4, walls.length));
      let full = mkPuzzle(flatten(units));
      const checkPinned = (puz: Puzzle): { unique: boolean; other?: Labels; analysis?: LogicalResult } => {
        const stepMs = callDeadline(starLo >= 5 ? 300 : 1000);
        const eng = createEngine(puz, g);
        // Fast direct-propagation proof: if direct deductions alone solve the full clue
        // set to `solution`, uniqueness AND initial analysis are proven in ~1-3ms.
        if (requireLogical && !useBank) {
          const fast = solveLogically(eng, { allowLookahead: false, allowBifurcation: false, deadlineMs: stepMs });
          if (fast.solved && fast.labels && sameLabels(fast.labels, solution!)) {
            return { unique: true, analysis: fast };
          }
        }
        // On large boards, run a bounded solution-guided logical check before falling back
        // to unguided backtracking: catches non-unique partitions in ~5ms (via probeAltSolution)
        // and proves lookahead-solvable boards (e.g. compass/polyomino) in ~30-100ms instead
        // of burning 2500ms in checkUniqueWith.
        if (largeBoard && requireLogical && starLo < 5) {
          const mid = solveLogically(eng, { maxBifurcations: 2, deadlineMs: callDeadline(400), knownSolution: solution! });
          if (mid.altSolution) return { unique: false, other: mid.altSolution };
          if (mid.solved && mid.labels && sameLabels(mid.labels, solution!)) {
            return { unique: true, analysis: mid };
          }
          return checkUniqueWith(eng, solution!, callDeadline(1500));
        }
        if (starLo >= 4) {
          const r = solve(eng, { limit: 2, prefer: solution!, nodeLimit: GEN_NODE_LIMIT, deadlineMs: stepMs });
          stats.exactNodes! += r.nodes;
          if (!r.aborted && r.solutions.length === 1 && sameLabels(r.solutions[0], solution!)) return { unique: true };
          return { unique: false, other: r.solutions.find(s => !sameLabels(s, solution!)) };
        }
        return checkUniqueWith(eng, solution!, stepMs);
      };
      // Settle cheap local ambiguities before launching a whole-board proof.
      // Retain a distinguishing companion only if it rejects a real tiling.
      const repair = (alt: Labels) => {
        if (pool.length) {
          const distinguishing = pool.findIndex(u => {
            if (deadlineMs !== undefined && Date.now() >= deadlineMs) return false;
            const c = u.clues[0];
            if ('edge' in c && alt[c.edge.a] === alt[c.edge.b]) return false;
            return !verify(createEngine(mkPuzzle(u.clues), g, true), alt);
          });
          if (distinguishing >= 0) {
            const [u] = pool.splice(distinguishing, 1);
            units.push(u);
            const c = u.clues[0];
            if (frame && 'cell' in c) pool = pool.filter(({ clues: [x] }) => !('cell' in x) || x.cell !== c.cell);
            return true;
          }
        }
        if (lowWall && withMarkerWalls(flatten(units), walls).length >=
            Math.floor(g.edges * (opt.rules.includes('crossbridge') ? 0.25 : 0.10))) return false;
        const options = allBorders(g, solution!).filter(e => alt[e.a] === alt[e.b]);
        if (!options.length) return false;
        walls.push(rng.pick(options));
        return true;
      };
      if (!lowWall && shortOutlines && !opt.partition && opt.walls === true) {
        let engine = createEngine(full, g, true);
        for (const alt of localTilings(g, solution, full.clues)) {
          if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
          if (!verify(engine, alt) || !repair(alt)) continue;
          full = mkPuzzle(flatten(units));
          engine = createEngine(full, g, true);
        }
      }
      let pinRes = checkPinned(full);
      if (!pinRes.unique && sparse?.reserve.length && (deadlineMs === undefined || Date.now() < deadlineMs)) {
        units = units.concat(sparse.reserve);
        full = mkPuzzle(flatten(units));
        pinRes = checkPinned(full);
      }
      // A demonstrated alternative tells us exactly which joins must be
      // separated. Only a true border of the intended solution is eligible.
      if (opt.walls === true && (lowWall || !wallMode || reserveLocal) && !opt.partition) {
        // One area number determines every Match tile. Several independent
        // swaps may need a separating wall before a deal is pinned.
        const repairLimit = lowWall ? Math.min(8, Math.floor(g.edges / 10))
          : freeAuto && match && starLo >= 6 ? 18 : oneNumber ? 14 : 8;
        for (let i = 0; i < repairLimit && pinRes.other && (deadlineMs === undefined || Date.now() < deadlineMs); i++) {
          if (!repair(pinRes.other)) break;
          full = mkPuzzle(flatten(units));
          pinRes = checkPinned(full);
        }
      }
      if ((targeted || compare || sparseCompanion) && opt.rules.some(k => !units.some(u => u.kind === k))) {
        stats.detail = 'no-distinguishing-clue';
        report('no-clues');
        continue;
      }
      // Cell clues share out the cells (one symbol each), so which cells the rose
      // symbols land on decides how much the numbers can say. Re-deal a few times
      // before giving up on this solution.
      const hasCellClues = opt.rules.some((r) => r === 'areaNumber' || r === 'polyomino' || r === 'palisade' || r === 'fenceShape' || r === 'compass');
      for (let redeal = 0; !pinRes.unique && roseK > 0 && hasCellClues && redeal < 8; redeal++) {
        if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
        units = derive();
        if (opt.rules.some((k) => !units.some((u) => u.kind === k))) continue;
        full = mkPuzzle(flatten(units));
        pinRes = checkPinned(full);
      }
      const maxRepairs = !opt.rules.includes('crossbridge') && useBank && opt.mask === 'symmetric' ? (opt.repairs ?? 4) : 0;
      while (!pinRes.unique && repairs < maxRepairs) {
        if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
        const carved = carveRegion(g, solution, full, rng, callDeadline(largeBoard ? 2500 : 5000), pinRes.other);
        if (!carved) break;
        repairs++;
        g = carved.grid;
        solution = carved.solution;
        walls = walls.filter((w) => g.active[w.a] && g.active[w.b]);
        units = derive();
        if (opt.rules.some((k) => !units.some((u) => u.kind === k))) {
          pinRes = { unique: false };
          break;
        }
        full = mkPuzzle(flatten(units));
        pinRes = checkPinned(full);
      }
      if (!pinRes.unique) {
        stats.detail = pinRes.other ? 'alternative' : 'pin-inconclusive';
        report('not-unique');
        notUniqueRun++;
        if (numbersOutline && opt.walls !== true && !opt.rules.includes('gemini') && notUniqueRun >= (largeBoard ? 1 : 2)) distinctSizes = true;
        if (largeBoard && !opt.rules.includes('gemini') && (useBank || opt.rules.includes('compass')) && notUniqueRun >= 1) distinctShapesAdj = true;
        // (an unpinned partition costs almost nothing here, so larger regions get a fair run first)
        if (nonBoxyOnly && notUniqueRun >= 16) smallNonBoxy = true;
        continue;
      }
      notUniqueRun = 0;
      cap = starHi;
      currentSolution = solution;
      // Solitude counts remaining cell clues dynamically (non-monotone), and Replicas checks cross-unit pairs, so disable witness cache for them.
      witnessStore = !solitude && !opt.rules.includes('replicas') ? new WitnessStore(g, units, withMarkerWalls(full.clues, walls), etchedCells) : null;
      const directAnalysis = pinRes.analysis;
      let fullAnalysis: LogicalResult | null = directAnalysis && directAnalysis.stars <= cap ? directAnalysis : accept(full.clues);
      if (!fullAnalysis) {
        // Above the requested cap with every clue present? Aim for as easy as possible instead.
        const a = directAnalysis ?? solveLogically(createEngine(full, g, true), { deadlineMs: callDeadline(largeBoard ? 2500 : 5000), knownSolution: solution });
        if (!a.solved || (!requireLogical && !isUniqueFast(full, callDeadline(largeBoard ? 2500 : 5000)))) {
          report('not-logical');
          continue;
        }
        cap = a.stars;
        fullAnalysis = a;
      }
      if (wallsFirst) {
        if (endMs !== undefined) deadlineMs = phase(0.2);
        fullAnalysis = minimiseWalls(full.clues, fullAnalysis, new Set(units));
      }
      prepared = { g, solution, walls, units, fullAnalysis, repairs, witnesses: witnessStore, bestStars: 0, startedMs: Date.now(), branches: [] };
      seen.clear();
    }

    stats.phases!.push(Date.now() - t0);
    // One removal order on the prepared solution.
    order++;
    g = prepared.g;
    walls = prepared.walls;
    repairs = prepared.repairs;
    const { solution, units } = prepared;
    currentSolution = solution;
    witnessStore = prepared.witnesses;

    // ④–⑥ minimise against the oracle (walls last unless they went first at preparation)
    const fastFull = !prepared.fullAnalysis.techniques['lookahead'] && !prepared.fullAnalysis.techniques['bifurcation'];
    const areaScale = Math.max(1, g.activeCount / 144);
    const baseSlice = Math.round((fastFull ? 6000 : 3500) * areaScale);
    // Reserve time for exact deletion checks and an independent logical replay.
    const minDeadline = endMs === undefined ? (largeBoard ? callDeadline(baseSlice) : undefined)
      : phase(0.4);
    deadlineMs = minDeadline;
    // Run the first audit before preparing a second expensive order.
    const single = opt.autoDimensions && (starLo === 7 || opt.rules.includes('delta') || match || loopy);
    const batch = !single && starLo >= 5 && !prepared.branches.length && order === 1
      ? Math.min(2, ordersPerSolution, attempts - attempt + 1) : 1;
    const removable = starLo >= 5 && !solitude && !prepared.branches.length ? units.map(u => {
      const c = u.clues[0];
      if (u.required || !('cell' in c) || u.clues.length !== 1 ||
          (minDeadline !== undefined && Date.now() >= minDeadline)) return u;
      const t = createEngine(mkPuzzle(flatten(units.filter(x => x !== u))), g, true);
      return splitWitness(t, solution, c.cell) ? { ...u, required: true } : u;
    }) : units;
    for (let variant = 0; variant < batch && (minDeadline === undefined || Date.now() < minDeadline); variant++) {
      if (batch === 1 && prepared.branches.length) break;
      walls = prepared.walls;
      const minimised = minimise(
        removable, prepared.fullAnalysis, requireLogical ? acceptFast : accept, rng, opt.keepRedundant ?? 0, opt.rules, prefer,
        minDeadline, solution, maxClues(), starLo >= 5 || largeBoard ? starLo : undefined,
        requireLogical ? acceptFast : undefined, witnessStore, clues => withMarkerWalls(clues, walls),
        largeBoard, variant === 1 ? g : undefined,
      );
      const kept = minimised.kept;
      if (wallMode && !wallsFirst) minimiseWalls(flatten(kept), minimised.analysis, new Set(kept));
      const trial = mkPuzzle(flatten(kept));
      const signature = boardKey(trial);
      if (seen.has(signature)) continue;
      seen.add(signature);
      prepared.branches.push({ puzzle: trial, baseWalls: walls });
    }
    stats.phases!.push(Date.now() - t0);
    const branch = prepared.branches.shift();
    if (!branch) {
      stats.detail = 'duplicate-or-expired';
      report('unverified');
      prepared = null;
      continue;
    }
    let { puzzle } = branch;
    walls = branch.baseWalls;
    // Keep an absolute reserve for another partition on expensive deals.
    const reserve = opt.autoDimensions && starLo >= 6 && !best && (loopy || useBank || nonBoxy);
    const auditEnd = reserve && endMs !== undefined && endMs - t0 > 6000
      ? Math.min(phase(0.78)!, endMs - 4000) : phase(0.78);
    let minimal = minimiseBoard(puzzle, g, solution, walls, auditEnd, witnessStore, starLo >= 5, stats);
    if (!minimal && stats.detail?.endsWith('-delta') && !solitude && !roseK && numbersOutline) {
      const replacement = exchangeDelta(puzzle, walls, g, solution, auditEnd);
      if (replacement) {
        puzzle = replacement;
        delete stats.detail;
        minimal = minimiseBoard(puzzle, g, solution, walls, auditEnd, witnessStore, starLo >= 5, stats);
      }
    }
    stats.phases!.push(Date.now() - t0);
    stats.walls = puzzle.walls?.length ?? 0;
    stats.marks = puzzle.clues.reduce((n, c) => n + ('symbols' in c ? c.symbols.length :
      Number('cell' in c || 'edge' in c || 'x' in c)), 0);
    stats.maxOutline = Math.max(0, ...puzzle.clues.map(c => 'shape' in c ? shapeSize(c.shape) : 0));
    let analysis = minimal ? canonicalAnalysis(puzzle, solution, opt, endMs, stats, undefined, walls) : null;
    // Keep the audited deal if a later border opening or relocation
    // reaches the target only under a truncated logical search.
    const beforeUpgrade = analysis && analysis.stars < starLo ? { puzzle, analysis } : null;
    // Removing a wall preserves two-solution witnesses, but not a proof
    // of zero solutions for a non-monotone symbol deletion.
    const stable = (!solitude || puzzle.clues.every(c => !('cell' in c) || c.type === 'areaNumber')) && roseK !== 1;
    if (analysis && analysis.stars < starLo && starLo >= 4 && stable && (wallMode || opt.walls === true)) {
      const opened = openBorders(puzzle, solution, opt, rng, endMs, starLo, starHi, stats, analysis);
      if (opened && opened.analysis.difficulty > analysis.difficulty) {
        puzzle = opened.puzzle;
        analysis = opened.analysis;
        stats.walls = puzzle.walls?.length ?? 0;
      }
    }
    if (analysis?.stars === 6 && starLo === 7 && analysis.difficulty >= 5.60 && opt.autoDimensions &&
        !opt.partition && requireLogical && (endMs === undefined || endMs - Date.now() >= 200)) {
      const t = analysis.telemetry;
      const local = (t?.bothCog?.innerClass ?? 0) <= 1 && (t?.bifCog?.innerClass ?? 0) <= 1 &&
        (t?.cases ?? 0) < 17 && (t?.width ?? 0) < 25 && !t?.maxNestedDepth;
      const moveEnd = freeAuto && local ? Math.min(endMs ?? Infinity, Date.now() + 500) : endMs;
      const moved = moveMark(puzzle, g, solution, walls, opt, rng, moveEnd, stats, witnessStore);
      if (moved) {
        puzzle = moved.puzzle;
        analysis = moved.analysis;
        stats.detail = 'relocated-mark';
      }
    }
    if (!analysis) {
      report(stats.detail === 'density' ? 'too-many-clues' : 'unverified', undefined, puzzle.clues.length);
      if ((starLo >= 5 && !prepared.branches.length) || stats.detail?.includes('marker-') ||
          stats.detail?.includes('last-kind-removable')) prepared = null;
      continue;
    }
    // Time-limited deductions can change the rating of short outlines
    // and DLC boards, including after mark relocation. Replay the final deal.
    if (opt.proofPolicy === 'v4' || (analysis.stars === 7 && opt.autoDimensions &&
        (opt.rules.includes('polyomino') || DLC_RULE_KINDS.some(k => opt.rules.includes(k))))) {
      const largeBand = opt.dimensionBounds && opt.dimensionBounds[0] >= 12;
      const rated = analysis;
      const stableReplay = (ms: number) => {
        const probeEnd = Math.min(endMs ?? Infinity, Date.now() + ms);
        if (Date.now() >= probeEnd) return false;
        const replay = solveLogically(puzzle, { proofPolicy: opt.proofPolicy, deadlineMs: probeEnd, consistentProof: true });
        if (opt.proofPolicy === 'v4' && !ratedV4(replay, opt, solution)) return false;
        return replay.solved && replay.stars === rated.stars && replay.labels &&
          sameLabels(replay.labels, solution) && Date.now() < probeEnd &&
          (!largeBand || replay.difficulty === rated.difficulty);
      };
      if (opt.proofPolicy === 'v4' ? !stableReplay(5000) : !stableReplay(480) || ((largeBand || freeAuto) && !stableReplay(10000))) {
        stats.detail = 'unstable-replay';
        if (!beforeUpgrade) {
          report('unverified');
          prepared = null;
          continue;
        }
        ({ puzzle, analysis } = beforeUpgrade);
        stats.walls = puzzle.walls?.length ?? 0;
      }
    }
    if (cap > starHi || (starLo >= 5 && !prepared.branches.length)) order = ordersPerSolution;
    if (analysis.stars > prepared.bestStars) prepared.bestStars = analysis.stars;
    if (lowWall && !balanced(solution, g.activeCount, loopy)) continue;
    const result: GeneratedPuzzle = { puzzle, solution, analysis, seed, attempts: attempt, ...certificates.get(puzzle) };
    if (analysis.stars >= starLo && analysis.stars <= starHi) {
      report('ok', analysis.stars, puzzle.clues.length);
      return result;
    }
    report('stars', analysis.stars, puzzle.clues.length);
    // Adaptive early exit on structurally easy partitions: if several orders still sit
    // well below the target star floor after spending significant time, move to a fresh solution.
    if (order >= 2 && prepared.bestStars <= starLo - 2) order = ordersPerSolution;
    if (order >= 3 && prepared.bestStars < starLo) {
      const elapsedSol = Date.now() - prepared.startedMs;
      if ((prepared.bestStars <= starLo - 2 && elapsedSol > 1800) || elapsedSol > 3000) {
        order = ordersPerSolution;
      }
    }
    // Keep the closest miss (on either side) in case we run out of attempts.
    const miss = (st: number) => (st < starLo ? starLo - st : st - starHi);
    if (!best || miss(analysis.stars) < miss(best.analysis.stars) ||
        (miss(analysis.stars) === miss(best.analysis.stars) && analysis.stars < starLo &&
          analysis.difficulty > best.analysis.difficulty)) best = result;
  }
  if (best) best.missed = true;
  return best;
}

/** Exchange one redundant Delta for a number. A competing partition
 * must still satisfy the new border and specifically violate the new
 * shape comparison. Re-audit every clue after the exchange. */
function exchangeDelta(p: Puzzle, base: EdgeRef[], g: Grid, solution: Labels, end?: number) {
  const stop = Math.min(end ?? Infinity, Date.now() + 450);
  const delta = p.clues.filter(c => c.type === 'delta');
  if (delta.length !== 1) return;
  const rest = p.clues.filter(c => c !== delta[0]);
  const used = new Set(rest.flatMap(c => 'edge' in c ? [edgeKey(c.edge)] : []));
  const shapes = (l: Labels) => new Map(regionsFromLabels(l).map(a => [l[a[0]], regionKey(g.w, a)]));
  const keys = shapes(solution);
  const edges = allBorders(g, solution).filter(e => !used.has(edgeKey(e)) &&
    keys.get(solution[e.a]) !== keys.get(solution[e.b]));
  const check = (clues: Clue[]) => {
    const puzzle = { ...p, clues, walls: withMarkerWalls(clues, base) };
    const r = solve(createEngine(puzzle, g, true), { prefer: solution, limit: 2, nodeLimit: GEN_NODE_LIMIT,
      deadlineMs: Math.min(stop, Date.now() + 65) });
    return { puzzle, r };
  };
  for (const c of rest) {
    if (Date.now() >= stop) break;
    if (c.type !== 'areaNumber') continue;
    const clues = rest.filter(x => x !== c);
    const alt = check(clues).r.solutions.find(l => !sameLabels(l, solution));
    if (!alt) continue;
    const other = shapes(alt);
    for (const edge of edges) {
      if (Date.now() >= stop) return;
      const a = alt[edge.a], b = alt[edge.b];
      if (a === b || other.get(a) !== other.get(b)) continue;
      const { puzzle, r } = check([...clues, { type: 'delta', edge }]);
      if (!r.aborted && r.solutions.length === 1 && sameLabels(r.solutions[0], solution)) return puzzle;
    }
  }
}

/**
 * Region size band when the caller gives none: about six to ten regions for
 * the board, shifted up for hard targets and down for easy ones. Larger
 * regions leave fewer clues and need more what-ifs (6x6: at 2-4 cells most
 * windows are 2★, at 5-10 a third are 6-7★), so the band is part of aiming
 * at the requested stars rather than a setting of its own.
 */
export function autoSizeBand(width: number, height: number, starLo: number, starHi: number): [number, number] {
  const side = Math.sqrt(width * height);
  // Never below 3: two-cell regions next to each other can be re-paired
  // without changing any number, so the full clue set is rarely unique.
  let lo = side < 8.5 ? 3 : side < 13.5 ? 4 : side < 17 ? 5 : 6;
  let hi = side < 5.5 ? 5 : side < 7 ? 6 : side < 8.5 ? 7 : side < 11.5 ? 8 : side < 14.5 ? 10 : side < 17.5 ? 12 : 14;
  if (starLo >= 5) {
    lo += 1;
    hi += 2;
  } else if (starLo >= 3) {
    hi += 1;
  } else if (starHi <= 2) {
    hi -= 1;
  }
  return [lo, hi];
}

/** A second partition that proved a clue necessary still works after
 * opening any ordinary borders. Search these cheaper variants without
 * repeating deletion proofs. Only the final gate may accept a new board. */
function openBorders(p: Puzzle, solution: Labels, opt: GenerateOptions, rng: Rng,
  end: number | undefined, lo: number, hi: number, stats: Partial<AttemptInfo>, initial: LogicalResult) {
  const markers = new Set(withMarkerWalls(p.clues, []).map(edgeKey));
  const base = certificates.get(p)?.baseWalls ?? (p.walls ?? []).filter(e => !markers.has(edgeKey(e)));
  const nearSix = lo === 6 && !opt.dimensionBounds && opt.autoDimensions && !opt.rules.includes('match') &&
    initial.stars === 5 && initial.difficulty >= 4.65;
  const nudge = nearSix || (lo === 7 || (lo === 6 && !opt.dimensionBounds && opt.rules.includes('match'))) && opt.autoDimensions;
  // Near the target explore sibling deletions as well as a single greedy chain.
  const outlines = nudge && opt.rules.includes('polyomino');
  const t = initial.telemetry;
  const global = lo === 7 && t && ((t.maxNestedDepth ?? 0) >= 1 || t.cases >= 17 ||
    t.width >= 25 || (t.bothCog?.innerClass ?? 0) >= 2);
  const close = nearSix || (nudge && (!outlines || !opt.dimensionBounds) && (initial.difficulty >= 5.60 || global));
  const shallow = lo >= 5 && !opt.dimensionBounds && opt.autoDimensions && !global && initial.difficulty <= 4.38;
  const stop = Math.min(end ?? Infinity, Date.now() + (shallow ? 420 : nearSix ? 1100 : outlines ? 2900 : nudge ? 2750 : lo === 7 ? 3900 : 1100));
  const seen = new Set<string>();
  let best: { puzzle: Puzzle; analysis: LogicalResult } | undefined;
  let keep = base;
  let step = nudge ? Math.min(3, base.length) : Math.ceil(base.length / 3);
  const alternatives: Labels[] = [];
  const grid = createEngine(p).grid;
  // A local tiling which violates just one remaining wall makes that
  // wall essential. Avoid rediscovering the same swap by exact search.
  const fixed = new Set<EdgeRef>();
  if (outlines) {
    const open = createEngine({ ...p, walls: withMarkerWalls(p.clues, []) }, grid, true);
    for (const alt of localTilings(grid, solution, p.clues)) {
      if (Date.now() >= stop) break;
      const blocked = base.filter(w => alt[w.a] === alt[w.b]);
      if (blocked.length === 1 && verify(open, alt)) fixed.add(blocked[0]);
    }
  }
  for (let k = 0; k < (outlines ? 48 : 32) && keep.length && Date.now() < stop; k++) {
    if (close && k > 0 && k % 5 === 0) {
      keep = base;
      step = 1;
    }
    const trials = [];
    const free = keep.filter(w => !fixed.has(w));
    if (!free.length) break;
    for (let j = 0; j < (outlines ? 3 : 4) && Date.now() < stop; j++) {
      const shuffled = rng.shuffle(free.slice());
      const drop = new Set(shuffled.slice(0, step));
      const rest = nudge ? keep.filter(w => !drop.has(w)) : shuffled.slice(step);
      if (alternatives.some(alt => !rest.some(w => alt[w.a] === alt[w.b]))) continue;
      const puzzle = { ...p, walls: withMarkerWalls(p.clues, rest) };
      const key = boardKey(puzzle);
      if (seen.has(key)) continue;
      seen.add(key);
      const engine = createEngine(puzzle, grid, true);
      const state = initialState(engine);
      if (!state) continue;
      const [area, count] = patch(state);
      trials.push({ rest, puzzle, engine, rank: area + count });
    }
    const trial = trials.sort((a, b) => b.rank - a.rank)[0];
    if (!trial) { step = Math.max(1, step >> 1); continue; }
    if (Date.now() >= stop) break;
    // Promising candidates go straight to the unguided audit. Reuse its
    // counterexamples to avoid a second, guided uniqueness search.
    const replay = nudge && trial.rank > 0 && (close || trial.rank >= (outlines ? 165 : 122) ||
      k % (outlines ? 9 : 4) === 3 || !trial.rest.length);
    if (replay && outlines) {
      const probe: Partial<AttemptInfo> = { exactNodes: 0 };
      const analysis = canonicalAnalysis(trial.puzzle, solution, opt, Math.min(stop, Date.now() + 1250), probe, alternatives, trial.rest);
      stats.exactNodes! += probe.exactNodes!;
      if (!analysis || analysis.stars > hi) {
        step = Math.max(1, step >> 1);
        continue;
      }
      keep = trial.rest;
      step = Math.min(step + 1, 3);
      if (!best || best.analysis.difficulty < analysis.difficulty) best = { puzzle: trial.puzzle, analysis };
      if (analysis.stars >= lo) break;
      continue;
    }
    const r = solve(trial.engine, { limit: 2, prefer: solution, nodeLimit: GEN_NODE_LIMIT,
      deadlineMs: Math.min(stop, Date.now() + 230) });
    stats.exactNodes! += r.nodes;
    if (r.aborted || r.solutions.length !== 1 || !sameLabels(r.solutions[0], solution)) {
      for (const alt of r.solutions) if (!sameLabels(alt, solution)) {
        alternatives.push(alt);
        if (nudge) {
          const blocked = keep.filter(w => alt[w.a] === alt[w.b]);
          if (blocked.length === 1) fixed.add(blocked[0]);
        }
      }
      step = Math.max(1, step >> 1);
      continue;
    }
    keep = trial.rest;
    if (nudge) {
      step = Math.min(step + 1, 3);
      if (!replay) continue;
    }
    if (!trial.rank && keep.length) continue;
    const analysis = canonicalAnalysis(trial.puzzle, solution, opt, nudge ? Math.min(stop, Date.now() + 1500) : stop, {}, undefined, trial.rest);
    if (!analysis || analysis.stars > hi) continue;
    if (!best || best.analysis.difficulty < analysis.difficulty) best = { puzzle: trial.puzzle, analysis };
    if (analysis.stars >= lo) break;
  }
  return best;
}

/** A locally essential clue may still give away the only useful entrance
 * to a pane. Move it within that same pane, favouring moves which connect
 * unresolved patches. Re-prove necessity from scratch: old witnesses may
 * no longer satisfy the moved clue. */
function moveMark(p: Puzzle, grid: Grid, solution: Labels, originalWalls: EdgeRef[], opt: GenerateOptions,
  rng: Rng, end: number | undefined, stats: Partial<AttemptInfo>, witnesses: WitnessStore | null) {
  const stop = Math.min(end ?? Infinity, Date.now() + 2600);
  const used = new Set(p.clues.flatMap(c => 'cell' in c ? [c.cell] : 'symbols' in c ? c.symbols.map(s => s.cell) : []));
  const printed = new Set(p.walls?.map(edgeKey));
  const base = originalWalls.filter(w => printed.has(edgeKey(w)));
  const regions = regionsOf(solution);
  const choices = [];
  for (const c of rng.shuffle(p.clues.slice())) {
    if (c.type !== 'areaNumber' && c.type !== 'polyomino') continue;
    const free = regions[solution[c.cell]].filter(i => !used.has(i));
    if (!free.length) continue;
    const moved = { ...c, cell: rng.pick(free) };
    const puzzle = { ...p, clues: p.clues.map(x => x === c ? moved : x) };
    const state = initialState(createEngine(puzzle, grid, true));
    if (state) {
      const [area, components] = patch(state);
      if (area) choices.push({ puzzle, rank: area + components });
    }
    if (choices.length >= 24 || Date.now() >= stop) break;
  }
  for (const { puzzle } of choices.sort((a, b) => b.rank - a.rank)) {
    if (Date.now() >= stop) break;
    const probe: Partial<AttemptInfo> = { exactNodes: 0, witnessHits: 0 };
    const analysis = canonicalAnalysis(puzzle, solution, opt, Math.min(stop, Date.now() + 480), probe, undefined, base);
    stats.exactNodes! += probe.exactNodes!;
    if (analysis?.stars !== 7) continue;
    const count = puzzle.clues.length;
    // Reject any deal which changed in the deletion audit. This preserves
    // the exact serialized puzzle rated above, including all marker walls.
    // allowsTrial rechecks every rule on the moved deal, including its walls.
    if (minimiseBoard(puzzle, grid, solution, base, stop, witnesses, true, probe) &&
        puzzle.clues.length === count && Date.now() < stop) return { puzzle, analysis };
  }
}

function boardKey(p: Puzzle) {
  return JSON.stringify([p.width, p.height, p.holes?.slice().sort(), p.etched?.slice().sort(),
    p.walls?.map(edgeKey).sort(), p.clues.map(c => JSON.stringify(c)).sort()]);
}

/** The only acceptance gate. Rebuild from serialized fields, including the
 * crossings. No cached grid, preferred partition or search-time hints. */
function ratedV4(a: LogicalResult, opt: GenerateOptions, solution: Labels): boolean {
  const [lo, hi] = opt.stars ?? [1, 7];
  return a.status === 'solved' && a.rateable === true && a.stars >= lo && a.stars <= hi &&
    !!a.labels && sameLabels(a.labels, solution);
}

/** A rejection filter only. The constructed solution lets us skip the live
 * polarity. Never reuse a trial state or its deductions in certification. */
function cheapClosure(engine: Engine, solution: Labels, lo: number, end = Infinity): string | undefined {
  const g = engine.grid, root = initialState(engine, { propagate: false });
  if (!root) return 'invalid';
  const strip = engine.puzzle.clues.some(c => c.type === 'crossbridge' || c.type === 'compass');
  const direct = { maxClass: 2, explicitSmall: false, stepwise: true, deadlineMs: end } as const;
  const close = () => {
    while (Date.now() < end && propagate(engine, root, direct) && !root.isComplete()) {
      const support = candidateSupport(engine, root, end);
      if (support.contradiction) return false;
      if (!support.marks.length) return true;
      if (!apply(root, support.marks, direct)) return false;
    }
    return false;
  };
  if (!close() || (lo >= 6 && root.unknownCount < g.edges * (strip ? 0.45 : 0.55))) return 'direct';
  for (const cap of [0, 1] as const) {
    const budgetMs = lo >= 6 ? (cap ? 220 : 60) : (cap ? 80 : 40);
    const stop = Math.min(end, Date.now() + budgetMs);
    for (;;) {
      if ((!cap && root.unknownCount < g.edges * 0.25) || (lo === 7 && root.unknownCount < g.edges * 0.55)) return 'clear';
      const before = root.unknownCount;
      const order = pivotOrder(engine, root);
      const prefix = order.slice(0, Math.min(lo >= 6 ? 16 : 12, order.length));
      for (const e of prefix) {
        if (Date.now() >= stop) return lo >= 6 && cap === 0 ? 'cap0-timeout' : undefined;
        const trial = root.clone();
        const join = solution[g.edgeA[e]] === solution[g.edgeB[e]];
        let alive = trial.setEdge(e, join ? 2 : 1);
        if (alive && !cap) {
          const one = trial.clone(), marks: Deduction[] = [];
          one.indexWalls();
          const prevCap = one.proofCap, prevSkip = one.skipOwnerClosureOnce, prevDl = one.deadlineMs;
          one.skipOwnerClosureOnce = true;
          one.proofCap = 2;
          one.deadlineMs = stop;
          try {
            alive = engine.rules.every(r => {
              if (r instanceof CoreRule) r.skipOwnerClosureOnce = true;
              return r.propagate(one, marks, {}, false);
            }) && apply(one, marks, {});
          } finally {
            for (const r of engine.rules) if (r instanceof CoreRule) r.skipOwnerClosureOnce = false;
            one.proofCap = prevCap; one.skipOwnerClosureOnce = prevSkip; one.deadlineMs = prevDl;
          }
        }
        if (alive) alive = propagate(engine, trial, { maxClass: 0, explicitSmall: false, deadlineMs: stop });
        if (alive && cap && Date.now() < stop) alive = propagate(engine, trial, { maxClass: 1, explicitSmall: false, deadlineMs: stop });
        if (Date.now() >= stop) return lo >= 6 && cap === 0 ? 'cap0-timeout' : undefined;
        if (alive && trial.isComplete()) alive = verify(engine, trial.labels());
        if (!alive && !root.setEdge(e, join ? 1 : 2)) return 'invalid';
      }
      if (before === root.unknownCount) break;
      if (!close()) return 'cap' + cap;
    }
  }
}

export function balanced(labels: Labels, active: number, loopy = false) {
  const sizes = new Map<number, number>();
  let n = 0;
  for (const id of labels) if (id >= 0) {
    sizes.set(id, (sizes.get(id) ?? 0) + 1);
    n++;
  }
  if (n !== active || sizes.size < 4) return false;
  if (loopy) {
    // The first active cell is on the exterior or adjacent to a hole.
    const [sea,...islands] = sizes.values();
    return sea <= Math.floor(.65*n) && Math.min(...islands) >= 4 && Math.max(...islands) <= Math.floor(.40*n);
  }
  const [a,b] = [...sizes.values()].sort((a,b) => b-a);
  return 20*a <= 9*n && 4*(a+b) <= 3*n;
}

/** Contract random edges into a few interlocking panes. Distinct areas
 * summing to the board give every numbered pane a share of the same budget. */
export function coupledPartition(g: Grid, rng: Rng, goal: number, distinct: boolean, end = Infinity): Labels | null {
  const cells = Int32Array.from(g.active, (a, i) => a ? i : -1);
  const edges = Array.from({ length: g.edges }, (_, i) => i);
  const N = g.activeCount;
  const minDistinctMax = Math.ceil(N/goal+(goal-1)/2);
  const cap = Math.min(Math.floor(.45*N), Math.max(Math.ceil(1.5*N/goal), distinct ? minDistinctMax : 0));
  if (goal < 4 || 2*goal > N || (distinct && (goal*(goal+3) > 2*N || goal*(2*cap-goal+1) < 2*N))) return null;
  for (let round = 0; round < 60 && Date.now() < end; round++) {
    const labels = cells.slice();
    const mass = new Int32Array(g.cells).fill(1);
    let count = N;
    rng.shuffle(edges);
    const eligible: number[] = [];
    while (count > goal) {
      let min = Infinity;
      eligible.length = 0;
      for (const e of edges) {
        const a = labels[g.edgeA[e]], b = labels[g.edgeB[e]];
        if (a === b || mass[a]+mass[b] > cap) continue;
        const small = Math.min(mass[a],mass[b]);
        if (small > min) continue;
        if (small < min) { min = small; eligible.length = 0; }
        eligible.push(e);
      }
      if (!eligible.length) break;
      const e = rng.pick(eligible), a = labels[g.edgeA[e]], b = labels[g.edgeB[e]];
      mass[a] += mass[b];
      for (let i=0;i<labels.length;i++) if (labels[i] === b) labels[i] = a;
      count--;
    }
    const sizes = regionsFromLabels(labels).map(r => r.length);
    if (count === goal && balanced(labels,N) && Math.min(...sizes) >= 2 && (!distinct || new Set(sizes).size === goal)) return relabel(labels);
  }
  return null;
}

// Swapping two cells across a common border preserves areas. Check all
// clues and connectivity before treating a swap as a counterexample.
function* borderSwaps(g: Grid, solution: Labels, borders: EdgeRef[]) {
  const pairs = new Map<number, [Set<number>, Set<number>]>();
  for (const {a,b} of borders) {
    const [x,y] = solution[a] < solution[b] ? [a,b] : [b,a];
    const key = solution[x] * g.cells + solution[y];
    if (!pairs.has(key)) pairs.set(key, [new Set(), new Set()]);
    const [left,right] = pairs.get(key)!;
    left.add(x); right.add(y);
  }
  for (const [left,right] of pairs.values()) for (const x of left) for (const y of right) {
    if (!g.adj[x].some(c => c !== y && solution[c] === solution[y]) ||
        !g.adj[y].some(c => c !== x && solution[c] === solution[x])) continue;
    const alt = solution.slice();
    alt[x] = solution[y]; alt[y] = solution[x];
    yield alt;
  }
}

function coupledSearch(opt: GenerateOptions, seed: number, rng: Rng, end: number): GeneratedPuzzle | null {
  let families = [opt.rules, ...opt.retryFamilies!].filter(r => !ruleConflict(r) &&
    (opt.allowTower !== false || !r.includes('watchtower')) && (opt.allowNumber !== false || !r.includes('areaNumber')));
  if (!families.length) families = [opt.rules, ...opt.retryFamilies!].filter(r => !ruleConflict(r) &&
    (opt.allowTower !== false || !r.includes('watchtower')));
  if (!families.length) return null;
  const lo = opt.stars![0];
  const dlc = DLC_RULE_KINDS.some(k => opt.rules.includes(k));
  // Some range recipes have only a global predicate and no movable symbols.
  // Interleave them with material clues that can distinguish a counterexample.
  const plain = families.filter(r => !r.includes('areaNumber'));
  const focal = plain.filter(r => r.some(k => ['meticulous','submatch','polyominoAffinity','balance','calipers','crossbridge','boxy','gemini','fenceShape','inequality'].includes(k)));
  const totalBudget = Math.max(1000, opt.maxMs ?? (end - Date.now()));
  const reserve = opt.preferUnnumbered && dlc && (lo === 5 || opt.lane === 2)
    ? Math.min(lo === 5 ? 3500 : 4500, totalBudget * 0.45) : 0;
  let reserved = reserve, rotation = 0;
  const slowFallback = new Set<RuleKind>(dlc
    ? ['sectioned', 'etchedPrecision', 'etchedRange', 'pristineRange', 'etchedNonBoxy', 'pristineNonBoxy']
    : ['loopy', 'rose', 'compass', 'bricky', 'mismatch']);
  const firstFrac = slowFallback.has(families[0][0]) ? (lo >= 6 ? 0.10 : 0.12) : 0.25;
  let firstUntil = Date.now() + firstFrac * totalBudget;
  const familyMs = new Map<RuleKind, number>();
  const familyCap = 0.15 * totalBudget;
  const overused = new Set<RuleKind>(opt.overused ?? []);
  const startTime = Date.now();
  const pickFrom = (bag: RuleKind[][], now: number) => {
    const deferOverused = overused.size > 0 && now - startTime < 0.60 * totalBudget;
    for (let pass = 0; pass < (deferOverused ? 2 : 1); pass++) {
      for (let k = 0; k < bag.length; k++) {
        const cand = bag[(rotation + k) % bag.length];
        if (pass === 0 && deferOverused && overused.has(cand[0])) continue;
        const slow = (slowFallback.has(cand[0]) || (dlc && cand[0] === 'submatch' && cand.includes('range'))) &&
          !(cand[0] === 'compass' && cand.includes('areaNumber')) &&
          !(cand[0] === 'rose' && cand.includes('mismatch')) &&
          !(cand[0] === 'bricky' && cand.includes('sizeSeparation')) &&
          !(cand[0] === 'mismatch' && cand.includes('difference'));
        const cap = slow ? (lo >= 6 ? 0.06 : 0.09) * totalBudget : familyCap;
        if ((familyMs.get(cand[0]) ?? 0) < cap) {
          rotation = (rotation + k + 1) % bag.length;
          return cand;
        }
      }
    }
    return bag[rotation++ % bag.length];
  };
  for (let attempt = 1; attempt <= (opt.attempts ?? 200) && Date.now() < end; attempt++) {
    const t = Date.now();
    const priority = t >= firstUntil && reserved > 0 && focal.length > 0 && attempt%2 === 0;
    const bag = priority ? focal : families;
    const firstBurned = (familyMs.get(families[0][0]) ?? 0) >= Math.max(0.08 * totalBudget, firstFrac * totalBudget);
    const rules = t < firstUntil && !firstBurned && attempt <= 0.25 * (opt.attempts ?? 200) ? families[0] : pickFrom(bag, t);
    const loopy = rules.includes('loopy');
    const boxy = rules.includes('boxy');
    const metMismatch = rules.includes('meticulous') && rules.includes('mismatch');
    const origMismatch = !dlc && rules.includes('mismatch') && !boxy;
    const matchRule = rules.includes('match');
    const sparseUnnumberedDlc = dlc && !rules.includes('areaNumber') && (metMismatch || rules.includes('submatch') || rules.includes('crossbridge'));
    const compactGeminiRange = !dlc && rules.includes('gemini') && rules.includes('range');
    const width = loopy ? rng.range(8, 9)
      : boxy ? rng.range(6, 8)
      : matchRule ? 6
      : metMismatch ? rng.range(5, 6)
      : sparseUnnumberedDlc ? 6
      : compactGeminiRange ? rng.range(5, 6)
      : origMismatch ? 6
      : dlc ? (lo === 5 ? rng.range(6, 7) : !rules.includes('areaNumber') ? 6 : opt.lane === 2 ? 7 : rng.range(6, 7))
      : lo === 5 ? rng.range(6, 7)
      : lo === 7 ? (opt.lane === 1 ? 7 : opt.lane === 2 ? rng.range(8, 9) : rng.range(7, 8))
      : opt.lane === 1 ? 6 : rng.range(6, 7);
    const height = loopy ? rng.range(8, 9)
      : boxy ? rng.range(5, 7)
      : matchRule ? 6
      : metMismatch ? (width === 6 ? rng.range(4, 6) : 5)
      : sparseUnnumberedDlc ? rng.range(5, 6)
      : compactGeminiRange ? width
      : origMismatch ? 6
      : dlc ? (!rules.includes('areaNumber') ? (lo >= 6 ? rng.range(5, 6) : 6) : width === 7 && lo < 7 ? rng.range(6, 7) : width)
      : width === 9 ? 8 : width === 8 && lo === 6 ? 7 : lo === 5 && width === 7 ? 6 : width;
    const maxK = boxy || metMismatch ? 14 : sparseUnnumberedDlc ? 12 : origMismatch ? 10
      : lo === 5 ? 6 : lo === 7 && !dlc ? 5 : opt.lane === 1 ? 6 : opt.lane === 2 && dlc ? 7 : 6;
    const goal = metMismatch ? rng.range(6, Math.min(11, Math.floor(width * height / 3)))
      : origMismatch ? rng.range(6, Math.min(9, Math.floor(width * height / 4)))
      : sparseUnnumberedDlc && rules.includes('submatch') ? rng.range(5, 9)
      : lo === 5 ? rng.range(5, 6)
      : lo === 7 && !dlc ? rng.range(4, 5)
      : lo === 6 && rng.chance(0.75) ? rng.range(5, Math.min(6, maxK))
      : rng.range(4, maxK);
    const stats: AttemptInfo = { attempt, ms: 0, width, height, reason: 'unverified' };
    try {
      stats.family = rules[0];
      const limit = dlc ? 0.15 : 0.12;
      const ratio = !dlc && lo === 6 ? 0.04 + 0.08 * rng.next() : rng.next() * limit;
      const holes = (loopy || boxy || sparseUnnumberedDlc) ? [] : randomMask(width, height, rng, { ratio });
      const metExact = metMismatch && rng.chance(0.75);
      const needsDistinctSizes = rules.includes('sizeSeparation') || rules.includes('difference') || rules.includes('inequality');
      const tight = rules.includes('range') && !loopy && !needsDistinctSizes && (!metMismatch || metExact) && !(origMismatch && rules.includes('rose'));
      const unit = matchRule ? 4
        : metExact ? rng.range(3, 4)
        : origMismatch ? rng.range(4, 5)
        : compactGeminiRange ? rng.range(4, 5)
        : Math.max(3, Math.floor(width * height / goal));
      let finalHoles = holes;
      if ((tight || matchRule) && !boxy) finalHoles = punchToMultiple(width, height, [], unit, rng) ?? finalHoles;
      if (finalHoles.length > width * height * limit) finalHoles = [];
      let g = makeGrid(width, height, finalHoles);
      const minActive = metMismatch ? 22 : (sparseUnnumberedDlc || compactGeminiRange) ? 24 : origMismatch ? 30 : dlc ? 30 : lo === 7 ? 40 : 30;
      if (lo >= 6 && g.activeCount < minActive) continue;
      const stop = Math.min(end, t + (lo === 7 ? 700 : lo === 6 ? 450 : 300));
      let solution = loopy ? loopyPartition(g, rng, { minSize: 4, maxSize: Math.floor(.40*g.activeCount), islands: rng.range(3, Math.min(5, maxK - 1)), maxRegions: maxK, deadlineMs: stop }, 80)
        : boxy ? tilePartition(g, rectangleBank(2, 9), rng, { distinctShapes: true, deadlineMs: stop }, 600)
        : rules.includes('match') ? tilePartition(g, [rng.pick(allPolyominoes(4))], rng, { deadlineMs: stop }, 500)
        : rules.includes('replicas') || rules.includes('gemini')
          ? pairPartition(g, rng, { translated: rules.includes('replicas'), pairs: 1,
              sizeLo: 3, sizeHi: lo === 7 && !dlc && !compactGeminiRange ? 10 : 6,
              restLo: 4, restHi: Math.max(12, Math.floor(0.45 * g.activeCount)),
              maxRegions: maxK, rest: { deadlineMs: stop } }, 12)
        : tight ? exactPartition(g, unit, rng, { deadlineMs: stop, noCross: rules.includes('bricky'),
            distinctShapes: rules.includes('mismatch') && !metMismatch })
        : coupledPartition(g, rng, goal, rules.includes('sizeSeparation') || (rules.includes('areaNumber') && lo === 5 && rng.chance(0.5)), stop);
      if (!solution) { stats.reason = 'no-partition'; continue; }
      const cross = rules.includes('crossbridge');
      if (cross) {
        const bridge = crossStrips(g, solution, rng);
        if (!bridge) continue;
        g = bridge.grid;
        solution = bridge.solution;
      }
      solution = relabel(solution);
      const regList = regionsFromLabels(solution);
      if (!balanced(solution, g.activeCount, loopy) || regList.length > maxK) continue;
      if (metMismatch) {
        const shapeKeys = new Set(regList.map(r => regionKey(g.w, r)));
        if (shapeKeys.size === regList.length) continue;
      }
      stats.active = g.activeCount;
      const glass = rules.some(k => (ETCHED_RULE_KINDS as readonly RuleKind[]).includes(k));
      const etched = glass ? dealGlass(g, solution, rules, rng, true) : undefined;
      if (etched && (etched.length < g.activeCount * 0.2 || etched.length > g.activeCount * 0.5)) continue;
      const numbered = rules.includes('areaNumber') && !rules.includes('solitude');
      const companions = numbered ? rules.filter(k => k !== 'areaNumber') : rules;
      const units = rng.shuffle(deriveClueUnits(g, solution, rng, { rules: companions, etched, roseSymbols: numbered ? 1 : 2, maxOutline: 6 }));
      const clues: Clue[] = [], spare: ClueUnit[] = [];
      for (const k of companions) {
        const pool = units.filter(u => u.kind === k && u.clues.every(c => !('shape' in c) || shapeSize(c.shape) <= 6));
        const count = k === 'watchtower' ? rng.range(2, lo === 5 ? 4 : 5) : k === 'compass' || (lo === 7 && k === 'fenceShape') || lo === 5 ? 1 : rng.range(1, 3);
        const seed = pool.filter(u => u.required || k === 'replicas');
        if (!seed.length) seed.push(...pool.slice(0, numbered ? count : 1));
        // Keep the symbol when weakening a compass. A missing axis can
        // later be recovered from the other owners or a counterexample.
        for (const unit of seed) {
          if (k === 'compass' && unit.weaker?.length && rng.chance(lo === 5 ? .55 : .65))
            clues.push(...rng.pick(unit.weaker.slice(0,4)));
          else clues.push(...unit.clues);
        }
        spare.push(...pool.filter(u => !seed.includes(u)));
      }
      if (companions.some(k => !clues.some(c => c.type === k))) continue;
      stats.spare = spare.length;
      if (!numbered && !rules.includes('solitude') && !spare.length && rules.some(k => ['compass','calipers','areaAffinity','balance','fenceShape','inequality'].includes(k))) {
        stats.detail = 'no-spare'; firstUntil = t; continue;
      }
      const regions = regList;
      const free = regions.map(r => rng.shuffle(r.filter(c => !clues.some(d =>
        ('cell' in d && d.cell === c) || ('symbols' in d && d.symbols.some(m => m.cell === c))))));
      const number = (cell: number): Clue => ({ type: 'areaNumber', cell, value: regions[solution![cell]].length });
      if (numbered) {
        if (free.some(r => !r.length)) continue;
        for (const r of free) clues.push(number(r.pop()!));
      }
      // Preserve the chosen primary through the existing clue-kind callback.
      clues.sort((a,b) => Number(b.type === rules[0])-Number(a.type === rules[0]));
      const baseWalls: EdgeRef[] = [];
      const walls = withMarkerWalls(clues, []);
      const addWall = (edge: EdgeRef) => { baseWalls.push(edge); walls.push(edge); };
      const borders = rng.shuffle(allBorders(g, solution)).filter(b => !walls.some(w => edgeKey(w) === edgeKey(b)));
      const maxWalls = Math.floor(g.edges * (cross ? 0.33 : 0.10));
      if (cross) {
        const n = Math.ceil(g.edges * 0.12) - walls.length;
        if (borders.length < n) continue;
        for (const edge of borders.splice(0, Math.max(0, n))) addWall(edge);
      }
      if (walls.length > maxWalls) continue;
      const puzzle: Puzzle = { width, height, holes: finalHoles, clues, ...(etched ? { etched } : {}), walls };
      const swaps = borderSwaps(g, solution, borders);
      const tie = numbered && !cross && rng.chance(lo === 7 ? (dlc ? 0.12 : 0) : lo === 6 ? 0.25 : 0.15);
      // Construction probes only find counterexamples. Start without leads,
      // and add one distinguishing fact at a time, never a full frame.
      for (let pass = 0; pass < 20 && Date.now() < stop && clues.length * 2 <= g.activeCount; pass++) {
        const engine = createEngine(puzzle, g);
        if (!verify(engine, solution)) break;
        if (pass === 0 && lo >= 6) {
          const state = initialState(engine, { maxClass: 2, explicitSmall: false, stepwise: true });
          const gateFrac = cross || rules.includes('compass') || (dlc && g.activeCount <= 36) ? 0.50 : 0.60;
          if (!state || state.unknownCount < g.edges * gateFrac) { stats.detail = 'pre-gate'; break; }
        }
        let alt: Labels | undefined;
        for (let next = swaps.next(); !next.done; next = swaps.next()) {
          if (verify(engine, next.value)) { alt = next.value; break; }
        }
        if (!alt) {
          const probe = solve(engine, { prefer: solution, limit: 2, nodeLimit: lo >= 6 ? 1200 : 400,
            deadlineMs: Math.min(stop, Date.now() + (lo >= 6 ? 180 : numbered || rules.includes('compass') ? 95 : 30)) });
          alt = probe.solutions.find(s => !sameLabels(s, solution!));
          if (!alt && (probe.aborted || !probe.solutions.length)) { stats.detail = 'probe-timeout'; break; }
        }
        if (!alt) {
          stats.walls = walls.length;
          stats.clues = clues.length;
          const options = { ...opt, primary: rules[0], rules, width, height };
          const analysis = canonicalAnalysis(puzzle, solution, options, end, stats, undefined, baseWalls);
          if (!analysis) break;
          if (!balanced(solution, g.activeCount, loopy) || Date.now() >= end) break;
          stats.reason = 'ok';
          stats.stars = analysis.stars;
          return { puzzle, solution, analysis, seed, attempts: attempt, ...certificates.get(puzzle) };
        }
        const border = borders.find(w => alt[w.a] === alt[w.b] && !walls.some(b => edgeKey(b) === edgeKey(w)));
        if (tie && border && walls.length < maxWalls) {
          addWall(border);
          continue;
        }
        if (!numbered || (spare.length && !tie && lo >= 6)) {
          const index = spare.findIndex(u => {
            const next = [...clues, ...u.clues], fixed = withMarkerWalls(next, baseWalls);
            if (fixed.length > maxWalls) return false;
            const check = createEngine({ ...puzzle, clues: next, walls: fixed }, g);
            return verify(check, solution!) && !verify(check, alt!);
          });
          if (index >= 0) {
            clues.push(...spare.splice(index, 1)[0].clues);
            walls.splice(0, walls.length, ...withMarkerWalls(clues, baseWalls));
            continue;
          }
          if (!numbered) {
            if (border && walls.length < maxWalls) addWall(border);
            else if (boxy && opt.allowNumber !== false) {
              const splitCell = free.flat().find(c => regions[solution![c]].some(d => alt![d] !== alt![c]));
              if (splitCell === undefined) break;
              const list = free[solution[splitCell]];
              list.splice(list.indexOf(splitCell), 1);
              clues.push(number(splitCell));
            } else break;
            continue;
          }
        }
        const choices = free.flat().filter(c => clues.some(d => d.type === 'areaNumber' &&
          solution![d.cell] === solution![c] && alt[d.cell] !== alt[c]));
        if (!choices.length) {
          if (!border || walls.length >= maxWalls) break;
          addWall(border);
          continue;
        }
        const separation = (c: number) => Math.min(...clues.flatMap(d => d.type === 'areaNumber' &&
          solution![d.cell] === solution![c] ? [Math.abs(c % width - d.cell % width) +
            Math.abs(Math.floor(c / width) - Math.floor(d.cell / width))] : []));
        const cell = choices.sort((a, b) => separation(b) - separation(a))[0], list = free[solution[cell]];
        list.splice(list.indexOf(cell), 1);
        clues.push(number(cell));
      }
    } finally {
      stats.ms = Date.now() - t;
      familyMs.set(rules[0], (familyMs.get(rules[0]) ?? 0) + stats.ms);
      if (priority && stats.spare) reserved -= stats.ms;
      opt.onAttempt?.(stats);
    }
  }
  return null;
}


type Certificate = { baseWalls: EdgeRef[]; primary: RuleKind; witness?: number[] | 'structural' };
const certificates = new WeakMap<Puzzle, Certificate>();

export function primaryWitness(p: Puzzle, solution: Labels, primary: RuleKind, baseWalls: EdgeRef[], end = Infinity) {
  const clues = p.clues.filter(c => c.type !== primary);
  if (clues.length === p.clues.length) return;
  const stripped = { ...p, clues, walls: withMarkerWalls(clues, baseWalls) };
  if (primary === 'crossbridge') delete stripped.cornerBridges;
  try {
    const original = createEngine(p), relaxed = createEngine(stripped);
    if (!verify(original,solution)) return;
    if (!verify(relaxed,solution)) return 'structural' as const;
    const deadlineMs = Math.min(end, Date.now()+500);
    const result = solve(relaxed, { limit: 2, nodeLimit: 50000, deadlineMs });
    if (result.aborted || Date.now() >= deadlineMs) return;
    const alt = result.solutions.find(a => !sameLabels(a,solution) && verify(relaxed,a) && !verify(original,a));
    return alt && Array.from(alt);
  } catch {
    // A malformed relaxed puzzle is never evidence of dependence.
    return;
  }
}

function canonicalAnalysis(p: Puzzle, solution: Labels, opt: GenerateOptions, end?: number, stats: Partial<AttemptInfo> = {}, alternatives?: Labels[], baseWalls: EdgeRef[] = []) {
  const fail = (reason: string) => { stats.detail = reason; return null; };
  const expired = () => end !== undefined && Date.now() >= end;
  if (expired()) return fail('audit-timeout');
  const engine = createEngine(p);
  if ((opt.proofPolicy === 'v4' || opt.maxSize === 6 || (opt.minSize === undefined && opt.maxSize === undefined && (opt.stars?.[1] ?? 7) >= 5)) &&
      p.clues.some(c => (c.type === 'polyomino' || c.type === 'polyominoAffinity') && shapeSize(c.shape) > 6)) {
    return fail('oversized-outline');
  }
  if (opt.rules.some(k => !p.clues.some(c => c.type === k))) return fail('missing-kind');
  if (opt.rules.includes('replicas')) {
    const ids = p.clues.filter(c => c.type === 'replicas').map(c => c.symbol);
    if (ids.length === new Set(ids).size) return fail('no-repeated-replica');
  }
  if ((opt.proofPolicy === 'v4' || (opt.autoDimensions && opt.maxClues === undefined)) && (opt.stars?.[0] ?? 1) >= 5 &&
      p.clues.length * 2 > engine.grid.activeCount) return fail('density');
  const fraction = p.width * p.height >= 144 && opt.rules.includes('fenceShape') ? 0.62 : 0.5;
  if (p.clues.length > (opt.maxClues ?? Math.ceil(engine.grid.activeCount * fraction))) return fail('density');
  if (!verify(engine, solution)) return fail('invalid');
  const v4 = opt.proofPolicy === 'v4', lo = opt.stars?.[0] ?? 1;
  const hardViolation = () => {
    if (opt.allowNumber === false && p.clues.some(c => c.type === 'areaNumber')) return 'number-cap';
    if (opt.allowTower === false && p.clues.some(c => c.type === 'watchtower')) return 'tower-cap';
    if (!balanced(solution, engine.grid.activeCount, opt.rules.includes('loopy'))) return 'partition-balance';
    const walls = withMarkerWalls(p.clues, p.walls ?? []).length, edges = engine.grid.edges;
    if (opt.rules.includes('crossbridge') ? walls < Math.ceil(edges * 0.12) || walls > Math.floor(edges * 0.33) : walls > Math.floor(edges * 0.10)) return 'wall-density';
  };
  if (v4 && lo >= 5) {
    const violation = hardViolation();
    if (violation) return fail(violation);
    const reason = cheapClosure(engine, solution, lo, end);
    if (reason) return fail(reason);
  }
  const exact = solve(engine, { limit: 2, deadlineMs: v4 ? Math.min(end ?? Infinity, Date.now() + 2000) : end });
  if (alternatives) for (const alt of exact.solutions) if (!sameLabels(alt, solution)) alternatives.push(alt);
  stats.exactNodes = (stats.exactNodes ?? 0) + exact.nodes;
  if (expired() || exact.aborted) return fail('exact-timeout');
  if (exact.solutions.length !== 1 || !sameLabels(exact.solutions[0], solution) ||
      !verify(engine, exact.solutions[0])) return fail('exact-mismatch');
  if (v4) {
    const primary = opt.primary ?? opt.rules[0];
    const certificate: Certificate = { primary, baseWalls: baseWalls.slice() };
    const necessary = () => {
      if (primary === 'range' || primary === 'areaNumber') return true;
      certificate.witness = primaryWitness(p,solution,primary,baseWalls,end);
      return !!certificate.witness;
    };
    if (lo >= 5 && !necessary()) return fail('vacuous-'+primary);
    const bricky = engine.rules.find(r => r.kind === 'bricky');
    if (bricky) {
      const relaxed = createEngine({ ...p, clues: p.clues.filter(c => c.type !== 'bricky') });
      const witness = solve(relaxed, { limit: 2, nodeLimit: 50000, deadlineMs: Math.min(end ?? Infinity, Date.now() + 500) });
      if (witness.aborted || !witness.solutions.some(a => !sameLabels(a, solution) && verify(relaxed, a) && !bricky.check(engine.grid, a, regionsFromLabels(a))))
        return fail('vacuous-bricky');
    }
    const certify = (ms: number) => solveLogically(p, { proofPolicy: 'v4', deadlineMs: Math.min(end ?? Infinity, Date.now() + ms) });
    const a = certify(lo === 7 ? 7500 : lo === 6 ? 4500 : 2500);
    if (expired() || !ratedV4(a, opt, solution)) return fail('v4-' + (a.solved ? a.stars : a.status));
    // Mixed bands (including Wide) can also return a hard winner.
    if (lo < 5 && a.stars >= 5) {
      const violation = hardViolation();
      if (violation) return fail(violation);
      if (!necessary()) return fail('vacuous-'+primary);
    }
    certificates.set(p,certificate);
    return a;
  }
  const a = solveLogically(p, { deadlineMs: end, consistentProof: true });
  if (expired()) return fail('logical-timeout');
  if (!a.solved) return opt.requireLogical === false ? a : fail('logical-stall');
  if (!a.labels || !sameLabels(a.labels, solution) || !verify(engine, a.labels)) return fail('logical-mismatch');
  return a;
}

/** After dropping an outline/number, an unconstrained region often splits
 * immediately. Verify the actual alternative including all global rules. */
function splitWitness(trial: ReturnType<typeof createEngine>, solution: Labels, cell: number) {
  const other = solution.slice();
  let n = 0;
  for (let i = 0; i < other.length; i++) if (solution[i] === solution[cell]) {
    other[i] = solution.length + i;
    n++;
  }
  if (trial.puzzle.clues.length === 1 && trial.puzzle.clues[0].type === 'match') {
    const singles = solution.map((x, i) => x < 0 ? -1 : i);
    if (!sameLabels(singles, solution) && verify(trial, singles)) return singles;
  }
  if (n <= 1) return null;
  if (verify(trial, other)) return other;
  if (n > 9) return null;
  const cells: number[] = [];
  for (let i = 0; i < other.length; i++) if (solution[i] === solution[cell]) cells.push(i);
  for (const i of cells) {
    other.set(solution);
    other[i] = solution.length;
    if (verify(trial, other)) return other;
  }
  return null;
}

/** Audit local deletions. Only conclusive alternatives prove necessity.
 * Rebuild the marker borders from the independent walls on every branch. */
function minimiseBoard(puzzle: Puzzle, grid: Grid, solution: Labels, baseWalls: EdgeRef[],
  deadlineMs: number | undefined, witnesses: WitnessStore | null, hard: boolean, stats: Partial<AttemptInfo>) {
  const solitude = puzzle.clues.some(c => c.type === 'solitude');
  const expired = () => deadlineMs !== undefined && Date.now() >= deadlineMs;
  const fail = (reason: string) => { stats.detail = reason; return false; };
  const trialFor = (clues: Clue[]) => {
    const walls = withMarkerWalls(clues, baseWalls);
    const p = { ...puzzle, clues, walls: walls.length ? walls : undefined };
    return createEngine(p, grid, true);
  };
  const symbol = (c: Clue) => c.type === 'rose' || (solitude && 'cell' in c);
  const order = puzzle.clues.filter(c => c.type !== 'crossbridge' &&
    ('cell' in c || 'edge' in c || 'x' in c || c.type === 'rose'));
  const soloAreas = solitude && puzzle.clues.every(c => c.type === 'solitude' || c.type === 'areaNumber') &&
    puzzle.clues.reduce((sum, c) => sum + (c.type === 'areaNumber' ? c.value : 0), 0) === grid.activeCount;
  const freedom = new Map<Clue, number>();
  const essential = new Set<Clue>();
  if (hard) {
    const probeEnd = Math.min(deadlineMs ?? Infinity, Date.now() + 150);
    for (const c of order) {
      if (Date.now() >= probeEnd) break;
      if (symbol(c)) continue;
      const t = trialFor(puzzle.clues.filter(x => x !== c));
      if (witnesses?.allowsTrial(t, solution) ||
          ('cell' in c && splitWitness(t, solution, c.cell))) {
        essential.add(c);
        stats.witnessHits!++;
        continue;
      }
      const a = solveLogically(t, { allowLookahead: false, allowBifurcation: false, deadlineMs: probeEnd });
      const [area, components] = a.telemetry?.direct ?? [0, 0];
      freedom.set(c, area + components);
    }
  }
  order.sort((a, b) => Number(symbol(a)) - Number(symbol(b)) || (freedom.get(b) ?? 0) - (freedom.get(a) ?? 0));
  for (const clue of order) {
    if (expired()) return fail('deletion-timeout');
    if (essential.has(clue)) continue;
    // Each pane needs exactly one number, and their areas already sum to the board.
    if (soloAreas && clue.type === 'areaNumber') continue;
    const limit = () => Math.min(deadlineMs ?? Infinity, Date.now() + (hard ? 350 : deadlineMs === undefined ? 3000 : 500));
    if (clue.type === 'rose') {
      if (clue.symbolCount > 1) continue;
      for (const s of clue.symbols) {
        if (expired()) return fail('rose-timeout');
        const reduced = { ...clue, symbols: clue.symbols.filter(x => x !== s) };
        const trial = trialFor(puzzle.clues.map(c => c === clue ? reduced : c));
        const r = solve(trial, { limit: 2, nodeLimit: GEN_NODE_LIMIT, deadlineMs: limit() });
        if (r.aborted || r.solutions.length === 1) return fail(r.aborted ? 'rose-timeout' : 'rose-removable');
      }
      continue;
    }
    const clues = puzzle.clues.filter(c => c !== clue);
    const trial = trialFor(clues);
    if (witnesses?.allowsTrial(trial, solution) ||
        (!solitude && 'cell' in clue && splitWitness(trial, solution, clue.cell))) {
      stats.witnessHits!++;
      continue;
    }
    const r = solve(trial, { limit: 2, nodeLimit: GEN_NODE_LIMIT, deadlineMs: limit(), prefer: solution });
    stats.exactNodes! += r.nodes;
    if (r.aborted) return fail(r.nodes >= GEN_NODE_LIMIT ? 'deletion-nodes' : 'timeout-' + clue.type);
    if (r.solutions.length === 2) {
      for (const alt of r.solutions) if (!sameLabels(alt, solution)) witnesses?.add(alt);
      continue;
    }
    if (!r.solutions.length) {
      if (solitude && 'cell' in clue) continue;
      return fail('inconsistent');
    }
    if (!sameLabels(r.solutions[0], solution) || (solitude && 'cell' in clue)) return fail('changed-solution');
    if (!clues.some(c => c.type === clue.type)) return fail('last-kind-removable-' + clue.type);
    puzzle.clues = clues;
    if (trial.puzzle.walls) puzzle.walls = trial.puzzle.walls;
    else delete puzzle.walls;
  }
  // In addition to the deletion above (which drops the implied wall),
  // a marker must constrain more than the fact that there is a border.
  for (const c of puzzle.clues) {
    if (!('edge' in c) || baseWalls.some(w => edgeKey(w) === edgeKey(c.edge))) continue;
    if (expired()) return fail('marker-timeout');
    const trial = createEngine({ ...puzzle, clues: puzzle.clues.filter(x => x !== c) }, grid, true);
    if (witnesses?.allowsTrial(trial, solution)) continue;
    const r = solve(trial, { limit: 2, nodeLimit: GEN_NODE_LIMIT, prefer: solution,
      deadlineMs: Math.min(deadlineMs ?? Infinity, Date.now() + 400) });
    stats.exactNodes! += r.nodes;
    if (r.aborted || r.solutions.length !== 2) return fail((r.aborted ? 'marker-timeout-' : 'marker-redundant-') + c.type);
  }
  return !expired() || fail('deletion-timeout');
}

// Build small windows with independent proofs. A second solution after
// deleting a cell clue in one window remains a witness on the full board:
// it can keep all original seams, even after we remove printed borders.
// Only cell-local rules may use this argument. For Rose the equal symbol
// counts themselves prove that every individual symbol is essential.
function generateLarge(g: Grid, rng: Rng, seed: number, opt: GenerateOptions, end?: number): GeneratedPuzzle | null {
  const rose = opt.rules.includes('rose');
  const spans = (side: number) => {
    const n = Math.round(side / (rose ? 6 : 4.5));
    return rng.shuffle(Array.from({ length: n }, (_, i) => Math.floor(side / n) + Number(i < side % n)));
  };
  const labels = new Int32Array(g.cells);
  const [lo, hi] = opt.stars ?? [1, 7];
  const symbols: { cell: number; symbol: number }[] = [];
  const walls: EdgeRef[] = [], seams: EdgeRef[] = [];
  const range = { type: 'range', min: 3, max: 5 } as const;
  const clues: Clue[] = rose ? [{ type: 'rose', symbolCount: 3, symbols }, range] : [];
  const deadlineMs = end ?? Date.now() + 12000;
  let challenge = false, y = 0, offset = 0;
  for (const h of spans(g.h)) {
    let x = 0;
    for (const w of spans(g.w)) {
      if (Date.now() >= deadlineMs) return null;
      const grid = makeGrid(w, h);
      const cell = (i: number) => (y + Math.floor(i / w)) * g.w + x + i % w;
      const inner = (stars: [number, number], ms: number, fixed: boolean) => generate({
        width: w, height: h, rules: opt.rules, roseSymbols: opt.roseSymbols, stars, walls: fixed,
        seed: rng.int(0xffffffff), attempts: 80, maxMs: Math.min(ms, Math.max(0, deadlineMs - Date.now())),
      });
      let selected: GeneratedPuzzle | null = null;
      if (!challenge && lo >= 6 && deadlineMs - Date.now() > 2500) {
        const hard = inner([lo, hi], rose ? 2000 : 500, false);
        if (hard && !hard.missed) {
          selected = hard;
          challenge = true;
        }
      }
      if (!rose && !selected) {
        for (let i = 0; i < 6 && Date.now() < deadlineMs; i++) {
          const piece = inner([1, 7], 350, true);
          if (piece && piece.analysis.maxTier <= 3 && !piece.analysis.techniques.lookahead) {
            selected = piece;
            break;
          }
        }
        if (!selected) return null;
      }
      const part = selected?.solution ?? growPartition(grid, rng, { minSize: 3, maxSize: 5, maxTips: 3, deadlineMs });
      if (!part) return null;
      for (let i = 0; i < part.length; i++) labels[cell(i)] = offset + part[i];
      if (x) for (let i = 0; i < h; i++) seams.push({ a: cell(i*w)-1, b: cell(i*w) });
      if (y) for (let i = 0; i < w; i++) seams.push({ a: cell(i)-g.w, b: cell(i) });
      let keep = selected?.puzzle.walls ?? [];
      if (rose) {
        const local = selected?.puzzle.clues.find(c => c.type === 'rose') ??
          flatten(deriveClueUnits(grid, part, rng, { rules: ['rose'], roseForced: true, roseSymbols: 3 }))[0];
        if (local?.type !== 'rose') return null;
        for (const s of local.symbols) symbols.push({ cell: cell(s.cell), symbol: s.symbol });
        if (!selected) {
          keep = allBorders(grid, part);
          for (const wall of rng.shuffle(keep.slice())) {
            if (Date.now() >= deadlineMs) return null;
            const trial = keep.filter(e => e !== wall);
            if (solveLogically({ width: w, height: h, clues: [local, range], walls: trial },
              { allowLookahead: false, allowBifurcation: false, deadlineMs }).solved) keep = trial;
          }
        }
      } else {
        for (const c of selected!.puzzle.clues) {
          if (!('cell' in c)) return null;
          clues.push({ ...c, cell: cell(c.cell) });
        }
      }
      for (const e of keep) walls.push({ a: cell(e.a), b: cell(e.b) });
      offset += Math.max(...part) + 1;
      x += w;
    }
    y += h;
  }
  // Prove and rate the entire window, including every accepted seam removal.
  const types = new Map(symbols.map(s => [s.cell, s.symbol]));
  let keep = [...walls, ...seams].filter(e => !types.has(e.a) || types.get(e.a) !== types.get(e.b));
  let best: GeneratedPuzzle | null = null;
  const dist = (v: number) => Math.max(0, lo-v, v-hi);
  let hit = false;
  const tryWalls = (candidate: EdgeRef[]) => {
    if (Date.now() >= deadlineMs) return;
    const puzzle = { width: g.w, height: g.h, clues, walls: candidate };
    const analysis = canonicalAnalysis(puzzle, labels, opt, Math.min(deadlineMs, Date.now() + 1800), {}, undefined, candidate);
    if (!analysis) return;
    if (!best || dist(analysis.stars) <= dist(best.analysis.stars)) {
      best = { puzzle, solution: labels, analysis, seed, attempts: 1, missed: dist(analysis.stars) > 0 };
    }
    keep = candidate;
    hit = dist(analysis.stars) === 0;
  };
  tryWalls(keep);
  rng.shuffle(seams);
  const stop = Math.min(deadlineMs, Date.now()+1000);
  for (const size of [16, 4, 1]) {
    const remaining = seams.filter(e => keep.includes(e));
    for (let i = 0; i < remaining.length && !hit && Date.now() < stop; i += size) {
      const drop = remaining.slice(i, i + size);
      tryWalls(keep.filter(e => !drop.includes(e)));
    }
  }
  return best;
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

/**
 * Ensure every edge carrying a border-marker clue (`difference`, `inequality`,
 * `gemini`, `delta`) always has a fixed border in the generated puzzle.
 */
function edgeKey({ a, b }: EdgeRef): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function withMarkerWalls(clues: readonly Clue[], baseWalls: readonly EdgeRef[]): EdgeRef[] {
  const out: EdgeRef[] = [];
  const seen = new Set<string>();
  const add = (w: EdgeRef) => {
    const a = w.a < w.b ? w.a : w.b;
    const b = w.a < w.b ? w.b : w.a;
    const k = `${a}:${b}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ a, b });
  };
  for (let i = 0; i < baseWalls.length; i++) add(baseWalls[i]);
  for (let i = 0; i < clues.length; i++) {
    const c = clues[i];
    if (c.type === 'difference' || c.type === 'inequality' || c.type === 'gemini' || c.type === 'delta') {
      add(c.edge);
    }
  }
  return out;
}

/** Every border of a solution as fixed walls (the starting point of wall mode). */
export function allBorders(g: Grid, solution: Labels): EdgeRef[] {
  const out: EdgeRef[] = [];
  for (let e = 0; e < g.edges; e++) if (solution[g.edgeA[e]] !== solution[g.edgeB[e]]) out.push({ a: g.edgeA[e], b: g.edgeB[e] });
  return out;
}

/** Two short neighbouring outlines can trade cells, or coincide and leave
 * unmarked singletons. The caller verifies every alternative against all
 * rules and printed walls, including material and diagonal constraints. */
function* localTilings(g: Grid, solution: Labels, clues: Clue[]) {
  const regions = regionsOf(solution);
  const marks = new Map(clues.filter(c => c.type === 'polyomino').map(c => [solution[c.cell], c]));
  for (const [edge] of adjacentRegions(g, solution).values()) {
    const a = solution[g.edgeA[edge]], b = solution[g.edgeB[edge]];
    const left = marks.get(a), right = marks.get(b);
    if (!left || !right) continue;
    const cells = [...regions[a], ...regions[b]];
    if (cells.length > 7) continue;
    const others = cells.filter(c => c !== left.cell);
    for (let mask = 0; mask < 1 << others.length; mask++) {
      const first = [left.cell], second: number[] = [];
      for (let i = 0; i < others.length; i++) (mask & (1 << i) ? first : second).push(others[i]);
      if (first.length !== regions[a].length || first.every(c => solution[c] === a)) continue;
      const together = first.includes(right.cell);
      if (together && left.shape !== right.shape) continue;
      if (regionKey(g.w, first) !== left.shape || (!together && regionKey(g.w, second) !== right.shape)) continue;
      const alt = solution.slice();
      for (const c of first) alt[c] = a;
      for (const c of second) alt[c] = together ? g.cells + c : b;
      yield alt;
    }
  }
}

/** Slightly favour perimeter walls so the centre can stay coupled. */
function frameWalls(g: Grid, solution: Labels, rng: Rng, ratio: number) {
  const distance = (i: number) => Math.min(i % g.w, g.w - 1 - i % g.w, Math.floor(i / g.w), g.h - 1 - Math.floor(i / g.w));
  const ranked = allBorders(g, solution).map(w => ({ w, rank: rng.next() + Math.min(distance(w.a), distance(w.b)) * 0.06 }));
  return ranked.sort((a,b) => a.rank - b.rank).slice(0, Math.round(ranked.length * ratio)).map(x => x.w);
}

export function pickWalls(g: Grid, solution: Labels, rng: Rng, ratio: number): EdgeRef[] {
  const border: number[] = [];
  for (let e = 0; e < g.edges; e++) if (solution[g.edgeA[e]] !== solution[g.edgeB[e]]) border.push(e);
  // asked for walls: show at least one
  const target = Math.max(border.length ? 1 : 0, Math.round(border.length * ratio));
  const chosen = new Set<number>();
  const isBorder = new Uint8Array(g.edges);
  for (const e of border) isBorder[e] = 1;
  /** the two collinear continuations of an edge (or -1) */
  const along = (e: number): number[] => {
    const a = g.edgeA[e];
    const b = g.edgeB[e];
    const horizontalPair = b === a + 1; // vertical segment between a and a+1
    const d = horizontalPair ? g.w : 1;
    const out: number[] = [];
    for (const s of [-d, d]) {
      const a2 = a + s;
      const b2 = b + s;
      if (a2 < 0 || b2 < 0 || a2 >= g.cells || b2 >= g.cells) continue;
      if (!horizontalPair && Math.floor(a2 / g.w) !== Math.floor(a / g.w)) continue;
      out.push(edgeBetween(g, a2, b2));
    }
    return out;
  };
  for (let t = 0; t < 200 && chosen.size < target && border.length; t++) {
    const start = rng.pick(border);
    if (chosen.has(start)) continue;
    const run = 1 + rng.int(3);
    chosen.add(start);
    let frontier = [start];
    for (let k = 1; k < run && chosen.size < target; k++) {
      const next: number[] = [];
      for (const e of frontier) for (const n of along(e)) if (n >= 0 && isBorder[n] && !chosen.has(n)) next.push(n);
      if (!next.length) break;
      const pickd = rng.pick(next);
      chosen.add(pickd);
      frontier = [pickd];
    }
  }
  return [...chosen].sort((x, y) => x - y).map((e) => ({ a: g.edgeA[e], b: g.edgeB[e] }));
}

/**
 * Board repair: find a second solution, and remove from the board one region
 * of the intended solution that touches where the two solutions disagree.
 * Returns the new grid and solution (removed cells become holes), or null if
 * no removal keeps the board nice.
 */
function carveRegion(
  g: Grid,
  solution: Labels,
  puzzle: Puzzle,
  rng: Rng,
  deadlineMs?: number,
  knownOther?: Labels,
): { grid: Grid; solution: Labels } | null {
  const other = knownOther ?? solve(createEngine(puzzle, g), { limit: 2, nodeLimit: GEN_NODE_LIMIT, deadlineMs }).solutions.find((s) => !sameLabels(s, solution));
  if (!other) return null;
  // Regions of `solution` incident to an edge on which the two solutions differ.
  const score = new Map<number, number>();
  for (let e = 0; e < g.edges; e++) {
    const a = g.edgeA[e];
    const b = g.edgeB[e];
    const wall1 = solution[a] !== solution[b];
    const wall2 = other[a] !== other[b];
    if (wall1 === wall2) continue;
    for (const c of [a, b]) score.set(solution[c], (score.get(solution[c]) ?? 0) + 1);
  }
  const candidates = rng.shuffle([...score.entries()]).sort((x, y) => y[1] - x[1]).map(([id]) => id);
  const minCells = Math.max(8, Math.floor(g.activeCount * 0.6));
  for (const id of candidates) {
    const active = g.active.slice();
    let removed = 0;
    for (let c = 0; c < g.cells; c++) if (solution[c] === id) { active[c] = 0; removed++; }
    if (g.activeCount - removed < minCells) continue;
    if (!isNice(g.w, g.h, active)) continue;
    const holes: number[] = [];
    for (let c = 0; c < g.cells; c++) if (!active[c]) holes.push(c);
    const grid = makeGrid(g.w, g.h, holes);
    const labels = solution.slice();
    for (let c = 0; c < g.cells; c++) if (solution[c] === id) labels[c] = -1;
    return { grid, solution: relabel(labels) };
  }
  return null;
}

function isUniqueFast(puzzle: Puzzle, deadlineMs?: number, engine?: ReturnType<typeof createEngine>): boolean {
  const r = solve(engine ?? createEngine(puzzle), { limit: 2, nodeLimit: GEN_NODE_LIMIT, deadlineMs });
  return !r.aborted && r.solutions.length === 1;
}

function checkUniqueWith(engine: ReturnType<typeof createEngine>, solution: Labels, deadlineMs?: number): { unique: boolean; other?: Labels } {
  const r = solve(engine, { limit: 2, nodeLimit: GEN_NODE_LIMIT, deadlineMs });
  if (r.aborted) return { unique: false };
  if (r.solutions.length === 1) return { unique: sameLabels(r.solutions[0], solution) };
  const other = r.solutions.find((s) => !sameLabels(s, solution));
  return { unique: false, other };
}

/** True if the puzzle has exactly one solution and it is `solution`. */
export function uniqueWith(puzzle: Puzzle, solution: Labels, deadlineMs?: number): boolean {
  return checkUniqueWith(createEngine(puzzle), solution, deadlineMs).unique;
}

export function sameLabels(a: Labels, b: Labels): boolean {
  if (a.length !== b.length) return false;
  const map = new Map<number, number>();
  for (let i = 0; i < a.length; i++) {
    if (a[i] < 0 || b[i] < 0) {
      if (a[i] !== b[i]) return false;
      continue;
    }
    const m = map.get(a[i]);
    if (m === undefined) map.set(a[i], b[i]);
    else if (m !== b[i]) return false;
  }
  return new Set(map.values()).size === map.size;
}

const MAX_WITNESSES = 64;

/**
 * Per-solution cache of alternative valid partitions discovered during
 * minimisation. For any monotone rule set, a subset of clues+walls that leaves
 * every killer of a cached alternative partition removed is guaranteed to be
 * non-unique — letting us reject repeated ambiguities in ~1 µs instead of
 * running `solveLogically()`.
 */
class WitnessStore {
  private readonly g: Grid;
  private readonly units: ClueUnit[];
  private readonly walls: EdgeRef[];
  private readonly unitIdx = new Map<ClueUnit, number>();
  private readonly wallIdx = new Map<string, number>();
  private unitCheckers: ((norm: Int32Array, regions: number[][]) => boolean)[] | null = null;
  private readonly extraCheckers = new WeakMap<ClueUnit, (norm: Int32Array, regions: number[][]) => boolean>();
  private readonly unitActive: Uint8Array;
  private readonly wallActive: Uint8Array;
  private readonly seenSigs = new Set<string>();
  private readonly witnesses: { norm: Int32Array; regions: number[][]; unitKillers: number[]; wallKillers: number[] }[] = [];

  private readonly etched?: readonly number[];

  constructor(g: Grid, units: ClueUnit[], walls: EdgeRef[], etched?: readonly number[]) {
    this.etched = etched;
    this.g = g;
    this.units = units;
    this.walls = walls;
    for (let i = 0; i < units.length; i++) this.unitIdx.set(units[i], i);
    for (let i = 0; i < walls.length; i++) this.wallIdx.set(edgeKey(walls[i]), i);
    this.unitActive = new Uint8Array(units.length);
    this.wallActive = new Uint8Array(walls.length);
  }

  private ensureCheckers(): ((norm: Int32Array, regions: number[][]) => boolean)[] {
    if (!this.unitCheckers) {
      this.unitCheckers = this.units.map((u) => this.compileChecker(u));
    }
    return this.unitCheckers;
  }

  private compileChecker(u: ClueUnit): (norm: Int32Array, regions: number[][]) => boolean {
    const g = this.g;
    if (u.clues.length === 1) {
      const c0 = u.clues[0];
      if (c0.type === 'areaNumber') {
        const cell = c0.cell;
        const val = c0.value;
        return (norm, regions) => regions[norm[cell]].length === val;
      }
      if (c0.type === 'compass') {
        const cell = c0.cell;
        const w = g.w;
        const cx = cell % w;
        const cy = (cell - cx) / w;
        const { up, down, left, right } = c0;
        return (norm, regions) => {
          const r = regions[norm[cell]];
          let uCnt = 0, dCnt = 0, lCnt = 0, rCnt = 0;
          for (let i = 0; i < r.length; i++) {
            const c = r[i];
            if (c === cell) continue;
            const px = c % w;
            const py = (c - px) / w;
            if (py < cy) uCnt++;
            else if (py > cy) dCnt++;
            if (px < cx) lCnt++;
            else if (px > cx) rCnt++;
          }
          if (up >= 0 && uCnt !== up) return false;
          if (down >= 0 && dCnt !== down) return false;
          if (left >= 0 && lCnt !== left) return false;
          if (right >= 0 && rCnt !== right) return false;
          return true;
        };
      }
      if (c0.type === 'inequality') {
        const big = c0.larger === 'a' ? c0.edge.a : c0.edge.b;
        const small = c0.larger === 'a' ? c0.edge.b : c0.edge.a;
        return (norm, regions) => {
          const a = norm[big];
          const b = norm[small];
          return a !== b && regions[a].length > regions[b].length;
        };
      }
      if (c0.type === 'difference') {
        const ca = c0.edge.a;
        const cb = c0.edge.b;
        const val = c0.value;
        return (norm, regions) => {
          const a = norm[ca];
          const b = norm[cb];
          return a !== b && Math.abs(regions[a].length - regions[b].length) === val;
        };
      }
    }
    const puz: Puzzle = g.holes.length
      ? { width: g.w, height: g.h, holes: g.holes.slice(), clues: u.clues }
      : { width: g.w, height: g.h, clues: u.clues };
    if (this.etched?.length) puz.etched = this.etched.slice();
    const rules = buildRules(puz, g).filter((r) => r.kind !== 'core');
    return (norm, regions) => {
      for (let ri = 0; ri < rules.length; ri++) {
        if (!rules[ri].check(g, norm, regions)) return false;
      }
      return true;
    };
  }

  private getExtraChecker(u: ClueUnit): (norm: Int32Array, regions: number[][]) => boolean {
    let fn = this.extraCheckers.get(u);
    if (!fn) {
      fn = this.compileChecker(u);
      this.extraCheckers.set(u, fn);
    }
    return fn;
  }

  add(alt: Labels): void {
    if (this.witnesses.length >= MAX_WITNESSES) return;
    const g = this.g;
    if (alt.length !== g.cells) return;
    const norm = new Int32Array(g.cells);
    const map = new Map<number, number>();
    const regions: number[][] = [];
    for (let c = 0; c < g.cells; c++) {
      if (alt[c] < 0) {
        norm[c] = -1;
        continue;
      }
      let id = map.get(alt[c]);
      if (id === undefined) {
        id = regions.length;
        map.set(alt[c], id);
        regions.push([]);
      }
      norm[c] = id;
      regions[id].push(c);
    }
    const sig = norm.join(',');
    if (this.seenSigs.has(sig)) return;
    this.seenSigs.add(sig);

    const wallKillers: number[] = [];
    for (let wi = 0; wi < this.walls.length; wi++) {
      const w = this.walls[wi];
      if (norm[w.a] === norm[w.b]) wallKillers.push(wi);
    }
    const unitKillers: number[] = [];
    const checkers = this.ensureCheckers();
    for (let ui = 0; ui < checkers.length; ui++) {
      if (!checkers[ui](norm, regions)) unitKillers.push(ui);
    }
    if (unitKillers.length > 0 || wallKillers.length > 0) {
      this.witnesses.push({ norm, regions, unitKillers, wallKillers });
    }
  }

  // Final clues may be weakened, regrouped (Replicas), or have extra marker
  // walls. Check the actual trial rules against the cached connected regions.
  allowsTrial(trial: ReturnType<typeof createEngine>, solution: Labels): boolean {
    return this.witnesses.some(({ norm, regions }) =>
      trial.rules.every(rule => rule.check(this.g, norm, regions)) && !sameLabels(norm, solution));
  }

  /** Returns true iff some cached alternative solution satisfies all `activeUnits` and `activeWalls`. */
  allows(activeUnits: ReadonlySet<ClueUnit>, activeWalls: readonly EdgeRef[]): boolean {
    const wits = this.witnesses;
    if (wits.length === 0) return false;
    const uAct = this.unitActive;
    const wAct = this.wallActive;
    uAct.fill(0);
    let extra: ClueUnit[] | null = null;
    for (const u of activeUnits) {
      const idx = this.unitIdx.get(u);
      if (idx !== undefined) uAct[idx] = 1;
      else (extra ??= []).push(u);
    }
    wAct.fill(0);
    for (let i = 0; i < activeWalls.length; i++) {
      const idx = this.wallIdx.get(edgeKey(activeWalls[i]));
      if (idx !== undefined) wAct[idx] = 1;
    }
    for (let i = 0; i < wits.length; i++) {
      const w = wits[i];
      let killed = false;
      const uk = w.unitKillers;
      for (let j = 0; j < uk.length; j++) {
        if (uAct[uk[j]]) { killed = true; break; }
      }
      if (killed) continue;
      const wk = w.wallKillers;
      for (let j = 0; j < wk.length; j++) {
        if (wAct[wk[j]]) { killed = true; break; }
      }
      if (killed) continue;
      if (extra) {
        for (let j = 0; j < extra.length; j++) {
          if (!this.getExtraChecker(extra[j])(w.norm, w.regions)) { killed = true; break; }
        }
      }
      if (!killed) return true;
    }
    return false;
  }
}

const isGlobal = (u: ClueUnit) => u.clues.length !== 1 || !('cell' in u.clues[0] || 'edge' in u.clues[0] || 'x' in u.clues[0]);

/**
 * Greedy clue removal. Local clues (cells, markers) go first, in chunks —
 * most are redundant and one oracle call per chunk is cheap; global rules
 * (range, bank, rose, size separation) define the puzzle's character and are
 * tried last. A unit that cannot be removed may be replaced by a weaker form.
 */
function minimise(
  units: ClueUnit[],
  fullAnalysis: LogicalResult,
  accept: (clues: Clue[]) => LogicalResult | null,
  rng: Rng,
  keepRedundant: number,
  mustShow: readonly RuleKind[] = [],
  prefer?: 'hard',
  deadlineMs?: number,
  solution?: Labels,
  targetMaxClues?: number,
  targetMinStars?: number,
  fastAccept?: (clues: Clue[]) => LogicalResult | null,
  witnessStore?: WitnessStore | null,
  getWalls?: (clues: Clue[]) => readonly EdgeRef[],
  largeBoard = false,
  prioritize?: Grid,
): { kept: ClueUnit[]; analysis: LogicalResult } {
  const locals = rng.shuffle(units.filter((u) => !isGlobal(u)));
  if (prioritize) {
    const strength = ({ clues: [c] }: ClueUnit) => 'cell' in c ? prioritize.adj[c.cell].length +
      Number(c.type === 'polyomino' || c.type === 'compass') * 2 : 'edge' in c ? 5 : 0;
    locals.sort((a, b) => strength(b) - strength(a));
  }
  const globals = rng.shuffle(units.filter(isGlobal));
  const current = new Set<ClueUnit>([...locals, ...globals]);
  // O(1) per-kind counts replace per-call `[...current].some(...)` scans for `mustShow`.
  const kindCounts = new Map<RuleKind, number>();
  for (const u of current) kindCounts.set(u.kind, (kindCounts.get(u.kind) ?? 0) + 1);
  const mustShowSet = mustShow.length ? new Set<RuleKind>(mustShow) : null;

  let analysis = fullAnalysis;
  const clues = () => {
    const out: Clue[] = [];
    for (const u of current) {
      const uc = u.clues;
      for (let i = 0; i < uc.length; i++) out.push(uc[i]);
    }
    return out;
  };
  const tryWith = (us: ClueUnit[], oracle: (clues: Clue[]) => LogicalResult | null): boolean => {
    for (let i = 0; i < us.length; i++) if (us[i].required) return false;
    let missingKind = false;
    for (let i = 0; i < us.length; i++) {
      const u = us[i];
      current.delete(u);
      const nextCnt = (kindCounts.get(u.kind) ?? 0) - 1;
      kindCounts.set(u.kind, nextCnt);
      if (mustShowSet && nextCnt <= 0 && mustShowSet.has(u.kind)) missingKind = true;
    }
    // a rule the puzzle was asked for keeps at least one clue, even a redundant one
    if (missingKind) {
      for (let i = 0; i < us.length; i++) {
        const u = us[i];
        current.add(u);
        kindCounts.set(u.kind, (kindCounts.get(u.kind) ?? 0) + 1);
      }
      return false;
    }
    if (witnessStore && getWalls && witnessStore.allows(current, getWalls(clues()))) {
      for (let i = 0; i < us.length; i++) {
        const u = us[i];
        current.add(u);
        kindCounts.set(u.kind, (kindCounts.get(u.kind) ?? 0) + 1);
      }
      return false;
    }
    const a = oracle(clues());
    if (a) {
      analysis = a;
      return true;
    }
    for (let i = 0; i < us.length; i++) {
      const u = us[i];
      current.add(u);
      kindCounts.set(u.kind, (kindCounts.get(u.kind) ?? 0) + 1);
    }
    return false;
  };
  const tryWithout = (us: ClueUnit[]): boolean => tryWith(us, accept);

  const settled = new Set<ClueUnit>();
  // Once a large expert board qualifies, further removals can lower its
  // rating. Count actual clues since one unit can contain several symbols.
  const expertReady = () => targetMinStars === 7 && analysis.stars === 7 &&
    targetMaxClues !== undefined && clues().length <= targetMaxClues;
  const runRegionDrops = (oracle: (clues: Clue[]) => LogicalResult | null) => {
    if (!solution) return;
    const byRegion = new Map<number, ClueUnit[]>();
    for (const u of locals) {
      if (settled.has(u) || u.required || u.clues.length !== 1) continue;
      const c0 = u.clues[0];
      if (!('cell' in c0)) continue;
      const r = solution[c0.cell];
      if (r < 0) continue;
      let list = byRegion.get(r);
      if (!list) byRegion.set(r, (list = []));
      list.push(u);
    }
    const regionDrops: ClueUnit[][] = [];
    for (const list of byRegion.values()) {
      if (list.length > 1) regionDrops.push(list.slice(1));
    }
    for (let i = 0; i < regionDrops.length; i += 4) {
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
      const group = regionDrops.slice(i, i + 4);
      const flat = group.flat();
      if (tryWith(flat, oracle)) {
        for (const u of flat) settled.add(u);
      } else {
        for (const single of group) {
          if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
          if (tryWith(single, oracle)) {
            for (const u of single) settled.add(u);
          } else if (single.length >= 4) {
            const mid = single.length >> 1;
            for (const half of [single.slice(0, mid), single.slice(mid)]) {
              if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
              if (tryWith(half, oracle)) for (const u of half) settled.add(u);
            }
          }
        }
      }
    }
  };

  // Stage 1: ultra-fast direct-propagation pruning (~1-3ms/call).
  // Strips bulk redundant clues with 100% mathematical soundness before any
  // expensive lookahead/bifurcation calls run.
  const canFastPrune = Boolean(
    fastAccept &&
    locals.length >= 30 &&
    keepRedundant === 0 &&
    !fullAnalysis.techniques['lookahead'] &&
    !fullAnalysis.techniques['bifurcation'],
  );
  if (canFastPrune && fastAccept) {
    // Border markers are plentiful and cheap to remove together. Mixing
    // them with essential shape clues makes most random batches fail.
    if (targetMinStars === 7) {
      const markers = locals.filter(u => !u.required && 'edge' in u.clues[0] && kindCounts.get(u.kind)! > 1);
      for (let i = 0; i + 8 <= markers.length; i += 8) {
        if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
        const batch = markers.slice(i, i + 8);
        if (tryWith(batch, fastAccept)) for (const u of batch) settled.add(u);
      }
      if (expertReady()) return { kept: [...current], analysis };
    }
    // Fence clues describe individual cells. Dropping every clue but one
    // from the same region usually fails, so try scattered batches first.
    if (targetMinStars !== 7 || !mustShow.includes('fenceShape')) runRegionDrops(fastAccept);
    // After region drops, scattered numbers rarely come out in large batches.
    const fastChunks = targetMinStars === 7 && mustShow.includes('areaNumber')
      ? [4, 2] : locals.length >= 60 ? [16, 8, 4] : [8, 4];
    for (const chunkSize of fastChunks) {
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
      const remaining = locals.filter((u) => !settled.has(u));
      for (let i = 0; i + chunkSize <= remaining.length; i += chunkSize) {
        if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
        const chunk = remaining.slice(i, i + chunkSize);
        if (tryWith(chunk, fastAccept)) for (const u of chunk) settled.add(u);
      }
    }
    // Single-clue fast pass on large boards or non-hard targets (on smaller hard targets,
    // leave the final single-clue removals to Stage 2 so order-sensitive star variety stays high).
    if (largeBoard || prefer !== 'hard') {
      for (const u of locals) {
        if (expertReady()) return { kept: [...current], analysis };
        if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
        if (settled.has(u) || u.required) continue;
        if (tryWith([u], fastAccept)) settled.add(u);
      }
    }
  } else if (solution && locals.length >= 80 && keepRedundant === 0) {
    runRegionDrops(accept);
  }

  // Stage 2: full logical pruning (chunk passes + single clues) to reach minimal
  // clue count and requested star difficulty.
  // When Stage 1 (`canFastPrune`) already ran a single-clue direct pass on a large hard
  // board, every remaining clue is needed for direct propagation; multi-clue chunks almost
  // never succeed and burn seconds on doomed lookahead/bifurcation calls, so go straight
  // to single-clue removal.
  const activeLocals = locals.filter((u) => !settled.has(u));
  const skipHardChunks = canFastPrune && (accept === fastAccept || (largeBoard && prefer === 'hard'));
  const chunkSizes = skipHardChunks
    ? []
    : prefer === 'hard'
      ? (activeLocals.length >= 160 ? [16, 8, 4] : activeLocals.length >= 64 ? [8, 4] : activeLocals.length >= 32 ? [4] : [])
      : (activeLocals.length >= 160 ? [32, 16, 8, 4] : activeLocals.length >= 64 ? [16, 8, 4] : activeLocals.length >= 24 ? [8, 4] : [4]);
  for (const chunkSize of chunkSizes) {
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
    const remaining = locals.filter((u) => !settled.has(u));
    for (let i = 0; i + chunkSize <= remaining.length; i += chunkSize) {
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
      const chunk = remaining.slice(i, i + chunkSize);
      if (keepRedundant > 0 && chunk.some(() => rng.chance(keepRedundant))) continue;
      if (tryWithout(chunk)) for (const u of chunk) settled.add(u);
    }
  }
  const polishStart = Date.now();
  let orderedLocals = locals;
  if (largeBoard && prefer === 'hard' && solution) {
    // Try clues in regions that still hold 2+ active clues first: they are far more
    // likely to drop cleanly and cross the direct->lookahead difficulty cliff sooner.
    const regionCounts = new Map<number, number>();
    for (let i = 0; i < locals.length; i++) {
      const u = locals[i];
      if (settled.has(u) || u.required || u.clues.length !== 1) continue;
      const c0 = u.clues[0];
      if (!('cell' in c0)) continue;
      const r = solution[c0.cell];
      if (r >= 0) regionCounts.set(r, (regionCounts.get(r) ?? 0) + 1);
    }
    const multi: ClueUnit[] = [];
    const rest: ClueUnit[] = [];
    for (let i = 0; i < locals.length; i++) {
      const u = locals[i];
      const c0 = u.clues.length === 1 ? u.clues[0] : null;
      const r = c0 && 'cell' in c0 ? solution[c0.cell] : -1;
      if (!settled.has(u) && !u.required && r >= 0 && (regionCounts.get(r) ?? 0) >= 2) multi.push(u);
      else rest.push(u);
    }
    if (multi.length) orderedLocals = [...multi, ...rest];
  }
  const singleOrder = [...orderedLocals, ...globals];
  let remainingRemovable = 0;
  for (let i = 0; i < singleOrder.length; i++) {
    const u = singleOrder[i];
    if (!settled.has(u) && !u.required) remainingRemovable++;
  }
  for (let idx = 0; idx < singleOrder.length; idx++) {
    if (expertReady()) break;
    const u = singleOrder[idx];
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
    // Early abandonment: if even dropping every remaining removable unit cannot get
    // within `targetMaxClues`, passing the clue-count gate is impossible.
    if (targetMaxClues !== undefined && current.size - remainingRemovable > targetMaxClues) {
      break;
    }
    // On large boards, once we are already within the clue budget and target star floor,
    // cap the final single-clue polish pass so generation stays snappy.
    if (
      targetMaxClues !== undefined &&
      targetMinStars !== undefined &&
      current.size <= targetMaxClues &&
      analysis.stars >= targetMinStars &&
      Date.now() - polishStart > 1200
    ) {
      break;
    }
    if (settled.has(u)) continue;
    if (!u.required) remainingRemovable--;
    if (keepRedundant > 0 && rng.chance(keepRedundant)) continue;
    const alreadyTried = canFastPrune && accept === fastAccept && (largeBoard || prefer !== 'hard') && !isGlobal(u);
    if (!alreadyTried && !u.required && tryWithout([u])) continue;
    for (const alt of u.weaker ?? []) {
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
      const altUnit: ClueUnit = { kind: u.kind, clues: alt };
      current.delete(u);
      current.add(altUnit);
      if (witnessStore && getWalls && witnessStore.allows(current, getWalls(clues()))) {
        current.delete(altUnit);
        current.add(u);
        continue;
      }
      const a = accept(clues());
      if (a) {
        analysis = a;
        break;
      }
      current.delete(altUnit);
      current.add(u);
    }
  }
  return { kept: [...current], analysis };
}
