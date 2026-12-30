import { propagate, verify, type Engine } from './engine.ts';
import { JOIN, WALL, type State } from './state.ts';
import type { Labels } from './types.ts';

type Order = 'sample' | 'scan' | 'growth' | 'full' | 'degree' | 'probe' | 'deep';

export function proofOrder(engine: Engine): Order | undefined {
  const kinds = new Set<string>(engine.puzzle.clues.map(c => c.type));
  const has = (k: string) => kinds.has(k);
  if (has('meticulous') && has('replicas') && kinds.size === 2 && engine.grid.activeCount <= 32)
    return 'sample';
  if (has('loopy') && has('bricky') && has('replicas')) return 'sample';
  if (
    has('sectioned') &&
    has('compass') &&
    kinds.size === 2 &&
    engine.puzzle.clues.some((c) => c.type === 'sectioned' && c.count === 2)
  )
    return 'probe';
  if (has('meticulous') && has('gemini') && has('areaAffinity') && kinds.size === 3) return 'full';
  if (has('balance') && has('watchtower')) return engine.grid.activeCount <= 64 ? 'probe' : 'full';
  if (has('loopy') && has('calipers') && has('bricky')) return 'probe';
  if (has('bricky') && has('sizeSeparation') && has('areaNumber')) return 'growth';
  if (has('etchedPrecision') && kinds.size === 2) {
    if (has('fenceShape')) return 'scan';
    if (has('boxy') || has('etchedBoxy') || (has('compass') && engine.grid.activeCount <= 40)) return 'growth';
  }
  if (has('rose') && has('replicas') && kinds.size === 2) return 'growth';
  if (has('rose') && has('crossbridge') && has('areaNumber')) return 'full';
  if (has('sectioned') && has('crossbridge') && kinds.size === 2) return 'probe';
  if (has('match') && !has('replicas')) return 'growth';
  if (has('compass') && has('gemini') && has('meticulous')) return 'full';
  if (has('submatch') && has('compass') && !has('sectioned')) return 'growth';
  if (has('replicas') && has('boxy')) return 'scan';
  if (has('balloon') && has('nonBoxy') && !has('anchor')) return 'probe';
  if (has('replicas') && (has('sectioned') || (has('shapeBank') && has('meticulous')))) return 'degree';
  if (has('areaNumber') && has('solitude') && has('crossbridge')) return 'growth';
  if (has('areaNumber') && has('sizeSeparation') && has('etchedBoxy')) return 'deep';
  if ((has('areaAffinity') && kinds.size === 1) || (has('balance') && has('anchor')) ||
      (has('etchedPrecision') && has('sizeSeparation'))) return 'probe';
}

// Exhaustive binary search on a private root. A cutoff leaves the caller's
// original search intact. Witness labels affect only the order of the two values.
/** `accept` must deduplicate partitions because probing can revisit the same solution. */
export function proofSearch(engine: Engine, root: State, order: Order, end: number, budget: number,
  prefer: Labels | undefined, accept: (labels: Labels) => boolean, afterWitness?:number) {
  const g = engine.grid, stack = [root.clone()];
  const probe = order === 'sample' || order === 'probe' || order === 'deep';
  const small = order !== 'scan' && order !== 'full' && order !== 'deep';
  const degree = new Int32Array(g.cells);
  const activity=new Float64Array(g.edges)
  let nodes = 0;
  const stopped = () => nodes >= budget || Date.now() >= end;
  function child(s: State, edge: number, value: typeof JOIN | typeof WALL) {
    nodes++;
    const c = s.clone();
    if (!c.setEdge(edge, value) || !propagate(engine, c, { small })) return;
    if (c.isComplete()) {
      const labels = c.labels();
      if (!verify(engine, labels)) return;
      // Once a verified partition is retained, the discovery reserve
      // can be spent finishing the current proof without a restart.
      if(afterWitness!==undefined) end=afterWitness;
      prefer ??= labels;
      done = accept(labels);
    }
    return c;
  }
  let done = false;
  search: while (stack.length) {
    if (stopped()) return { nodes, exhausted: false };
    let s = stack.pop()!;
    if (s.isComplete()) {
      const labels = s.labels();
      if (verify(engine, labels) && accept(labels)) return { nodes, exhausted: false };
      continue;
    }
    let pivot = -1, best = -Infinity;
    if (order === 'scan') pivot = s.edge.indexOf(0);
    else if (!probe) {
      degree.fill(0);
      for (let i = 0; i < g.edges; i++) if (!s.edge[i]) {
        degree[s.compOf[g.edgeA[i]]]++;
        degree[s.compOf[g.edgeB[i]]]++;
      }
      for (let i = 0; i < g.edges; i++) if (!s.edge[i]) {
        const a = s.comp(g.edgeA[i]), b = s.comp(g.edgeB[i]);
        const x = degree[a.id], y = degree[b.id];
        const score = (order === 'degree' ? -1000 * Math.min(x, y) : 100 * (a.cells.length + b.cells.length)) - x - y;
        if (score > best) { best = score; pivot = i; }
      }
    }
    // A bounded shortlist still branches on both values. Scores
    // affect only the order of future trials, never feasibility.
    let tried = 0;
    const candidates: number[] = [];
    if (order === 'sample') {
      for (let i = 0; i < g.edges; i++) if (!s.edge[i]) candidates.push(i);
      candidates.sort((a, b) => activity[b] - activity[a]);
    }
    let changed = false;
    let pair: [State, State] | undefined;
    for (let k = 0; k < (candidates.length||g.edges); k++) {
      const i=candidates[k]??k
      if (s.edge[i] || (!probe && i !== pivot)) continue;
      if (stopped()) return { nodes, exhausted: false };
      // LIFO pops b first when both children are pushed in [a, b] order.
      const wallFirst = !prefer || prefer[g.edgeA[i]] !== prefer[g.edgeB[i]];
      const a = child(s, i, wallFirst ? JOIN : WALL);
      if (done) break search;
      if (stopped()) return { nodes, exhausted: false };
      const b = child(s, i, wallFirst ? WALL : JOIN);
      if (done) break search;
      if (!a || !b) {
        activity[i]+=64
        const only = a ?? b;
        if (!only) continue search;
        s = only;
        changed = true;
        if (!probe) break;
        continue;
      }
      if (!probe) { pair = [a, b]; break; }
      // Every completion belongs to one child. Intersect only settled
      // values, then discard all cached splits if the parent changed.
      const n = s.unknownCount;
      for (let j = 0; j < g.edges; j++) {
        const v = a.edge[j];
        if (!s.edge[j] && (v === JOIN || v === WALL) && v === b.edge[j] && !s.setEdge(j, v)) continue search;
      }
      if (s.unknownCount !== n) {
        if (!propagate(engine, s)) continue search;
        changed = true;
      }
      const score = (n - a.unknownCount) * (n - b.unknownCount);
      if (score > best) { best = score; pair = [a, b]; }
      if (order === 'sample') {
        activity[i] = 0.8 * activity[i] + 0.2 * score;
        if (++tried >= 12) break;
      }
    }
    if (changed) stack.push(s);
    else if (pair) {
      for (const c of pair) if (!c.isComplete()) stack.push(c);
    } else throw Error('Incomplete state without a pivot');
  }
  return { nodes, exhausted: !done && Date.now()<end };
}
