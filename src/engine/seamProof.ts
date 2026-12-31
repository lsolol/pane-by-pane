import { propagate, type Engine } from './engine.ts';
import { vertexCells } from './grid.ts';
import { proofSearch } from './proofSearch.ts';
import { buildEtchedMask, materialContacts } from './rules/dlc.ts';
import { connected, cutoff } from './sectionCover.ts';
import { JOIN, WALL, type State } from './state.ts';
import type { Labels } from './types.ts';

// A badge counting the opposite material requires a crossing. If both
// sets of distinct quotas saturate the maximum crossing count, each
// mixed region has one badge of each kind and exactly one crossing.
// Its two halves must therefore be connected independently.
export function seamProof(e: Engine, s: State, end: number, budget: number,
  pref: Labels | undefined, accept: (l: Labels) => boolean) {
  const g = e.grid, cs = e.puzzle.clues, dark = buildEtchedMask(g, e.puzzle.etched);
  const seam = materialContacts(g, dark).filter(i => s.edge[i] !== WALL);
  const badges = cs.filter(c => c.type === 'areaAffinity');
  const sides = [0, 1].map(v => badges.filter(c => dark[c.cell] === v));
  const count = sides[0].length;
  if (g.cells > 100 || !count || seam.length > 10 || count !== sides[1].length ||
    badges.some(c => !g.active[c.cell] || c.value <= 0 || c.value > 14 ||
      dark[c.cell] === +(c.material === 'etched')) ||
    sides.some(a => new Set(a.map(c => c.value)).size !== count)) return;
  const towers = cs.filter(c => c.type === 'watchtower').map(c =>
    ({ cells: vertexCells(g, c.x, c.y).filter(i => i >= 0), count: c.count }));
  const options: number[][] = [];
  if (budget <= 0 || Date.now() >= end) return { nodes: 0, exhausted: false };
  for (let bits = 0; bits < 1 << seam.length; bits++) {
    const joins = seam.filter((_, j) => bits & (1 << j));
    if (joins.length < count) continue;
    // Count the classes left by just these joins. Other joins may
    // reduce this number but can never increase it.
    if (towers.some(t => {
      const ids = t.cells.slice();
      for (const i of joins) {
        const a = ids[t.cells.indexOf(g.edgeA[i])], b = ids[t.cells.indexOf(g.edgeB[i])];
        if (a !== undefined && b !== undefined)
          for (let j = 0; j < ids.length; j++) if (ids[j] === b) ids[j] = a;
      }
      return new Set(ids).size < t.count;
    })) continue;
    if (joins.length > count) return;
    options.push(joins);
  }
  let work = 0, nodes = 0;
  function tick() {
    if (Date.now() >= end || nodes >= budget) throw cutoff;
    nodes++;
  }
  const adj = g.adj.map((row, i) => row.filter((j, k) =>
    dark[i] === dark[j] && s.edge[g.adjEdge[i][k]] !== WALL));
  const bits = Array.from(g.active.keys(), i => 1n << BigInt(i));
  const quota = new Int32Array(g.cells);
  for (const c of badges) quota[c.cell] = c.value;
  const labels = new Int32Array(g.cells).fill(-1);
  function finish() {
    tick();
    const child = s.clone();
    for (let i = 0; i < g.edges; i++) {
      const a = labels[g.edgeA[i]], b = labels[g.edgeB[i]];
      if ((a >= 0 || b >= 0 || dark[g.edgeA[i]] !== dark[g.edgeB[i]]) &&
        !child.setEdge(i, a >= 0 && a === b ? JOIN : WALL)) return;
    }
    if (!propagate(e, child)) return;
    const r = proofSearch(e, child, 'growth', end, budget - nodes, pref, accept);
    nodes += r.nodes;
    if (!r.exhausted) throw cutoff;
  }
  function solveSide(joins: number[], color: number) {
    const starts = joins.map(i => dark[g.edgeA[i]] === color ? g.edgeA[i] : g.edgeB[i]);
    const sizes = sides[1 - color].map(c => c.value);
    const max = Math.max(...sizes);
    const out = new Map<string, number[][][]>();
    const columns = starts.map(start => {
      const list: { cells: number[]; want: number; mask: bigint }[] = [];
      connected([start], adj, g.active, cells => {
        if (!(work++ & 127)) tick();
        let want = 0, mask = 0n;
        for (const a of cells) {
          if (a !== start && starts.includes(a)) return false;
          if (quota[a] && want) return false;
          want ||= quota[a];
          mask |= bits[a];
        }
        if (want && sizes.includes(cells.length)) list.push({ cells: cells.slice(), want, mask });
        return cells.length < max;
      });
      return sizes.map(n => list.filter(r => r.cells.length === n));
    });
    const weight = columns.map(rows => rows.reduce((n, r) => n + r.length, 0));
    const order = columns.map((_, i) => i).sort((a, b) => weight[a] - weight[b]);
    const slack = g.active.reduce((n, v, i) => n + +(v && dark[i] === color), 0) - sizes.reduce((a, b) => a + b, 0);
    const seen = new Int32Array(g.cells), queue = seen.slice();
    let stamp = 0;
    function pockets(h: number, sizesUsed: number) {
      let left = 0;
      stamp++;
      for (let k = h; k < order.length; k++) {
        const start = starts[order[k]];
        if (seen[start] === stamp) continue;
        queue[0] = start;
        seen[start] = stamp;
        let q = 1, marks = 0, ports = 0;
        for (let j = 0; j < q; j++) {
          const a = queue[j];
          if (quota[a]) marks++;
          if (starts.includes(a)) ports++;
          for (const b of adj[a]) if (labels[b] < 0 && seen[b] !== stamp) {
            seen[b] = stamp; queue[q++] = b;
          }
        }
        if (marks !== ports) return false;
        if (ports === 1 && !sizes.some(v => !(sizesUsed & (1 << v)) && v <= q && q - v <= slack)) return false;
        left += q;
      }
      for (const v of sizes) if (!(sizesUsed & (1 << v))) left -= v;
      return left >= 0;
    }
    const chosen: number[][] = Array(count);
    const keys = new Int32Array(count * 2);
    const local = towers.filter(t => t.cells.every(c => dark[c] === color));
    let stored = 0;
    function cover(h: number, occupied: bigint, sizesUsed: number) {
      tick();
      if (h === count) {
        if (++stored > 50000) throw cutoff;
        const key = keys.join(',');
        const bucket = out.get(key) ?? [];
        bucket.push(chosen.slice());
        out.set(key, bucket);
        return;
      }
      const i = order[h];
      for (let j = 0; j < sizes.length; j++) if (!(sizesUsed & (1 << sizes[j]))) for (const row of columns[i][j]) {
        if (!(work++ & 255)) tick();
        const bit = 1 << row.cells.length;
        if (sizesUsed & bit || occupied & row.mask) continue;
        for (const a of row.cells) labels[a] = i;
        chosen[i] = row.cells;
        keys[2 * i + color] = row.cells.length;
        keys[2 * i + 1 - color] = row.want;
        if ((h + 1 === count || pockets(h + 1, sizesUsed | bit)) && local.every(t => new Set(t.cells.map(c => labels[c])).size <= t.count))
          cover(h + 1, occupied | row.mask, sizesUsed | bit);
        for (const a of row.cells) labels[a] = -1;
      }
    }
    cover(0, 0n, 0);
    return out;
  }
  try {
    tick();
    for (const joins of options) {
      const a = solveSide(joins, 0), b = solveSide(joins, 1);
      for (const [key, rows] of a) for (const left of rows) for (const right of b.get(key) ?? []) {
        labels.fill(-1);
        for (const half of [left, right]) half.forEach((row, i) => {
          for (const v of row) labels[v] = i;
        });
        finish();
      }
      labels.fill(-1);
    }
    return { nodes, exhausted: Date.now() < end };
  } catch (err) {
    if (err !== cutoff) throw err;
    return { nodes, exhausted: false };
  }
}
