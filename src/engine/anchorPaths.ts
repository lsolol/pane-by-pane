import { crossingRoutes } from './crossingRoutes.ts';
import { verify, type Engine } from './engine.ts';
import type { State } from './state.ts';
import { WALL } from './state.ts';
import { Rng } from './random.ts';
import { touchesFrameSide } from './rules/dlc.ts';
import type { Labels } from './types.ts';

// Construct disjoint routes to the frame first. A rejected route does not
// imply a wall: all deductions and uniqueness proofs stay in the edge solver.
export function anchorPaths(engine: Engine, state: State, end: number, budget: number): { labels?: Labels; nodes: number } {
  const {
    grid: g,
    puzzle: { clues },
  } = engine;
  const anchors = clues.filter((c) => c.type === 'anchor');
  // Mismatch forbids two separate translated copies. Each symbol therefore
  // needs a connected route through all its occurrences.
  const replicas = clues.filter(c => c.type === 'replicas');
  const routePairs = replicas.length >= 2 && clues.some(c => c.type === 'mismatch') &&
    clues.every(c => c.type === 'replicas' || c.type === 'mismatch');
  const separate = routePairs || clues.some((c) => c.type === 'solitude');
  if (
    (!routePairs && anchors.length < 2) ||
    g.activeCount > 200 ||
    !routePairs && clues.some((c) => !['anchor', 'solitude', 'crossbridge'].includes(c.type))
  )
    return { nodes: 0 };
  const crossing = crossingRoutes(engine, end, budget);
  if (crossing.labels) return crossing;
  const ids = state.compIds.slice(),
    rng = new Rng(4021);
  const adj = Array.from({ length: g.cells }, () => [] as number[]);
  const incompatible = adj.map(() => [] as number[]);
  for (let e = 0; e < g.edges; e++) {
    const a = state.compOf[g.edgeA[e]],
      b = state.compOf[g.edgeB[e]];
    if (a === b) continue;
    const list = state.edge[e] === WALL ? incompatible : adj;
    if (!list[a].includes(b)) {
      list[a].push(b);
      list[b].push(a);
    }
  }
  const owners = new Int32Array(g.cells);
  // With Solitude each clue needs its own region. Otherwise first try
  // grouping anchors by target side. Verification rejects any disconnected
  // group, including groups that reached different parts of the frame.
  const goals = anchors.map((a, i) => {
    const id = state.compOf[a.cell];
    const color = 1 + (separate ? i : ['up', 'down', 'left', 'right'].indexOf(a.side));
    owners[id] = color;
    return {
      id,
      color,
      targets: ids.filter((j) => state.compById[j]!.cells.some((c) => touchesFrameSide(g, c, a.side))),
    };
  });
  let found: Labels | undefined;
  let work = crossing.nodes;
  function allowed(id: number, color: number) {
    if (owners[id] && owners[id] !== color) return false;
    for (const v of incompatible[id]) if (owners[v] === color) return false;
    return true;
  }
  if (routePairs) {
    const terminals = new Map<number, number[]>();
    for (const {symbol, cell} of replicas) {
      const group = terminals.get(symbol) ?? [];
      group.push(state.compOf[cell]);
      terminals.set(symbol, group);
    }
    let color = 0;
    for (const group of terminals.values()) {
      if (group.length > 2) return { nodes: 0 };
      color++;
      for (const c of group) owners[c] = color;
      if (group.length === 2) goals.push({ id: group[0], color, targets: [group[1]] });
    }
  }
  function finish() {
    const saved = owners.slice();
    if (separate) {
      let changed = true;
      while (changed) {
        changed = false;
        for (const c of rng.shuffle(ids))
          if (!owners[c]) {
            for (const v of rng.shuffle(adj[c]))
              if (owners[v] && allowed(c, owners[v])) {
                owners[c] = owners[v];
                changed = true;
                break;
              }
          }
      }
    }
    const labels = new Int32Array(g.cells).fill(-1),
      dense = new Map<number, number>();
    for (let i = 0; i < g.cells; i++)
      if (g.active[i]) {
        const c = state.compOf[i],
          id = owners[c] || -c - 1;
        if (!dense.has(id)) dense.set(id, dense.size);
        labels[i] = dense.get(id)!;
      }
    owners.set(saved);
    if (verify(engine, labels)) found = labels;
  }
  const order = goals.map((_, i) => i);
  const dist = new Int32Array(g.cells),
    q = new Int32Array(g.cells),
    at = goals.map((g) => g.id);
  const seen = new Int32Array(g.cells);
  // Penalize shared bottlenecks, then reroute one terminal at a time.
  // The temporary overlaps are search costs only, never deductions.
  if (separate) {
    const use = new Int32Array(g.cells), price = new Float64Array(g.cells);
    const cost = new Float64Array(g.cells), parent = new Int32Array(g.cells);
    const pending = new Uint8Array(g.cells);
    const routes = goals.map(() => [] as number[]);
    const fixed = owners.slice();
    for (let round = 0; round < 800 && !found && work < budget && Date.now() < end; round++) {
      if (round % 80 === 0) price.fill(0);
      const penalty = 2 + round % 16;
      for (const i of rng.shuffle(order)) {
        if (++work > budget) break;
        const { id, color, targets } = goals[i];
        for (const v of routes[i]) use[v]--;
        routes[i].length = 0;
        cost.fill(Infinity);
        cost[id] = 0;
        pending.fill(0);
        pending[id] = 1;
        q[0] = id;
        let head = 0, tail = 1;
        while (head < tail) {
          const u = q[head++ % q.length];
          pending[u] = 0;
          for (const v of adj[u]) {
            if (!allowed(v, color)) continue;
            const d = cost[u] + 1 + price[v] + use[v] * penalty;
            if (d >= cost[v]) continue;
            cost[v] = d;
            parent[v] = u;
            if (!pending[v]) {
              pending[v] = 1;
              q[tail++ % q.length] = v;
            }
          }
        }
        let target = -1;
        for (const v of targets) if (isFinite(cost[v]) && (target < 0 || cost[v] < cost[target])) target = v;
        if (target < 0) return { nodes: work };
        for (let v = target; v !== id; v = parent[v]) {
          routes[i].push(v);
          use[v]++;
        }
      }
      if (work > budget) break;
      let clashes = 0;
      for (const v of ids) if (use[v] > 1) {
        price[v] += use[v] - 1;
        clashes++;
      }
      if (!clashes) {
        routes.forEach((route, i) => { for (const v of route) owners[v] = goals[i].color; });
        finish();
        owners.set(fixed);
      }
      for (const a of adj) rng.shuffle(a);
    }
  }
  let stamp = 0,
    nodes = 0,
    attempt = 0;
  function search() {
    if (++nodes > 1500 || work >= budget || Date.now() >= end) return;
    work++;
    let best: number[] | undefined,
      chosen = 0,
      far = 0;
    for (const i of order) {
      const { color, targets } = goals[i];
      dist.fill(-1);
      let n = 0;
      for (const c of targets)
        if (allowed(c, color)) {
          dist[c] = 0;
          q[n++] = c;
        }
      if (!separate) {
        // Connect each terminal to the part already attached to its frame.
        for (let j = 0; j < n; j++) {
          const c = q[j];
          if (owners[c] !== color) continue;
          for (const b of adj[c])
            if (owners[b] === color && dist[b] < 0) {
              dist[b] = 0;
              q[n++] = b;
            }
        }
      }
      // Flood from the goals, excluding the interior of the current route.
      for (let j = 0; j < n; j++) {
        const a = q[j];
        for (const b of adj[a])
          if (dist[b] < 0 && allowed(b, color) && (!owners[b] || b === at[i] || !separate)) {
            dist[b] = owners[a] === color && dist[a] === 0 && owners[b] === color ? 0 : dist[a] + 1;
            if (b !== at[i] || dist[b] === 0) q[n++] = b;
          }
      }
      const d = dist[at[i]];
      if (d === 0 || (routePairs && d === 1)) continue;
      if (d < 0) return;
      const options: number[] = [];
      if (separate) {
        for (const v of adj[at[i]]) if (!owners[v] && dist[v] >= 0) options.push(v);
      } else {
        stamp++;
        q[0] = at[i];
        seen[at[i]] = stamp;
        let m = 1;
        for (let k = 0; k < m; k++)
          for (const v of adj[q[k]])
            if (seen[v] !== stamp && dist[v] >= 0) {
              seen[v] = stamp;
              if (owners[v] === color) q[m++] = v;
              else if (!owners[v]) options.push(v);
            }
      }
      if (!options.length) return;
      if (
        !best ||
        options.length < best.length ||
        (attempt % 2 === 0 && options.length === best.length && d > far)
      ) {
        chosen = i;
        far = d;
        best = rng.shuffle(options);
        if (attempt % 4) best.sort((a, b) => dist[a] - dist[b]);
      }
    }
    if (!best) {
      finish();
      return;
    }
    for (const v of best) {
      const prev = at[chosen];
      at[chosen] = v;
      owners[v] = goals[chosen].color;
      search();
      owners[v] = 0;
      at[chosen] = prev;
      if (found || nodes >= 1500 || work >= budget || Date.now() >= end) return;
    }
  }
  for (; attempt < 100 && work < budget && Date.now() < end && !found; attempt++) {
    nodes = 0;
    rng.shuffle(order);
    for (const a of adj) rng.shuffle(a);
    search();
  }
  return { labels: found, nodes: work };
}
