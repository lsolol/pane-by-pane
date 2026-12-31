import { propagate, type Engine } from './engine.ts';
import { proofSearch } from './proofSearch.ts';
import { buildEtchedMask, materialSections } from './rules/dlc.ts';
import { cutoff } from './sectionCover.ts';
import { canonical, keyOrientations, parseKey } from './shape.ts';
import { JOIN, WALL, type State } from './state.ts';
import type { Labels } from './types.ts';

// Each named color denotes a different connected region. Enumerate only
// paths needed to connect its terminals, then let edge search decide all
// remaining cells (including additional regions).
export function terminalProof(e: Engine, s: State, end: number, budget: number,
  pref: Labels | undefined, accept: (l: Labels) => boolean) {
  const g = e.grid, n = g.cells, cs = e.puzzle.clues;
  const rose = cs.find(c => c.type === 'rose');
  const shapes = cs.filter(c => c.type === 'polyominoAffinity');
  const nums = cs.filter(c => c.type === 'areaAffinity');
  const mask = buildEtchedMask(g, e.puzzle.etched);
  const glass = Array.from(g.active.keys()).filter(a => g.active[a] && mask[a]);
  if (n > 200) return;
  if (rose) {
    if (!Number.isInteger(rose.symbolCount) || rose.symbolCount < 2 || rose.symbolCount > 4 || rose.symbols.length > 24 ||
      new Set(rose.symbols.map(x => x.cell)).size !== rose.symbols.length) return;
  } else if (!shapes.length || shapes.length > 16 || !nums.length ||
    shapes.some(c => c.separate || c.material !== 'etched' || !g.active[c.cell] || mask[c.cell]) ||
    nums.some(c => c.material !== 'etched' || !mask[c.cell] || !g.active[c.cell]) ||
    new Set(shapes.map(c => canonical(parseKey(c.shape)))).size !== shapes.length) return;

  const adj = Array.from({ length: n }, () => [] as number[]);
  const walls = adj.map(() => [] as number[]);
  const idx = s.compOf, ids = s.compIds;
  for (let i = 0; i < g.edges; i++) {
    const a = idx[g.edgeA[i]], b = idx[g.edgeB[i]];
    const graph = s.edge[i] === WALL ? walls : adj;
    if (a !== b && !graph[a].includes(b)) { graph[a].push(b); graph[b].push(a); }
  }
  let nodes = 0, work = 0;
  function tick() {
    if (nodes >= budget || Date.now() >= end) throw cutoff;
    nodes++;
  }
  const used = new Int32Array(n).fill(-1);
  const queue = new Int32Array(n), seen = queue.slice(), dist = queue.slice();
  let stamp = 0;
  function finish() {
    tick();
    const child = s.clone();
    for (let i = 0; i < g.edges; i++) {
      const a = used[idx[g.edgeA[i]]], b = used[idx[g.edgeB[i]]];
      if (a >= 0 && b >= 0 && !child.setEdge(i, a === b ? JOIN : WALL)) return;
    }
    if (!propagate(e, child)) return;
    const result = proofSearch(e, child, 'growth', end, budget - nodes, pref, accept);
    nodes += result.nodes;
    if (!result.exhausted) throw cutoff;
  }
  const steps = adj.map(() => new Int32Array(n));
  const previous = queue.slice();
  // A dependency bit marks every candidate first step and one
  // shortest path. Removing a vertex off both cannot improve a
  // distance, lengthen that witness, or change the available steps.
  // Retaining stale bits merely schedules extra searches.
  const cap = rose ? Math.floor(rose.symbols.length / rose.symbolCount) : shapes.length + 1;
  const dependencies = steps.map(a => a.slice());
  const paths = Array.from({length: n * cap}, () => ({ first: 0, options: [] as number[] }));
  const cache = steps.map(() => paths.slice(0, cap));
  const trail = steps.map(() => new Uint8Array(n));
  function route(groups: number[][]) {
    tick();
    used.fill(-1);
    let free = ids.length;
    const block = groups.map(() => new Uint8Array(n));
    for (const [j, cells] of groups.entries()) for (const a of cells) {
      const x = idx[a];
      if (used[x] >= 0 && used[x] !== j) return;
      if (used[x] < 0) {
        used[x] = j;
        free--;
        for (const y of walls[x]) block[j][y]++;
      }
    }
    for (const a of ids) if (used[a] >= 0 && block[used[a]][a]) return;
    // An articulation separating two terminals is mandatory. Treat
    // the resulting reservations as extra terminals, not new root facts.
    const forced = new Int32Array(n).fill(-1);
    const low = queue.slice(), disc = queue.slice(), req = queue.slice();
    function reserve() {
      forced.set(used);
      let changed = true;
      while (changed) {
        changed = false;
        for (let j = 0; j < groups.length; j++) {
          let clock = 0;
          disc.fill(0);
          function dfs(a: number, parent: number) {
            disc[a] = low[a] = ++clock;
            req[a] = +(forced[a] === j);
            for (const b of adj[a]) if (b !== parent && (forced[b] < 0 || forced[b] === j)) {
              if (disc[b]) low[a] = Math.min(low[a], disc[b]);
              else {
                dfs(b, a);
                low[a] = Math.min(low[a], low[b]);
                req[a] += req[b];
                if (req[b] && low[b] >= disc[a] && forced[a] < 0) {
                  forced[a] = j;
                  changed = true;
                }
              }
            }
          }
          dfs(idx[groups[j][0]], -1);
          for (const a of groups[j]) if (!disc[idx[a]]) return false;
        }
      }
      return true;
    }
    if (!rose) {
      if (!reserve()) return;
      groups = groups.map(a => a.slice());
      for (const a of ids) if (used[a] < 0 && forced[a] >= 0) {
        free--;
        used[a] = forced[a];
        groups[used[a]].push(s.compById[a]!.cells[0]);
      }
    }
    const many = groups.map((group, j) => {
      let count = 0;
      stamp++;
      for (const a of group) if (seen[idx[a]] !== stamp) {
        count++;
        let q = 1;
        queue[0] = idx[a]; seen[idx[a]] = stamp;
        for (let h = 0; h < q; h++) for (const b of adj[queue[h]])
          if (seen[b] !== stamp && used[b] === j) { seen[b] = stamp; queue[q++] = b; }
      }
      return count > 2;
    });
    const tips = new Int32Array(groups.length).fill(-1);
    const open = new Uint8Array(groups.length).fill(1);
    function visit(left: number, refresh: number, moved: number) {
      // Bill one node per branching decision, and batch the forced steps.
      if (!(work++ & 63)) tick();
      let best = Infinity, pivot = -1, choices = 0, need = 0;
      const list = steps[left];
      const closed: number[] = [];
      const deps = dependencies[left], records = cache[left];
      if (left === free) deps.fill(0);
      else deps.set(dependencies[left + 1]);
      for (let j = 0; j < groups.length; j++) if (open[j]) {
        const tip = tips[j], group = groups[j], blocked = block[j];
        if (!(refresh & (1 << j))) {
          const last = records[j] = cache[left + 1][j];
          if ((need += last.first) > left) return;
          const score = last.options.length * 1000 - last.first + (tip >= 0 ? -20000 : 0);
          if (score < best) {
            pivot = j; best = score; choices = last.options.length;
            for (let k = 0; k < choices; k++) list[k] = last.options[k];
          }
          continue;
        }
        const origin = tip < 0 ? idx[group[0]] : tip;
        queue[0] = origin;
        seen[origin] = ++stamp;
        let q = 1;
        for (let h = 0; h < q; h++) for (const b of adj[queue[h]])
          if (seen[b] !== stamp && used[b] === j) { seen[b] = stamp; queue[q++] = b; }
        let other = false;
        for (const a of group) if (seen[idx[a]] !== stamp) { other = true; break; }
        if (!other) { closed.push(j); continue; }
        if (many[j] && moved !== j) {
          const prev = q;
          for (let h = 0; h < q; h++) for (const b of adj[queue[h]])
            if (seen[b] !== stamp && (used[b] < 0 || used[b] === j)) {
              previous[b] = queue[h];
              seen[b] = stamp; queue[q++] = b;
            }
          for (let h = 0; h < prev; h++) previous[queue[h]] = -1;
          for (const a of group) {
            if (seen[idx[a]] !== stamp) return;
            for (let x = idx[a]; x >= 0; x = previous[x]) deps[x] |= 1 << j;
          }
          q = prev;
          stamp++;
          for (let i = 0; i < q; i++) seen[queue[i]] = stamp;
        }
        const fixed = q;
        let first = -1, options = 0, tail = -1;
        for (let h = 0; h < q && first < 0; h++) {
          if (h < fixed && h && tip >= 0) continue;
          const a = queue[h];
          if (h < fixed) dist[a] = 0;
          for (const b of adj[a]) {
            if (seen[b] === stamp || blocked[b]) continue;
            if (used[b] === j) { first = dist[a]; tail = a; break; }
            if (used[b] >= 0) continue;
            if (h < fixed) options++;
            previous[b] = a; dist[b] = dist[a] + 1;
            seen[b] = stamp;
            queue[q++] = b;
          }
        }
        if (first < 0 || (need += first) > left) return;
        {
          const row = records[j] = paths[left * cap + j];
          row.first = first;
          row.options.length = 0;
          for (let k = 0; k < options; k++) {
            row.options.push(queue[fixed + k]);
            deps[queue[fixed + k]] |= 1 << j;
          }
          for (let a = tail; dist[a] > 0; a = previous[a]) deps[a] |= 1 << j;
        }
        const score = options * 1000 - first + (tip >= 0 ? -20000 : 0);
        if (score < best) {
          pivot = j; best = score; choices = options;
          for (let k = 0; k < options; k++) list[k] = queue[fixed + k];
        }
      }
      if (pivot < 0) { finish(); return; }
      if (choices > 1) tick();
      for (const j of closed) open[j] = 0;
      const old = tips[pivot], start = old < 0 ? idx[groups[pivot][0]] : old;
      // A shortest path leaving the current component has no chord
      // back to it. Block its neighbors until the first collision.
      // After a collision a new route can start anywhere in the union.
      queue[0] = start;
      seen[start] = ++stamp;
      let q = 1;
      for (let h = 0; h < q; h++) for (const b of adj[queue[h]])
        if (seen[b] !== stamp && used[b] === pivot) { seen[b] = stamp; queue[q++] = b; }
      const before = block[pivot], next = trail[left]; next.set(before);
      for (let h = 0; h < (old < 0 ? q : 1); h++) for (const b of adj[queue[h]]) next[b]++;
      for (let k = 0; k < choices; k++) {
        const a = list[k];
        for (const b of adj[a]) if (used[b] === pivot && seen[b] !== stamp) { list[k] = ~a; break; }
      }
      for (let k = 0; k < choices; k++) {
        const hit = list[k] < 0, a = hit ? ~list[k] : list[k];
        used[a] = pivot;
        tips[pivot] = hit ? -1 : a;
        if (hit) {
          const reset = new Uint8Array(n);
          for (const b of ids) if (used[b] === pivot) for (const v of walls[b]) reset[v]++;
          block[pivot] = reset;
        } else {
          block[pivot] = next;
          for (const b of walls[a]) next[b]++;
        }
        visit(left - 1, deps[a] | (1 << pivot), pivot);
        if (!hit) for (const b of walls[a]) next[b]--;
        used[a] = -1;
      }
      tips[pivot] = old;
      block[pivot] = before;
      for (const j of closed) open[j] = 1;
    }
    visit(free, -1, -1);
  }

  function symbols() {
    if (!rose) return;
    const slots = Array.from({ length: rose.symbolCount }, (_, i) =>
      rose.symbols.filter(c => c.symbol === i).map(c => c.cell));
    const groups = slots[0].map(a => [a]);
    if (!groups.length || slots.some(a => a.length !== groups.length)) return;
    function assign(j: number, i: number, taken: number) {
      tick();
      if (j === slots.length) { route(groups); return; }
      if (i === groups.length) { assign(j + 1, 0, 0); return; }
      const a = slots[j][i];
      for (let k = 0; k < groups.length; k++) if (!(taken & (1 << k))) {
        if (groups.some((row, h) => row.some(b => h === k ?
          walls[idx[a]].includes(idx[b]) : idx[a] === idx[b]))) continue;
        groups[k].push(a);
        assign(j, i + 1, taken | (1 << k));
        groups[k].pop();
      }
    }
    assign(1, 0, 0);
  }

  function islands() {
    const K = shapes.length, all = (1 << K) - 1;
    const free = glass.length - shapes.reduce((sum, c) => sum + parseKey(c.shape).length, 0);
    if (free <= 0) return false;
    const badges = new Set(nums.filter(c => c.value === free).map(c => c.cell));
    const blocks = materialSections(g, glass, mask);
    const col = adj.map(() => [] as { j: number; row: number[] }[]);
    let covered = 0;
    for (const [j, c] of shapes.entries()) {
      let maximum = 0;
      for (const pts of keyOrientations(c.shape)) for (const a of glass) {
        if (!(work++ & 63)) tick();
        const x = a % g.w - pts[0][0], y = Math.floor(a / g.w) - pts[0][1];
        if (pts.some(([u]) => u + x < 0 || u + x >= g.w)) continue;
        const row = pts.map(([u, v]) => u + x + (v + y) * g.w);
        if (!row.every(i => mask[i] && g.active[i] && !nums.some(b => b.cell === i && b.value !== row.length))) continue;
        if (!blocks.some(b => row.every(i => b.includes(i)))) return false;
        maximum = Math.max(maximum, row.filter(i => badges.has(i)).length);
        for (const i of row) col[i].push({ j, row });
      }
      covered += maximum;
    }
    // Distinct footprints reserve all but 'free' etched cells. A quota
    // badge outside those footprints must consume every residual cell.
    if (covered >= badges.size) return false;
    const owner = new Int32Array(n).fill(-1);
    shapes.forEach((c, j) => owner[c.cell] = j);
    const tables = blocks.map(b => {
      const rows: { bits: number; colors: number[] }[] = [];
      function fill(bits: number, spare: number) {
        if (!(work++ & 63)) tick();
        const i = b.find(a => owner[a] < 0);
        if (i === undefined) {
          for (const j of new Set(b.map(a => owner[a]))) {
            // A self-contained spare needs no exit. All shape markers
            // here lie on pristine cells by the entry guard.
            if (j === K && spare === free) continue;
            if (!b.some(a => owner[a] === j && g.adj[a].some((v, k) =>
              !mask[v] && s.edge[g.adjEdge[a][k]] !== WALL && (owner[v] < 0 || owner[v] === j)))) return;
          }
          if (rows.length >= 50000) throw cutoff;
          rows.push({ bits, colors: b.map(a => owner[a]) });
          return;
        }
        if (spare < free && !nums.some(c => c.cell === i && c.value !== free)) {
          owner[i] = K; fill(bits, spare + 1); owner[i] = -1;
        }
        for (const { j, row } of col[i]) if (!(bits & (1 << j)) && row.every(a => owner[a] < 0)) {
          for (const a of row) owner[a] = j;
          fill(bits | (1 << j), spare);
          for (const a of row) owner[a] = -1;
        }
      }
      fill(0, 0);
      return { b, rows };
    }).sort((a, b) => a.rows.length - b.rows.length);
    const suffix = Array.from({ length: tables.length + 1 }, () => new Set<number>());
    suffix[tables.length].add(0);
    for (let h = tables.length - 1; h >= 0; h--) {
      for (const bits of new Set(tables[h].rows.map(r => r.bits))) for (const rest of suffix[h + 1]) {
        if (!(work++ & 63)) tick();
        if (!(bits & rest)) suffix[h].add(bits | rest);
      }
    }
    const groups = shapes.map(c => [c.cell]);
    groups.push([]);
    function cover(h: number, bits: number) {
      tick();
      if (h === tables.length) { route(groups); return; }
      const { b, rows } = tables[h];
      for (const row of rows) {
        if (!(work++ & 63)) tick();
        if (bits & row.bits || !suffix[h + 1].has(all ^ (bits | row.bits))) continue;
        b.forEach((a, j) => groups[row.colors[j]].push(a));
        cover(h + 1, bits | row.bits);
        for (const j of row.colors) groups[j].pop();
      }
    }
    cover(0, 0);
    return true;
  }
  try {
    tick();
    if (rose) symbols();
    else if (!islands()) return; // Unsupported quota or footprint geometry.
    return { nodes, exhausted: Date.now() < end };
  } catch (err) {
    if (err !== cutoff) throw err;
    return { nodes, exhausted: false };
  }
}
