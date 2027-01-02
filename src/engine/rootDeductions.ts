import type { Deduction } from './rules/rule.ts';
import { MeticulousRule } from './rules/dlc.ts';
import { pairedOutlines } from './rules/pairedOutlines.ts';
import { regionOptions } from './rules/regionOptions.ts';
import { matchPairSupport } from './rules/matchTemplate.ts';
import { propagate, verify, type Engine } from './engine.ts';
import { JOIN, WALL, type State } from './state.ts';
import { coverSupport } from './cover.ts';

// Empty support also denotes an incomplete inventory. Only apply proven marks.
export function selectiveRoot(engine: Engine, state: State, end: number): boolean {
  const clues = engine.puzzle.clues;
  const kinds = new Set(clues.map(c => c.type));
  const max = clues.find(c => c.type === 'range')?.max ?? Infinity;
  const run = (ms: number, scope?: 'match' | 'region' | 'anchor') => {
    const deadline = Math.min(end, Date.now() + ms);
    if (state.isComplete() || Date.now() >= deadline) return true;
    const marks = scope ? regionCases(engine, state, deadline, scope) : coverSupport(engine, state, deadline);
    if (!marks.length) return true;
    for (const { edge, value } of marks) if (!state.setEdge(edge, value)) return false;
    return propagate(engine, state, { small: false });
  };
  if (kinds.has('solitude') && kinds.has('boxy') && kinds.has('calipers') && !run(180)) return false;
  if (max <= 4 && kinds.has('meticulous') && kinds.has('mismatch') && !run(120)) return false;
  if (kinds.has('match') && kinds.has('replicas') && !run(450, 'match')) return false;
  if (max <= 6 && kinds.has('balance') && !run(250, 'region')) return false;
  return !kinds.has('anchor') || state.unknownCount > 64 || run(200, 'anchor');
}

export function caseScoreV4({ technique: k, cases: n = 0 }: Deduction): number {
  if (k === 'junction-cases') {
    if (n <= 4) return 5.15;
    if (n <= 16) return 5.20 + 0.25 * (n - 5) / 11;
    return n >= 64 ? 6.15 : 5.60 + 0.55 * (n - 17) / 47;
  }
  const min = k === 'match-cases' ? 2 : 4;
  if (n <= min) return min === 2 ? 5.20 : 5.15;
  if (n <= 16) return 5.25 + 0.20 * (n - min - 1) / (15 - min);
  return 5.60 + 0.65 * Math.min(1, (n - 17) / 47);
}

/** A single hypothetical round with a whole region as the alternative.
 * No recursive bifurcations. A timeout abandons the entire comparison. */
