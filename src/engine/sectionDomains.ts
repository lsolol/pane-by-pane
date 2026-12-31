import { connected, cutoff } from './sectionCover.ts';
import { materialSections } from './rules/dlc.ts';
import { regionKey } from './shape.ts';
import { WALL, type State } from './state.ts';

// A maximal material section includes all adjacent cells of the same
// color and material. A row therefore reserves its interior and excludes
// its same-material fringe. Different sections need not share a box.
export function sectionDomains(root: State, seeds: number[], etched: Uint8Array,
  match: boolean, tick: () => void, ports?: number[][], symbols?: Int32Array) {
  const g = root.grid, n = g.cells, idx = root.compOf;
  const active = Array.from(g.active.keys()).filter(i => g.active[i]);
  const islands = materialSections(g, active, etched);
  const size = new Int32Array(n);
  for (const cells of islands) for (const a of cells) size[a] = cells.length;
  const max = Math.min(5, Math.max(...seeds.map(a => size[a])));
  const same = g.adj.map((list, a) => list.filter(b => etched[a] === etched[b]));
  const inside = new Uint8Array(n);
  interface Row { cells: number[]; fringe: number[]; shape: number; exits: number[] }
  const catalog: Row[] = [];
  const rows = Array.from({ length: n }, () => [] as Row[]);
  const shapes = new Map<string, number>();
  function add(cells: number[]) {
    tick();
    for (const a of cells) inside[a] = 1;
    const fringe: number[] = [];
    let ok = true;
    for (const a of cells) {
      for (const b of same[a]) if (!inside[b]) fringe.push(idx[b]);
      for (let j = 0; j < g.adj[a].length; j++)
        if (inside[g.adj[a][j]] && root.edge[g.adjEdge[a][j]] === WALL) ok = false;
    }
    for (const a of cells) inside[a] = 0;
    if (!ok) return;
    const exits: number[] = [];
    if (ports && symbols) {
      let mask = 0;
      for (const a of cells) {
        if (mask & symbols[a]) return;
        mask |= symbols[a];
        for (let j = 0; j < g.adj[a].length; j++) {
          const b = g.adj[a][j];
          if (!etched[b] && root.edge[g.adjEdge[a][j]] !== WALL) exits.push(b);
        }
      }
      if (!exits.length) return;
    }
    const key = match ? regionKey(g.w, cells) : '';
    if (!shapes.has(key)) shapes.set(key, 1 << shapes.size);
    if (shapes.size > 30) throw cutoff;
    const row = { cells: cells.map(a => idx[a]), fringe, shape: shapes.get(key)!, exits };
    catalog.push(row);
    for (const a of cells) rows[a].push(row);
  }
  if (match) {
    connected(active, same, g.active, cells => {
      add(cells);
      return cells.length < max;
    });
  } else {
    for (const a of active) if (etched[a]) {
      let width = g.w - a % g.w;
      for (let b = a; b < n && width; b += g.w) {
        let w = 0;
        while (w < width && etched[b + w] && g.active[b + w]) {
          w++;
          const cells: number[] = [];
          for (let r = a; r <= b; r += g.w) for (let x = 0; x < w; x++) cells.push(r + x);
          add(cells);
        }
        width = w;
      }
    }
  }
  const large = 1 << shapes.size;
  const targets = match ? active : active.filter(a => etched[a]);
  const possible = new Int32Array(n);
  const seen = new Int32Array(n), queue = new Int32Array(n);
  let stamp = 0;
  // The extra bit is an overapproximation for every shape larger than
  // the catalog. Never reject a large section because it was not listed.
  return (d: Int32Array, j: number) => {
    const bit = 1 << j;
    let allowed = -1, changed = 0;
    // When every region needs a pristine symbol, each etched
    // rectangle must use a pristine exit. Represent every feasible
    // rectangle by stars through all its candidate exits. This graph
    // contains a connected spanning subgraph for every legal color.
    if (ports) {
      for (const a of active) if (etched[a]) ports[a].length = 0;
      for (const a of active) if (!etched[a]) {
        ports[a].length = 0;
        for (let i = 0; i < g.adj[a].length; i++) {
          const b = g.adj[a][i];
          if (!etched[b] && root.edge[g.adjEdge[a][i]] !== WALL) ports[a].push(b);
        }
      }
      row: for (const row of catalog) {
        for (const a of row.cells) if (!(d[a] & bit)) continue row;
        for (const a of row.fringe) if (d[a] === bit) continue row;
        for (const a of row.exits) if (d[a] & bit) for (const b of row.cells) {
          ports[a].push(b); ports[b].push(a);
        }
      }
      for (const a of targets) if (d[a] & bit && !ports[a].length) {
        if (!(d[a] &= ~bit)) return -1;
        changed = 1;
      }
    }
    if (match && size[seeds[j]] > max) {
      stamp++;
      for (const a of active) if (seen[a] !== stamp && d[idx[a]] & bit) {
        let q = 1;
        queue[0] = a;
        seen[a] = stamp;
        for (let h = 0; h < q; h++) for (const b of same[queue[h]])
          if (seen[b] !== stamp && d[idx[b]] & bit) {
            seen[b] = stamp;
            queue[q++] = b;
          }
        for (let h = 0; h < q; h++) possible[queue[h]] = q > max ? large : 0;
      }
    } else possible.fill(0);
    for (const a of targets) if (d[idx[a]] & bit) {
      row: for (const row of rows[a]) {
        if (ports && !row.exits.some(a => d[a] & bit)) continue;
        if (!(row.shape & allowed) || possible[a] & row.shape) continue;
        for (const b of row.cells) if (!(d[b] & bit)) continue row;
        for (const b of row.fringe) if (d[b] === bit) continue row;
        possible[a] |= row.shape;
      }
      if (d[idx[a]] === bit && !(allowed &= possible[a])) return -1;
    }
    for (const a of targets) if (d[idx[a]] & bit && !(possible[a] & allowed)) {
      if (!(d[idx[a]] &= ~bit)) return -1;
      changed = 1;
    }
    // If the shape has only one placement at a terminal, all its cells
    // and its fringe are fixed for this color.
    for (const a of targets) if (d[idx[a]] === bit && !(possible[a] & allowed & large)) {
      let sole: Row | undefined;
      row: for (const row of rows[a]) {
        if (ports && !row.exits.some(a => d[a] & bit)) continue;
        if (!(row.shape & allowed)) continue;
        for (const b of row.cells) if (!(d[b] & bit)) continue row;
        for (const b of row.fringe) if (d[b] === bit) continue row;
        if (sole) { sole = undefined; break; }
        sole = row;
      }
      if (sole) {
        for (const b of sole.cells) if (d[b] !== bit) { d[b] = bit; changed = 1; }
        for (const b of sole.fringe) if (d[b] & bit) {
          if (!(d[b] &= ~bit)) return -1;
          changed = 1;
        }
      }
    }
    return changed | (match && allowed === 1 ? 2 : 0);
  };
}
