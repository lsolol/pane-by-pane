import type { Engine } from './engine.ts';
import { WALL, type State } from './state.ts';

export function canCompareOwners({ puzzle: { clues } }: Engine): boolean {
  const compass = clues.filter(c => c.type === 'compass');
  const tiles = clues.filter(c => c.type === 'polyomino');
  // One positive bit per remaining owner. Each placed shape removes
  // exactly one symbol, leaving only distinct Compass cells.
  return compass.length > 0 && compass.length <= 30 && clues.some(c => c.type === 'solitude') &&
    clues.every(c => c.type === 'solitude' || c.type === 'compass' || c.type === 'polyomino' || c.type === 'sizeSeparation') &&
    new Set([...tiles, ...compass].map(c => c.cell)).size === tiles.length + compass.length;
}

interface Outline { used: bigint; joins: bigint; walls: bigint }

/** For each complete placement of the fixed shapes, test possible owners
 * of one cell at a time. Never branch inside a test. A surviving mask
 * overestimates what can be connected to each Compass. */
export function ownerCases(engine: Engine, state: State, flags: bigint[], deadline: number) {
  const { grid: g, puzzle: { clues } } = engine;
  const owners = clues.filter(c => c.type === 'compass');
  const separate = clues.some(c => c.type === 'sizeSeparation');
  const active = Array.from(g.active.keys()).filter(c => g.active[c]);
  const walls = Array.from(g.edgeA.keys()).filter(e => state.edge[e] === WALL);
  const quotas = owners.map(({ cell, up, down, left, right }) => {
    const x = cell % g.w, y = Math.floor(cell / g.w);
    const sides = [
      (c: number) => c < y * g.w, (c: number) => c >= (y + 1) * g.w,
      (c: number) => c % g.w < x, (c: number) => c % g.w > x, () => true,
    ];
    // The last constraint bounds the area across all directions.
    return [up, down, left, right, undefined].map((total, d) => ({
      total, side: Uint8Array.from(g.active, (_, c) => Number(sides[d](c))),
    })).filter(q => q.total === undefined || q.total >= 0);
  });
  const masks = new Int32Array(g.cells), cost = new Int32Array(g.cells);
  const lo = new Int32Array(owners.length), hi = lo.slice();
  const single = (m: number) => m !== 0 && !(m & (m - 1));

  return (row: Outline) => {
    const cells = active.filter(c => !(row.used & flags[c]));
    masks.fill(0);
    for (const c of cells) masks[c] = (1 << owners.length) - 1;
    for (const [i, owner] of owners.entries()) {
      if (!masks[owner.cell]) return false;
      masks[owner.cell] = 1 << i;
    }

    function refine(): boolean {
      // Stopping propagation early only leaves additional possibilities.
      for (let round = 0; round < 20; round++) {
        let changed = false;
        for (const c of cells) {
          let m = masks[c];
          for (const b of state.comp(c).cells) m &= masks[b];
          if (!m) return false;
          if (m !== masks[c]) { masks[c] = m; changed = true; }
        }
        for (const e of walls) {
          const a = g.edgeA[e], b = g.edgeB[e];
          if (!(masks[a] & masks[b])) continue;
          if (single(masks[a])) { masks[b] &= ~masks[a]; changed = true; }
          if (single(masks[b])) { masks[a] &= ~masks[b]; changed = true; }
          if (!masks[a] || !masks[b]) return false;
        }
        for (let i = 0; i < owners.length; i++) {
          const bit = 1 << i, comp = state.comp(owners[i].cell);
          let fixed = 0, possible = 0;
          for (const c of cells) {
            if (masks[c] & bit) possible++;
            if (masks[c] === bit) fixed++;
          }
          lo[i] = Math.max(fixed, comp.lo);
          hi[i] = Math.min(possible, comp.hi);
        }
        // Adjacent reservations from distinct owners cannot share an
        // exact size. Remove that size when it is an interval endpoint.
        if (separate) for (const c of cells) {
          if (!single(masks[c])) continue;
          const i = 31 - Math.clz32(masks[c]);
          if (lo[i] !== hi[i]) continue;
          for (const b of g.adj[c]) {
            if (!single(masks[b]) || masks[b] === masks[c]) continue;
            const j = 31 - Math.clz32(masks[b]);
            if (lo[j] === lo[i]) lo[j]++;
            if (hi[j] === lo[i]) hi[j]--;
          }
        }
        for (let i = 0; i < owners.length; i++) {
          const bit = 1 << i, a = owners[i].cell;
          if (masks[a] !== bit || lo[i] > hi[i]) return false;
          for (const { total, side } of quotas[i]) {
            const need = total ?? lo[i];
            let spare = total ?? hi[i], possible = 0;
            for (const c of cells) if (side[c] && (masks[c] & bit)) {
              possible++;
              if (masks[c] === bit) spare--;
            }
            if (spare < 0 || possible < need) return false;
            if (possible === need) for (const c of cells) {
              if (side[c] && (masks[c] & bit) && masks[c] !== bit) {
                masks[c] = bit;
                changed = true;
              }
            }
            // A path pays only for new cells on this side. Reserved
            // cells have already been charged, even if disconnected.
            cost.fill(g.cells + 1);
            cost[a] = 0;
            const queue = [a];
            for (const c of queue) for (let j = 0; j < g.adj[c].length; j++) {
              const b = g.adj[c][j];
              if (!(masks[b] & bit) || state.edge[g.adjEdge[c][j]] === WALL) continue;
              const d = cost[c] + (masks[b] === bit ? 0 : side[b]);
              if (d <= spare && d < cost[b]) { cost[b] = d; queue.push(b); }
            }
            for (const c of cells) if ((masks[c] & bit) && cost[c] > spare) {
              masks[c] &= ~bit;
              changed = true;
              if (!masks[c]) return false;
            }
          }
        }
        if (!changed) break;
      }
      return true;
    }

    if (!refine()) return false;
    const union = new Int32Array(g.cells);
    for (let pass = 0; pass < 5; pass++) {
      let changed = false;
      for (const c of cells) {
        if (single(masks[c])) continue;
        const save = masks.slice();
        union.fill(0);
        for (let bits = save[c]; bits; bits &= bits - 1) {
          if (Date.now() >= deadline) return undefined;
          masks[c] = bits & -bits;
          if (refine()) for (const x of cells) union[x] |= masks[x];
          masks.set(save);
        }
        if (!union[c]) return false;
        for (const x of cells) if (masks[x] !== union[x]) {
          masks[x] = union[x];
          changed = true;
        }
      }
      if (!changed) break;
    }
    for (let e = 0; e < g.edges; e++) {
      const a = masks[g.edgeA[e]], b = masks[g.edgeB[e]];
      if (!a || !b) continue;
      if (!(a & b)) row.walls |= flags[e];
      else if (a === b && single(a)) row.joins |= flags[e];
    }
    return true;
  };
}
