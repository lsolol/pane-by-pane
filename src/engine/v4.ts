import { apply, initialState, newInner, propagate, verify, type Engine, type PropagateOptions } from './engine.ts';
import { branchScore, linkScore, starsFor } from './difficultyFeatures.ts';
import { SKILL_WEIGHT, type Cap } from './skillWeights.ts';
import { JOIN, WALL, type State } from './state.ts';
import { DLC_RULE_KINDS } from './types.ts';
import { candidateSupport } from './outlineSupport.ts';
import { EdgeLinks } from './edgeLinks.ts';
import { CoreRule } from './rules/core.ts';
import { MatchRule } from './rules/shapes.ts';
import { ownerQuotas } from './rules/owners.ts';
import { hasMatch, matchTemplates } from './rules/matchTemplate.ts';
import { caseScoreV4, regionCases } from './rootDeductions.ts';
import { boundaryCases } from './boundaryCases.ts';
import { boundaryTable } from './boundaryTable.ts';
import { nestedCases, pivotOrder } from './nestedCases.ts';
import type { LogicalOptions, LogicalResult } from './logical.ts';
import type { Deduction } from './rules/rule.ts';

export function scoreV4(d: Deduction): number {
  const k = d.technique, c = d.innerCog;
  if ((d.nestedDepth ?? 0) >= 2) return 6.80;
  if (k === 'lookahead') return (c?.innerPeak ?? 0) >= 0.60 ? 3.65 : 3.40;
  if (k === 'both-ways' || k === 'bifurcation') {
    if (!c) return 0;
    if (k === 'both-ways' && !c.minClass && c.innerClass !== 2) return c.innerClass ? 4.85 : 4.65;
    return branchScore(k, c, true);
  }
  if (k === 'edge-links') return linkScore(d.linkDepth!, d.linkPasses, true);
  if (['region-cases', 'junction-cases', 'match-cases'].includes(k)) return caseScoreV4(d);
  if (['strip-support', 'cover-table', 'owner-cases', 'boundary-table', 'compass-paths', 'rose-paths'].includes(k)) {
    const n = Math.max(d.tableMaxWidth ?? 0, ...(d.table?.widths ?? []));
    if (k === 'strip-support') {
      const widths = d.table?.widths ?? [];
      const avg = widths.reduce((sum, w) => sum + w, 0) / Math.max(1, widths.length);
      if (n >= 1500 || avg >= 200) return 6.60;
      if (n >= 64) return 6.10 + .25 * (n - 64) / 1436;
    }
    if (n >= 64) return 6.60;
    if (n >= 25) return 5.55 + 0.55 * (n - 25) / 38;
    return 5.20 + 0.25 * Math.min(1, n / 24);
  }
  const w = SKILL_WEIGHT[k];
  if (w === undefined) throw Error('Missing R1 weight: ' + k);
  if (w < 0.35) return Math.min(1.45, 1 + 1.5 * w);
  if (w < 0.75) return 1.60 + 2 * (w - 0.35);
  return 2.55 + 0.80 * Math.min(1, (w - 0.75) / 0.60);
}

export { pivotOrder } from './nestedCases.ts';

type Scan = { failureCap?: Cap; mark?: Deduction; broken?: boolean; timeout?: boolean; rows?: Map<number, Uint8Array> };
const polarities = [JOIN, WALL] as const;
const caps = [0, 1, 2] as const;

