import type { Engine } from './engine.ts';
import { WALL, type State } from './state.ts';
import { touchesFrameSide } from './rules/dlc.ts';

export const cutoff = Symbol('incomplete catalog');

/** Enumerate connected subsets once, using the least vertex as the seed.
 * Earlier frontier choices stay excluded throughout each sibling subtree. */
export function connected(
  vertices: number[],
  adj: number[][],
  available: Uint8Array,
  visit: (set: number[]) => boolean
): void {
  const used = new Uint8Array(adj.length);
  const set: number[] = [],
    frontier: number[] = [];
  function grow(v: number, at: number) {
    set.push(v);
    if (visit(set)) {
      const mark = frontier.length;
      for (const w of adj[v])
        if (available[w] && !used[w]) {
          used[w] = 1;
          frontier.push(w);
        }
      for (let i = at; i < frontier.length; i++) grow(frontier[i], i + 1);
      while (frontier.length > mark) used[frontier.pop()!] = 0;
    }
    set.pop();
  }
  for (const v of vertices)
    if (available[v]) {
      used[v] = 1;
      grow(v, 0);
    }
}

/** The adjacency graph of exactly three maximal material sections is
 * a path. Its center touches both ends, which must not touch each other.
 * Include bridge edges in the graph, just as materialSections does. */
