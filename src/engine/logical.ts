import { MeticulousRule } from './rules/dlc.ts';
import { DLC_RULE_KINDS } from './types.ts';
import { compassPair, compassPaths } from './compassPaths.ts';
import { popcount4 } from './rules/foreign.ts';
import { rosePathSupport } from './roseFlow.ts';
import { pairedOutlines } from './rules/pairedOutlines.ts';
import { canCompareOwners } from './ownerCases.ts';
import { createEngine, directRound, initialState, propagate, verify, type Engine, type Step } from './engine.ts';
import type { CoreRule } from './rules/core.ts';
import type { RoseRule } from './rules/rose.ts';
import type { Deduction } from './rules/rule.ts';
import type { WatchtowerRule } from './rules/topo.ts';
import { chooseEdge } from './solver.ts';
import { regionOptions } from './rules/regionOptions.ts';
import { matchPairSupport } from './rules/matchTemplate.ts';
import { EdgeLinks } from './edgeLinks.ts';
import { stripSupport } from './strip.ts';
import { componentSweep } from './componentSweep.ts';
import { coverSupport, fullTowers, majoritySizes } from './cover.ts';
import { JOIN, UNKNOWN, WALL, type State } from './state.ts';
import type { Labels, Puzzle } from './types.ts';

/**
 * Solver B: human-style. Applies the cheapest available deduction tier each
 * round and records the sequence. When no direct deduction exists it first
 * looks one move ahead (an edge whose other value breaks a rule at once —
 * tier 3, "lookahead"), then tries a single hypothetical ("if this edge were
 * a JOIN, we reach a contradiction, so it is a WALL") — tiers 4-6 by how much
 * has to be worked out inside it. Puzzles that need deeper guessing are
 * reported as not logically solvable.
 */
export interface LogicalResult {
  solved: boolean;
  /** the puzzle is inconsistent (no solution) */
  broken: boolean;
  steps: Step[];
  deductions: number;
  maxTier: number;
  bifurcations: number;
  techniques: Record<string, number>;
  /** raw difficulty score, see `difficultyScore` */
  difficulty: number;
  /** 1..7 star rating */
  stars: number;
  /** progress when we gave up: fraction of edges determined */
  progress: number;
  labels?: Labels;
  /** if bifurcation discovered a distinct valid solution (proving non-uniqueness) */
  altSolution?: Labels;
}

export const TIER_NAMES: Record<number, string> = {
  1: 'trivial',
  2: 'local',
  3: 'placement/reach/lookahead',
  4: 'short what-if',
  5: 'what-if chain',
  6: 'deep what-if',
};

/** Tier-scaled hypothetical weights for bifurcation steps. */
function hypoSkillWeight(tier: number): number {
  return tier <= 4 ? 2.2 : tier === 5 ? 3.5 : 5.0;
}

/**
 * Complexity weight per deduction technique (from `glimmith-deduction-skills.md`).
 * More complex skills receive strictly higher weights; `difficultyScore()` combines
 * the hardest skill needed, weighted skill work, lookahead/hypothetical effort,
 * and general board/rule complexity.
 */
export const SKILL_WEIGHT: Record<string, number> = {
  // Tier 1: Trivial / direct local facts
  'fixed-wall': 0.05,
  'bridge-join': 0.05,
  'marker-wall': 0.08,
  'same-symbol': 0.10,
  'one-symbol': 0.12,
  palisade: 0.15,
  'size-full': 0.15,
  'boxy-fill': 0.18,
  bricky: 0.20,
  loopy: 0.20,
  compass: 0.22,
  watchtower: 0.22,
  'pocket-indivisible': 0.24,
  'pocket-count': 0.25,
  // Tier 2: Local structural / parity / domain skills
  'forced-exit': 0.35,
  'merge-conflict': 0.38,
  'pocket-exit': 0.42,
  'shape-bank-geom': 0.42,
  'mingle-merge': 0.45,
  'mismatch-count': 0.48,
  'fence-comp': 0.48,
  'fence-deadend': 0.48,
  'bricky-size-sep': 0.55,
  'loopy-parity': 0.55,
  'bricky-loopy': 0.60,
  'loopy-corner': 0.60,
  'watchtower-local': 0.62,
  'two-region-diagonal': 0.62,
  'loopy-no-cross': 0.65,
  'loopy-fence': 0.65,
  'nonboxy-cavity': 0.70,
  'difference-domain': 0.72,
  // Tier 3: Global placement / reachability / ownership / lookahead skills
  'mismatch-partition': 1.05,
  'mismatch-cover': 1.25,
  'match-cover': 1.20,
  'match-twins': 1.35,
  'region-options': 1.22,
  'owner-quota': 1.18,
  'both-ways': 2.5,
  'edge-links': 2.8,
  'compass-paths': 3.0,
  'rose-paths': 3.0,
  'strip-support': 3.0,
  'owner-cases': 3.0,
  'cover-table': 3.0,
  'tower-path': 1.1,
  'match-cases': 2.8,
  'region-cases': 2.8,
  'junction-cases': 2.8,
  'difference-path': 1.10,
  'difference-reach': 1.15,
  'shape-place': 0.85,
  'reach-exact': 0.90,
  'reach-bridge': 0.95,
  'two-region-boundary': 1.05,
  'compass-reach': 1.10,
  'rose-bridge': 1.15,
  'solitude-owner': 1.20,
  'boxy-unique-owner': 1.20,
  'area-budget': 1.25,
  'rose-narrow-exit': 1.35,
  // Lunar Lights DLC skills
  'anchor-distance': 0.55,
  'balance-reach': 0.55,
  'mat-boxy-fill': 0.18,
  'mat-nonboxy-exit': 0.55,
  'poly-affinity-place': 0.55,
  'replicas-place': 0.55,
  'replicas-shift': 0.55,
  'sectioned-full': 0.55,
  'sectioned-reach': 0.55,
  'sectioned-sealed-full': 0.55,
  'submatch-diff': 0.55,
  'submatch-full': 0.55,
  'submatch-place': 0.55,
  'meticulous-duplicate': 0.55,
  'replicas-diff': 0.18,
  'replicas-match': 0.45,
  'calipers-bounds': 0.55,
  'anchor-reach': 0.60,
  'balloon-edge': 0.22,
  'balance-count': 0.48,
  'sectioned-single': 0.15,
  'affinity-full': 0.20,
  'affinity-reach': 0.58,
  'poly-affinity-full': 0.28,
  'etched-quota-full': 0.20,
  'etched-quota-reach': 0.58,
  'crossbridge-split': 0.16,
  lookahead: 1.50,
  // Tiers 4-6: Hypothetical chains
  bifurcation: 2.20,
};

function stepBaseWeight(tech: string, tier: number): number {
  return tech === 'bifurcation' ? hypoSkillWeight(tier) : (SKILL_WEIGHT[tech] ?? tier * 0.25);
}

// Global inventory bookkeeping and one-time cost of comparing complete
// placements. Count the latter once even if one comparison fixes many edges.
const INVENTORY_COST = 0.4;
const COVER_COST = 0.8;
function usesGlobalCover(tech: string): boolean {
  return tech === 'match-cover' || tech === 'match-twins' || tech === 'mismatch-cover';
}

// Monotone in every input: the generator uses this same calculation as
// a lower bound while solving. Repeated routine work saturates quickly.
function traceScore(base: number, denom: number, cover: number, peak: number,
  direct: number, advanced: number, looks: number, bifSum: number, bifCount: number): number {
  return base + cover + 2.1 * Math.min(3, peak) +
    Math.min(0.35, 0.09 * Math.log1p(direct) / denom) +
    Math.min(1, 0.35 * Math.log1p(advanced) / denom) +
    Math.min(2.8, 0.95 * Math.log1p(looks)) +
    Math.min(2, 0.6 * Math.log1p(bifSum) + 0.3 * Math.log1p(bifCount));
}