function immediate(engine: Engine, root: State, end: number): { marks?: Deduction[]; broken?: boolean; timeout?: boolean } {
  const marks: Deduction[] = [];
  let cost = Infinity;
  for (let edge = 0; edge < root.edge.length; edge++) if (!root.edge[edge]) {
    let dead = false;
    for (const v of polarities) {
      if (Date.now() >= end) return { timeout: true };
      const s = root.clone(), ds: Deduction[] = [], innerCog = newInner();
      const failure: { technique?: string; cell?: number; reachable?: number; budget?: number[] } = {};
      let ok = s.setEdge(edge, v);
      if (ok) {
        s.indexWalls();
        const prevCap = s.proofCap, prevSkip = s.skipOwnerClosureOnce;
        s.skipOwnerClosureOnce = true;
        s.proofCap = 2;
        try {
          for (const r of engine.rules) {
            if (r instanceof CoreRule) r.skipOwnerClosureOnce = true;
            if (r.propagate(s, ds, failure)) continue;
            failure.technique ??= failure.budget ? 'area-budget' :
              r.kind === 'core' && failure.reachable !== undefined && failure.cell !== undefined &&
                failure.reachable > s.comp(failure.cell).cells.length ? 'reach-exact' : r.kind;
            ok = false;
            break;
          }
        } finally {
          for (const r of engine.rules) if (r instanceof CoreRule) r.skipOwnerClosureOnce = false;
          s.proofCap = prevCap; s.skipOwnerClosureOnce = prevSkip;
        }
        if (ok) ok = apply(s, ds, { innerRef: innerCog }, failure);
      }
      if (ok) continue;
      if (dead) return { broken: true };
      dead = true;
      const failureRule = failure.technique ?? 'conflict-edge';
      innerCog.innerPeak = Math.max(innerCog.innerPeak, SKILL_WEIGHT[failureRule] ?? 0);
      const d: Deduction = { edge, value: v === JOIN ? WALL : JOIN, technique: 'lookahead', tier: 3, innerCog, failureRule };
      const score = scoreV4(d);
      if (score < cost) { marks.length = 0; cost = score; }
      if (score === cost) marks.push(d);
    }
  }
  return { marks };
}

// Only newly enabled work can change a cap-1 fixpoint. Once facts change
// the ordinary round must run again before any further refinements.
const deltaKinds = new Set(['boxy', 'replicas', 'sectioned', 'rose', 'match', 'mismatch', 'twoRegion', 'solitude',
  'compass', 'calipers', 'gemini', 'balance', 'areaAffinity', 'polyominoAffinity', 'etchedPrecision',
  'etchedRange', 'pristineRange', 'submatch', 'meticulous']);
function cap2Delta(engine: Engine, state: State, out: Deduction[], deadlineMs?: number): boolean {
  const previous = state.proofCap, prevDeadline = state.deadlineMs, version = state.version;
  state.proofCap = 2;
  if (deadlineMs !== undefined) state.deadlineMs = deadlineMs;
  try {
    for (const r of engine.rules) {
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) return true;
      if (r instanceof CoreRule) {
        if (!r.budgetDelta(state, out)) return false;
      } else if ((deltaKinds.has(r.kind) || r.kind === 'core') && !r.propagate(state, out, undefined, false)) return false;
    }
    if (out.length || state.version !== version || state.isComplete()) return true;
    for (const r of engine.rules) {
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) return true;
      if (!r.refine || !deltaKinds.has(r.kind)) continue;
      if (!(r instanceof MatchRule ? r.refine(state, out, false, true) : r.refine(state, out, false))) return false;
      if (out.length || state.version !== version) return true;
    }
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) return true;
    if (!ownerQuotas(state, engine.rules, out)) return false;
    return !!out.length || state.version !== version || !hasMatch(state, engine.rules) ||
      matchTemplates(state, engine.rules);
  } finally {
    state.proofCap = previous;
    state.deadlineMs = prevDeadline;
  }
}

interface Trial { state: State; stamp: Uint8Array; next: number }
function advance(engine: Engine, trial: Trial, cap: Cap, end: number, support: boolean) {
  const { state, stamp } = trial;
  while (trial.next <= cap) {
    if (Date.now() >= end) return true;
    const maxClass = trial.next++ as Cap;
    if (maxClass === 2 && !support) {
      const out: Deduction[] = [], v0 = state.version;
      if (!cap2Delta(engine, state, out, end)) return false;
      if (Date.now() >= end) return true;
      if (!out.length && state.version === v0) return true;
      if (!apply(state, out, {})) return false;
    }
    for (;;) {
      if (!propagate(engine, state, { maxClass, explicitSmall: false, deadlineMs: end })) return false;
      if (Date.now() >= end) return true;
      if (state.isComplete()) {
        if (!verify(engine, state.labels())) return false;
        break;
      }
      if (!support || maxClass !== 2 || Date.now() >= end) break;
      const a = candidateSupport(engine, state, end);
      if (a.contradiction || !apply(state, a.marks, {})) return false;
      if (!a.marks.length) break;
    }
    for (let i = 0; i < stamp.length; i++) if (stamp[i] === 255 && state.edge[i]) stamp[i] = maxClass;
  }
  return true;
}