export function sectionRows(
  engine: Engine,
  state: State,
  etched: Uint8Array,
  count: number,
  submatch: boolean,
  maxPart: number,
  tick: () => void,
  emit: (cells: number[]) => void,
  requireEtchedRectangle = false
) {
  const g = state.grid;
  const bits = Array.from({ length: g.cells }, (_, i) => 1n << BigInt(i));
  const walls = bits.map(() => 0n),
    joins = bits.map(() => 0n),
    neighbors = bits.map(() => 0n);
  const adj = bits.map(() => [] as number[]);
  for (let i = 0; i < g.cells; i++)
    for (let j = 0; j < g.adj[i].length; j++) {
      const v = g.adj[i][j],
        edge = state.edge[g.adjEdge[i][j]];
      neighbors[i] |= bits[v];
      if (edge === WALL) walls[i] |= bits[v];
      else {
        if (edge) joins[i] |= bits[v];
        if (etched[i] === etched[v]) adj[i].push(v);
      }
    }
  interface Section {
    cells: number[];
    mask: bigint;
    touch: bigint;
    forbid: bigint;
    need: bigint;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    anchors: number;
    frame: number;
    cal: number;
    light: number;
    dark: number;
    lo: number;
    hi: number;
    lean: number;
  }
  const sides = ['up', 'right', 'down', 'left'] as const;
  const anchors = new Uint8Array(g.cells),
    frame = new Uint8Array(g.cells),
    cal = new Uint8Array(g.cells);
  // Counts are stored plus one to distinguish a zero quota from no badge.
  const light = new Int32Array(g.cells),
    dark = new Int32Array(g.cells),
    lean = new Uint8Array(g.cells);
  for (const c of engine.puzzle.clues) {
    if (c.type === 'anchor') anchors[c.cell] |= 1 << sides.indexOf(c.side);
    if (c.type === 'areaAffinity') (c.material === 'etched' ? dark : light)[c.cell] = c.value + 1;
    if (c.type === 'calipers') cal[c.cell] |= c.aspect === 'wide' ? 1 : c.aspect === 'tall' ? 2 : 4;
    if (c.type === 'balance') lean[c.cell] |= c.lean === 'etched' ? 1 : c.lean === 'pristine' ? 2 : 4;
  }
  for (let i = 0; i < g.cells; i++)
    for (let j = 0; j < 4; j++) if (touchesFrameSide(g, i, sides[j])) frame[i] |= 1 << j;

  const groups: Section[][] = [[], []];
  const materials = [0n, 0n];
  const vertices: number[] = [];
  for (let i = 0; i < g.cells; i++)
    if (g.active[i]) {
      vertices.push(i);
      materials[etched[i]] |= bits[i];
    }
  connected(vertices, adj, g.active, (cells) => {
    tick();
    const color = etched[cells[0]];
    let mask = 0n,
      touch = 0n,
      forbid = 0n,
      need = 0n;
    for (const i of cells) {
      mask |= bits[i];
      forbid |= walls[i];
      if (mask & forbid) return false;
      touch |= neighbors[i];
      need |= joins[i];
    }
    need &= ~mask;
    if (!(need & materials[color]) && touch & materials[1 - color]) {
      if (groups[color].length >= 30000) throw cutoff;
      let minX = g.w,
        minY = g.h,
        maxX = 0,
        maxY = 0,
        a = 0,
        f = 0,
        b = 0,
        l = 0,
        d = 0,
        lo = 0,
        hi = g.activeCount,
        sign = 0;
      for (const c of cells) {
        const x = c % g.w,
          y = Math.floor(c / g.w);
        minX = Math.min(x, minX);
        maxX = Math.max(x, maxX);
        minY = Math.min(y, minY);
        maxY = Math.max(y, maxY);
        a |= anchors[c];
        f |= frame[c];
        b |= cal[c];
        sign |= lean[c];
        if ((l && light[c] && l !== light[c]) || (d && dark[c] && d !== dark[c])) return false;
        l ||= light[c];
        d ||= dark[c];
        lo = Math.max(lo, state.comp(c).lo);
        hi = Math.min(hi, state.comp(c).hi);
      }
      if (
        lo > hi ||
        cells.length >= hi ||
        ((color ? d : l) && cells.length >= (color ? d : l)) ||
        b & (b - 1) ||
        sign & (sign - 1)
      )
        return false;
      // Non-rectangles may still grow into a rectangle.
      if (requireEtchedRectangle && color && (maxX - minX + 1) * (maxY - minY + 1) !== cells.length)
        return cells.length < maxPart;
      groups[color].push({
        cells: cells.slice(),
        mask,
        touch,
        forbid,
        need,
        minX,
        minY,
        maxX,
        maxY,
        anchors: a,
        frame: f,
        cal: b,
        light: l,
        dark: d,
        lo,
        hi,
        lean: sign,
      });
    }
    return cells.length < maxPart;
  });
  const empty: Section = {
    cells: [],
    mask: 0n,
    touch: 0n,
    forbid: 0n,
    need: 0n,
    minX: g.w,
    minY: g.h,
    maxX: 0,
    maxY: 0,
    anchors: 0,
    frame: 0,
    cal: 0,
    light: 0,
    dark: 0,
    lo: 0,
    hi: g.activeCount,
    lean: 0,
  };
  const masks: bigint[] = [];
  function add(c: Section, s: Section, t: Section) {
    if ((c.anchors | s.anchors | t.anchors) & ~(c.frame | s.frame | t.frame)) return;
    const n = c.cells.length + s.cells.length + t.cells.length;
    if (n < Math.max(c.lo, s.lo, t.lo) || n > Math.min(c.hi, s.hi, t.hi)) return;
    const d = etched[c.cells[0]] ? c.cells.length : n - c.cells.length,
      l = n - d;
    if (
      (c.dark && c.dark !== d + 1) ||
      (s.dark && s.dark !== d + 1) ||
      (t.dark && t.dark !== d + 1) ||
      (c.light && c.light !== l + 1) ||
      (s.light && s.light !== l + 1) ||
      (t.light && t.light !== l + 1)
    )
      return;
    const sign = c.lean | s.lean | t.lean;
    if (sign && sign !== (d > l ? 1 : d < l ? 2 : 4)) return;
    const aspect = c.cal | s.cal | t.cal;
    if (aspect) {
      const w = Math.max(c.maxX, s.maxX, t.maxX) - Math.min(c.minX, s.minX, t.minX);
      const h = Math.max(c.maxY, s.maxY, t.maxY) - Math.min(c.minY, s.minY, t.minY);
      if (aspect !== (w > h ? 1 : w < h ? 2 : 4)) return;
    }
    if (masks.length >= 550000) throw cutoff;
    masks.push(c.mask | s.mask | t.mask);
  }

  for (let color = 0; color < (count === 2 ? 1 : 2); color++) {
    for (const center of groups[color]) {
      const ends: Section[] = [];
      for (const s of groups[1 - color]) {
        tick();
        if (!(center.touch & s.mask) || center.forbid & s.mask || s.need & ~center.mask) continue;
        if (submatch && center.cells.length !== s.cells.length) continue;
        if (count === 2) {
          if (!(center.need & ~s.mask)) add(center, s, empty);
        } else {
          for (const t of ends) {
            tick();
            if ((s.mask | s.touch) & t.mask || center.need & ~(s.mask | t.mask)) continue;
            add(center, s, t);
          }
          ends.push(s);
        }
      }
    }
  }
  filterOverlaps(masks, vertices, g.cells, tick, emit);
}