function staticDifficultyBase(engine: Engine): number {
  const g = engine.grid;
  const rk = new Set<string>();
  for (const r of engine.rules) if (r.kind !== 'core' && r.kind !== 'forcedBridges') rk.add(r.kind);
  let clueCells = 0;
  for (const c of engine.puzzle.clues) {
    if ('cell' in c) clueCells++;
    else if (c.type === 'rose') clueCells += c.symbols.length;
  }
  const wallCount = engine.puzzle.walls?.length ?? 0;
  const scale = Math.max(0, Math.sqrt(g.activeCount) - 3);
  const logSize = Math.max(0, Math.log(Math.max(9, g.activeCount) / 9));
  const ruleSpan = Math.max(0, rk.size - 1);
  const sparsity = Math.max(0, 1 - (clueCells + 0.5 * wallCount) / Math.max(1, g.activeCount));
  const relPenalty =
    (rk.has('difference') ? 0.6 : 0) +
    (rk.has('compass') ? 0.5 : 0) +
    (rk.has('inequality') ? 0.35 : 0) +
    (rk.has('mismatch') ? 0.4 : 0) +
    (rk.has('match') ? 0.3 : 0) +
    (rk.has('sizeSeparation') || rk.has('mingle') ? 0.25 : 0) +
    (rk.has('bricky') || rk.has('loopy') || rk.has('watchtower') ? 0.25 : 0) +
    (rk.has('solitude') || rk.has('boxy') || rk.has('nonBoxy') ? 0.2 : 0) +
    (rk.has('shapeBank') || rk.has('gemini') || rk.has('delta') ? 0.2 : 0);
  return Math.min(2.4, 0.55 * (0.48 * scale + 0.41 * logSize + 0.26 * ruleSpan + 0.20 * relPenalty + 0.36 * sparsity +
    (rk.has('mismatch') ? INVENTORY_COST : 0)));
}

/**
 * Tier of a hypothetical from how many edges had to be settled inside it
 * before the contradiction showed. Propagation rounds are a poor measure: a
 * corridor of forced joins takes many rounds but one glance.
 */
function hypotheticalTier(inner: number): number {
  return inner <= 3 ? 4 : inner <= 10 ? 5 : 6;
}

export interface LogicalOptions {
  /** allow one-move lookahead (tier 3, default true) */
  allowLookahead?: boolean;
  /** allow hypotheticals (tiers 4-6, default true) */
  allowBifurcation?: boolean;
  /** max hypotheticals before giving up (default 40) */
  maxBifurcations?: number;
  /** stop early as soon as the monotonic difficulty score guarantees stars > maxStars */
  maxStars?: number;
  /** optional wall-clock deadline (Date.now() ms) */
  deadlineMs?: number;
  /**
   * Optional known valid solution (used by the generator). Since all clues are
   * true of this solution and propagators are sound, only the edge value
   * opposite to `knownSolution` can cause a contradiction in lookahead.
   * Case comparisons still need both alternatives.
   */
  knownSolution?: Labels;
}

export function solveLogically(puzzle: Puzzle | Engine, opts: LogicalOptions = {}): LogicalResult {
  const engine = 'rules' in puzzle ? puzzle : createEngine(puzzle);
  const allowLook = opts.allowLookahead ?? true;
  const allowBif = opts.allowBifurcation ?? true;
  const maxBif = opts.maxBifurcations ?? Math.max(60, Math.round(engine.grid.activeCount * 0.9));
  const deadlineMs = opts.deadlineMs;
  const knownSolution = opts.knownSolution;
  const maxScore = opts.maxStars !== undefined && opts.maxStars >= 1 && opts.maxStars < 7
    ? STAR_THRESHOLDS[opts.maxStars - 1]
    : Infinity;
  const baseScore = staticDifficultyBase(engine);
  const denom = Math.max(0.75, Math.sqrt(Math.max(1, engine.grid.activeCount) / 36));
  const steps: Step[] = [];
  const result: LogicalResult = {
    solved: false,
    broken: false,
    steps,
    deductions: 0,
    maxTier: 0,
    bifurcations: 0,
    techniques: {},
    difficulty: 0,
    stars: 1,
    progress: 0,
  };
  let capIdx = 0;
  let capMaxSkill = 0;
  let capDirect = 0;
  let capAdv = 0;
  let capLookEdges = 0;
  let capCover = 0;
  let capBifSum = 0;
  let capBifCount = 0;
  const overStarCap = (extraLookEdges = 0, extraHypoTier = 0): boolean => {
    if (maxScore === Infinity) return false;
    while (capIdx < steps.length) {
      const s = steps[capIdx++];
      for (const [tech, cnt] of Object.entries(s.techniques)) {
        const bw = stepBaseWeight(tech, s.tier);
        if (bw > capMaxSkill) capMaxSkill = bw;
        if (usesGlobalCover(tech)) capCover = COVER_COST;
        const eff = bw * (1 + 0.25 * Math.log1p(Math.max(0, cnt - 1)));
        if (tech === 'bifurcation') {
          capBifCount++;
          capBifSum += bw;
        } else if (tech === 'lookahead') {
          capLookEdges += cnt;
        } else {
          capDirect += eff;
          if (bw >= 0.45) capAdv += eff;
        }
      }
    }
    let maxSkill = capMaxSkill;
    if (extraLookEdges > 0 && SKILL_WEIGHT.lookahead > maxSkill) maxSkill = SKILL_WEIGHT.lookahead;
    let bifSum = capBifSum;
    let bifCount = capBifCount;
    if (extraHypoTier > 0) {
      const hw = hypoSkillWeight(extraHypoTier);
      if (hw > maxSkill) maxSkill = hw;
      bifSum += hw;
      bifCount++;
    }
    const lookEdges = capLookEdges + extraLookEdges;
    const lb = traceScore(baseScore, denom, capCover, maxSkill, capDirect, capAdv, lookEdges, bifSum, bifCount);
    return Math.round(lb * 100) / 100 >= maxScore;
  };
  const finish = (state: State | null): LogicalResult => {
    for (const s of steps) {
      result.deductions += s.edges;
      result.maxTier = Math.max(result.maxTier, s.tier);
      for (const [t, n] of Object.entries(s.techniques)) result.techniques[t] = (result.techniques[t] ?? 0) + n;
    }
    if (state) result.progress = engine.grid.edges === 0 ? 1 : 1 - state.unknownCount / engine.grid.edges;
    result.difficulty = difficultyScore(result, engine);
    result.stars = starsFor(result.difficulty);
    return result;
  };

  const state = initialState(engine, { stepwise: true, steps });
  if (!state) {
    result.broken = true;
    return finish(null);
  }

  let lookaheadRounds = 0;
  let triedStrip = false;
  let lastTableUnknowns = 0;
  let retried = false;
  for (;;) {
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) return finish(state);
    if (!propagate(engine, state, { stepwise: true, steps })) {
      result.broken = true;
      return finish(state);
    }
    if (state.isComplete()) {
      const labels = state.labels();
      if (!verify(engine, labels)) {
        result.broken = true;
        return finish(state);
      }
      result.solved = true;
      result.labels = labels;
      return finish(state);
    }
    if (overStarCap()) return finish(state);
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) return finish(state);
    // One look ahead: every edge whose other value breaks a rule at once.
    // Each is sound on its own, and adding facts only makes the others more
    // certain, so they are applied together as one round.
    // On large boards with a known solution, run a tiny bounded DFS probe before the
    // first full lookahead sweep so non-unique clue drops abort in ~1-3ms instead of
    // paying for hundreds of edge clones across multiple lookahead rounds.
    if (knownSolution && lookaheadRounds === 0 && engine.grid.edges > 220) {
      const alt = probeAltSolution(engine, state, knownSolution, 24, deadlineMs);
      if (alt) {
        result.altSolution = alt;
        return finish(state);
      }
    }
    const earlyTable = !triedStrip && !knownSolution && allowBif && result.bifurcations<maxBif && preferTable(engine,state);
    if (!earlyTable && allowLook && !overStarCap(0, 0)) {
      lookaheadRounds++;
      const looks = lookahead(engine, state, deadlineMs, knownSolution);
      if (looks.length) {
        let n = 0;
        for (const d of looks) {
          const cur = state.edge[d.edge];
          if (cur === d.value) continue;
          if (cur !== UNKNOWN || !state.setEdge(d.edge, d.value)) {
            result.broken = true;
            return finish(state);
          }
          n++;
        }
        steps.push({ tier: 3, techniques: { lookahead: n }, edges: n });
        continue;
      }
    }
    if (!allowBif || result.bifurcations >= maxBif) return finish(state);
    if (overStarCap(0, 4)) return finish(state);
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) return finish(state);
    // When solving inside the generator with a known solution, a tiny bounded DFS probe
    // catches 99%+ of non-unique removals in <0.5ms before exhaustive bifurcation runs.
    if (knownSolution && (result.bifurcations === 0 || result.bifurcations === 2)) {
      const alt = probeAltSolution(engine, state, knownSolution, 40, deadlineMs);
      if (alt) {
        result.altSolution = alt;
        return finish(state);
      }
    }
    const tryStrip: boolean = !triedStrip && !knownSolution;
    const strip = tryStrip ? tableDeductions(engine, state, deadlineMs) : [];
    if (tryStrip) {
      triedStrip = true;
      lastTableUnknowns = state.unknownCount;
    }
    if (earlyTable && !strip.length) continue;
    let found = !strip.length || preferLocal(engine, state, strip)
      ? bifurcate(engine, state, deadlineMs, knownSolution) : null;
    if (!found && strip.length) found = { deductions: strip };
    if (!found && !knownSolution && (!retried || compassPlacements(engine)) && retryTable(state, lastTableUnknowns)) {
      retried = true;
      lastTableUnknowns = state.unknownCount;
      const deductions = tableDeductions(engine, state, deadlineMs, 1500);
      if (deductions.length) found = { deductions, altSolution: undefined };
    }
    if (!found) return finish(state);
    if (found.altSolution) {
      result.altSolution = found.altSolution;
      return finish(state);
    }
    const cases = new Set<number>();
    for (const d of found.deductions) {
      if (state.edge[d.edge] === d.value) continue;
      const pivot = d.pivot ?? (d.technique === 'bifurcation' ? d.edge : -1);
      if (!cases.has(pivot)) {
        if (result.bifurcations >= maxBif) break;
        cases.add(pivot);
        result.bifurcations++;
      }
      if (!state.setEdge(d.edge, d.value)) {
        result.broken = true;
        return finish(state);
      }
      steps.push({ tier: d.tier, techniques: { [d.technique]: 1 }, edges: 1 });
    }
  }
}

