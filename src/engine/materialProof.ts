import type { Engine } from './engine.ts';
import type { State } from './state.ts';
import type { Labels } from './types.ts';
import { verify } from './engine.ts';
import { meticulousFreeKey, buildEtchedMask } from './rules/dlc.ts';
import { connected } from './sectionCover.ts';
import { JOIN } from './state.ts';
function valid(e: Engine, s: State, l: Labels) {
  const g = e.grid;
  for (let i = 0; i < g.edges; i++)
    if (s.edge[i] && (s.edge[i] === JOIN) !== (l[g.edgeA[i]] === l[g.edgeB[i]])) return false;
  return verify(e, l);
}
export function tileProof(
  e: Engine,
  s: State,
  end: number,
  budget: number,
  pref: Labels | undefined,
  accept: (labels: Labels) => boolean,
) {
  const g = e.grid,
    n = g.cells,
    D = Array.from(g.active.keys()).filter((i) => g.active[i] && e.puzzle.etched?.includes(i)),
    E = buildEtchedMask(g, D);
  if (n > 200 || !D.length || !['meticulous', 'match'].every((k) => e.puzzle.clues.some((c) => c.type === k)))
    return;
  const cells = Array.from(g.active.keys()).filter((c) => g.active[c]),
    bit = Array.from(g.active.keys(), (c) => 1n << BigInt(c)),
    mask = (a: number[]) => a.reduce((m, c) => m | bit[c], 0n);
  const labels = new Int32Array(n).fill(-1),
    done = Symbol();
  let nodes = 0,
    k = 0;
  type Row = { cells: number[]; mask: bigint };
  function tick() {
    if (nodes >= budget || Date.now() >= end) throw done;
    nodes++;
  }
  function leaf() {
    if (valid(e, s, labels) && accept(labels.slice())) throw done;
  }
  function cover(rows: Row[], universe: number[], finish: (chosen: Row[]) => void) {
    const columns = Array.from({ length: n }, () => [] as Row[]);
    for (let r of rows) for (let i of r.cells) columns[i].push(r);
    const chosen: Row[] = [];
    function dfs(used: bigint) {
      tick();
      let options: Row[] | undefined;
      for (let c of universe)
        if (!(used & bit[c])) {
          const a = [];
          for (let r of columns[c]) {
            if (Date.now() >= end) throw done;
            if (!(used & r.mask)) a.push(r);
            if (options && a.length >= options.length) break;
          }
          if (!a.length) return;
          if (!options || a.length < options.length) options = a;
        }
      if (!options) {
        finish(chosen);
        return;
      }
      for (let r of options) {
        chosen.push(r);
        dfs(used | r.mask);
        chosen.pop();
      }
    }
    dfs(0n);
  }
  function complete(group: Row[]) {
    // Fix the first copy as the coordinate system. Every other copy is an
    // isometry mapping its dark cells onto exactly the selected dark subset.
    let base = group[0].cells,
      seed = base[0],
      maps = [Int32Array.from(g.active.keys())];
    const light = cells.filter((c) => !E[c]);
    function add(j: number, allowed: number[]) {
      tick();
      if (j === group.length) {
        let rows: Row[] = [];
        for (let c of allowed) {
          const a = maps.map((m) => m[c]);
          if (new Set(a).size === k) rows.push({ cells: a, mask: mask(a) });
        }
        cover(rows, light, (chosen) => {
          group.forEach((r, i) => r.cells.forEach((c) => (labels[c] = i)));
          for (let r of chosen) r.cells.forEach((c, i) => (labels[c] = i));
          leaf();
        });
        return;
      }
      for (let dest of group[j].cells)
        for (let flip of [0, 1])
          for (let sx of [-1, 1])
            for (let sy of [-1, 1]) {
              const m = new Int32Array(n).fill(-1);
              for (let c of cells) {
                let x = (c % g.w) - (seed % g.w),
                  y = Math.floor(c / g.w) - Math.floor(seed / g.w);
                if (flip) [x, y] = [y, x];
                x = (dest % g.w) + sx * x;
                y = Math.floor(dest / g.w) + sy * y;
                if (x >= 0 && y >= 0 && x < g.w && y < g.h && g.active[y * g.w + x]) m[c] = y * g.w + x;
              }
              if (base.some((c) => m[c] < 0 || !(bit[m[c]] & group[j].mask))) continue;
              const next = allowed.filter((c) => m[c] >= 0 && !E[m[c]] && maps.every((a) => a[c] !== m[c]));
              if (next.length * k < light.length) continue;
              maps.push(m);
              add(j + 1, next);
              maps.pop();
            }
    }
    add(1, light);
  }
  try {
    for (k = 1; k <= D.length; k++) {
      if (D.length % k || cells.length % k) continue;
      const size = cells.length / k,
        dark = D.length / k,
        groups = new Map<string, Row[]>();
      function store(a: number[]) {
        if (groups.size >= 50000) throw done;
        const key = meticulousFreeKey(g.w, a, E);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push({ cells: a.slice(), mask: mask(a) });
      }
      if (size <= 5) {
        connected(
          cells,
          g.adj.map((a) => [...a]),
          g.active,
          (a) => {
            tick();
            if (a.length === size && a.filter((c) => E[c]).length === dark) store(a);
            return a.length < size;
          },
        );
        for (let rows of groups.values())
          cover(rows, cells, (chosen) => {
            chosen.forEach((r, i) => r.cells.forEach((c) => (labels[c] = i)));
            leaf();
          });
      } else {
        function choose(i: number, a: number[]) {
          tick();
          if (a.length === dark) {
            store(a);
            return;
          }
          for (let j = i; j < D.length; j++) choose(j + 1, a.concat(D[j]));
        }
        choose(0, []);
        for (let rows of groups.values()) if (rows.length >= k) cover(rows, D, complete);
      }
    }
    return { nodes, exhausted: Date.now() < end };
  } catch (err) {
    if (err !== done) throw err;
    return { nodes, exhausted: false };
  }
}