export function regionCases(engine: Engine, state: State, deadline?: number, scope?: 'match' | 'region' | 'anchor', bounded = false, v4 = false, stopAtScore = Infinity): Deduction[] {
  if (v4 && stopAtScore <= 5.15) return [];
  const g = state.grid;
  let budget = 160;
  let best: Deduction[] = [];
  const limit = () => Math.min(stopAtScore, best.length ? caseScoreV4(best[0]) : Infinity);
  function keep(ds: Deduction[]) {
    if (!v4) return true;
    if (!best.length || caseScoreV4(ds[0]) < caseScoreV4(best[0])) best = ds;
    return caseScoreV4(best[0]) === 5.15;
  }
  function compare<T>(choices: T[], apply: (s: State, choice: T) => boolean, technique: string): Deduction[] {
    let common: Uint8Array | undefined;
    const areaCases: Deduction['areaCases'] = [];
    budget -= choices.length;
    if (budget < 0) return [];
    const propOpts = technique === 'match-cases'
      ? { failure: undefined as { rule?: string; cell?: number } | undefined, deadlineMs: deadline }
      : { explicitSmall: v4 ? false : undefined, settledRef: { count: 0 }, deadlineMs: deadline };
    for (const choice of choices) {
      if (deadline !== undefined && Date.now() >= deadline) return [];
      const s = state.clone();
      const failure: { rule?: string; cell?: number } = {};
      let viable = apply(s, choice) && propagate(engine, s, technique === 'match-cases' ? { failure, deadlineMs: deadline } : propOpts)
        && (!s.isComplete() || verify(engine, s.labels()));
      if (deadline !== undefined && Date.now() >= deadline) return [];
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
              if (trial.setEdge(e, v) && propagate(engine, trial, { explicitSmall: v4 ? false : undefined, settledRef: { count: 0 }, deadlineMs: deadline })
                  && (!trial.isComplete() || verify(engine, trial.labels()))) {
                if (deadline !== undefined && Date.now() >= deadline) return [];
                continue;
              }
              if (deadline !== undefined && Date.now() >= deadline) return [];
              viable = s.setEdge(e, v === JOIN ? WALL : JOIN) &&
                propagate(engine, s, { explicitSmall: v4 ? false : undefined, settledRef: { count: 0 }, failure, deadlineMs: deadline });
              if (deadline !== undefined && Date.now() >= deadline) return [];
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
      result.push({ edge: i, value: common[i] as 1 | 2, tier: 6, technique, cases: choices.length, ...(areaCases.length ? { areaCases } : {}) });
    }
    return result;
  }
  if (scope === 'anchor') {
    const ids = new Set<number>();
    for (const q of engine.puzzle.clues) if (q.type === 'anchor') {
      const comp = state.comp(q.cell);
      let exits = 0;
      for (const c of comp.cells) for (const edge of g.adjEdge[c]) if (!state.edge[edge]) exits++;
      if (exits && exits <= 6) ids.add(comp.id);
    }
    return ids.size ? junctionCases(ids) : [];
  }
  const meticulous = engine.rules.find(r => r instanceof MeticulousRule) as MeticulousRule | undefined;
  if (!scope) for (const q of engine.puzzle.clues) if (q.type === 'gemini' && g.activeCount <= 64) {
    if (deadline !== undefined && Date.now() >= deadline) return [];
    const { a, b } = q.edge;
    if ((state.isClosed(state.comp(a)) && state.isClosed(state.comp(b))) ||
        (!meticulous && (state.isClosed(state.comp(a)) || state.comp(a).cells.length + state.comp(b).cells.length < 5))) continue;
    const pairs = pairedOutlines(state, a, b, Math.min(deadline ?? Infinity, Date.now() + 100), meticulous?.etchedMask());
    if (!pairs?.length || pairs.length > budget) continue;
    if (v4 && caseScoreV4({ technique: 'region-cases', cases: pairs.length } as Deduction) >= limit()) continue;
    const ds = compare(pairs, (s, pair) => {
      for (const cells of pair) for (const c of cells) for (let j = 0; j < g.adj[c].length; j++) {
        if (!s.setEdge(g.adjEdge[c][j], cells.includes(g.adj[c][j]) ? JOIN : WALL)) return false;
      }
      return true;
    }, 'region-cases');
    if (deadline !== undefined && Date.now() >= deadline) return [];
    if (ds.length && keep(ds)) return ds;
  }
  if (scope !== 'region' && engine.rules.some(r => r.kind === 'match' || (r instanceof MeticulousRule && r.isMatch()))) {
    const c = state.compById[state.compIds[0]]!;
    const sizes = [];
    for (let i = c.lo; i <= c.hi; i++) if (g.activeCount % i === 0) sizes.push(i);
    if (sizes.length > 1 && (!v4 || caseScoreV4({ technique: 'match-cases', cases: sizes.length } as Deduction) < limit())) {
      const ds = compare(sizes, (s, n) => s.narrow(c, n, n), 'match-cases');
      if (deadline !== undefined && Date.now() >= deadline) return [];
      if (ds.length && keep(ds)) return ds;
    }
  }
  if (scope === 'match') return best;
  // If the remaining edges fit one junction, try the local explanation first.
  if (!scope && state.unknownCount <= 4) {
    const local = junctionCases();
    if (deadline !== undefined && Date.now() >= deadline) return [];
    if (local.length && keep(local)) return local;
    budget = 160;
  }
  const lists: number[][][] = [];
  regionOptions(state, engine.rules, [], false, lists, undefined, scope || bounded ? deadline : undefined);
  if (deadline !== undefined && Date.now() >= deadline) return [];
  lists.sort((a, b) => a.length - b.length);
  const inside = new Int32Array(g.cells);
  let stamp = 0;
  for (const options of lists) {
    if (deadline !== undefined && Date.now() >= deadline) return [];
    if (options.length > budget) break;
    if (v4 && caseScoreV4({ technique: 'region-cases', cases: options.length } as Deduction) >= limit()) break;
    const ds = compare(options, (s, cells) => {
      stamp++;
      for (const c of cells) inside[c] = stamp;
      for (const c of cells) for (let j = 0; j < g.adj[c].length; j++) {
        if (!s.setEdge(g.adjEdge[c][j], inside[g.adj[c][j]] === stamp ? JOIN : WALL)) return false;
      }
      return true;
    }, 'region-cases');
    if (deadline !== undefined && Date.now() >= deadline) return [];
    if (ds.length && keep(ds)) return ds;
  }
  if (v4 && 5.15 >= limit()) return best;
  const local = scope || state.unknownCount <= 4 ? [] : junctionCases();
  if (deadline !== undefined && Date.now() >= deadline) return [];
  if (local.length && keep(local)) return local;
  return best;

  function junctionCases(ids?: Set<number>): Deduction[] {
    // One junction or two adjacent junctions. The largest patch has seven
    // internal edges. Each pattern gets direct propagation, never another split.
    for (const [w, h] of [[2, 2], [3, 2], [2, 3]]) {
      if (w * h > 4 && g.activeCount > 64) break;
      if (w === 2 && h === 2) budget = 420;
      if (w === 3) budget = 1800;
      for (let y = 0; y <= g.h - h; y++) for (let x = 0; x <= g.w - w; x++) {
        if (deadline !== undefined && Date.now() >= deadline) return [];
        const edges: number[] = [];
        for (let row = y; row < y + h; row++) for (let col = x; col < x + w; col++) {
          const c = row * g.w + col;
          for (let j = 0; j < g.adj[c].length; j++) {
            const b = g.adj[c][j], e = g.adjEdge[c][j];
            if (b > c && b % g.w < x + w && Math.floor(b / g.w) < y + h && !state.edge[e]) edges.push(e);
          }
        }
        if (ids && (!edges.some(e => ids.has(state.compOf[g.edgeA[e]]) || ids.has(state.compOf[g.edgeB[e]])) ||
            edges.length > 7)) continue;
        if (edges.length < w * h - 2) continue;
        const count = 1 << edges.length;
        if (v4 && caseScoreV4({ technique: 'junction-cases', cases: count } as Deduction) >= limit()) continue;
        if (budget < count || (deadline !== undefined && Date.now() >= deadline)) return [];
        const ds = compare(Array.from({ length: count }, (_, i) => i),
          (s, mask) => edges.every((e, i) => s.setEdge(e, mask & (1 << i) ? WALL : JOIN)), 'junction-cases');
        if (deadline !== undefined && Date.now() >= deadline) return [];
        if (ds.length && keep(ds)) return ds;
      }
    }
    return [];
  }
}
