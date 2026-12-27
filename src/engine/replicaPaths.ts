import { verify, type Engine } from './engine.ts';
import type { Labels } from './types.ts';

/** Mismatch forbids two translated copies of a shape. Each repeated
 * symbol must therefore live in a single connected region. Search for
 * disjoint paths joining pairs, then grow regions into the gaps.
 * A frontier omits shape history, so this can only supply a witness. */
export function replicaPaths(engine: Engine, end: number, budget: number): { labels?: Labels; nodes: number } {
  const { grid: g, puzzle: p } = engine;
  const n = g.cells, w = Math.min(g.h, g.w);
  const skip = { nodes: 0 };
  if (w > 11 || n > 180 || g.activeCount !== n || g.extraEdges?.length || p.walls?.length ||
      !p.clues.some(c => c.type === 'mismatch') ||
      p.clues.some(c => c.type !== 'replicas' && c.type !== 'mismatch')) return skip;
  const groups = new Map<number, number[]>();
  for (const c of p.clues) if (c.type === 'replicas') {
    const group = groups.get(c.symbol) ?? [];
    group.push(c.cell);
    groups.set(c.symbol, group);
  }
  if (!groups.size || groups.size > 7 || [...groups.values()].some(a => a.length !== 2)) return skip;

  // Scan the shorter dimension first. Reserve frontier slot w for the
  // incoming edge from the left. 1..7 are paths attached to a terminal,
  // and LINK + j points at the other end of an unattached path.
  const cell = Array.from({ length: n }, (_, i) =>
    w === g.h ? (g.h - 1 - i % w) * g.w + Math.floor(i / w) : i);
  const marks = new Uint8Array(n);
  let symbol = 0;
  for (const pair of groups.values()) {
    symbol++;
    for (const c of pair) marks[cell.indexOf(c)] = symbol;
  }
  const LINK = 16;
  const frontier = new Uint8Array(w + 1);
  const saved = cell.map(() => new Uint8Array(w + 1));
  const out = new Uint8Array(n);
  const cache = new Float64Array(1 << Math.min(w + 8, 19));
  let visits = 0;
  let labels: Labels | undefined;

  function finish() {
    const ids = new Int32Array(n);
    const adj = cell.map(() => [] as number[]);
    function connect(i: number, j: number) {
      adj[i].push(j);
      adj[j].push(i);
    }
    for (let i = 0; i < n; i++) {
      if (out[i] & 1) connect(i, i + 1);
      if (out[i] & 2) connect(i, i + w);
    }
    for (let i = 0; i < n; i++) if (marks[i] && !ids[cell[i]]) {
      const stack = [i];
      while (stack.length) {
        const u = stack.pop()!;
        ids[cell[u]] = marks[i];
        for (const v of adj[u]) if (!ids[cell[v]]) stack.push(v);
      }
    }
    const free: number[] = [], queue: number[] = [];
    for (let i = 0; i < n; i++) (ids[i] ? queue : free).push(i);
    for (let j = 0; j < queue.length; j++)
      for (const v of g.adj[queue[j]]) if (!ids[v]) {
        ids[v] = ids[queue[j]];
        queue.push(v);
      }
    if (verify(engine, ids)) return ids;
    // A single free cell can distinguish otherwise congruent regions.
    for (const i of free) {
      const old = ids[i];
      for (const j of g.adj[i]) {
        if (ids[j] === old) continue;
        ids[i] = ids[j];
        if (verify(engine, ids)) return ids;
      }
      ids[i] = old;
    }
  }

  function link(u: number, v: number) {
    if (u >= LINK) frontier[u - LINK] = v;
    if (v >= LINK) frontier[v - LINK] = u;
  }

  function search(i: number): boolean {
    if (i === n) {
      labels = finish();
      return !!labels;
    }
    if (visits >= budget * 16 || ((visits++ & 1023) === 0 && Date.now() >= end)) return true;
    const x = i % w, a = frontier[x], b = frontier[w], t = marks[i];
    if (t && a && b) return false;
    if (t && (a || b) && (a || b) < LINK && t !== (a || b)) return false;
    if (a && b && ((a < LINK && b < LINK && a !== b) || a === LINK + w)) return false;

    // Noncrossing pairs form a bracket sequence. The left edge sits
    // before column x. A bounded cache may evict states harmlessly.
    let key = i + 1;
    for (let j = 0; j < w; j++) {
      const z = frontier[j];
      const opens = z === LINK + w ? j < x : z > LINK + j;
      key = key * 10 + (z < LINK ? z : opens ? 8 : 9);
    }
    key = key * 10 + (b < LINK ? b : b - LINK >= x ? 8 : 9);
    const hash = Math.imul((key ^ Math.floor(key / 4294967296)), 0x9e3779b1);
    const slot = (hash ^ (hash >>> 16)) & (cache.length - 1);
    if (cache[slot] === key) return false;
    cache[slot] = key;
    const before = saved[i];
    before.set(frontier);
    const incoming = Number(!!a) + Number(!!b) + Number(!!t);
    // Every used cell has degree two, counting its terminal if any.
    for (let mask = 0; mask <= 3; mask++) {
      if ((mask & 1) && x === w - 1 || (mask & 2) && i + w >= n) continue;
      const degree = incoming + (mask & 1) + (mask >> 1);
      if (degree !== 2 && degree !== 0) continue;
      frontier[x] = frontier[w] = 0;
      if (incoming === 2) link(a || t, b || t);
      else if (incoming === 1) link(a || b || t, LINK + (mask === 2 ? x : w));
      else if (mask) link(LINK + x, LINK + w);
      out[i] = mask;
      if (search(i + 1)) return true;
      frontier.set(before);
    }
    return false;
  }
  search(0);
  return { labels, nodes: Math.ceil(visits / 16) };
}