type Outcome = { state: Pick<State, 'edge'>; stamp: Uint8Array };
export function agreement(root: State, pivot: number, a: Outcome, b: Outcome): Deduction | undefined {
  let best: Deduction | undefined;
  for (let edge = 0; edge < root.edge.length; edge++) {
    const value = a.state.edge[edge];
    if (edge === pivot || root.edge[edge] || !value || value !== b.state.edge[edge]) continue;
    const innerCog = newInner();
    innerCog.innerClass = Math.max(a.stamp[edge], b.stamp[edge]) as Cap;
    innerCog.minClass = Math.min(a.stamp[edge], b.stamp[edge]) as Cap;
    const d: Deduction = { edge, value: value as 1 | 2, technique: 'both-ways', tier: 6, innerCog, pivot };
    if (!best || scoreV4(d) < scoreV4(best)) best = d;
  }
  return best;
}

// Conservative accounting for retained COW components and placement catalogs.
function bytes({ state: s, stamp }: Trial) {
  let n = 2048 + stamp.byteLength + s.edge.byteLength + 96 * s.grid.cells;
  for (const c of s.comps.values()) {
    n += 512 + 16 * c.cells.length;
    for (const set of [c.shapes, c.notShapes]) if (set) for (const k of set) n += 96 + 2 * k.length;
    if (c.plc) for (const p of c.plc) n += 192 + 16 * p.cells.length + 2 * p.key.length;
  }
  return n;
}

export function scanCaps(engine: Engine, root: State, order = pivotOrder(engine, root), end = Infinity,
  support = false, ceiling = 32 * 1024 * 1024, canonical = false): Scan {
  const cache = new Map<number, { trial: Trial; size: number }>();
  const rows = new Map<number, Uint8Array>(), stamps = new Map<number, Uint8Array>();
  let used = 0, best: Deduction | undefined;
  let rank: Int32Array | undefined;
  if (canonical) {
    const ranks = pivotOrder(engine, root);
    rank = new Int32Array(root.edge.length).fill(ranks.length);
    for (let i = 0; i < ranks.length; i++) rank[ranks[i]] = i;
  }
  for (const cap of caps) {
    let refutation: Deduction | undefined;
    let bestRank = Infinity;
    for (const pivot of order) {
    if (refutation && rank![pivot] >= bestRank) continue;
    const live: Trial[] = [];
    for (const v of polarities) {
      if (Date.now() >= end) return { timeout: true };
      const key = 2 * pivot + v - 1;
      const saved = cache.get(key);
      let t: Trial;
      if (saved) { cache.delete(key); used -= saved.size; t = saved.trial; }
      else {
        t = { state: root.clone(), stamp: new Uint8Array(root.edge.length).fill(255), next: 0 };
        if (!t.state.setEdge(pivot, v)) continue;
        t.stamp[pivot] = 0;
      }
      if (!advance(engine, t, cap, end, support)) continue;
      if (Date.now() >= end) return { timeout: true };
      live.push(t);
      if (cap === 2) {
        rows.set(key, t.state.edge.slice());
        stamps.set(key, t.stamp);
      } else {
        const size = bytes(t);
        if (used + size <= ceiling) { cache.set(key, { trial: t, size }); used += size; }
      }
    }
    if (!live.length) return { broken: true, failureCap: cap };
    if (live.length === 1 && (!refutation || rank![pivot] < bestRank)) {
      refutation = { technique: 'bifurcation', edge: pivot,
      value: live[0].state.edge[pivot] as 1 | 2, tier: 4 + cap, innerCog: { ...newInner(), innerClass: cap } };
      if (!canonical) return { failureCap: cap, mark: refutation };
      bestRank = rank![pivot];
      if (bestRank === 0) break;
    }
    }
    if (refutation) return { failureCap: cap, mark: refutation };
  }
  // No intersection is even inspected until all three scans have ruled
  // out single-edge refutations. The compact outcomes are immutable here.
  const outcome = (key: number) => ({ state: { edge: rows.get(key)! }, stamp: stamps.get(key)! });
  for (const pivot of order) {
    if (Date.now() >= end) return { timeout: true };
    const d = agreement(root, pivot, outcome(2*pivot), outcome(2*pivot+1));
    if (d && (!best || scoreV4(d) < scoreV4(best) || (scoreV4(d) === scoreV4(best) && pivot < best.pivot!))) best = d;
  }
  return { mark: best, rows };
}

