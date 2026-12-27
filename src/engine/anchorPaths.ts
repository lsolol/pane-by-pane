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
  const separate = clues.some((c) => c.type === 'solitude');
  if (
    anchors.length < 2 ||
    g.activeCount > 200 ||
    clues.some((c) => !['anchor', 'solitude', 'crossbridge'].includes(c.type))
  )
    return { nodes: 0 };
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
  let work = 0;
  function allowed(id: number, color: number) {
    if (owners[id] && owners[id] !== color) return false;
    for (const v of incompatible[id]) if (owners[v] === color) return false;
    return true;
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
      if (d === 0) continue;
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
