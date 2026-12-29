import type { Engine } from './engine.ts';
import { propagate } from './engine.ts';
import { proofSearch } from './proofSearch.ts';
import { touchesFrameSide } from './rules/dlc.ts';
import { JOIN, WALL, type State } from './state.ts';
import type { Labels } from './types.ts';

interface Goal {
  owner: number;
  tip: number;
  target: Uint8Array;
}

/**
 * Solitude separates the anchors. Mismatch makes two occurrences of
 * the same Replica inseparable (translated copies would be congruent).
 * In either case every solution contains vertex-disjoint routes between
 * terminals. Only the routes are enumerated here. At each leaf, complete
 * all remaining cells and edges with ordinary binary search.
 */
export function routeProof(engine: Engine, root: State, end: number, budget: number,
  prefer: Labels | undefined, accept: (labels: Labels) => boolean) {
  const g = engine.grid, clues = engine.puzzle.clues;
  if (g.cells > 200 || g.extraEdges?.length) return;
  const pairs = clues.some(c => c.type === 'mismatch') &&
    clues.every(c => c.type === 'mismatch' || c.type === 'replicas');
  const anchors = clues.some(c => c.type === 'solitude') &&
    clues.every(c => c.type === 'solitude' || c.type === 'anchor');
  if (!pairs && !anchors) return;

  const ids = root.compIds;
  const owner = new Int32Array(g.cells), reserved = new Int32Array(g.cells);
  const goals: Goal[] = [];
  function add(tip: number, hit: (id: number) => boolean, other = tip) {
    if (owner[tip] || reserved[tip] || owner[other] || reserved[other]) return false;
    const target = new Uint8Array(g.cells);
    for (const id of ids) if (hit(id)) target[id] = 1;
    const color = goals.length + 1;
    owner[tip] = reserved[other] = color;
    goals.push({ owner: color, tip, target });
    return true;
  }
  if (pairs) {
    const groups = new Map<number, number[]>();
    for (const c of clues) if (c.type === 'replicas') {
      const list = groups.get(c.symbol) ?? [];
      list.push(root.compOf[c.cell]);
      groups.set(c.symbol, list);
    }
    for (const group of groups.values()) {
      const [a, b] = group;
      if (group.length !== 2 || !add(a, id => id === b, b)) return;
    }
  } else {
    for (const c of clues) if (c.type === 'anchor' &&
      !add(root.compOf[c.cell], id => root.compById[id]!.cells.some(i => touchesFrameSide(g, i, c.side)))) return;
  }
  if (goals.length < 2) return;

  const adj = Array.from({ length: g.cells }, () => [] as number[]);
  const walls = adj.map(() => [] as number[]);
  for (let j = 0; j < g.edges; j++) {
    const a = root.compOf[g.edgeA[j]], b = root.compOf[g.edgeB[j]];
    const list = root.edge[j] === WALL ? walls : adj;
    if (a !== b && !list[a].includes(b)) { list[a].push(b); list[b].push(a); }
  }
  const queue = new Int32Array(g.cells), seen = new Int32Array(g.cells), dist = new Int32Array(g.cells);
  let nodes = 0, stamp = 0, stopped = false;
  function allowed(v: number, goal: Goal) {
    if (owner[v] || (reserved[v] && reserved[v] !== goal.owner)) return false;
    for (const w of walls[v]) if (owner[w] === goal.owner) return false;
    // Within each final region choose a shortest path. A chord to any
    // earlier vertex would shorten it, so such a path never needs a chord.
    for (const w of adj[v]) if (w !== goal.tip && owner[w] === goal.owner) return false;
    return true;
  }
  function visit(free: number) {
    if (nodes >= budget || Date.now() >= end) { stopped = true; return; }
    nodes++;
    let best = Infinity, next: Goal | undefined, choices: number[] = [], need = 0;
    for (const goal of goals) {
      const { tip, target } = goal;
      if (target[tip]) continue;
      let count = 1, distance = -1;
      queue[0] = tip;
      seen[tip] = ++stamp;
      dist[tip] = 0;
      const options: number[] = [];
      for (let i = 0; i < count && distance < 0; i++) {
        const a = queue[i];
        for (const b of adj[a]) {
          if (seen[b] === stamp || !allowed(b, goal)) continue;
          if (!i) options.push(b);
          seen[b] = stamp;
          queue[count++] = b;
          dist[b] = dist[a] + 1;
          if (target[b]) distance = dist[b];
        }
      }
      // Each further step consumes a distinct unused component. The BFS
      // ignores collisions between future paths and is only a lower bound.
      if (distance < 0 || (need += distance) > free) return;
      const score = options.length * 1000 - distance;
      if (score < best) { best = score; next = goal; choices = options; }
    }
    if (!next) {
      const state = root.clone();
      for (let j = 0; j < g.edges; j++) {
        const a = owner[root.compOf[g.edgeA[j]]], b = owner[root.compOf[g.edgeB[j]]];
        if (a && b && !state.setEdge(j, a === b ? JOIN : WALL)) return;
      }
      if (!propagate(engine, state)) return;
      const result = proofSearch(engine, state, 'growth', end, budget - nodes, prefer, accept);
      nodes += result.nodes;
      if (!result.exhausted) stopped = true;
      return;
    }
    const old = next.tip;
    for (const v of choices) {
      owner[v] = next.owner;
      next.tip = v;
      visit(free - 1);
      owner[v] = 0;
      next.tip = old;
      if (stopped) return;
    }
  }
  visit(ids.length - goals.length);
  return { nodes, exhausted: !stopped };
}
