import { verify, type Engine } from './engine.ts';
import { JOIN, WALL, type State } from './state.ts';
import type { Labels, CaliperAspect } from './types.ts';
import { connected, cutoff } from './sectionCover.ts';
import { buildEtchedMask, touchesFrameSide, meticulousFreeKey, regionAspect } from './rules/dlc.ts';

const sideBits = { up: 1, down: 2, left: 4, right: 8 };
function family(engine: Engine) {
  const {
    grid: g,
    puzzle: { clues },
  } = engine;
  if (g.w !== g.h || g.activeCount !== g.cells) return;
  const kinds = new Set<string>(clues.map((c) => c.type));
  const exactly = (...types: string[]) => kinds.size === types.length && types.every((t) => kinds.has(t));
  if (
    exactly('sectioned', 'anchor', 'areaAffinity', 'calipers', 'crossbridge') &&
    clues.every((c) => c.type !== 'sectioned' || c.count === 4)
  )
    return 'sections';
  if (g.extraEdges?.length) return;
  if (exactly('pristineNonBoxy', 'meticulous', 'gemini', 'calipers')) {
    const paired = new Uint8Array(g.cells);
    for (const c of clues) if (c.type === 'gemini' && (paired[c.edge.a]++ || paired[c.edge.b]++)) return;
    return 'gemini';
  }
  if (exactly('anchor', 'watchtower')) {
    const seen = new Set<number>();
    for (const c of clues)
      if (c.type === 'watchtower') {
        const { x, y, count } = c;
        if (
          count !== 2 ||
          !Number.isInteger(x) ||
          !Number.isInteger(y) ||
          x < 1 ||
          y < 1 ||
          x >= g.w ||
          y >= g.h ||
          seen.has(y * g.w + x)
        )
          return;
        seen.add(y * g.w + x);
      }
    if (seen.size === (g.w - 1) * (g.h - 1)) return 'towers';
  }
}

// A restricted search can contribute one solution, never a contradiction or uniqueness proof.
export function finalWitness(
  engine: Engine,
  start: State,
  deadlineMs: number,
  nodeLimit: number,
  accept: (labels: Labels) => void,
) {
  const route = family(engine);
  if (!route) return 0;
  const now = Date.now(),
    end =
      now +
      Math.min({ sections: 1800, gemini: 1500, towers: 250 }[route], Math.floor((deadlineMs - now) / 2));
  if (end <= now || nodeLimit < 1) return 0;
  let visits = 0;
  const tick = () => {
    if (visits >= nodeLimit * 256 || (!(visits & 255) && Date.now() >= end)) throw cutoff;
    visits++;
  };
  const g = engine.grid;
  function save(rows: number[][]) {
    tick();
    const labels = new Int32Array(g.cells).fill(-1);
    for (const [id, row] of rows.entries())
      for (const c of row) {
        if (labels[c] !== -1) return false;
        labels[c] = id;
      }
    if (labels.includes(-1) || !verify(engine, labels)) return false;
    for (let e = 0; e < g.edges; e++)
      if (start.edge[e] && start.edge[e] !== (labels[g.edgeA[e]] === labels[g.edgeB[e]] ? JOIN : WALL))
        return false;
    if (Date.now() >= end) throw cutoff;
    accept(labels.slice());
    return true;
  }
  try {
    const ctx = {
      g,
      p: engine.puzzle,
      s: start,
      n: g.cells,
      w: g.w,
      cellsByIndex: Array.from(g.active.keys()),
      tick,
      save,
    };
    if (route === 'towers') towers(ctx);
    else if (route === 'sections') sections(ctx);
    else gemini(ctx);
  } catch (e) {
    if (e !== cutoff) throw e;
  }
  return Math.ceil(visits / 256);
}
interface Context {
  g: Engine['grid'];
  p: Engine['puzzle'];
  s: State;
  n: number;
  w: number;
  cellsByIndex: number[];
  tick: () => void;
  save: (rows: number[][]) => boolean;
}
// Component IDs are sparse cell indices. Preserve initial edge ordering in both graphs.
function components({ g, p, s, cellsByIndex }: Context) {
  const etched = buildEtchedMask(g, p.etched),
    compOf = s.compOf,
    ids = [...s.comps.values()].map((c) => c.id),
    members = cellsByIndex.map((i) => s.compById[compOf[i]]!.cells),
    neighbors = cellsByIndex.map((): number[] => []),
    conflicts = cellsByIndex.map((): number[] => []);
  for (let k = 0; k < g.edges; k++) {
    const a = compOf[g.edgeA[k]],
      b = compOf[g.edgeB[k]],
      L = s.edge[k] === WALL ? conflicts : neighbors;
    if (a !== b && !L[a].includes(b)) {
      L[a].push(b);
      L[b].push(a);
    }
  }
  return { etched, compOf, ids, members, neighbors, conflicts };
}

