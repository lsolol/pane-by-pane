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

/** A single hypothetical round with a whole region as the alternative.
 * No recursive bifurcations. A timeout abandons the entire comparison. */
export function regionCases(engine: Engine, state: State, deadline?: number, scope?: 'match' | 'region' | 'anchor', bounded = false): Deduction[] {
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
  if (!scope) for (const q of engine.puzzle.clues) if (q.type === 'gemini' && g.activeCount <= 64) {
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
  if (scope !== 'region' && engine.rules.some(r => r.kind === 'match' || (r instanceof MeticulousRule && r.isMatch()))) {
    const c = state.compById[state.compIds[0]]!;
    const sizes = [];
    for (let i = c.lo; i <= c.hi; i++) if (g.activeCount % i === 0) sizes.push(i);
    if (sizes.length > 1) {
      const ds = compare(sizes, (s, n) => s.narrow(c, n, n), 'match-cases');
      if (ds.length) return ds;
    }
  }
  if (scope === 'match') return [];
  // If the remaining edges fit one junction, try the local explanation first.
  if (!scope && state.unknownCount <= 4) {
    const local = junctionCases();
    if (local.length) return local;
    budget = 160;
  }
  const lists: number[][][] = [];
  regionOptions(state, engine.rules, [], false, lists, undefined, scope || bounded ? deadline : undefined);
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
  return scope || state.unknownCount <= 4 ? [] : junctionCases();

  function junctionCases(ids?: Set<number>): Deduction[] {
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
        if (ids && (!edges.some(e => ids.has(state.compOf[g.edgeA[e]]) || ids.has(state.compOf[g.edgeB[e]])) ||
            edges.length > 7)) continue;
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