/** Human-readable names for techniques (used by the web UI's hints). */
export const TECHNIQUE_LABELS: Record<string, string> = {
  'bridge-join': '유리 다리 양쪽은 같은 영역입니다',
  'fixed-wall': '미리 그어진 경계선입니다',
  'marker-wall': '마커가 있는 자리는 경계선입니다',
  'same-symbol': '같은 기호끼리는 한 구역이 될 수 없습니다',
  'one-symbol': '구역마다 기호는 하나뿐이므로 두 기호 사이는 경계선입니다',
  'pocket-indivisible': '주머니 넓이로는 두 구역 이상으로 나눌 수 없으므로 전체가 한 구역입니다',
  'pocket-exit': '유일한 출구의 주머니 크기가 최소 넓이 이하이므로 내부는 한 구역으로 합쳐집니다',
  'pocket-count': '경계선을 그으면 잘리는 칸 수로는 구역을 채울 수 없습니다',
  'boxy-fill': '직사각형 구역이므로 모서리 안쪽 칸은 모두 같은 구역입니다',
  'boxy-unique-owner': '이 칸을 덮을 수 있는 직사각형 주인이 하나뿐입니다',
  palisade: '울타리 기호가 이 변을 정합니다',
  compass: '나침반 기호가 이 변을 정합니다',
  'compass-reach': '나침반 방향의 남은 칸 수를 채우려면 이 변을 지나야 합니다',
  'fence-comp': '울타리 회전을 확인하면 이 변이 정해집니다',
  'fence-deadend': '삼면 막힌 울타리는 좁은 막다른 길이라 서로 이어질 수 없습니다',
  'shape-bank-geom': '도형 창고의 공통 크기·형태 제한에 따라 이 변이 경계선으로 정해집니다',
  'mismatch-count': '작은 모양이 모두 쓰였으므로 이 구역은 더 나눌 수 없습니다',
  'mismatch-partition': '남은 서로 다른 모양 둘 이상으로 이 공간을 채울 수 없어 한 구역으로 이어요.',
  'mismatch-cover': '다른 칸을 덮지 못하거나 모양이 겹치는 배치를 제외하면 이 변이 정해집니다.',
  'match-cover': '모든 칸을 같은 모양으로 덮어야 합니다. 다른 조각을 막는 배치를 빼면 이 변이 정해집니다.',
  'match-twins': '두 구역을 옮기거나 돌리거나 뒤집어 맞춰 보세요. 기존 경계와 맞는 모든 대응에서 이 변이 같습니다.',
  'region-options': '단서에 맞는 모든 연결된 윤곽에서 이 변의 상태가 같습니다.',
  'owner-quota': '각 기호에 속해야 하는 칸을 넓이와 나침반 한도에 반영한 뒤 양쪽의 가능한 주인을 비교합니다.',
  'both-ways': '한 변을 막거나 이어 보아도 두 경우 모두 이 변의 결론이 같습니다.',
  'edge-links': '한 변이 다른 변을 강제하면 그 반대도 역순으로 연결됩니다.',
  'tower-path': '대각선 두 칸을 같은 구역으로 잇는 데 꼭 필요한 길입니다.',
  'compass-paths': '공간이 부족해 한 구역에 속하는 나침반의 연결 경로를 비교합니다.',
  'rose-paths': '서로 겹치지 않는 기호 연결 경로를 비교합니다.',
  'strip-support': '한 줄씩 가능한 연결을 비교하면 이 변의 표시가 같습니다.',
  'owner-cases': '가능한 주인을 하나씩 확인해 공통된 변을 찾습니다.',
  'cover-table': '겹치지 않는 배치들의 공통 경계만 표시합니다.',
  'match-cases': '전체 넓이의 약수인 후보를 각각 적용하면 남은 모든 경우에서 이 변이 정해집니다.',
  'region-cases': '각 윤곽을 닫고 주변 단서를 적용해 남은 모든 경우에 공통인 결론을 사용합니다.',
  'junction-cases': '인접한 꼭짓점 한두 곳의 경계 배치를 모두 비교합니다. 모순이 없는 모든 경우에서 결과가 같습니다.',
  'difference-path': '경로를 따라 넓이 차이를 더하거나 빼도 모든 경로에서 차이가 0이 될 수 없으므로 두 칸을 나눕니다.',
  'difference-reach': '가능한 넓이마다 그 넓이를 허용하는 연결된 칸을 세어 보면 모두 이 변 너머의 칸이 필요합니다.',
  'mingle-merge': '같은 모양이 맞닿을 수 없으므로 두 구역을 합쳐야 합니다',
  bricky: '한 꼭짓점에 경계선 넷이 모일 수 없으니 남은 변은 이어집니다',
  'bricky-size-sep': '벽돌 무늬와 차이화 규칙상 같은 넓이의 대각선 칸은 연결되어야 합니다',
  'bricky-loopy': '두 가지 넓이만 가능해 삼거리 경계가 금지되어 남은 변이 정해집니다',
  loopy: '꼭짓점의 경계선 수는 짝수여야 하므로 남은 변이 정해집니다',
  'loopy-parity': '고리 흑백 색칠 짝수에 따라 이 변이 정해집니다',
  'loopy-corner': '오목 모서리 대각선 색 전달에 따라 이 변이 정해집니다',
  'loopy-no-cross': '네 갈래 교차 금지 조건으로 대각선 색이 정해집니다',
  'loopy-fence': '울타리 기호의 이웃 색 패턴에 따라 이 변이 정해집니다',
  watchtower: '감시탑이 보는 구역 수가 이 변을 정합니다',
  'watchtower-local': '감시탑 주변 구역 분할을 따져 보면 이 변이 정해집니다',
  'two-region-diagonal': '전체 두 구역에서 2×2 체크무늬 배치는 불가능합니다',
  'two-region-boundary': '전체 두 구역에서 테두리는 구역별 한 구간씩만 닿을 수 있습니다',
  'difference-domain': '차이 단서로 가능한 넓이 집합을 좁히면 이 변이 정해집니다',
  'nonboxy-cavity': '직사각형이 될 수 없는 작은 틈이므로 경계선으로 막을 수 없습니다',
  'rose-bridge': '이 변을 막으면 필요한 기호에 닿을 수 없으므로 이어집니다',
  'rose-narrow-exit': '좁은 출구마다 서로 다른 기호 구역이 빠져나가야 합니다',
  'solitude-owner': '독거 칸이 도달할 수 있는 기호 주인이 하나뿐입니다',
  'area-budget': '남은 총넓이가 딱 맞으므로 양립할 수 없는 구역 사이는 경계선입니다',
  'size-full': '이 구역은 이미 최대 넓이이므로 더 넓어질 수 없습니다',
  'merge-conflict': '양쪽을 합치면 규칙에 어긋나므로 경계선입니다',
  'forced-exit': '이 구역이 더 커질 수 있는 길이 이 한 곳뿐입니다',
  'reach-exact': '필요한 넓이를 채우려면 닿을 수 있는 칸을 전부 써야 합니다',
  'reach-bridge': '이 변을 막으면 필요한 넓이만큼 도달할 수 없으므로 반드시 이어집니다',
  'anchor-distance': '남은 면적으로는 테두리까지 최단 경로만 가능합니다.',
  'balance-reach': '여기를 막으면 균형에 필요한 재질 칸이 부족합니다.',
  'mat-boxy-fill': '같은 재질의 직사각형 안을 채웁니다.',
  'mat-nonboxy-exit': '직사각형을 피하려면 유일한 출구로 늘려야 합니다.',
  'poly-affinity-place': '가능한 모든 재질 도형 배치에서 이 변의 상태가 같습니다.',
  'replicas-place': '방향을 유지한 모든 복제 배치에서 이 변의 상태가 같습니다.',
  'replicas-shift': '같은 기호 사이의 모든 가능한 평행 이동에서 이 변의 상태가 같습니다.',
  'sectioned-full': '합치면 재질 구획 수가 상한을 넘습니다.',
  'sectioned-reach': '여기를 막으면 필요한 재질 구획을 만들 수 없습니다.',
  'sectioned-sealed-full': '필요한 구획이 모두 닫혀 더 늘릴 수 없습니다.',
  'submatch-diff': '닫힌 구획의 모양이 달라 합칠 수 없습니다.',
  'submatch-full': '닫힌 구획의 모양과 일치하므로 더 늘릴 수 없습니다.',
  'submatch-place': '본보기와 일치하는 모든 구획 배치에서 이 변의 상태가 같습니다.',
  'meticulous-duplicate': '합치면 닫힌 구역의 모양과 재질 무늬가 반복됩니다.',
  'replicas-diff': '서로 다른 레플리카 기호는 같은 모양과 방향이 될 수 없습니다',
  'replicas-match': '같은 레플리카 기호는 같은 모양과 방향이어야 합니다',
  'calipers-bounds': '캘리퍼스의 가로·세로 길이 조건을 유지해야 합니다',
  'anchor-reach': '닻 방향의 테두리에 닿으려면 이 변을 지나야 합니다',
  'balloon-edge': '풍선 방향의 테두리 칸과는 이어질 수 없습니다',
  'balance-count': '식각·투명 유리 개수 균형을 맞추려면 이 변은 막혀야 합니다',
  'sectioned-single': '구역마다 같은 재질로만 이루어져야 합니다',
  'affinity-full': '지정된 재질 칸 수가 이미 가득 찼습니다',
  'affinity-reach': '필요한 재질 칸 수를 채우려면 이 변을 지나야 합니다',
  'poly-affinity-full': '지정된 재질 도형이 이미 완성되었습니다',
  'etched-quota-full': '구역의 식각 유리 칸 수가 이미 목표에 도달했습니다',
  'etched-quota-reach': '목표 식각 유리 칸 수를 채우려면 이 변을 지나야 합니다',
  'crossbridge-split': '교차 다리 꼭짓점의 네 직교 변은 모두 경계여야 합니다',
  'shape-place': '허용된 형태를 놓아 보면 여기는 정해져 있습니다',
  lookahead: '반대로 놓으면 바로 규칙에 어긋납니다',
  bifurcation: '반대로 가정하면 모순이 납니다',
};