function sections(ctx: Context) {
  const { g, p, s, n, w, cellsByIndex, tick, save } = ctx,
    { etched, compOf, ids, members, neighbors, conflicts } = components(ctx);
  const anchors = p.clues.filter((c) => c.type === 'anchor'),
    aspect: CaliperAspect[] = Array(n),
    affinity = [new Int32Array(n).fill(-1), new Int32Array(n).fill(-1)],
    used = new Uint8Array(n),
    wall = new Uint16Array(n),
    req = new Uint8Array(n);
  for (const c of p.clues) {
    if (c.type === 'anchor') req[c.cell] |= sideBits[c.side];
    if (c.type === 'calipers') aspect[c.cell] = c.aspect;
    if (c.type === 'areaAffinity') affinity[Number(c.material === 'etched')][c.cell] = c.value;
  }
  const side = cellsByIndex.map((b) =>
    (Object.keys(sideBits) as (keyof typeof sideBits)[]).reduce(
      (m, k) => (touchesFrameSide(g, b, k) ? m | sideBits[k] : m),
      0,
    ),
  );
  function islands(avail: Uint8Array) {
    const ids = new Int32Array(n).fill(-1);
    let count = 0;
    for (const i of cellsByIndex)
      if (avail[i] && ids[i] < 0) {
        const q = [i];
        ids[i] = count++;
        for (const j of q)
          for (const [k, b] of g.adj[j].entries())
            if (avail[b] && ids[b] < 0 && etched[j] === etched[b] && s.edge[g.adjEdge[j][k]] !== WALL) {
              ids[b] = ids[i];
              q.push(b);
            }
      }
    return ids;
  }
  const initial = islands(g.active);
  const routes: number[][][] = Array(n);
  let routeCount = 0;
  for (const a of anchors) {
    if (routes[compOf[a.cell]]) continue;
    const out: number[][] = (routes[compOf[a.cell]] = []),
      q: number[] = [],
      visitedIslands = new Set<number>();
    function go(i: number, x = 0, y = 0, r = -1, h = -1, z?: CaliperAspect) {
      tick();
      if (used[i] || wall[i]) return;
      let added = [];
      for (let b of members[i]) {
        if (
          (aspect[b] && z && aspect[b] !== z) ||
          (affinity[0][b] >= 0 && r >= 0 && r !== affinity[0][b]) ||
          (affinity[1][b] >= 0 && h >= 0 && h !== affinity[1][b])
        )
          return;
        z ||= aspect[b];
        if (r < 0) r = affinity[0][b];
        if (h < 0) h = affinity[1][b];
        if (etched[b]) y++;
        else x++;
        if ((r >= 0 && x > r) || (h >= 0 && y > h)) return;
      }
      for (let b of members[i])
        if (!visitedIslands.has(initial[b])) {
          added.push(initial[b]);
          visitedIslands.add(initial[b]);
        }
      if (visitedIslands.size <= 4) {
        used[i] = 1;
        q.push(i);
        for (let b of conflicts[i]) wall[b] = (wall[b] || 0) + 1;
        if (members[i].some((b) => touchesFrameSide(g, b, a.side))) {
          if (++routeCount > 50000) throw cutoff;
          out.push(q.slice());
        } else for (let j of neighbors[i]) go(j, x, y, r, h, z);
        for (let b of conflicts[i]) wall[b]--;
        q.pop();
        used[i] = 0;
      }
      for (let j of added) visitedIslands.delete(j);
    }
    go(compOf[a.cell]);
  }
  const keys = routes.flatMap((_, i) => [i]).sort((i, j) => routes[i].length - routes[j].length);
  const sets: number[][][] = [];
  function pack(q: number[][]) {
    tick();
    if (sets.length >= 20000) throw cutoff;
    if (q.length === keys.length) {
      sets.push(q);
      return;
    }
    for (let r of routes[keys[q.length]]) {
      tick();
      if (!r.some((c) => used[c])) {
        for (let c of r) used[c] = 1;
        pack([...q, r]);
        for (let c of r) used[c] = 0;
      }
    }
  }
  for (let k of keys)
    routes[k] = routes[k].filter((r) => r.every((c, i) => !neighbors[c].some((d) => r.indexOf(d) > i + 1)));
  pack([]);
  if (!sets.length) return;

  // Cells common to every restricted pack stay reserved for that anchor.
  let owner: number[] = Array(n),
    rows: number[][] = [],
    seen = new Set<string>(),
    vis = 0;
  for (let i of keys.keys())
    for (let c of sets[0][i])
      if (
        sets.every((q) => {
          tick();
          return q[i].includes(c);
        })
      )
        owner[c] = i;
  for (let i = -1; i < keys.length; i++) {
    let avail = Uint8Array.from(cellsByIndex, (c) =>
      Number(owner[compOf[c]] == null || owner[compOf[c]] === i),
    );
    const bits = Array.from(islands(avail), (id) => 1n << BigInt(id));
    for (const path of i < 0 ? [[]] : new Set(sets.map((q) => q[i]))) {
      if (
        path.length &&
        path.some((c) => members[c].some((b) => aspect[b] === 'tall')) &&
        !path.some((c) => members[c].some((b) => b < w))
      )
        continue;
      // The first pass favors tall routes ending near the opposite corner.
      if (
        path.length &&
        members[path[0]].some((b) => aspect[b] === 'tall') &&
        !members[path.at(-1)!].some((c) => c >= n - 3 * w)
      )
        continue;
      let L = neighbors.slice(),
        free = avail.slice();
      if (path.length) {
        for (let c of path) free[c] = 0;
        free[path[0]] = 1;
        L[path[0]] = [...new Set(path.flatMap((c) => neighbors[c]))];
      }

      // Incremental connected-set enumeration rooted at the contracted route.
      let inside = new Uint8Array(n),
        sec = new Int32Array(n),
        queue = new Int32Array(n),
        front: number[] = [],
        a: number[] = [],
        cells: number[] = [],
        ban = new Uint8Array(n);
      const limit = path.length
        ? path.length + (members[path[0]].some((b) => aspect[b] === 'tall') ? 10 : 6)
        : 17;
      function grow(
        c: number,
        at: number,
        x: number,
        y: number,
        r: number,
        h: number,
        z: CaliperAspect | undefined,
        num: number,
        lo: number,
        hi: number,
        top: number,
        bot: number,
        mask: bigint,
        fr: number,
        need: number,
      ) {
        tick();
        vis++;
        let len = a.length,
          sz = cells.length;
        let src = len || !path.length ? [c] : path;
        for (let d of src) {
          for (let j of conflicts[d]) if (inside[j]) return;
          for (let b of members[d]) {
            const bit = bits[b];
            if (!(mask & bit)) {
              mask |= bit;
              num++;
            }
            if (num > 4) return;
            if (
              (aspect[b] && z && aspect[b] !== z) ||
              (affinity[0][b] >= 0 && r >= 0 && r !== affinity[0][b]) ||
              (affinity[1][b] >= 0 && h >= 0 && h !== affinity[1][b])
            )
              return;
            z ||= aspect[b];
            if (r < 0) r = affinity[0][b];
            if (h < 0) h = affinity[1][b];
            if (etched[b]) y++;
            else x++;
            if ((r >= 0 && x > r) || (h >= 0 && y > h)) return;
            lo = Math.min(lo, b % w);
            hi = Math.max(hi, b % w);
            top = Math.min(top, (b / w) | 0);
            bot = Math.max(bot, (b / w) | 0);
            fr |= side[b];
            need |= req[b];
          }
        }
        if ((z === 'tall' && hi - lo >= w - 1) || (z === 'wide' && bot - top >= g.h - 1)) return;
        if (z === 'tall' && path.length && bot - top + (limit - len - src.length) * 2 <= hi - lo) return;
        for (let d of src) {
          inside[d] = 1;
          a.push(d);
          for (let b of members[d]) cells.push(b);
        }
        if (
          !(need & ~fr) &&
          (!z || z === (hi - lo > bot - top ? 'wide' : hi - lo < bot - top ? 'tall' : 'equal')) &&
          (r < 0 || r === x) &&
          (h < 0 || h === y)
        ) {
          let count = 0;
          for (let b of cells)
            if (sec[b] !== vis) {
              if (++count > 4) break;
              let end = 1;
              queue[0] = b;
              sec[b] = vis;
              for (let j = 0; j < end; j++) {
                let v = queue[j];
                for (let k = 0; k < g.adj[v].length; k++) {
                  const u = g.adj[v][k];
                  if (
                    s.edge[g.adjEdge[v][k]] !== WALL &&
                    inside[compOf[u]] &&
                    etched[u] === etched[v] &&
                    sec[u] !== vis
                  ) {
                    sec[u] = vis;
                    queue[end++] = u;
                  }
                }
              }
            }
          if (count === 4) {
            let key = a
              .slice()
              .sort((a, b) => a - b)
              .join();
            if (!seen.has(key)) {
              if (rows.length >= 100000) throw cutoff;
              seen.add(key);
              rows.push(a.slice());
            }
          }
        }
        if (a.length < limit && (path.length || a.length < 12 || (corner(a[0]) && !z && h < 0 && r < 0))) {
          let m = front.length;
          for (let j of L[c])
            if (free[j] && !ban[j]) {
              ban[j] = 1;
              front.push(j);
            }
          for (let j = at; j < front.length; j++)
            grow(front[j], j + 1, x, y, r, h, z, num, lo, hi, top, bot, mask, fr, need);
          while (front.length > m) ban[front.pop()!] = 0;
        }
        for (let d of src) inside[d] = 0;
        cells.length = sz;
        a.length = len;
      }
      const corner = (c: number) =>
        members[c].some((b) => (b % w === 0 || b % w === w - 1) && (b < w || b >= n - w));
      for (let c of path.length ? [path[0]] : ids.slice().sort((a, b) => +corner(b) - +corner(a)))
        if (free[c]) {
          ban[c] = 1;
          grow(c, 0, 0, 0, -1, -1, undefined, 0, w, 0, g.h, 0, 0n, 0, 0);
        }
    }
  }
  let by = cellsByIndex.map((): number[][] => []),
    ans: number[][] = [];
  for (let r of rows) {
    tick();
    for (let c of r) by[c].push(r);
  }
  ids.sort((a, b) => by[a].length - by[b].length);
  function dfs(): boolean {
    tick();
    let best: number[][] | undefined;
    for (let c of ids)
      if (!used[c]) {
        tick();
        let opts: number[][] = [];
        let scans = 0;
        for (let r of by[c]) {
          if ((++scans & 255) === 0) tick();
          if (!r.some((d) => used[d])) {
            opts.push(r);
            if (best && opts.length >= best.length) break;
          }
        }
        if (!opts.length) return false;
        if (!best || opts.length < best.length) best = opts;
      }
    if (!best) return save(ans.map((a) => a.flatMap((c) => members[c])));
    for (let r of best) {
      ans.push(r);
      for (let c of r) used[c] = 1;
      if (dfs()) return true;
      for (let c of r) used[c] = 0;
      ans.pop();
    }
    return false;
  }
  dfs();
}

