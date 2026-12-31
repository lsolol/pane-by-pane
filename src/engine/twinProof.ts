import { propagate, type Engine } from './engine.ts';
import { proofSearch } from './proofSearch.ts';
import { buildEtchedMask, touchesFrameSide } from './rules/dlc.ts';
import { cutoff } from './sectionCover.ts';
import { JOIN, WALL, type State } from './state.ts';
import type { Labels } from './types.ts';

// A twin need not put the marked cells in corresponding positions.
// Enumerate every possible image of the first endpoint in all eight
// orientations. Grow the first copy and close joins on both sides.
export function twinProof(e: Engine, s: State, end: number, budget: number,
  pref: Labels | undefined, accept: (l: Labels) => boolean) {
  const g = e.grid, n = g.cells, cs = e.puzzle.clues;
  const twins = cs.filter(c => c.type === 'gemini');
  if (!twins.length || n > 160) return;
  const badges = cs.filter(c => c.type === 'areaAffinity');
  const weight = (a: number) => badges.find(c => c.cell === a)?.value ?? 0;
  twins.sort((x, y) => Math.max(weight(y.edge.a), weight(y.edge.b)) - Math.max(weight(x.edge.a), weight(x.edge.b)));
  const { a, b } = twins[0].edge;
  const dark = buildEtchedMask(g, e.puzzle.etched);
  const meticulous = cs.some(c => c.type === 'meticulous');
  const min = cs.find(c => c.type === 'etchedRange')?.min ?? 0;
  const pairBadges = badges.filter(c => c.cell === a || c.cell === b);
  const d = pairBadges.find(c => c.material === 'etched')?.value;
  const l = pairBadges.find(c => c.material === 'pristine')?.value;
  const bound = meticulous && d !== undefined && l !== undefined ? d + l : n;
  const active = Array.from(g.active.keys()).filter(i => g.active[i]);
  const adj = g.adj.map((row, i) => row.filter((_, j) => s.edge[g.adjEdge[i][j]] !== WALL));
  const walls = g.adj.map((row, i) => row.filter((_, j) => s.edge[g.adjEdge[i][j]] === WALL));
  const anchors = cs.filter(c => c.type === 'anchor');
  const delta = cs.filter(c => c.type === 'delta');
  const image = new Int32Array(n), inverse = image.slice();
  const used = new Uint8Array(n), excluded = used.slice();
  const left: number[] = [], right: number[] = [];
  const seen = new Int32Array(n), queue = seen.slice();
  const completed = new Set<string>();
  let stamp = 0, work = 0, nodes = 0;
  function tick() {
    if (nodes >= budget || Date.now() >= end) throw cutoff;
    nodes++;
  }
  function finish() {
    if (bound < n && left.length !== bound) return;
    if (left.length < Math.max(s.comp(a).lo, s.comp(b).lo)) return;
    if (min && (left.reduce((v, c) => v + dark[c], 0) < min ||
      right.reduce((v, c) => v + dark[c], 0) < min)) return;
    for (const c of badges) if (used[c.cell]) {
      const cells = used[c.cell] === 1 ? left : right;
      let count = 0;
      for (const v of cells) if (dark[v] === +(c.material === 'etched')) count++;
      if (count !== c.value) return;
    }
    for (const c of anchors) if (used[c.cell] &&
      !(used[c.cell] === 1 ? left : right).some(i => touchesFrameSide(g, i, c.side))) return;
    for (const { edge } of delta) if (used[edge.a] && used[edge.b]) return;
    // A transformation preserves the shape, but bridge connectivity
    // and wall constraints are local to each copy.
    stamp++;
    for (const origin of [a, b]) {
      let q = 1;
      queue[0] = origin;
      seen[origin] = stamp;
      for (let i = 0; i < q; i++) for (const y of adj[queue[i]])
        if (seen[y] !== stamp && used[y] === used[origin]) {
          seen[y] = stamp; queue[q++] = y;
        }
      if (q !== left.length) return;
    }
    if (min) for (const x of active) if (seen[x] !== stamp) {
      let q = 1, total = 0;
      queue[0] = x;
      seen[x] = stamp;
      for (let i = 0; i < q; i++) {
        total += dark[queue[i]];
        for (const y of adj[queue[i]]) if (seen[y] !== stamp) {
          seen[y] = stamp; queue[q++] = y;
        }
      }
      if (total < min) return;
    }
    const key = used.join('');
    if (completed.has(key)) return;
    if (completed.size >= 50000) throw cutoff;
    completed.add(key);
    tick();
    const child = s.clone();
    for (let i = 0; i < g.edges; i++) {
      const x = used[g.edgeA[i]], y = used[g.edgeB[i]];
      if ((x || y) && !child.setEdge(i, x === y ? JOIN : WALL)) return;
    }
    if (!propagate(e, child)) return;
    const r = proofSearch(e, child, meticulous ? 'full' : 'growth', end, budget - nodes, pref, accept);
    nodes += r.nodes;
    if (!r.exhausted) throw cutoff;
  }
  function mark(x: number): boolean {
    if (x < 0 || excluded[x]) return false;
    if (used[x]) return used[x] === 1;
    const y = image[x];
    if (y < 0 || used[y]) return false;
    for (const v of walls[x]) if (used[v] === 1) return false;
    for (const v of walls[y]) if (used[v] === 2) return false;
    used[x] = 1; used[y] = 2;
    left.push(x); right.push(y);
    for (const v of s.comp(x).cells) if (!mark(v)) return false;
    for (const v of s.comp(y).cells) if (!mark(inverse[v])) return false;
    return true;
  }
  function undo(size: number) {
    while (left.length > size) { used[left.pop()!] = 0; used[right.pop()!] = 0; }
  }
  function grow() {
    if (!(work++ & 63)) tick();
    const size = left.length;
    if (size > Math.min(s.comp(a).hi, s.comp(b).hi)) return;
    finish();
    if (size >= bound) return;
    const tried: number[] = [];
    // Even a disconnected partial seed can grow. Every proper connected
    // extension has a first new neighbor of some current left-hand cell.
    for (let i = 0; i < size; i++) for (const x of adj[left[i]]) if (!used[x] && !excluded[x]) {
      if (mark(x)) grow();
      undo(size);
      excluded[x] = 1;
      tried.push(x);
    }
    for (const x of tried) excluded[x] = 0;
  }
  try {
    for (let r = 0; r < 8; r++) for (const dest of active) {
      tick();
      image.fill(-1); inverse.fill(-1);
      for (const x of active) {
        const dx = x % g.w - a % g.w, dy = Math.floor(x / g.w) - Math.floor(a / g.w);
        const u = dest % g.w + (r & 1 ? -1 : 1) * (r & 4 ? dy : dx);
        const v = Math.floor(dest / g.w) + (r & 2 ? -1 : 1) * (r & 4 ? dx : dy);
        const y = v * g.w + u;
        if (u < 0 || u >= g.w || !g.active[y] || x === y || (meticulous && dark[x] !== dark[y])) continue;
        image[x] = y; inverse[y] = x;
      }
      if (mark(a) && mark(inverse[b])) grow();
      undo(0);
    }
    return { nodes, exhausted: Date.now() < end };
  } catch (err) {
    if (err !== cutoff) throw err;
    return { nodes, exhausted: false };
  }
}