/**
 * The next deduction from an arbitrary (consistent, propagated) state: the
 * cheapest direct deduction, else the shallowest hypothetical. Used for hints.
 */
export function nextDeduction(engine: Engine, state: State): Deduction | null {
  return allDeductions(engine, state)?.[0] ?? null;
}

// The exact strip sweep already supports up to eight named regions.
// Preserve it on those boards, where a relaxed comparison can stall.
function preferOwnerCases(engine: Engine): boolean {
  return canCompareOwners(engine) &&
    engine.puzzle.clues.filter(c => c.type === 'compass' || c.type === 'polyomino').length > 8;
}

function largeRose(engine: Engine) {
  const [clue] = engine.puzzle.clues;
  return engine.puzzle.clues.length === 1 && engine.grid.activeCount > 100 &&
    clue.type === 'rose' && clue.symbolCount > 1 && clue.symbolCount <= 15 ? clue : undefined;
}

function preferTable(engine: Engine, state: State): boolean {
  const has = (kind:string)=>engine.rules.some(r=>r.kind===kind);
  if(state.unknownCount < 40 || has('match')) return false;
  if (compassPair(engine, state) || largeRose(engine) || majoritySizes(engine) || preferOwnerCases(engine)) return true;
  if (has('mismatch') && has('difference') && engine.puzzle.clues.some(c =>
    c.type === 'range' && (c.max ?? Infinity) <= 7)) return true;
  return (has('boxy') && has('solitude')) || (has('watchtower') && has('twoRegion')) ||
    (has('compass') && !has('gemini') && engine.puzzle.clues.some(c=>c.type==='rose' && c.symbolCount===1 ||
      c.type==='solitude' && engine.puzzle.clues.filter(u=>u.type==='compass').length<=8));
}

