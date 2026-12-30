import type { Engine } from './engine.ts';
import type { State } from './state.ts';
import type { Labels } from './types.ts';
import { propagate } from './engine.ts';
import { proofSearch } from './proofSearch.ts';
import { JOIN } from './state.ts';
// Row-major transfer of disjoint paths. A slot is empty, a terminal
// (1..7), or the index + 8 of the other end of an unfinished arc.
// A geometric completion stays live even when full verification fails.
export function pairedFrontier(
  e: Engine,
  s: State,
  end: number,
  budget: number,
  pref: Labels | undefined,
  accept: (labels: Labels) => boolean,
) {
  const g = e.grid,
    w = g.w,
    n = g.cells,
    cs = e.puzzle.clues;
  if (
    w > 11 ||
    n > 200 ||
    n !== g.activeCount ||
    g.extraEdges?.length ||
    !cs.some((c) => c.type === 'mismatch') ||
    !cs.every((c) => ['mismatch', 'replicas'].includes(c.type))
  )
    return;
  const terminal = new Uint8Array(n),
    counts = new Map<number, number>();
  for (let c of cs)
    if (c.type === 'replicas') {
      if (
        !g.active[c.cell] ||
        terminal[c.cell] ||
        !Number.isInteger(c.symbol) ||
        c.symbol < 0 ||
        c.symbol > 6
      )
        return;
      terminal[c.cell] = c.symbol + 1;
      counts.set(c.symbol, 1 + (counts.get(c.symbol) ?? 0));
    }
  if ([...counts.values()].some((v) => v !== 2)) return;
  if (!counts.size) return;
  if (budget <= 0 || Date.now() >= end) return { nodes: 0, exhausted: false };
  const front = new Uint8Array(w + 1),
    mem = Array.from({ length: n }, () => front.slice()),
    out = new Uint8Array(n);
  const cache = new Float64Array(1 << Math.min(22, w + 11)),
    where = new Uint8Array(cache.length);
  let nodes = 0,
    work = 0,
    stop = false;
  function finish() {
    if (nodes >= budget || Date.now() >= end) {
      stop = true;
      return;
    }
    nodes++;
    const c = s.clone();
    for (let i = 0; i < n; i++)
      for (let d = 1; d <= 2; d++)
        if (out[i] & d) {
          const j = i + (d === 1 ? 1 : w);
          if (!c.setEdge(g.adjEdge[i][g.adj[i].indexOf(j)], JOIN)) return;
        }
    if (!propagate(e, c)) return;
    const r = proofSearch(e, c, 'growth', end, budget - nodes, pref, accept);
    nodes += r.nodes;
    if (!r.exhausted) stop = true;
  }
  // Base 20 with 12 digits fits an exact integer; cache only geometrically dead
  // profiles. A hit needs both the full key and position, never just the hash.
  function visit(i: number): boolean {
    // Charge a block of profile transitions like catalog construction.
    if (stop) return false;
    if ((work++ & 63) === 0) {
      if (nodes >= budget || Date.now() >= end) {
        stop = true;
        return false;
      }
      nodes++;
    }
    if (i === n) {
      finish();
      return true;
    }
    const x = i % w,
      u = front[x],
      l = front[w],
      t = terminal[i];
    let key = 0;
    for (let j = 0; j <= w; j++) key = key * 20 + front[j];
    const slot =
      (Math.imul(key ^ Math.floor(key / 4294967296), 0x9e3779b1) ^ Math.imul(i, 19349663)) &
      (cache.length - 1);
    if (cache[slot] === key && where[slot] === i + 1) return false;
    const a = u || l || t,
      b = u ? l || t : l ? t : 0;
    if ((u && l && t) || u === 8 + w || (a && b && a < 8 && b < 8 && a !== b)) return false;
    const prev = mem[i];
    prev.set(front);
    let ok = false;
    for (let mask = 0; mask < 4; mask++) {
      if ((mask & 1 && x === w - 1) || (mask & 2 && i + w >= n)) continue;
      if (b ? mask !== 0 : a ? mask !== 1 && mask !== 2 : mask === 1 || mask === 2) continue;
      front[x] = front[w] = 0;
      out[i] = mask;
      if (b) {
        if (a >= 8) front[a - 8] = b;
        if (b >= 8) front[b - 8] = a;
      } else if (a) {
        const j = mask === 1 ? w : x;
        front[j] = a;
        if (a >= 8) front[a - 8] = 8 + j;
      } else if (mask) {
        front[x] = 8 + w;
        front[w] = 8 + x;
      }
      if (visit(i + 1)) ok = true;
      front.set(prev);
      if (stop) break;
    }
    if (!ok && !stop) {
      cache[slot] = key;
      where[slot] = i + 1;
    }
    return ok;
  }
  visit(0);
  return { nodes, exhausted: !stop && Date.now() < end };
}
