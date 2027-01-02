import { regionKey } from '../shape.ts';
import { JOIN, WALL, type State } from '../state.ts';
import type { CompassRule } from './foreign.ts';
import type { Rule } from './rule.ts';

export function hasMatch(state: State, rules: Rule[]) {
  return rules.some(r => r.kind === 'match' || (state.proofCap === 2 && !state.skipOwnerClosureOnce && r.isMatch?.()));
}

/** With k congruent regions, two of any k + 1 joined groups must share
 * one region. Its copies must carry both groups in the same relative
 * positions. Test that necessary condition without constructing a tiling. */
export function matchPairSupport(state: State, area: number, deadline = Infinity): boolean {
  const g = state.grid, k = g.activeCount / area;
  if (Date.now() >= deadline || !Number.isInteger(k) || k < 3 || k > 5 || g.cells > 256) return true;
  const groups = [...state.comps.values()].sort((a, b) => b.cells.length - a.cells.length).slice(0, k + 1);
  if (groups.length <= k || groups[k].cells.length < 2) return true;
  const all = Array.from(g.active.keys()).filter(c => g.active[c]);
  const flags = Array.from(g.active.keys(), c => 1n << BigInt(c));
  const full = all.reduce((m, c) => m | flags[c], 0n);
  const to = new Int32Array(g.cells), from = new Int32Array(g.cells);
  const side = new Uint8Array(g.cells), queue = new Int32Array(g.cells);
  let work = 0;
  for (const [i, a] of groups.entries()) for (const b of groups.slice(0, i)) {
    if (a.cells.length + b.cells.length > area || state.wallBetween(a, b)) continue;
    const start = a.cells[0];
    const copies: { occupied: bigint; domain: bigint; image: Int32Array }[] = [];
    for (const dest of all) {
      if (Date.now() >= deadline) return true;
      if (state.comp(dest) === a || state.comp(dest) === b) continue;
      orientation: for (let o = 0; o < 8; o++) {
        to.fill(-1);
        from.fill(-1);
        for (const c of all) {
          const dx = c % g.w - start % g.w, dy = Math.floor(c / g.w) - Math.floor(start / g.w);
          const x = dest % g.w + (o & 1 ? -1 : 1) * (o & 4 ? dy : dx);
          const y = Math.floor(dest / g.w) + (o & 2 ? -1 : 1) * (o & 4 ? dx : dy);
          const d = y * g.w + x;
          if (x < 0 || x >= g.w || y < 0 || y >= g.h || !g.active[d] || c === d) continue;
          to[c] = d;
          from[d] = c;
        }
        // Close the two groups under known joins on both sides of the
        // mapping. A source cell cannot also belong to its disjoint copy.
        side.fill(0);
        queue[0] = start;
        queue[1] = b.cells[0];
        side[start] = side[queue[1]] = 1;
        let n = 2, occupied = 0n;
        for (let j = 0; j < n; j++) {
          const c = queue[j], d = to[c];
          if (d < 0 || side[d] || n > area) continue orientation;
          side[d] = 2;
          occupied |= flags[d];
          for (const u of state.comp(c).cells) {
            if (side[u] === 2) continue orientation;
            if (!side[u]) { side[u] = 1; queue[n++] = u; }
          }
          for (const v of state.comp(d).cells) {
            const u = from[v];
            if (u < 0 || side[u] === 2) continue orientation;
            if (!side[u]) { side[u] = 1; queue[n++] = u; }
          }
        }
        for (let e = 0; e < g.edges; e++) {
          const s = side[g.edgeA[e]];
          if (state.edge[e] === WALL && s && s === side[g.edgeB[e]]) continue orientation;
        }
        let domain = 0n;
        for (const c of all) if (to[c] >= 0 && side[c] !== 2 && side[to[c]] !== 1) domain |= flags[c];
        copies.push({ occupied, domain, image: to.slice() });
      }
    }
    // Combine disjoint images in index order. The common domain must
    // contain the original region, and its images must cover the board.
    let layer = [{ occupied: 0n, domain: full, ids: [] as number[] }];
    for (let depth = 1; depth < k; depth++) {
      const next: typeof layer = [];
      for (const row of layer) {
        for (let j = (row.ids.at(-1) ?? -1) + 1; j <= copies.length - (k - depth); j++) {
          if (++work > 2000000 || next.length > 40000 || (!(work & 1023) && Date.now() >= deadline)) return true;
          const copy = copies[j];
          if (copy.occupied & row.occupied) continue;
          const domain = row.domain & copy.domain;
          const ids = [...row.ids, j];
          if (depth < k - 1) {
            next.push({ occupied: row.occupied | copy.occupied, domain, ids });
            continue;
          }
          let covered = domain, count = 0;
          for (const c of all) if (domain & flags[c]) {
            count++;
            for (const id of ids) covered |= flags[copies[id].image[c]];
          }
          if (count >= area && covered === full) return true;
        }
      }
      layer = next;
    }
  }
  return false;
}

/** Try connected templates at a cramped anchor. Every remaining cell
 * needs a disjoint congruent copy. A work cap cancels the whole pass. */