// In a small endgame prefer a local proof over revealing every remaining
// edge by a full sweep or a cover of a mostly settled board.
function preferLocal(engine: Engine, state: State, marks: Deduction[]): boolean {
  return marks.length > 0 && marks.length === state.unknownCount && marks.length <= 20 &&
    (marks[0].technique === 'strip-support' || marks.length * 3 <= engine.grid.edges);
}

// As regions close, additional Compass placement lists can become
// tractable. retryTable still requires strictly fewer unknown edges.
function compassPlacements(engine: Engine): boolean {
  const clues = engine.puzzle.clues;
  return clues.some(c => c.type === 'compass') &&
    clues.some(c => c.type === 'areaNumber' || c.type === 'fenceShape') &&
    clues.every(c => c.type === 'compass' || c.type === 'areaNumber' || c.type === 'fenceShape');
}

function retryTable(state: State, last: number): boolean {
  return state.unknownCount < last && (state.unknownCount <= 60 || state.unknownCount <= Math.floor(last * 0.7));
}

const dlcKinds = new Set<string>([...DLC_RULE_KINDS, 'forcedBridges']);
const tableClues = new Set(['compass', 'rose', 'solitude', 'gemini', 'polyomino', 'boxy',
  'bricky', 'watchtower', 'mismatch', 'match', 'range', 'areaNumber']);

function tableDeductions(engine: Engine, state: State, deadline?: number, budget = 900, explain = false): Deduction[] {
  const has = (kind: string) => engine.rules.some(r => r.kind === kind);
  const hasDlc = engine.rules.some(r => dlcKinds.has(r.kind));
  if (hasDlc) {
    if (!engine.puzzle.clues.some(c => tableClues.has(c.type))) return [];
    const now = Date.now();
    budget = deadline === undefined ? Math.min(budget, 400)
      : Math.min(120, Math.max(0, Math.floor((deadline - now) * 0.2)));
    if (!budget) return [];
    // Bound every path, including compass/rose and the longer retry sweeps.
    deadline = now + budget;
  }
  // On a broad board with several unrestricted twins, independent
  // placement lists consume the budget before the paired comparison.
  if (state.unknownCount > 60 && has('nonBoxy') && has('delta') &&
      engine.puzzle.clues.filter(c => c.type === 'gemini').length >= 2) return [];
  if (compassPair(engine, state)) {
    const paths = compassPaths(engine, state, Math.min(deadline ?? Infinity, Date.now() + 1800));
    if (paths.length) return paths;
  }
  const pathClue = largeRose(engine);
  if (pathClue) return rosePathSupport(engine, state, pathClue, Math.min(deadline ?? Infinity, Date.now() + 2200));
  const quotaSweep = has('compass') && !has('range') && !has('boxy') && !has('polyomino') && !has('gemini');
  const areaSweep = engine.puzzle.clues.every(c => c.type === 'areaNumber' || c.type === 'inequality');
  const rose = engine.puzzle.clues.find(c => c.type === 'rose');
  // A wide cut with many named owners grows exponentially. Keep time
  // for local proofs when the first sweep is unlikely to fit.
  if (rose && rose.symbols.length >= 5 * rose.symbolCount && Math.min(engine.grid.w, engine.grid.h) > 9 &&
      has('loopy') && budget === 900) budget = 250;
  const range = engine.puzzle.clues.find(c => c.type === 'range');
  const compassCover = has('compass') && range?.min === range?.max && (range?.max ?? Infinity) <= 7;
  const end = Math.min(deadline ?? Infinity, Date.now() + (deadline === undefined ? Math.max(budget, 6000) : quotaSweep || areaSweep || compassCover || majoritySizes(engine) ? 1650 : budget));
  if (quotaSweep) {
    if (compassPlacements(engine) || preferOwnerCases(engine)) {
      const marks = coverSupport(engine, state, end, undefined, explain);
      if (marks.length) return marks;
    }
    return stripSupport(engine, state, end);
  }
  const twoSizes = range?.min !== undefined && range.max === range.min + 1 && has('sizeSeparation');
  if ((rose && rose.symbolCount > 1 && (state.compIds.length * 2 <= engine.grid.activeCount || has('bricky'))) ||
      (has('bricky') && (twoSizes || has('loopy')))) {
    const marks = componentSweep(state, engine.puzzle.clues, end);
    if (marks.length) return marks;
  }
  if (fullTowers(engine).length >= 2 || engine.puzzle.clues.some(c => c.type === 'solitude' || c.type === 'rose' || c.type === 'gemini' ||
      (c.type === 'areaNumber' && (has('sizeSeparation') || c.value * 2 > engine.grid.activeCount)) ||
      c.type === 'polyomino' || c.type === 'mismatch' || c.type === 'boxy' ||
      (c.type === 'range' && (c.max ?? Infinity) <= 7))) {
    const marks = coverSupport(engine, state, end, undefined, explain);
    if (marks.length) return marks;
  }
  // A sweep does not track distinct shapes. Preserve the remaining
  // budget for local deductions on Mismatch boards.
  return has('mismatch') ? [] : stripSupport(engine, state, end);
}

export interface StripMemo { computed: boolean; marks: Deduction[]; lastTableUnknowns?: number; retried?: boolean }

/**
 * Every deduction available from a state, cheapest tier first (null on
 * contradiction). Falls back to one hypothetical when no direct deduction
 * exists. Lets a UI pick among equally cheap deductions, e.g. the one nearest
 * to where the player is working.
 */
export function allDeductions(engine: Engine, state: State, capture?: (work: State) => void, deadline?: number, memo?: StripMemo): Deduction[] | null {
  const work = state.clone();
  const out: Deduction[] = [];
  if (directRound(engine, work, out)) return null;
  capture?.(work);
  if (state.isComplete()) return [];
  out.sort((a, b) => a.tier - b.tier);
  const seen = new Set<number>();
  const fresh = out.filter((d) => state.edge[d.edge] === 0 && !seen.has(d.edge) && seen.add(d.edge));
  // Show the positive outline evidence first. After joining, a local fence
  // may explain a boundary without requiring another outline enumeration.
  if (fresh.some(d => d.outline && d.value === JOIN) && fresh.some(d => d.outline && d.value === WALL)) {
    const joins = new Set(fresh.filter(d => d.value === JOIN).map(d => d.edge));
    const defer = new Set<number>();
    for (const c of engine.puzzle.clues) {
      if (c.type !== 'fenceShape') continue;
      const edges = engine.grid.adjEdge[c.cell];
      if (!edges.some(e => joins.has(e))) continue;
      const openings = 4 - popcount4(c.sides);
      if (edges.filter(e => state.edge[e] === JOIN || joins.has(e)).length === openings) {
        for (const e of edges) defer.add(e);
      }
    }
    return fresh.filter(d => !d.outline || d.value === JOIN || !defer.has(d.edge));
  }
  if (fresh.length) return fresh;
  const earlyTable = preferTable(engine,work);
  if(!earlyTable) {
    const looks = lookahead(engine, work, deadline);
    if (looks.length) return looks;
  }
  const pending = memo?.computed ? memo.marks.filter(d => !work.edge[d.edge]) : tableDeductions(engine, work, deadline, 900, true);
  if (memo && !memo.computed) {
    memo.lastTableUnknowns = work.unknownCount;
    memo.computed = true;
    memo.marks = pending;
  }
  if (pending.length) {
    if (preferLocal(engine, work, pending)) {
      const local = bifurcate(engine, work, deadline);
      if (local?.deductions.length) return local.deductions;
    }
    return pending;
  }
  if(earlyTable) {
    const looks = lookahead(engine, work, deadline);
    if (looks.length) return looks;
  }
  const b = bifurcate(engine, work, deadline);
  if (!b && memo && (!memo.retried || compassPlacements(engine)) && retryTable(work, memo.lastTableUnknowns ?? 0)) {
    memo.retried = true;
    memo.lastTableUnknowns = work.unknownCount;
    return memo.marks = tableDeductions(engine, work, deadline, 1500, true);
  }
  return b?.deductions ?? [];
}