// A candidate not containing a pivot cell must be disjoint from at least
// one way to cover it. Intersect the conflict bitsets of every alternative.
// Skipping large domains or stopping after a few passes only weakens pruning.
function filterOverlaps(
  masks: bigint[],
  vertices: number[],
  cells: number,
  tick: () => void,
  emit: (cells: number[]) => void
) {
  const chunk = Array.from({ length: Math.ceil(cells / 32) }, (_, i) => BigInt(i * 32));
  function each(mask: bigint, fn: (c: number) => void) {
    for (let i = 0; i < chunk.length; i++) {
      let word = Number((mask >> chunk[i]) & 0xffffffffn);
      while (word) {
        const right = word & -word;
        fn(i * 32 + 31 - Math.clz32(right));
        word ^= right;
      }
    }
  }
  for (let pass = 0; pass < 6 && masks.length > 1000; pass++) {
    const words = Math.ceil(masks.length / 32),
      columns = Array.from({ length: cells }, () => new Uint32Array(words)),
      sizes = new Int32Array(cells);
    const live = new Uint32Array(words).fill(0xffffffff);
    for (let j = 0; j < masks.length; j++) {
      tick();
      each(masks[j], (i) => {
        columns[i][j >>> 5] |= 1 << (j & 31);
        sizes[i]++;
      });
    }
    const bad = new Uint32Array(words),
      active = new Int32Array(words);
    for (const i of vertices.sort((a, b) => sizes[a] - sizes[b])) {
      tick();
      const options: number[] = [];
      for (let k = 0; k < words && options.length <= 300; k++) {
        let v = columns[i][k] & live[k];
        while (v) {
          const b = v & -v;
          options.push(k * 32 + 31 - Math.clz32(b));
          v ^= b;
        }
      }
      if (!options.length) return;
      if (options.length > 300) continue;

      let len = 0;
      for (let k = 0; k < words; k++) {
        bad[k] = live[k] & ~columns[i][k];
        if (bad[k]) active[len++] = k;
      }
      for (const j of options) {
        if (!len) break;
        tick();
        const cols: Uint32Array[] = [];
        each(masks[j], c => {tick(); cols.push(columns[c]);});
        let next = 0;
        for (let p = 0; p < len; p++) {
          const k = active[p];
          let mask = 0;
          for (let q = 0; q < cols.length; q++) mask |= cols[q][k];
          if ((bad[k] &= mask)) active[next++] = k;
        }
        len = next;
      }
      for (let p = 0; p < len; p++) live[active[p]] &= ~bad[active[p]];
    }
    let n = 0;
    for (let j = 0; j < masks.length; j++) if (live[j >>> 5] & (1 << (j & 31))) masks[n++] = masks[j];
    if (n === masks.length) break;
    masks.length = n;
  }
  for (const m of masks) {
    tick();
    const cells: number[] = [];
    each(m, (c) => cells.push(c));
    emit(cells);
  }
}
