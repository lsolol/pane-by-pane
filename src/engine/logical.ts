import { boundaryTable } from './boundaryTable.ts';
import { ReplicasRule } from './rules/dlc.ts';
import { boundaryCases } from './boundaryCases.ts';
import { outlineLinks } from './outlineLinks.ts';
import { outlineSupport } from './outlineSupport.ts';
import { nestedCases } from './nestedCases.ts';
import { patch, rate } from './difficultyFeatures.ts';
import { recordDifficulty, type DifficultyTelemetry } from './engine.ts';
import { regionCases } from './rootDeductions.ts';
import { DLC_RULE_KINDS } from './types.ts';
import { compassPair, compassPaths } from './compassPaths.ts';
import { popcount4 } from './rules/foreign.ts';
import { rosePathSupport } from './roseFlow.ts';
import { canCompareOwners } from './ownerCases.ts';
import { createEngine, directRound, initialState, propagate, verify, type Engine, type Step } from './engine.ts';
import type { CoreRule } from './rules/core.ts';
import type { RoseRule } from './rules/rose.ts';
import type { Deduction } from './rules/rule.ts';
import type { WatchtowerRule } from './rules/topo.ts';
import { chooseEdge, rankedEdges } from './solver.ts';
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
 * tier 3, "lookahead"), then tries a hypothetical ("if this edge were
 * a JOIN, we reach a contradiction, so it is a WALL") — tiers 4-6 by how much
 * has to be worked out inside it. DLC boards can also use bounded nested case splits.
 * An unresolved branch never counts as a contradiction.
 */
export interface LogicalResult {
  solved: boolean;
  /** the puzzle is inconsistent (no solution) */
  broken: boolean;
  steps: Step[];
  telemetry?: DifficultyTelemetry;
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
  /** if a stalled solve revealed a distinct valid solution (proving non-uniqueness) */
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

/** Technique complexity weights shared with walkthrough ordering. */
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
  'boundary-table': 3.0,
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
  'replicas-fuse': 0.35,
  'sectioned-singles': 0.3,
  'sectioned-budget': 0.75,
  'quota-island': 0.85,
  'sectioned-cycle': 0.82,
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
  /** Compatibility hint only. Partial proofs have no safe lower bound for the learned rating. */
  maxStars?: number;
  /** optional wall-clock deadline (Date.now() ms) */
  deadlineMs?: number;
  /** Probe for a second solution only after ordinary deduction stalls. */
  knownSolution?: Labels;
}

export function solveLogically(puzzle: Puzzle | Engine, opts: LogicalOptions = {}): LogicalResult {
  const engine = 'rules' in puzzle ? puzzle : createEngine(puzzle);
  const allowLook = opts.allowLookahead ?? true;
  const allowBif = opts.allowBifurcation ?? true;
  const maxBif = opts.maxBifurcations ?? Math.max(60, Math.round(engine.grid.activeCount * 0.9));
  const deadlineMs = opts.deadlineMs;
  const telemetry: DifficultyTelemetry = { width: 0, cases: 0 };
  const steps: Step[] = [];
  const result: LogicalResult = {
    solved: false,
    broken: false,
    steps,
    telemetry,
    deductions: 0,
    maxTier: 0,
    bifurcations: 0,
    techniques: {},
    difficulty: 0,
    stars: 1,
    progress: 0,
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

  const state = initialState(engine, { stepwise: true, steps, telemetry });
  if (!state) {
    result.broken = true;
    return finish(null);
  }

  const started = Date.now();
  // Local to this monotone root. Every subsequent position entails every
  // earlier implication. Never share conditional state objects across rounds.
  const implications: Set<number>[] = [];
  let initial = true;
  let triedStrip = false;
  let truncatedTable = false;
  const dlc = engine.rules.some(r => dlcKinds.has(r.kind));
  // Anonymous inequality sweeps can require most of the time slice.
  // Keep the original table order and budget on these boards.
  const inequalitySweep = engine.rules.some(r => r.kind === 'inequality') &&
    engine.puzzle.clues.every(c => c.type === 'inequality' || c.type === 'areaNumber');
  // Reserve a local slice only on short calls. With a longer budget a
  // finished table can settle the whole board, even after a local stall.
  const localFirst = !dlc && !inequalitySweep && deadlineMs !== undefined && deadlineMs - started <= 1000;
  const namedSweep = localFirst && (compassPair(engine, state) || preferOwnerCases(engine) ||
    engine.rules.some(r => r.kind === 'rose') &&
      engine.rules.some(r => r.kind === 'watchtower' || r.kind === 'areaNumber' || r.kind === 'difference' || r.kind === 'bricky'));
  // Bounded outlines and marker relations already have dedicated
  // tables. Crossings can make a local boundary cover distant cells.
  const shapeClues = engine.puzzle.clues.filter(c => c.type === 'polyominoAffinity').length;
  const preferCatalog = dlc && engine.rules.some(r =>
    ['delta', 'range', 'sizeSeparation', 'shapeBank', 'crossbridge', 'bricky', 'inequality'].includes(r.kind));
  let linksAt = Infinity, linkAttempts = 0, boundaryAt = Infinity;
  let lastTableUnknowns = 0;
  let retried = false;
  for (;;) {
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) return finish(state);
    if (!initial && !propagate(engine, state, { stepwise: true, steps, telemetry })) {
      result.broken = true;
      return finish(state);
    }
    initial = false; // initialState already propagated to fixpoint.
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
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) return finish(state);
    // One look ahead: every edge whose other value breaks a rule at once.
    // Each is sound on its own, and adding facts only makes the others more
    // certain, so they are applied together as one round.
    telemetry.direct ??= patch(state);
    const cache = roundCache(engine, state, allowBif && result.bifurcations < maxBif && deadlineMs !== undefined, localFirst);
    if (cache && deadlineMs !== undefined && allowBif) cache.implications = implications;
    const earlyTable = !triedStrip && allowBif && result.bifurcations<maxBif && preferTable(engine,state);
    // A full two-sided propagation also tests immediate contradictions.
    // Avoid rescanning the entire frontier at tier 3 on slow rounds.
    const skipScan = cache && deadlineMs !== undefined && result.bifurcations && Date.now() - started >= 40;
    if (!earlyTable && allowLook && !skipScan) {
      const looks = lookahead(engine, state, deadlineMs, cache);
      if (cache?.order && cache.complete) {
        cache.order = undefined;
      }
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
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) return finish(state);
    if (!earlyTable && allowLook && !skipScan) telemetry.look ??= patch(state);
    const tryStrip: boolean = !triedStrip;
    // Timed DLC tables are solver-only. Apply a unanimous projection as
    // one comparison, without exposing a row as a walkthrough hint.
    let table: Deduction[] = [];
    // A bounded region inventory is often cheaper than comparing contacts.
    if (dlc && cache && deadlineMs !== undefined && !linkAttempts && state.unknownCount >= 44 &&
        engine.rules.some(r => r.kind === 'submatch' || r.kind === 'boxy')) {
      linkAttempts++;
      linksAt = state.unknownCount;
      table = outlineLinks(engine, state, Math.min(deadlineMs, Date.now() + 145));
    }
    if (!table.length && dlc && cache && deadlineMs !== undefined && state.unknownCount >= 8 && state.unknownCount <= 200 &&
        state.unknownCount < boundaryAt && !earlyTable && shapeClues * state.unknownCount <= 1200 && (!preferCatalog || state.unknownCount <= 48)) {
      boundaryAt = state.unknownCount;
      const remaining = deadlineMs - Date.now();
      const slice = state.unknownCount < 65 ? 615 : 385;
      table = boundaryTable(engine, state, Date.now() + Math.min(remaining - 15, slice), implications);
      if (!table.length) boundaryAt *= 0.56;
    }
    if (!table.length && dlc && cache && deadlineMs !== undefined && state.unknownCount >= 32 && linkAttempts < 3 &&
        state.unknownCount <= linksAt * 0.78) {
      linkAttempts++;
      linksAt = state.unknownCount;
      table = outlineLinks(engine, state, Math.min(deadlineMs, Date.now() + 205));
    }
    const outlines = table.length ? table : dlc && cache && deadlineMs !== undefined && tryStrip
      ? outlineSupport(engine, state, Math.min(deadlineMs ?? Infinity, Date.now() + 24), implications) : [];
    const tableEnd = localFirst && deadlineMs !== undefined
      ? Math.min(deadlineMs, Date.now() + (namedSweep ? 550 : 195)) : deadlineMs;
    const strip = outlines.length ? outlines : tryStrip ? tableDeductions(engine, state, tableEnd) : [];
    if (tryStrip && !outlines.length) {
      triedStrip = true;
      truncatedTable = !strip.length && tableEnd !== undefined && deadlineMs !== undefined && tableEnd < deadlineMs;
      lastTableUnknowns = state.unknownCount;
    }
    if (earlyTable && !strip.length) continue;
    let found = !strip.length || (strip[0].technique !== 'boundary-table' && preferLocal(engine, state, strip))
      ? bifurcate(engine, state, deadlineMs, cache) : null;
    if (!found && strip.length) found = { deductions: strip };
    // Keep the retry across the early-table continue, then spend it once on a local stall.
    if (!found && truncatedTable && deadlineMs !== undefined && Date.now() < deadlineMs) {
      truncatedTable = false;
      lastTableUnknowns = state.unknownCount;
      const deductions = tableDeductions(engine, state, deadlineMs);
      if (deductions.length) found = { deductions };
    }
    if (!found && (!retried || compassPlacements(engine)) && retryTable(state, lastTableUnknowns)) {
      retried = true;
      lastTableUnknowns = state.unknownCount;
      const deductions = tableDeductions(engine, state, deadlineMs, 1500);
      if (deductions.length) found = { deductions };
    }
    if (!found && dlc && cache && deadlineMs !== undefined && Date.now() < deadlineMs) {
      const replica = engine.rules.find(r => r instanceof ReplicasRule);
      const deductions: Deduction[] = [];
      if (replica && replica.retryTranslations(state, deductions, Math.min(deadlineMs, Date.now() + 70)) &&
          deductions.length) found = { deductions };
    }
    if (!found && allowLook && cache?.implications && deadlineMs !== undefined && Date.now() < deadlineMs &&
        engine.rules.some(r => r.kind === 'replicas')) {
      // A small trial skips translation domains. Retry from a fresh clone
      // and never mix its conditional state with the quick pass.
      const deductions = lookahead(engine, state, Math.min(deadlineMs, Date.now() + 110));
      if (deductions.length) found = { deductions };
    }
    if (!found && dlc && cache && deadlineMs !== undefined && Date.now() < deadlineMs) {
      const deductions = boundaryCases(engine, state, Math.min(deadlineMs, Date.now() + 125), implications);
      if (deductions.length) found = { deductions };
    }
    if (!found && dlc && cache && deadlineMs !== undefined && deadlineMs - Date.now() > 100 &&
        state.unknownCount < boundaryAt) {
      boundaryAt = state.unknownCount;
      const deductions = boundaryTable(engine, state, deadlineMs - 45, implications);
      if (deductions.length) found = { deductions };
    }
    if (!found && dlc && cache && deadlineMs !== undefined && deadlineMs - Date.now() > 100) {
      const deductions = tableDeductions(engine, state, deadlineMs, 1800);
      if (deductions.length) found = { deductions };
    }
    if (!found && dlc && cache && (deadlineMs === undefined || Date.now() < deadlineMs)) {
      const deductions = nestedCases(engine, state, Math.min(deadlineMs ?? Infinity, Date.now() + 220), 84, 3, cache.order);
      if (deductions.length) found = { deductions };
    }
    if (!found) {
      if (opts.knownSolution) {
        const alt = probeAltSolution(engine, state, opts.knownSolution, 40, deadlineMs);
        if (alt) result.altSolution = alt;
      }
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
      recordDifficulty(telemetry, d);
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
  'boundary-table': '구성 요소별 경계 조합을 표로 합쳐 남은 모든 행에서 일치하는 변을 표시합니다.',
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
  'replicas-fuse': "같은 글자를 나누면 모양과 넓이가 같은 구역이 맞닿아 조건을 어깁니다. 두 칸을 이으세요.",
  'sectioned-singles': "조각 수가 최대 넓이와 같습니다. 같은 재질 두 칸을 이으면 조각 수가 부족해지므로 경계를 그으세요.",
  'sectioned-budget': "각 구역에는 조각 수보다 하나 적은 만큼의 재질 간 연결이 필요합니다. 한 구역으로는 불가능하고 두 구역이면 연결이 모두 필요합니다. 표시한 칸을 이으세요.",
  'quota-island': "숫자 구역을 빼면 남은 칸이 식각 할당량과 정확히 같습니다. 이 식각 묶음은 따로 한 구역이 됩니다.",
  'sectioned-cycle': "재질 사이의 연결이 모두 필요합니다. 여기서 이으면 길이 중복되거나 한 구역에 연결이 너무 많아지므로 분리하세요.",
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
      : budget === 1800 && !explain ? Math.min(355, Math.max(0, deadline - now - 60))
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
  const cache = roundCache(engine, work);
  const earlyTable = preferTable(engine,work);
  if(!earlyTable) {
    const looks = lookahead(engine, work, deadline, cache);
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
      const local = bifurcate(engine, work, deadline, cache);
      if (local?.deductions.length) return local.deductions;
    }
    return pending;
  }
  if(earlyTable) {
    const looks = lookahead(engine, work, deadline, cache);
    if (looks.length) return looks;
  }
  const b = bifurcate(engine, work, deadline, cache);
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

// All contacts of two joined components represent the same equality.
// Keep just one representative per pair in timed solves.
function frontier(engine: Engine, state: State): number[] {
  const g = engine.grid, clues = new Uint8Array(g.cells);
  for (const c of engine.puzzle.clues) {
    if ('cell' in c) clues[c.cell]++;
    if ('symbols' in c) for (const s of c.symbols) clues[s.cell]++;
  }
  const pairs = new Set<number>(), degree = new Int32Array(g.cells);
  const edges = rankedEdges(state, clues).filter(e => {
    const a = state.compOf[g.edgeA[e]], b = state.compOf[g.edgeB[e]];
    const key = Math.min(a,b) * g.cells + Math.max(a,b);
    if (pairs.has(key)) return false;
    pairs.add(key);
    degree[a]++; degree[b]++;
    return true;
  });
  if (engine.rules.some(r => ['sectioned','submatch','rose','areaAffinity','etchedPrecision','crossbridge','meticulous'].includes(r.kind))) {
    const pressure = (i: number) => 100 * state.compById[i]!.cells.length - degree[i];
    const score = (e: number) => pressure(state.compOf[g.edgeA[e]]) + pressure(state.compOf[g.edgeB[e]]);
    const growth = edges.slice().sort((a,b) => score(b) - score(a));
    return [...new Set(edges.flatMap((e,i) => [e, growth[i]]))];
  }
  return edges;
}

function roundCache(engine: Engine, state: State, timed = false, localFirst = false) {
  if (!(localFirst && timed) && !engine.rules.some(r => dlcKinds.has(r.kind))) return;
  return { implications: undefined as Set<number>[] | undefined, complete: false, order: timed ? frontier(engine, state) : undefined, owner: state.ownerId, version: state.version, unknown: state.unknownCount,
    results: new Map<number, State | null>() };
}
type RoundCache = ReturnType<typeof roundCache>;

function lookahead(engine: Engine, state: State, deadlineMs?: number, cache?: RoundCache): Deduction[] {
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
  const fails = (e: number, v: 1 | 2) => {
    const failed = breaksAtOnce(engine, state, e, v, ds, ctx, cache);
    if (failed) cache?.results.set(2 * e + v, null);
    return failed;
  };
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
  const order = cache?.order;
  const stop = order ? Date.now() + 32 : Infinity;
  for (let j = 0; j < (order?.length ?? g.edges); j++) {
    if (order && Date.now() >= stop && j * 3 < order.length) return out;
    const e = order ? order[j] : j;
    if (state.edge[e] !== UNKNOWN) continue;
    if (deadlineMs !== undefined && (order || (e & 15) === 0) && Date.now() >= deadlineMs) return out;
    for (const v of [JOIN, WALL] as const) {
      if (!fails(e, v)) continue;
      out.push({ edge: e, value: v === JOIN ? WALL : JOIN, technique: 'lookahead', tier: 3 });
      break;
    }
  }
  if (cache) cache.complete = true;
  return out;
}

function breaksAtOnce(
  engine: Engine,
  state: State,
  e: number,
  v: 1 | 2,
  ds: Deduction[],
  ctx: LookaheadContext,
  cache?: RoundCache,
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
    // The normal single-layer pass will still run to fixpoint. Avoid
    // building full translation catalogs for every speculative lookahead.
    if (!r.propagate(next, ds, undefined, !!cache?.implications && r.kind === 'replicas')) return true;
  }
  for (let i = 0; i < ds.length; i++) {
    const d = ds[i];
    const cur = next.edge[d.edge];
    if (cur === d.value) continue;
    if (cur !== UNKNOWN || !next.setEdge(d.edge, d.value)) return true;
  }
  cache?.results.set(2 * e + v, next);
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
  cache?: RoundCache,
): { deductions: Deduction[] } | null {
  const g = engine.grid;
  if (cache && (cache.owner !== state.ownerId || cache.version !== state.version ||
      cache.unknown !== state.unknownCount)) cache = undefined;
  const tried = new Set<number>();
  const order: number[] = [];
  if (cache?.order) order.push(...cache.order);
  else if (cache) {
    const clues = new Uint8Array(g.cells);
    for (const c of engine.puzzle.clues) {
      if ('cell' in c) clues[c.cell]++;
      if ('symbols' in c) for (const s of c.symbols) clues[s.cell]++;
    }
    order.push(...rankedEdges(state, clues));

  } else {
    order.push(chooseEdge(state));
  }
  if (!cache) for (const comp of [...state.comps.values()].sort((a, b) => (a.hi - a.cells.length) - (b.hi - b.cells.length))) {
    for (const e of state.openEdges(comp)) order.push(e);
  }
  // Each new mark can tighten several connected Difference domains.
  // Propagate smaller batches before testing more hypothetical edges.
  const batch = engine.rules.some(r => r.kind === 'difference') ? 4 : 8;
  const links = new EdgeLinks(state);
  const forced = new Map<number, Deduction>();
  const rows = cache?.implications;
  const queue: number[] = [];
  // Encode JOIN as 2e and WALL as 2e+1. Each link follows from one
  // assumption and direct rules. Following links introduces no new guess.
  function forward(next: State, key: number) {
    if (!rows) return true;
    queue.length = 0;
    queue.push(key);
    for (let i = 0; i < queue.length; i++) {
      const facts = rows[queue[i]];
      if (!facts) continue;
      for (const mark of facts) {
        const edge = mark >> 1, value = mark & 1 ? WALL : JOIN;
        if (next.edge[edge] === value) continue;
        if (!next.setEdge(edge, value)) return false;
        queue.push(mark);
      }
    }
    return true;
  }
  for (const e of order) {
    if (tried.has(e) || forced.has(e)) continue;
    if (forced.size >= batch || (rows && forced.size && tried.size >= 12)) break;
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
    tried.add(e);
    let joined: State | undefined;
    for (const v of [JOIN, WALL] as const) {
      const cached = cache?.results.get(2 * e + v);
      // Each ordered trial owns its clone and is consumed once per round (tried), so propagation can mutate it in place.
      const next = cache?.order && cached ? cached : (cached ?? state).clone();
      const settledRef = { count: cached ? state.unknownCount - cached.unknownCount : 0 };
      if (cached === null || (!cached && !next.setEdge(e, v)) ||
          !forward(next, 2 * e + v - 1) || !propagate(engine, next, { settledRef }) ||
          (cache?.order && next.isComplete() && !verify(engine, next.labels()))) {
        forced.set(e, { edge: e, value: v === JOIN ? WALL : JOIN, tier: hypotheticalTier(settledRef.count), technique: 'bifurcation' });
        break;
      }
      if (rows) {
        const key = 2 * e + v - 1;
        for (let j = 0; j < g.edges; j++) {
          if (state.edge[j] || !next.edge[j] || j === e) continue;
          const mark = 2 * j + next.edge[j] - 1;
          (rows[key] ??= new Set()).add(mark);
          (rows[mark ^ 1] ??= new Set()).add(key ^ 1);
        }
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
  const deductions = regionCases(engine, state, deadlineMs, undefined, !!cache);
  return deductions.length ? { deductions } : null;
}

/**
 * Fast bounded solution-guided DFS probe to detect non-uniqueness after
 * ordinary deduction stalls. Forces one edge opposite to `knownSolution`,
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

/** Reuse the accepted proof and its root snapshots without replaying the solve. */
export function difficultyScore(
  r: Pick<LogicalResult, 'steps' | 'maxTier' | 'solved' | 'labels' | 'telemetry'>,
  engine: Engine,
): number {
  return rate(r, engine.puzzle, SKILL_WEIGHT);
}

const STAR_THRESHOLDS = [1.5, 2.5, 3.5, 4.5, 5.5, 6.5];

export function starsFor(score: number): number {
  let s = 1;
  for (const t of STAR_THRESHOLDS) if (score >= t) s++;
  return s;
}