/**
 * Edges whose other value breaks a rule at once: setting it is rejected, or
 * one pass of the rules finds a contradiction ("a wall here traps the 5 with
 * three cells"). A human sees these in one look; the solver's direct
 * propagators phrase only some of them, so they are found by trying.
 */
interface LookaheadContext {
  coreRule?: CoreRule;
  coreDeps: number[][] | null;
  hasBoxy: boolean;
  roseByIdx: ({ rule: RoseRule; deps: number[][] } | undefined)[];
  watchtowerRule?: WatchtowerRule;
  dirtyMark: Int32Array;
  dirtyStamp: number;
  dirtyList: number[];
  roseDirtyMark: Int32Array;
  roseDirtyStamp: number;
  roseDirtyList: number[];
  towerTmp: number[];
}

function lookahead(engine: Engine, state: State, deadlineMs?: number, knownSolution?: Labels): Deduction[] {
  const out: Deduction[] = [];
  const g = engine.grid;
  const ds: Deduction[] = [];
  const rules = engine.rules;
  const coreRule = rules.find((r) => r.kind === 'core') as CoreRule | undefined;
  const hasGlobalShapeRule = rules.some((r) => r.kind === 'match' || r.kind === 'mismatch');
  const hasBoxy = rules.some((r) => r.kind === 'boxy');
  const watchtowerRule = rules.find((r) => r.kind === 'watchtower') as WatchtowerRule | undefined;
  const hasRoseConflictRule = rules.some(
    (r) => r.kind === 'compass' || r.kind === 'difference' || r.kind === 'inequality' || r.kind === 'boxy',
  );
  const roseByIdx: ({ rule: RoseRule; deps: number[][] } | undefined)[] = new Array(rules.length);
  if (!hasGlobalShapeRule && !hasRoseConflictRule) {
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i];
      if (r.kind === 'rose' || r.kind === 'solitude') {
        roseByIdx[i] = { rule: r as RoseRule, deps: (r as RoseRule).buildLookaheadDeps(state) };
      }
    }
  }
  const ctx: LookaheadContext = {
    coreRule,
    coreDeps: !hasGlobalShapeRule && coreRule ? coreRule.buildLookaheadDeps(state) : null,
    hasBoxy,
    roseByIdx,
    watchtowerRule,
    dirtyMark: new Int32Array(g.cells),
    dirtyStamp: 0,
    dirtyList: [],
    roseDirtyMark: new Int32Array(g.cells),
    roseDirtyStamp: 0,
    roseDirtyList: [],
    towerTmp: [],
  };
  for (let e = 0; e < g.edges; e++) {
    if (state.edge[e] !== UNKNOWN) continue;
    if (deadlineMs !== undefined && (e & 15) === 0 && Date.now() >= deadlineMs) return out;
    if (knownSolution) {
      const solVal = knownSolution[g.edgeA[e]] === knownSolution[g.edgeB[e]] ? JOIN : WALL;
      const opp: 1 | 2 = solVal === JOIN ? WALL : JOIN;
      if (breaksAtOnce(engine, state, e, opp, ds, ctx)) {
        out.push({ edge: e, value: solVal, technique: 'lookahead', tier: 3 });
      }
    } else {
      for (const v of [JOIN, WALL] as const) {
        if (!breaksAtOnce(engine, state, e, v, ds, ctx)) continue;
        out.push({ edge: e, value: v === JOIN ? WALL : JOIN, technique: 'lookahead', tier: 3 });
        break;
      }
    }
  }
  return out;
}

function breaksAtOnce(
  engine: Engine,
  state: State,
  e: number,
  v: 1 | 2,
  ds: Deduction[],
  ctx: LookaheadContext,
): boolean {
  const g = engine.grid;
  const a = g.edgeA[e];
  const b = g.edgeB[e];
  const origIdA = state.compOf[a];
  const origIdB = state.compOf[b];
  const next = state.clone();
  if (!next.setEdge(e, v)) return true;
  const vAfterEdge = next.version;
  const nextIdA = next.compOf[a];
  const nextIdB = next.compOf[b];
  ds.length = 0;

  const rules = engine.rules;
  const coreRule = ctx.coreRule;
  const roseByIdx = ctx.roseByIdx;

  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    if (r === coreRule) {
      // CoreRule.pockets() only depends on WALL edges and component .lo bounds.
      if (v === JOIN && ctx.coreDeps && state.compById[origIdA]!.lo === state.compById[origIdB]!.lo) {
        coreRule.skipPocketsOnce = true;
      }
      // BoxyRule.mergeConflict inspects WALL edges inside joint bounding boxes, so only
      // skip full CoreRule scan under Boxy on JOIN (WALL could affect an enclosing bbox).
      if (ctx.coreDeps && next.version === vAfterEdge && (!ctx.hasBoxy || v === JOIN)) {
        // Build the small set of components that could possibly be affected by setting edge `e`.
        const mark = ctx.dirtyMark;
        const st = ++ctx.dirtyStamp;
        const list = ctx.dirtyList;
        list.length = 0;
        const addId = (id: number) => {
          if (id >= 0 && mark[id] !== st) {
            mark[id] = st;
            list.push(id);
          }
        };
        const addWithDeps = (origId: number) => {
          addId(next.compOf[origId]);
          const deps = ctx.coreDeps![origId];
          for (let di = 0; di < deps.length; di++) addId(next.compOf[deps[di]]);
        };
        addId(nextIdA);
        addId(nextIdB);
        addWithDeps(origIdA);
        addWithDeps(origIdB);
        if (v === JOIN) {
          // Open neighbours of the merged component may now conflict with it.
          const merged = next.compById[nextIdA];
          if (merged) {
            const cells = merged.cells;
            for (let ci = 0; ci < cells.length; ci++) {
              const c = cells[ci];
              const es = g.adjEdge[c];
              const nbs = g.adj[c];
              for (let ei = 0; ei < es.length; ei++) {
                if (next.edge[es[ei]] === UNKNOWN) addId(next.compOf[nbs[ei]]);
              }
            }
          }
          if (ctx.watchtowerRule) {
            const tmp = ctx.towerTmp;
            tmp.length = 0;
            ctx.watchtowerRule.sharedTowerComps(state, origIdA, origIdB, tmp);
            for (let ti = 0; ti < tmp.length; ti++) addWithDeps(tmp[ti]);
          }
        }
        // Keep ascending comp.id order to match state.comps.values() iteration exactly.
        for (let li = 1; li < list.length; li++) {
          const x = list[li];
          let lj = li - 1;
          while (lj >= 0 && list[lj] > x) {
            list[lj + 1] = list[lj];
            lj--;
          }
          list[lj + 1] = x;
        }
        coreRule.dirtyCompIdsOnce = list;
      }
      const ok = coreRule.propagate(next, ds);
      coreRule.skipPocketsOnce = false;
      coreRule.dirtyCompIdsOnce = null;
      if (!ok) return true;
      continue;
    }
    const roseEntry = roseByIdx[i];
    if (roseEntry && next.version === vAfterEdge) {
      const mark = ctx.roseDirtyMark;
      const st = ++ctx.roseDirtyStamp;
      const list = ctx.roseDirtyList;
      list.length = 0;
      const addId = (id: number) => {
        if (id >= 0 && mark[id] !== st) {
          mark[id] = st;
          list.push(id);
        }
      };
      addId(nextIdA);
      addId(nextIdB);
      const depA = roseEntry.deps[origIdA];
      for (let di = 0; di < depA.length; di++) addId(next.compOf[depA[di]]);
      const depB = roseEntry.deps[origIdB];
      for (let di = 0; di < depB.length; di++) addId(next.compOf[depB[di]]);
      if (!roseEntry.rule.propagateSubset(next, list, v, origIdA, origIdB, nextIdA)) return true;
      continue;
    }
    if (!r.propagate(next, ds)) return true;
  }
  for (let i = 0; i < ds.length; i++) {
    const d = ds[i];
    const cur = next.edge[d.edge];
    if (cur === d.value) continue;
    if (cur !== UNKNOWN || !next.setEdge(d.edge, d.value)) return true;
  }
  return false;
}