function gemini(ctx: Context) {
  const { g, p, s, n, w, cellsByIndex, tick, save } = ctx,
    { etched, ids, members, neighbors, conflicts } = components(ctx);
  interface Row {
    q: number[];
    key: string;
    m: number[];
  }
  const edges = p.clues.filter((c) => c.type === 'gemini').map((c) => c.edge),
    partner = new Int32Array(n).fill(-1),
    aspect: CaliperAspect[] = Array(n);
  for (let { a, b } of edges) {
    partner[a] = b;
    partner[b] = a;
  }
  for (let c of p.clues) if (c.type === 'calipers') aspect[c.cell] = c.aspect;
  let walls = cellsByIndex.map((): number[] => []),
    adj = cellsByIndex.map((): number[] => []),
    joins = cellsByIndex.map((): number[] => []);
  for (let k = 0; k < g.edges; k++) {
    let a = g.edgeA[k],
      b = g.edgeB[k],
      L = s.edge[k] === WALL ? walls : adj;
    L[a].push(b);
    L[b].push(a);
    if (s.edge[k] === JOIN) {
      joins[a].push(b);
      joins[b].push(a);
    }
  }
  let stamp = 0,
    seen = new Int32Array(n),
    inside = new Int32Array(n),
    queue = new Int32Array(n);
  function pristine(q: number[]) {
    stamp++;
    for (let i of q) inside[i] = stamp;
    for (let i of q)
      if (!etched[i] && seen[i] !== stamp) {
        let l = w,
          r = 0,
          t = g.h,
          b = 0,
          end = 1;
        queue[0] = i;
        seen[i] = stamp;
        for (let j = 0; j < end; j++) {
          let v = queue[j];
          l = Math.min(l, v % w);
          r = Math.max(r, v % w);
          t = Math.min(t, (v / w) | 0);
          b = Math.max(b, (v / w) | 0);
          for (let u of adj[v])
            if (!etched[u] && inside[u] === stamp && seen[u] !== stamp) {
              seen[u] = stamp;
              queue[end++] = u;
            }
        }
        if (end === (r - l + 1) * (b - t + 1)) return false;
      }
    return true;
  }
  const pairs: [number[], number[]][] = [],
    seenPairs = new Set(),
    cap = 9;
  // The first endpoint may map anywhere, not just onto the opposite endpoint.
  for (let { a, b } of edges) {
    tick();
    for (let dx of [1, -1])
      for (let dy of [1, -1])
        for (let swap of [0, 1])
          for (let z of cellsByIndex) {
            tick();
            if (
              z === a ||
              etched[a] !== etched[z] ||
              Math.abs((z % w) - (b % w)) + Math.abs(((z / w) | 0) - ((b / w) | 0)) >= cap
            )
              continue;
            let image: number[] = [],
              rev: number[] = [],
              free = new Uint8Array(n),
              L: number[][] = [];
            for (let i of cellsByIndex) {
              let x = (i % w) - (a % w),
                y = ((i / w) | 0) - ((a / w) | 0),
                u = (z % w) + dx * (swap ? y : x),
                v = ((z / w) | 0) + dy * (swap ? x : y),
                j = v * w + u;
              if (
                u < 0 ||
                u >= w ||
                v < 0 ||
                v >= g.h ||
                i === b ||
                j === a ||
                i === j ||
                etched[i] !== etched[j]
              )
                continue;
              image[i] = j;
              rev[j] = i;
              free[i] = 1;
            }
            if (rev[b] == null) continue;
            for (let i of cellsByIndex)
              if (free[i]) L[i] = adj[i].filter((k) => free[k] && adj[image[i]].includes(image[k]));
            let dist = new Int16Array(n).fill(999),
              Q = [rev[b]];
            dist[Q[0]] = 0;
            for (let i of Q)
              for (let j of L[i])
                if (dist[j] === 999) {
                  dist[j] = dist[i] + 1;
                  Q.push(j);
                }
            if (dist[a] >= cap) continue;
            connected([a], L, free, (q) => {
              tick();
              let x,
                y,
                d = 999;
              for (let i of q) {
                let j = image[i];
                if (
                  q.includes(j) ||
                  walls[i].some((k) => q.includes(k)) ||
                  walls[j].some((k) => q.includes(rev[k]))
                )
                  return false;
                if ((aspect[i] && x && x !== aspect[i]) || (aspect[j] && y && y !== aspect[j])) return false;
                x ||= aspect[i];
                y ||= aspect[j];
                d = Math.min(d, dist[i]);
              }
              if (d + q.length > cap) return false;
              if (
                !d &&
                (!x || regionAspect(w, q) === x) &&
                (!y ||
                  regionAspect(
                    w,
                    q.map((i) => image[i]),
                  ) === y) &&
                pristine(q)
              ) {
                let r = q.map((i) => image[i]);
                if ([...q, ...r].every((i) => joins[i].every((j) => (q.includes(i) ? q : r).includes(j)))) {
                  const first = q.slice().sort((a, b) => a - b),
                    second = r.slice().sort((a, b) => a - b);
                  const key = (first[0] < second[0] ? [first, second] : [second, first]).join('|');
                  if (!seenPairs.has(key)) {
                    seenPairs.add(key);
                    if (pairs.length >= 50000) throw cutoff;
                    pairs.push([q.slice(), r]);
                  }
                }
              }
              return q.length < cap;
            });
          }
  }

  let by = cellsByIndex.map((): Row[] => []),
    uniq = new Set(),
    labels = new Int32Array(n).fill(-1),
    path: Row[] = [],
    order = cellsByIndex.slice();
  function add(q: number[], key: string) {
    let str = q
      .slice()
      .sort((a, b) => a - b)
      .join();
    if (uniq.has(str)) return;
    uniq.add(str);
    let row = { q, key, m: q.filter((i) => partner[i] >= 0).map((i) => partner[i]) };
    for (let i of q) by[i].push(row);
  }
  for (let [q, r] of pairs) {
    let key = meticulousFreeKey(w, q, etched);
    add(q, key);
    add(r, key);
  }

  // Pack the top half first and leave one wide region implicit.
  let upper = order.filter((i) => partner[i] >= 0 && Math.floor(i / w) < g.h / 2);
  function dfs(): boolean {
    tick();
    let best: Row[] | undefined;
    for (let i of upper)
      if (labels[i] < 0) {
        let opts: Row[] = [];
        for (let r of by[i]) {
          if (
            r.q.some((j) => labels[j] >= 0) ||
            r.m.some((j) => labels[j] >= 0 && path[labels[j]].key !== r.key)
          )
            continue;
          opts.push(r);
          if (best && opts.length >= best.length) break;
        }
        if (!opts.length) return false;
        if (!best || opts.length < best.length) best = opts;
      }
    if (!best) {
      let left = cellsByIndex.filter((i) => labels[i] < 0);
      for (let i of left)
        if (!etched[i]) {
          let q = [i];
          for (let j of q) for (let k of adj[j]) if (labels[k] < 0 && !etched[k] && !q.includes(k)) q.push(k);
          if (q.length < 3) return false;
        }
      let wide = -1;
      for (let j = left.length - 1; j >= 0; j--)
        if (aspect[left[j]] === 'wide' && partner[left[j]] < 0) {
          wide = left[j];
          break;
        }
      if (wide < 0) return false;
      return fill(left, wide);
    }
    best.sort((a, b) => +(b.q.length === 1) - +(a.q.length === 1));
    for (let r of best) {
      for (let i of r.q) labels[i] = path.length;
      path.push(r);
      if (dfs()) return true;
      path.pop();
      for (let i of r.q) labels[i] = -1;
    }
    return false;
  }
  function fill(left: number[], wide: number): boolean {
    tick();
    if (adj[wide].every((j) => labels[j] >= 0 || adj[j].every((k) => k === wide || labels[k] >= 0)))
      return false;
    const avail = new Uint8Array(n),
      idx = by.map((q) => q.slice());
    for (const comp of s.comps.values())
      avail[comp.id] = Number(comp.cells.every((c) => labels[c] < 0 && partner[c] < 0 && c !== wide));
    // An isolated pristine tip has to extend through its sole neighbor.
    let fillerCount = 0;
    const tips = new Set(
      ids.filter(
        (i) =>
          avail[i] &&
          !etched[i] &&
          neighbors[i].filter((j) => avail[j]).length === 1 &&
          neighbors[i].some((j) => avail[j] && aspect[j] === 'equal'),
      ),
    );
    connected(
      ids.slice().sort((a, b) => +tips.has(b) - +tips.has(a)),
      neighbors,
      avail,
      (q) => {
        tick();
        let r: number[] = [],
          z;
        for (let i of q) {
          if (conflicts[i].some((j) => q.includes(j))) return false;
          for (let j of members[i]) {
            if (aspect[j] && z && z !== aspect[j]) return false;
            z ||= aspect[j];
            r.push(j);
          }
        }
        let lim = tips.has(q[0]) ? 16 : 6;
        if (r.length > lim) return false;
        if ((!z || regionAspect(w, r) === z) && pristine(r)) {
          if (++fillerCount > 100000) throw cutoff;
          let row = { q: r, m: [], key: '' };
          for (let i of r) idx[i].push(row);
        }
        return r.length < lim;
      },
    );
    left.sort((a, b) => idx[a].length - idx[b].length);
    function solve(): boolean {
      tick();
      // An uncovered pristine cell still needs a connected nonrectangular section.
      for (let i of left)
        if (labels[i] < 0 && !etched[i]) {
          let one = -1,
            degree = 0;
          for (let j of adj[i])
            if (labels[j] < 0 && !etched[j]) {
              one = j;
              degree++;
            }
          if (!degree || (degree === 1 && !adj[one].some((j) => j !== i && labels[j] < 0 && !etched[j])))
            return false;
        }
      const reach = [wide];
      stamp++;
      seen[wide] = stamp;
      for (let j of reach)
        for (let k of adj[j])
          if (labels[k] < 0 && seen[k] !== stamp && partner[k] < 0 && (!aspect[k] || aspect[k] === 'wide')) {
            seen[k] = stamp;
            reach.push(k);
          }
      // Bound the width of each possible horizontal strip.
      let possible = false;
      for (let y = (wide / w) | 0; y < g.h; y++) {
        let q = [wide],
          l = wide % w,
          r = l;
        for (let j of q)
          for (let k of adj[j])
            if (seen[k] === stamp && ((k / w) | 0) <= y && !q.includes(k)) {
              q.push(k);
              l = Math.min(l, k % w);
              r = Math.max(r, k % w);
            }
        if (r - l > y - ((wide / w) | 0)) {
          possible = true;
          break;
        }
      }
      if (!possible) {
        return false;
      }
      let best: Row[] | undefined;
      for (let i of left)
        if (labels[i] < 0 && seen[i] !== stamp) {
          let opts: Row[] = [];
          for (let r of idx[i]) {
            if (
              r.q.some((j) => labels[j] >= 0) ||
              r.m.some((j) => labels[j] >= 0 && path[labels[j]].key !== r.key)
            )
              continue;
            opts.push(r);
            if (best && opts.length >= best.length) break;
          }
          if (!opts.length) return false;
          if (!best || opts.length < best.length) best = opts;
        }
      if (!best) {
        const single: number[][] = [],
          rest = reach.slice();
        for (let j of reach)
          if (etched[j] && walls[j].some((k) => rest.includes(k)) && !joins[j].length) {
            single.push([j]);
            rest.splice(rest.indexOf(j), 1);
          }
        if (
          regionAspect(w, rest) === 'wide' &&
          !rest.some((i) => walls[i].some((j) => rest.includes(j))) &&
          pristine(rest)
        )
          return save([...path.map((r) => r.q), ...single, rest]);
        return false;
      }
      best.sort((a, b) => +(b.q.length === 1) - +(a.q.length === 1));
      for (let r of best) {
        for (let i of r.q) labels[i] = path.length;
        path.push(r);
        if (solve()) return true;
        path.pop();
        for (let i of r.q) labels[i] = -1;
      }
      return false;
    }
    return solve();
  }
  dfs();
}
interface Quad {
  q: number[];
  t: Uint16Array;
  id: number;
}
const tables = new Map<string, Uint16Array>();
function towers({ p, g, s, n, w, cellsByIndex, tick, save }: Context) {
  let adj = cellsByIndex.map((i) => Array.from(g.adj[i])),
    quads = cellsByIndex.map((): Quad[] => []),
    frame = cellsByIndex.map(
      (i) => (i < w ? 1 : 0) | (i >= n - w ? 2 : 0) | (i % w === 0 ? 4 : 0) | (i % w === w - 1 ? 8 : 0),
    ),
    need = cellsByIndex.map(() => 0);
  for (let c of p.clues) if (c.type === 'anchor') need[c.cell] |= sideBits[c.side];
  let edge = cellsByIndex.map((): number[] => []),
    a = new Uint8Array(n).fill(15);
  for (let k = 0; k < g.edges; k++) {
    let i = g.edgeA[k],
      j = g.edgeB[k];
    edge[i][j] = edge[j][i] = s.edge[k];
  }
  const cuts: number[] = [];
  for (let i of cellsByIndex) {
    if (need[i] & 4 || frame[i] & 4) a[i] &= 3;
    if (need[i] & 8 || frame[i] & 8) a[i] &= 12;
    if (!a[i]) return;
    if (
      i % w &&
      i >= w &&
      edge[i][i - 1] === WALL &&
      edge[i][i - w] === JOIN &&
      edge[i - 1][i - 1 - w] === JOIN &&
      (need[i] | need[i - w]) === 3 &&
      (need[i - 1] | need[i - 1 - w]) === 3
    )
      cuts.push(i);
  }
  if (!cuts.length) return;
  // Four states: two parity colors on either side of a spanning separator.
  // A quad uses two consecutive states, with neither diagonal alternation nor a constant quad.
  const all: Quad[] = [];
  for (let i of cellsByIndex)
    if (i % w && i >= w) {
      let q = [i - w - 1, i - w, i, i - 1],
        E = q.map((c, j) => edge[c][q[(j + 1) % 4]]),
        key = E.join();
      if (!tables.has(key)) {
        let t = new Uint16Array(65536);
        for (let j = 0; j < 3; j++)
          for (let m = 1; m < 15; m++)
            if (m !== 5 && m !== 10) {
              let r = q.map((c, k) => 1 << (j + ((m >> k) & 1)));
              if (E.some((e, k) => e && e !== (r[k] === r[(k + 1) % 4] ? JOIN : WALL))) continue;
              let h = r[0] + 16 * r[1] + 256 * r[2] + 4096 * r[3];
              for (let x = h; ; x = (x + 1) | h) {
                tick();
                t[x] |= h;
                if (x === 65535) break;
              }
            }
        tables.set(key, t);
      }
      let obj = { q, t: tables.get(key)!, id: all.length };
      all.push(obj);
      for (let c of q) quads[c].push(obj);
    }
  let work: Quad[] = [],
    queued = new Uint8Array(all.length),
    queue = new Int32Array(n),
    seen = new Int32Array(n),
    stamp = 0;
  function prop(a: Uint8Array, i: number) {
    for (const q of i < 0 ? all : quads[i]) {
      queued[q.id] = 1;
      work.push(q);
    }
    while (work.length) {
      tick();
      let { q, t, id } = work.pop()!;
      queued[id] = 0;
      let h = t[a[q[0]] + 16 * a[q[1]] + 256 * a[q[2]] + 4096 * a[q[3]]];
      if (!h) {
        work.length = 0;
        queued.fill(0);
        return false;
      }
      for (let j = 0; j < 4; j++, h >>= 4)
        if (a[q[j]] !== (h & 15)) {
          a[q[j]] = h & 15;
          for (let b of quads[q[j]])
            if (!queued[b.id] && b.id !== id) {
              queued[b.id] = 1;
              work.push(b);
            }
        }
    }
    return true;
  }
  function reach(a: Uint8Array) {
    let changed = true;
    while (changed) {
      tick();
      changed = false;
      for (let v of [1, 2, 4, 8]) {
        stamp++;
        for (let i of anchors)
          if (a[i] & v && seen[i] !== stamp) {
            let end = 1,
              f = 0;
            queue[0] = i;
            seen[i] = stamp;
            for (let t = 0; t < end; t++) {
              tick();
              let j = queue[t];
              f |= frame[j];
              for (let b of adj[j])
                if (a[b] & v && seen[b] !== stamp && edge[j][b] !== WALL) {
                  seen[b] = stamp;
                  queue[end++] = b;
                }
            }
            for (let j = 0; j < end; j++) {
              let b = queue[j];
              if (need[b] & ~f && a[b] & v) {
                if (!(a[b] ^= v)) return false;
                changed = true;
              }
            }
          }
      }
      if (changed && !prop(a, -1)) return false;
    }
    return true;
  }
  let anchors = cellsByIndex.filter((i) => need[i]),
    pop = Array.from({ length: 16 }, (_, i) => i.toString(2).split('1').length - 1);
  function dfs(a: Uint8Array): boolean {
    tick();
    let best = -1,
      score = -1;
    for (let i of cellsByIndex)
      if (pop[a[i]] > 1) {
        let z =
          30 -
          6 * pop[a[i]] +
          Number(!!need[i]) * 5 +
          adj[i].reduce((r, j) => r + (pop[a[j]] === 1 ? 3 : 0), 0) +
          quads[i].length;
        if (z > score) {
          score = z;
          best = i;
        }
      }
    if (best < 0) {
      let rows = [];
      stamp++;
      for (let i of cellsByIndex)
        if (seen[i] !== stamp) {
          let q = [i];
          seen[i] = stamp;
          for (let j of q)
            for (let b of adj[j])
              if (edge[j][b] !== WALL && a[b] === a[i] && seen[b] !== stamp) {
                q.push(b);
                seen[b] = stamp;
              }
          rows.push(q);
        }
      return save(rows);
    }
    for (let v of [2, 4, 1, 8])
      if (a[best] & v) {
        let b = a.slice();
        b[best] = v;
        if (prop(b, best) && reach(b) && dfs(b)) return true;
      }
    return false;
  }
  for (const cut of cuts)
    for (let v of [2, 4]) {
      let b = a.slice();
      b[cut - 1] &= v;
      b[cut] &= 6 - v;
      if (!b[cut - 1] || !b[cut]) continue;
      if (prop(b, -1) && reach(b) && dfs(b)) {
        return;
      }
    }
}
