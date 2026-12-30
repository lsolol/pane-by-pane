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
  if (g.cells > 200) return;
  const pairs = clues.some(c => c.type === 'mismatch') &&
    clues.every(c => c.type === 'mismatch' || c.type === 'replicas');
  const anchors = clues.some(c => c.type === 'solitude') &&
    clues.every(c => c.type === 'solitude' || c.type === 'anchor' || c.type === 'crossbridge');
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
  // Block only vertices adjacent to an earlier vertex on the same
  // route. Keep the tip open until we commit its successor.
  const blocked = goals.map(() => new Uint8Array(g.cells));
  // Each recursive level consumes one free component. Keep its selected
  // first steps separate while reusing the BFS queue for every goal.
  const steps = Array.from({ length: ids.length + 1 }, () => new Int32Array(g.cells));
  const bridges = !!g.extraEdges?.length;
  function visit(free: number) {
    if (nodes >= budget || Date.now() >= end) { stopped = true; return; }

    if (!bridges) nodes++;
    const choices = steps[free];
    let best = Infinity, next: Goal | undefined, nChoices = 0, need = 0;
    for (let j = 0; j < goals.length; j++) {
      const goal = goals[j], block = blocked[j];
      const { tip, target } = goal;
      if (target[tip]) continue;
      let count = 1, distance = -1;
      queue[0] = tip;
      seen[tip] = ++stamp;
      dist[tip] = 0;
      let options = 0;
      for (let i = 0; i < count && distance < 0; i++) {
        const a = queue[i];
        const neighbors = adj[a];
        neighbor: for (let k = 0; k < neighbors.length; k++) {
          const b = neighbors[k];
          if (seen[b] === stamp || owner[b] || block[b] || (reserved[b] && reserved[b] !== goal.owner)) continue;
          const excluded = walls[b];
          for (let w = 0; w < excluded.length; w++) if (owner[excluded[w]] === goal.owner) continue neighbor;
          if (!i) options++;
          seen[b] = stamp;
          queue[count++] = b;
          dist[b] = dist[a] + 1;
          if (target[b]) distance = dist[b];
        }
      }
      // Each further step consumes a distinct unused component. The BFS
      // ignores collisions between future paths and is only a lower bound.
      if (distance < 0 || (need += distance) > free) return;
      const score = bridges ? -tip : options * 1000 - distance;
      if (score < best) {
        best = score;
        next = goal;
        nChoices = options;
        for (let k = 0; k < options; k++) choices[k] = queue[k + 1];
      }
    }
    // Like the main solver, charge viable states after propagation.
    // A forced continuation does not make a new branching decision.
    if (bridges && (!next || nChoices > 1)) nodes++;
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
    const block = blocked[next.owner - 1];
    for (const w of adj[old]) block[w]++;
    for (let i = 0; i < nChoices; i++) {
      const v = choices[i];
      owner[v] = next.owner;
      next.tip = v;
      visit(free - 1);
      owner[v] = 0;
      next.tip = old;
      if (stopped) return;
    }
    for (const w of adj[old]) block[w]--;
  }
  visit(ids.length - goals.length);
  return { nodes, exhausted: !stopped && Date.now() < end };
}