/**
 * Collect consequences of mutually exhaustive edge choices in one sweep.
 * Each hypothetical runs direct propagation only.
 */
function bifurcate(
  engine: Engine,
  state: State,
  deadlineMs?: number,
  knownSolution?: Labels,
): { deductions: Deduction[]; altSolution?: Labels } | null {
  const g = engine.grid;
  const tried = new Set<number>();
  const order: number[] = [chooseEdge(state)];
  for (const comp of [...state.comps.values()].sort((a, b) => (a.hi - a.cells.length) - (b.hi - b.cells.length))) {
    for (const e of state.openEdges(comp)) order.push(e);
  }
  const large = g.edges > 220;
  const maxCandidates = knownSolution && large ? 48 : Infinity;
  // Each new mark can tighten several connected Difference domains.
  // Propagate smaller batches before testing more hypothetical edges.
  const batch = engine.rules.some(r => r.kind === 'difference') ? 4 : 8;
  const links = new EdgeLinks(state);
  const forced = new Map<number, Deduction>();
  for (const e of order) {
    if (tried.has(e) || forced.has(e)) continue;
    if (tried.size >= maxCandidates || forced.size >= batch) break;
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
    tried.add(e);
    let joined: State | undefined;
    for (const v of [JOIN, WALL] as const) {
      const next = state.clone();
      const settledRef = { count: 0 };
      if (!next.setEdge(e, v) || !propagate(engine, next, { settledRef })) {
        forced.set(e, { edge: e, value: v === JOIN ? WALL : JOIN, tier: hypotheticalTier(settledRef.count), technique: 'bifurcation' });
        break;
      }
      if (knownSolution && next.isComplete() &&
        (knownSolution[g.edgeA[e]] === knownSolution[g.edgeB[e]]) !== (v === JOIN)) {
        const labels = next.labels();
        if (verify(engine, labels)) return { deductions: [], altSolution: labels };
      }
      if (!forced.size) links.record(e, v, next);
      if (!joined) { joined = next; continue; }
      // The alternatives exhaust the possibilities. Only keep edges actually
      // resolved the same way under both, never a shared UNKNOWN.
      for (let i = 0; i < g.edges; i++) {
        const value = next.edge[i];
        if (!state.edge[i] && value && joined.edge[i] === value && !forced.has(i)) {
          forced.set(i, { edge: i, value: value as 1 | 2, tier: 5, technique: 'both-ways', pivot: e });
        }
      }
    }
  }
  if (forced.size) return { deductions: [...forced.values()] };
  const linked = links.refine(engine, deadlineMs);
  if (linked.length) return { deductions: linked };
  if (deadlineMs !== undefined && Date.now() >= deadlineMs) return null;
  const deductions = regionCases(engine, state, deadlineMs);
  return deductions.length ? { deductions } : null;
}

/** A single hypothetical round with a whole region as the alternative.
 * No recursive bifurcations. A timeout abandons the entire comparison. */
function regionCases(engine: Engine, state: State, deadline?: number): Deduction[] {
  const g = state.grid;
  let budget = 160;
  function compare<T>(choices: T[], apply: (s: State, choice: T) => boolean, technique: string): Deduction[] {
    let common: Uint8Array | undefined;
    const areaCases: Deduction['areaCases'] = [];
    budget -= choices.length;
    if (budget < 0) return [];
    for (const choice of choices) {
      if (deadline !== undefined && Date.now() >= deadline) return [];
      const s = state.clone();
      const failure: { rule?: string; cell?: number } = {};
      let viable = apply(s, choice) && propagate(engine, s, technique === 'match-cases' ? { failure } : { settledRef: { count: 0 } })
        && (!s.isComplete() || verify(engine, s.labels()));
      // Large divisors can have too many connected outlines to list.
      // Test local edge support at that fixed size. Each trial only runs
      // propagation, never another comparison or a recursive solve.
      if (technique === 'match-cases' && viable && Number(choice) > 12 && !s.isComplete() &&
          !g.extraEdges?.length && !matchPairSupport(s, Number(choice), deadline)) {
        viable = false;
        failure.rule = 'match';
      }
      if (technique === 'match-cases' && viable && Number(choice) > 12 && !s.isComplete()) {
        for (let pass = 0; pass < 6 && viable; pass++) {
          const before = s.unknownCount;
          for (let e = 0; e < g.edges; e++) {
            if (s.edge[e]) continue;
            if (deadline !== undefined && Date.now() >= deadline) return [];
            for (const v of [JOIN, WALL] as const) {
              const trial = s.clone();
              if (trial.setEdge(e, v) && propagate(engine, trial, { settledRef: { count: 0 } })
                  && (!trial.isComplete() || verify(engine, trial.labels()))) continue;
              viable = s.setEdge(e, v === JOIN ? WALL : JOIN) &&
                propagate(engine, s, { settledRef: { count: 0 }, failure });
              break;
            }
            if (!viable) break;
          }
          if (s.unknownCount === before) break;
        }
        if (viable && s.isComplete()) viable = verify(engine, s.labels());
      }
      if (technique === 'match-cases') {
        const example = s.edge.findIndex((v, e) => !!v && !state.edge[e]);
        areaCases.push({ size: Number(choice), failure: viable ? undefined : failure.rule ?? 'conflict-edge',
          cell: failure.cell, example: example < 0 ? undefined : example, value: s.edge[example] });
      }
      if (!viable) continue;
      if (!common) common = s.edge.slice();
      else {
        let any = false;
        for (let i = 0; i < g.edges; i++) {
          if (common[i] !== s.edge[i]) common[i] = 0;
          if (common[i] && !state.edge[i]) any = true;
        }
        // Intersections can only shrink. Stop without making a deduction.
        if (!any) return [];
      }
    }
    const result: Deduction[] = [];
    if (common) for (let i = 0; i < g.edges; i++) if (common[i] && !state.edge[i]) {
      result.push({ edge: i, value: common[i] as 1 | 2, tier: 6, technique, ...(areaCases.length ? { areaCases } : {}) });
    }
    return result;
  }
  for (const q of engine.puzzle.clues) if (q.type === 'gemini' && g.activeCount <= 64) {
    const { a, b } = q.edge;
    if (state.isClosed(state.comp(a)) || state.comp(a).cells.length + state.comp(b).cells.length < 5) continue;
    const pairs = pairedOutlines(state, a, b, Math.min(deadline ?? Infinity, Date.now() + 100));
    if (!pairs?.length || pairs.length > budget) continue;
    const ds = compare(pairs, (s, pair) => {
      for (const cells of pair) for (const c of cells) for (let j = 0; j < g.adj[c].length; j++) {
        if (!s.setEdge(g.adjEdge[c][j], cells.includes(g.adj[c][j]) ? JOIN : WALL)) return false;
      }
      return true;
    }, 'region-cases');
    if (ds.length) return ds;
  }
  if (engine.rules.some(r => r.kind === 'match' || (r instanceof MeticulousRule && r.isMatch()))) {
    const c = state.compById[state.compIds[0]]!;
    const sizes = [];
    for (let i = c.lo; i <= c.hi; i++) if (g.activeCount % i === 0) sizes.push(i);
    if (sizes.length > 1) {
      const ds = compare(sizes, (s, n) => s.narrow(c, n, n), 'match-cases');
      if (ds.length) return ds;
    }
  }
  // If the remaining edges fit one junction, try the local explanation first.
  if (state.unknownCount <= 4) {
    const local = junctionCases();
    if (local.length) return local;
    budget = 160;
  }
  const lists: number[][][] = [];
  regionOptions(state, engine.rules, [], false, lists);
  lists.sort((a, b) => a.length - b.length);
  const inside = new Int32Array(g.cells);
  let stamp = 0;
  for (const options of lists) {
    if (options.length > budget) break;
    const ds = compare(options, (s, cells) => {
      stamp++;
      for (const c of cells) inside[c] = stamp;
      for (const c of cells) for (let j = 0; j < g.adj[c].length; j++) {
        if (!s.setEdge(g.adjEdge[c][j], inside[g.adj[c][j]] === stamp ? JOIN : WALL)) return false;
      }
      return true;
    }, 'region-cases');
    if (ds.length) return ds;
  }
  return state.unknownCount <= 4 ? [] : junctionCases();

  function junctionCases(): Deduction[] {
    // One junction or two adjacent junctions. The largest patch has seven
    // internal edges. Each pattern gets direct propagation, never another split.
    for (const [w, h] of [[2, 2], [3, 2], [2, 3]]) {
      if (w * h > 4 && g.activeCount > 64) break;
      if (w === 2 && h === 2) budget = 420;
      if (w === 3) budget = 1800;
      for (let y = 0; y <= g.h - h; y++) for (let x = 0; x <= g.w - w; x++) {
        const edges: number[] = [];
        for (let row = y; row < y + h; row++) for (let col = x; col < x + w; col++) {
          const c = row * g.w + col;
          for (let j = 0; j < g.adj[c].length; j++) {
            const b = g.adj[c][j], e = g.adjEdge[c][j];
            if (b > c && b % g.w < x + w && Math.floor(b / g.w) < y + h && !state.edge[e]) edges.push(e);
          }
        }
        if (edges.length < w * h - 2) continue;
        if (budget < (1 << edges.length) || (deadline !== undefined && Date.now() >= deadline)) return [];
        const ds = compare(Array.from({ length: 1 << edges.length }, (_, i) => i),
          (s, mask) => edges.every((e, i) => s.setEdge(e, mask & (1 << i) ? WALL : JOIN)), 'junction-cases');
        if (ds.length) return ds;
      }
    }
    return [];
  }
}