export function matchTemplates(s: State, rules: Rule[]): boolean {
  const g = s.grid;
  if (g.activeCount > 96 || g.cells > 200) return true;
  const components = [...s.comps.values()];
  const anchor = components.sort((a, b) => s.openEdges(a).length - s.openEdges(b).length || b.cells.length - a.cells.length)[0];
  if (!anchor || anchor.shapes || anchor.lo !== anchor.hi || anchor.hi > 18 || anchor.hi < 7 || g.activeCount < 3 * anchor.hi) return true;
  const n = anchor.hi;
  const marked = new Int32Array(g.cells);
  const queued = new Uint8Array(g.cells);
  const frontier: number[] = [], cells: number[] = [];
  const keys = new Set<string>();
  const hooks = rules.filter(r => r.placementConflict);
  const compass = rules.find(r => r.kind === 'compass') as CompassRule | undefined;
  const copy = new Int32Array(g.cells);
  let copyStamp = 0;
  const order = Array.from({ length: g.cells }, (_, i) => i).filter(c => g.active[c]).sort((a, b) => g.adj[a].length - g.adj[b].length);
  const seen = new Int32Array(g.cells);
  const todo: number[] = [];
  let stamp = 0, budget = g.activeCount <= 54 ? 1500000 : 180000;
  let translations = 3000000;
  function test() {
    for (const r of hooks) if (r.placementConflict!(s, anchor, cells, marked, 1)) return;
    // Every disconnected remainder must contain a whole number of copies.
    stamp++;
    for (const a of order) {
      if (marked[a] || seen[a] === stamp) continue;
      todo.length = 0; todo.push(a); seen[a] = stamp;
      for (let i = 0; i < todo.length; i++) {
        const b = todo[i];
        for (let j = 0; j < g.adj[b].length; j++) {
          const c = g.adj[b][j];
          if (!marked[c] && seen[c] !== stamp && s.edge[g.adjEdge[b][j]] !== WALL) {
            todo.push(c); seen[c] = stamp;
          }
        }
      }
      if (todo.length % n) return;
    }
    // Match a low-degree square first to reject most orientations quickly.
    const template = cells.slice().sort((a, b) => g.adj[a].length - g.adj[b].length);
    stamp++;
    const image: number[] = [];
    targetLoop: for (const target of order) {
      if (marked[target] || seen[target] === stamp) continue;
      for (let o = 0; o < 8; o++) {
        origin: for (const source of template) {
          if (--translations < 0) { budget = -1; return; }
          image.length = 0;
          const dx = target % g.w, dy = Math.floor(target / g.w);
          for (const c of template) {
            const u = c % g.w - source % g.w, v = Math.floor(c / g.w) - Math.floor(source / g.w);
            const x = dx + (o & 1 ? -1 : 1) * (o & 4 ? v : u), y = dy + (o & 2 ? -1 : 1) * (o & 4 ? u : v);
            const b = x + y * g.w;
            if (x < 0 || x >= g.w || y < 0 || y >= g.h || !g.active[b] || marked[b]) continue origin;
            image.push(b);
          }
          // A translated copy must preserve whole blocks and all cell clues.
          copyStamp++;
          for (const b of image) copy[b] = copyStamp;
          for (const b of image) for (let j = 0; j < g.adj[b].length; j++) {
            const value = s.edge[g.adjEdge[b][j]];
            if (value && (value === JOIN) !== (copy[g.adj[b][j]] === copyStamp)) continue origin;
          }
          for (const r of hooks) if (r.placementConflict!(s, s.comp(target), image, copy, copyStamp)) continue origin;
          for (const b of image) seen[b] = stamp;
          continue targetLoop;
        }
      }
      return;
    }
    keys.add(regionKey(g.w, cells));
  }
  function visit(id: number, index: number) {
    if (--budget < 0 || keys.size > 60) return;
    const comp = s.compById[id]!;
    if (cells.length + comp.cells.length > n) return;
    for (const c of comp.cells) for (let j = 0; j < g.adj[c].length; j++) {
      if (marked[g.adj[c][j]] && s.edge[g.adjEdge[c][j]] === WALL) return;
    }
    const len = frontier.length;
    for (const c of comp.cells) {
      marked[c] = 1; cells.push(c);
      for (let j = 0; j < g.adj[c].length; j++) {
        const other = s.compOf[g.adj[c][j]];
        if (s.edge[g.adjEdge[c][j]] || queued[other]) continue;
        queued[other] = 1; frontier.push(other);
      }
    }
    if (cells.length === n) test();
    else if (!compass?.overQuota(cells, g.w)) {
      for (let i = index; i < frontier.length && budget >= 0 && keys.size <= 60; i++) visit(frontier[i], i + 1);
    }
    while (frontier.length > len) queued[frontier.pop()!] = 0;
    cells.length -= comp.cells.length;
    for (const c of comp.cells) marked[c] = 0;
  }
  queued[anchor.id] = 1;
  visit(anchor.id, 0);
  if (budget < 0 || keys.size > 60) return true;
  return s.restrictShapes(anchor, keys);
}