// Distinct positive etched quotas consume all etched cells. Each region
// has one rectangle and one connected pristine side containing its badge.
export function rectangleProof(
  e: Engine,
  s: State,
  end: number,
  budget: number,
  pref: Labels | undefined,
  accept: (labels: Labels) => boolean,
) {
  const g = e.grid,
    p = e.puzzle,
    D = p.etched ?? [],
    cl = p.clues.filter((c) => c.type === 'areaAffinity');
  if (
    g.cells > 200 ||
    !cl.length ||
    D.some((i) => !g.active[i]) ||
    new Set(D).size !== D.length ||
    g.extraEdges?.length ||
    p.clues.find((c) => c.type === 'sectioned')?.count !== 2 ||
    !p.clues.some((c) => c.type === 'etchedBoxy') ||
    cl.some((c) => c.material !== 'etched' || c.value < 1 || !Number.isInteger(c.value) || !g.active[c.cell] || D.includes(c.cell)) ||
    new Set(cl.map((c) => c.value)).size !== cl.length ||
    cl.reduce((s, c) => s + c.value, 0) !== D.length
  )
    return;
  const l = new Int32Array(g.cells).fill(-1),
    light = Array.from(g.active.keys()).filter((j) => g.active[j] && !D.includes(j)),
    adj = g.adj.map((a) => a.filter((i) => light.includes(i)));
  const q = new Int32Array(g.cells),
    seen = new Uint32Array(g.cells);
  type Goal = { tip: number; id: number; hit: boolean[] };
  let nodes = 0,
    stamp = 0;
  const stop = Symbol();
  function tick() {
    if (nodes >= budget || Date.now() >= end) throw stop;
    nodes++;
  }
  function fill() {
    tick();
    let pivot = -1,
      best = Infinity,
      choices: number[] = [];
    for (let c of light)
      if (l[c] < 0) {
        let n = 1;
        seen[c] = ++stamp;
        q[0] = c;
        const opts = new Set<number>();
        for (let j = 0; j < n; j++)
          for (let v of adj[q[j]])
            if (seen[v] !== stamp) {
              seen[v] = stamp;
              if (l[v] >= 0) opts.add(l[v]);
              else q[n++] = v;
            }
        if (!opts.size) return;
        if (opts.size < best) {
          best = opts.size;
          pivot = c;
          choices = [...opts];
        }
      }
    if (pivot < 0) {
      if (valid(e, s, l) && accept(l.slice())) throw stop;
      return;
    }
    for (let id of choices) {
      l[pivot] = id;
      fill();
      l[pivot] = -1;
    }
  }
  function route(goals: Goal[]) {
    tick();
    let z: Goal | undefined,
      choices: number[] = [],
      score = Infinity;
    for (let a of goals) {
      if (a.hit[a.tip]) continue;
      const opts = [];
      let n = 1,
        found = false;
      seen[a.tip] = ++stamp;
      q[0] = a.tip;
      for (let j = 0; j < n && !found; j++)
        for (let v of adj[q[j]]) {
          if (l[v] >= 0 || seen[v] === stamp || adj[v].some((i) => l[i] === a.id && i !== a.tip)) continue;
          if (j === 0) opts.push(v);
          if (a.hit[v]) found = true;
          q[n++] = v;
          seen[v] = stamp;
        }
      if (!found) return;
      if (opts.length < score) {
        score = opts.length;
        choices = opts;
        z = a;
      }
    }
    if (!z) {
      fill();
      return;
    }
    const old = z.tip;
    for (let v of choices) {
      l[v] = z.id;
      z.tip = v;
      route(goals);
      l[v] = -1;
      z.tip = old;
    }
  }
  function place(id: number) {
    tick();
    if (id === cl.length) {
      const goals = cl.map(({ cell }, i) => ({
        tip: cell,
        id: i,
        hit: g.adj.map((a) => a.some((c) => D.includes(c) && l[c] === i)),
      }));
      route(goals);
      return;
    }
    const { value: n, cell } = cl[id];
    l[cell] = id;
    for (let i of D)
      for (let w = 1; w <= n; w++)
        if (n % w === 0 && (i % g.w) + w <= g.w) {
          const rect = Array.from({ length: n }, (_, j) => i + (j % w) + g.w * Math.floor(j / w));
          if (rect.some((c) => !D.includes(c) || l[c] >= 0)) continue;
          for (let c of rect) l[c] = id;
          place(id + 1);
          for (let c of rect) l[c] = -1;
        }
    l[cell] = -1;
  }
  try {
    place(0);
    return { nodes, exhausted: Date.now() < end };
  } catch (err) {
    if (err !== stop) throw err;
    return { nodes, exhausted: false };
  }
}