export function solveV4(engine: Engine, opts: LogicalOptions,
  tables: (engine: Engine, s: State, deadline: number, budget: number) => Deduction[]): LogicalResult {
  const end = opts.deadlineMs ?? Infinity;
  const proof: Deduction[] = [];
  const result: LogicalResult = { solved: false, broken: false, steps: [], proof, deductions: 0, maxTier: 0,
    bifurcations: 0, techniques: {}, difficulty: 0, stars: 0, progress: 0, telemetry: { width: 0, cases: 0 } };
  const direct: PropagateOptions = { stepwise: true, steps: result.steps, telemetry: result.telemetry,
    explicitSmall: false, maxClass: 2, deadlineMs: end, accepted: d => proof.push(d) };
  const root = initialState(engine, { ...direct, stepwise: false, propagate: false });
  const finish = (status: LogicalResult['status']) => {
    if (Date.now() >= end) status = 'timeout';
    result.status = status;
    result.rateable = result.solved = status === 'solved';
    result.broken = status === 'broken';
    result.telemetry!.timedOut = status === 'timeout';
    result.progress = root ? 1 - root.unknownCount / Math.max(1, root.edge.length) : 0;
    const high = new Set<string>();
    let peak = 0;
    for (const d of proof) {
      result.deductions++;
      result.maxTier = Math.max(result.maxTier, d.tier);
      const k = d.technique, score = scoreV4(d);
      if (score >= 3.5) high.add(k);
      result.techniques[k] = (result.techniques[k] ?? 0) + 1;
      if (score > peak) {
        peak = score;
        result.driver = d.nestedDepth ? 'nested' : k === 'bifurcation' ? 'bif' + d.innerCog?.innerClass :
          k === 'both-ways' ? 'both' + d.innerCog?.minClass + d.innerCog?.innerClass : k;
      }
    }
    if (result.solved) {
      result.labels = root!.labels();
      result.stars = starsFor(Math.max(1, peak));
      result.difficulty = Math.min(result.stars + 0.45, Math.max(1, peak) + Math.min(0.25, 0.08 * Math.max(0, high.size - 1)));
    }
    return result;
  };
  if (!root) return finish('broken');
  const dlc = engine.rules.some(r => (DLC_RULE_KINDS as readonly string[]).includes(r.kind));
  const leastBatch = (ds: Deduction[]) => {
    const open = ds.filter(d => !root.edge[d.edge]);
    const winner = open.sort((a,b) => scoreV4(a) - scoreV4(b) || a.edge - b.edge)[0];
    if (!winner) return [];
    const seen = new Set<number>();
    // Each table producer returns the projection of a single table.
    return open.filter(d => {
      if (seen.has(d.edge) || d.technique !== winner.technique || scoreV4(d) !== scoreV4(winner)) return false;
      if (d.technique === 'edge-links' && (d.pivot !== winner.pivot ||
          d.linkDepth !== winner.linkDepth || d.linkPasses !== winner.linkPasses)) return false;
      if (d.cases !== winner.cases || d.nestedDepth && d !== winner) return false;
      seen.add(d.edge);
      return true;
    });
  };
  while (Date.now() < end) {
    if (!propagate(engine, root, direct)) return finish('broken');
    if (root.isComplete()) return finish(verify(engine, root.labels()) ? 'solved' : 'broken');
    if (Date.now() >= end) return finish('timeout');
    const support = candidateSupport(engine, root, end);
    if (support.contradiction) return finish('broken');
    if (support.marks.length) {
      for (const d of support.marks) d.blockers = support.blockers;
      if (!apply(root, support.marks, direct)) return finish('broken');
      continue;
    }
    const look = opts.allowLookahead === false ? {} : immediate(engine, root, end);
    if (look.timeout) return finish('timeout');
    if (look.broken) return finish('broken');
    if (look.marks?.length) {
      if (!apply(root, look.marks, direct)) return finish('broken');
      continue;
    }
    if (opts.allowBifurcation === false) return finish('stall');
    if (result.bifurcations >= (opts.maxBifurcations ?? Infinity)) return finish('budget-exceeded');
    const order = pivotOrder(engine, root);
    if (order.length !== root.unknownCount) return finish('incomplete-scan');
    const scan = scanCaps(engine, root, order, end, opts.branchSupport, undefined, true);
    if (scan.timeout || Date.now() >= end) return finish('timeout');
    if (scan.broken) return finish('broken');
    let batch = scan.mark ? [scan.mark] : [];
    if (!batch.length || (scan.mark?.technique === 'both-ways' && !!scan.mark.innerCog?.minClass)) {
      const deferred = batch;
      if (scan.rows?.size !== order.length * 2) return finish('incomplete-scan');
      const links = new EdgeLinks(root);
      for (const [key, edge] of [...scan.rows].sort(([a], [b]) => a - b)) links.record(key >> 1, 1 + (key & 1), { edge }, true);
      let earlierBest = Infinity;
      const deferredScore = deferred.length ? scoreV4(deferred[0]) : Infinity;
      const candidates: Deduction[][] = [];
      const linkCandidate = leastBatch(links.refine(engine, end, true));
      if (Date.now() >= end) return finish('timeout');
      if (linkCandidate.length) {
        candidates.push(linkCandidate);
        earlierBest = Math.min(earlierBest, scoreV4(linkCandidate[0]));
      }
      if (earlierBest > 5.15) {
        const mustBeat = Math.min(earlierBest, deferredScore + 1e-9);
        const regCandidate = leastBatch(regionCases(engine, root, end, undefined, true, true, mustBeat));
        if (Date.now() >= end) return finish('timeout');
        if (regCandidate.length) {
          candidates.push(regCandidate);
          earlierBest = Math.min(earlierBest, scoreV4(regCandidate[0]));
        }
      }
      if (dlc && earlierBest > 5.15) {
        const mustBeat = Math.min(earlierBest, deferredScore + 1e-9);
        const bndCandidate = leastBatch(boundaryCases(engine, root, end, undefined, true, mustBeat));
        if (Date.now() >= end) return finish('timeout');
        if (bndCandidate.length) {
          candidates.push(bndCandidate);
          earlierBest = Math.min(earlierBest, scoreV4(bndCandidate[0]));
        }
      }
      if (deferred.length) candidates.push(deferred);
      batch = candidates.sort((a,b) => scoreV4(a[0]) - scoreV4(b[0]))[0] ?? [];
      (result.telemetry!.choices ??= []).push(candidates.map(ds => ({
        technique: ds[0].technique, edge: ds[0].edge, score: scoreV4(ds[0]),
      })));
      if (!batch.length) {
        const lateStages = [
          () => tables(engine, root, end, 1800),
          () => dlc ? boundaryTable(engine, root, end, undefined, true) : [],
          // The cap scanner can traverse all edges in either direction. The
          // bounded nested search visits only a prefix, so rank its candidates
          // independently by current slack, exits and clue density.
          () => nestedCases(engine, root, end, 84, 3, pivotOrder(engine, root), true),
        ];
        for (const stage of lateStages) {
          batch = leastBatch(stage());
          if (Date.now() >= end) return finish('timeout');
          if (batch.length) break;
        }
      }
    }
    if (!batch.length) return finish('stall');
    if (!scoreV4(batch[0])) return finish('incomplete-scan');
    if (batch[0].technique === 'strip-support') {
      const widths = batch[0].table?.widths ?? [];
      const pair = { maxW: Math.max(batch[0].tableMaxWidth ?? 0, ...widths),
        avgW: widths.reduce((a,b) => a+b, 0) / Math.max(1, widths.length), score: scoreV4(batch[0]) };
      const t = result.telemetry!;
      (t.strips ??= []).push(pair);
      if (!t.peakStrip || t.peakStrip.score < pair.score) t.peakStrip = pair;
    }
    if (!apply(root, batch, direct)) return finish('broken');
    result.bifurcations++;
  }
  return finish('timeout');
}