/**
 * Fast bounded solution-guided DFS probe to detect non-uniqueness before an
 * exhaustive `bifurcate()` sweep. Forces one edge opposite to `knownSolution`,
 * then prefers `knownSolution`'s values on remaining edges so local swaps
 * complete in a handful of nodes. Sound: only returns a verified complete
 * solution that disagrees with `knownSolution`.
 */
function probeAltSolution(
  engine: Engine,
  root: State,
  knownSolution: Labels,
  nodeBudget: number,
  deadlineMs?: number,
): Labels | null {
  const g = engine.grid;
  let nodes = 0;
  const finishDiverged = (st: State): Labels | null => {
    if (st.isComplete()) {
      const labels = st.labels();
      return verify(engine, labels) ? labels : null;
    }
    if (nodes >= nodeBudget) return null;
    if (deadlineMs !== undefined && (nodes & 7) === 0 && Date.now() >= deadlineMs) return null;
    const e = chooseEdge(st);
    if (e < 0) return null;
    const solVal: 1 | 2 = knownSolution[g.edgeA[e]] === knownSolution[g.edgeB[e]] ? JOIN : WALL;
    const oppVal: 1 | 2 = solVal === JOIN ? WALL : JOIN;
    // Prefer staying close to `knownSolution` first so local ambiguities finish immediately.
    for (const v of [solVal, oppVal] as const) {
      if (nodes >= nodeBudget) return null;
      nodes++;
      const next = st.clone();
      if (next.setEdge(e, v) && propagate(engine, next)) {
        const hit = finishDiverged(next);
        if (hit) return hit;
      }
    }
    return null;
  };

  // Pick up to 5 promising open edges (most constrained first) as divergence seeds.
  const seeds: number[] = [];
  const e0 = chooseEdge(root);
  if (e0 >= 0) seeds.push(e0);
  if (seeds.length < 5) {
    for (const comp of root.comps.values()) {
      if (comp.hi - comp.cells.length > 4) continue;
      const open = root.openEdges(comp);
      for (let i = 0; i < open.length && seeds.length < 5; i++) {
        if (!seeds.includes(open[i])) seeds.push(open[i]);
      }
      if (seeds.length >= 5) break;
    }
  }
  for (let i = 0; i < seeds.length && nodes < nodeBudget; i++) {
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) return null;
    const e = seeds[i];
    if (root.edge[e] !== UNKNOWN) continue;
    const oppVal: 1 | 2 = knownSolution[g.edgeA[e]] === knownSolution[g.edgeB[e]] ? WALL : JOIN;
    nodes++;
    const next = root.clone();
    if (next.setEdge(e, oppVal) && propagate(engine, next)) {
      const hit = finishDiverged(next);
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * Skill-first heuristic. Board size and repeated work have bounded influence.
 */
export function difficultyScore(r: Pick<LogicalResult, 'steps' | 'maxTier' | 'solved'>, engine: Engine): number {
  const denom = Math.max(0.75, Math.sqrt(Math.max(1, engine.grid.activeCount) / 36));
  let maxSkill = 0;
  let direct = 0;
  let adv = 0;
  let lookEdges = 0;
  let cover = 0;
  let bifSum = 0;
  let bifCount = 0;
  for (const s of r.steps) {
    for (const [tech, cnt] of Object.entries(s.techniques)) {
      const bw = stepBaseWeight(tech, s.tier);
      if (bw > maxSkill) maxSkill = bw;
      if (usesGlobalCover(tech)) cover = COVER_COST;
      const eff = bw * (1 + 0.25 * Math.log1p(Math.max(0, cnt - 1)));
      if (tech === 'bifurcation') {
        bifCount++;
        bifSum += bw;
      } else if (tech === 'lookahead') {
        lookEdges += cnt;
      } else {
        direct += eff;
        if (bw >= 0.45) adv += eff;
      }
    }
  }
  const score = traceScore(staticDifficultyBase(engine), denom, cover, maxSkill, direct, adv, lookEdges, bifSum, bifCount) +
    (r.solved ? 0 : 0.82);
  return Math.round(score * 100) / 100;
}

const STAR_THRESHOLDS = [1.97, 3.25, 4.73, 5.57, 6.66, 8.83];
export function starsFor(score: number): number {
  let s = 1;
  for (const t of STAR_THRESHOLDS) if (score >= t) s++;
  return s;
}
