import { sectionDomains } from './sectionDomains.ts';
import { neighbourInDirection } from './grid.ts';
import { fenceRotations } from './rules/foreign.ts';
import { propagate, verify, type Engine } from './engine.ts';
import { JOIN, WALL, type State } from './state.ts';
import { buildEtchedMask, materialContacts, touchesFrameSide } from './rules/dlc.ts';
import { keyOrientations, canonical, parseKey } from './shape.ts';
import { proofSearch } from './proofSearch.ts';
import { cutoff } from './sectionCover.ts';
import type { Labels } from './types.ts';

// One named color per mandatory region. An optional spare bit represents
// arbitrary additional regions, never a claim that spare cells are joined.
export function seedProof(
  e: Engine,
  s: State,
  end: number,
  budget: number,
  pref: Labels | undefined,
  accept: (l: Labels) => boolean,
) {
  const g = e.grid,
    n = g.cells,
    cs = e.puzzle.clues,
    etched = buildEtchedMask(g, e.puzzle.etched);
  if (n > 200 || cs.some((c) => 'cell' in c && !g.active[c.cell])) return;
  const rose = cs.find((c) => c.type === 'rose');
  const shapes = cs.filter((c) => c.type === 'polyominoAffinity'),
    numbers = cs.filter((c) => c.type === 'areaAffinity');
  const solitude = cs.some((c) => c.type === 'solitude');
  const k = cs.find((c) => c.type === 'sectioned')?.count ?? 0;
  const contacts = materialContacts(g, etched).filter((i) => s.edge[i] !== WALL);
  const tight =
    k > 1 &&
    numbers.length > 1 &&
    numbers.every((c) => c.material === 'etched') &&
    new Set(numbers.map((c) => c.value)).size === numbers.length &&
    contacts.length === (k - 1) * numbers.length;
  const tiles =
    cs.every((c) => ['solitude', 'polyominoAffinity', 'pristineRange'].includes(c.type)) &&
    shapes.length > 1 &&
    shapes.every((c) => c.material === 'etched' && !c.separate && !etched[c.cell]) &&
    (solitude || new Set(shapes.map((c) => canonical(parseKey(c.shape)))).size === shapes.length);
  if (
    rose &&
    (!Number.isInteger(rose.symbolCount) ||
      rose.symbolCount < 1 ||
      rose.symbolCount > 24 ||
      rose.symbols.some((c) => !g.active[c.cell]))
  )
    return;
  const groups = rose
    ? Array.from({ length: rose.symbolCount }, (_, i) =>
        rose.symbols.filter((c) => c.symbol === i).map((c) => c.cell),
      )
    : [];
  if (rose && new Set(rose.symbols.map((c) => c.cell)).size !== rose.symbols.length) return;
  if (((tiles || tight) && rose) || (tiles && tight)) return;
  // Precision one gives exactly one named seed in every region.
  const single = !rose && !tight && !tiles && cs.some(c => c.type === 'etchedPrecision' && c.count === 1);
  const anchors = cs.filter(c => c.type === 'anchor');
  const exits = new Map<number, number>();
  if (anchors.length && cs.every(c => c.type === 'anchor')) {
    // A frame reachable in just one component forces the identity of
    // that anchor. Use distinct colors only when the exits conflict.
    for (const c of anchors) {
      const seen = new Set([c.cell]);
      let exit = -1;
      for (const a of seen) {
        if (touchesFrameSide(g, a, c.side)) {
          if (exit >= 0 && exit !== s.compOf[a]) return;
          exit = s.compOf[a];
        }
        for (let i = 0; i < g.adj[a].length; i++)
          if (s.edge[g.adjEdge[a][i]] !== WALL) seen.add(g.adj[a][i]);
      }
      if (exit < 0) return;
      exits.set(c.cell, exit);
    }
    const chosen = [...new Set(exits.values())];
    if (chosen.length !== 2) return;
    const owners = new Map(exits);
    for (const a of chosen) for (const i of s.compById[a]!.cells) owners.set(i, a);
    if (!g.edgeA.some((a, i) => s.edge[i] === WALL && owners.has(a) &&
        owners.has(g.edgeB[i]) && owners.get(a) !== owners.get(g.edgeB[i]))) return;
  }
  const seeds = exits.size ? [...new Set(exits.values())] :
    single ? Array.from(g.active.keys()).filter(i => g.active[i] && etched[i]) :
    tight ? numbers.map((c) => c.cell) : tiles ? shapes.map((c) => c.cell) : groups[0];
  if (!seeds || seeds.length < 2 || seeds.length > 16 || new Set(seeds).size !== seeds.length) return;
  const extra = exits.size || (tiles && !solitude) ? 1 << seeds.length : 0;
  const root = s.clone();
  let nodes = 0;
  function tick() {
    if (nodes >= budget || Date.now() >= end) throw cutoff;
    nodes++;
  }
  function run() {
    tick();
    if (tight) {
      // Distinct quotas need separate regions. Each consumes at least k-1
      // material contacts. Equality forces every available contact to join.
      for (const i of contacts) if (!root.setEdge(i, JOIN)) return;
      if (!propagate(e, root)) return;
    }
    const ids = root.compIds,
      idx = root.compOf,
      all = ((1 << seeds.length) - 1) | extra;
    const d = new Int32Array(n).fill(all);
    const adj = Array.from({ length: n }, () => [] as number[]),
      walls: number[][] = [];
    const weight = new Int32Array(n),
      dark = new Int32Array(n),
      light = new Int32Array(n);
    for (const a of ids)
      for (const i of root.compById[a]!.cells)
        if (etched[i]) dark[a]++;
        else light[a]++;
    for (let i = 0; i < g.edges; i++) {
      const a = idx[g.edgeA[i]],
        b = idx[g.edgeB[i]];
      if (a === b) continue;
      if (root.edge[i] === WALL) walls.push([a, b]);
      else if (!adj[a].includes(b)) {
        adj[a].push(b);
        adj[b].push(a);
      }
    }
    if (tight) for (const i of contacts) weight[idx[g.edgeA[i]]]++;
    const limit = cs.find((c) => c.type === 'pristineRange')?.max;
    const disc = new Int32Array(n),
      low = disc.slice(),
      required = disc.slice();
    for (let j = 0; j < seeds.length; j++) if (!(d[idx[seeds[j]]] &= 1 << j)) return;
    for (const [a, exit] of exits) if (!(d[idx[a]] &= 1 << seeds.indexOf(exit))) return;
    const calipers = cs.filter(c => c.type === 'calipers');
    const frames = anchors.map(c => ids.filter(a =>
      root.compById[a]!.cells.some(v => touchesFrameSide(g, v, c.side))));
    const unit = (m: number) => (m & (m - 1)) === 0;
    const balances = cs.filter((c) => c.type === 'balance');
    const fences = cs
      .filter((c) => c.type === 'fenceShape')
      .map((c) => ({
        at: idx[c.cell],
        sides: fenceRotations(c.sides),
        adj: [0, 1, 2, 3].map((j) => idx[neighbourInDirection(g, c.cell, j)] ?? -1),
      }));
    // On a single parity sublattice, round each coordinate in both
    // directions. Each grid edge survives exactly two of four projections.
    // A spanning tree of 2d-1 edges therefore has only two projected
    // vertices to spare beyond four copies of the d etched cells.
    const sparse =
      balances.length &&
      !extra &&
      !g.extraEdges?.length &&
      Array.from(g.active.keys()).every((i) => !etched[i] || (i % g.w & 1 && Math.floor(i / g.w) & 1));
    const proj = Array.from({ length: n }, (_, i) => {
      const x = i % g.w,
        y = Math.floor(i / g.w);
      return [0, 1, 2, 3].map((k) => {
        const u = x % 2 ? x : x + (k & 1 ? 1 : -1),
          v = y % 2 ? y : y + (k & 2 ? 1 : -1);
        return {
          key: (k * (g.h + 2) + v + 1) * (g.w + 2) + u + 1,
          cell: u >= 0 && v >= 0 && u < g.w && v < g.h && etched[v * g.w + u] ? idx[v * g.w + u] : -1,
        };
      });
    });
    const mark = new Uint8Array(n);
    for (const c of balances) mark[idx[c.cell]] = 1;
    const pinned = groups.slice(1).map((a) => a.map((i) => idx[i]));
    const match = cs.some(c => c.type === 'submatch');
    const ports = !match && rose && cs.some(c => c.type === 'etchedBoxy') &&
      groups.some(row => row.every(a => !etched[a])) && ids.length === g.activeCount
      ? adj.map(() => [] as number[]) : undefined;
    const symbols = new Int32Array(n);
    groups.forEach((row, i) => row.forEach(a => symbols[a] = 1 << i));
    const sections = rose && (match || cs.some(c => c.type === 'etchedBoxy'))
      ? sectionDomains(root, seeds, etched, match, tick, ports, symbols) : undefined;
    const cross = adj.map(() => [] as number[]);
    // With singleton sections, same-material edges cannot be used
    // even as intermediate steps on a route to a seed.
    if (match) for (let i = 0; i < g.edges; i++) {
      const a = g.edgeA[i], b = g.edgeB[i];
      if (etched[a] === etched[b] || idx[a] === idx[b] || root.edge[i] === WALL) continue;
      cross[idx[a]].push(idx[b]);
      cross[idx[b]].push(idx[a]);
    }
    const symbol = new Uint8Array(n);
    for (const group of pinned) for (const a of group) symbol[a] = 1;
    function paint(d: Int32Array) {
      tick();
      let changed = true;
      while (changed) {
        if (Date.now() >= end) throw cutoff;
        changed = false;
        for (const [a, b] of walls) {
          if (unit(d[a]) && d[a] !== extra && d[b] & d[a]) {
            if (!(d[b] &= ~d[a])) return;
            changed = true;
          }
          if (unit(d[b]) && d[b] !== extra && d[a] & d[b]) {
            if (!(d[a] &= ~d[b])) return;
            changed = true;
          }
        }
        for (const f of fences) {
          let center = 0;
          const support = [0, 0, 0, 0];
          for (let m = d[f.at]; m; m &= m - 1) {
            const bit = m & -m;
            rotation: for (const walls of f.sides) {
              for (let k = 0; k < 4; k++) {
                const a = f.adj[k];
                if (walls & (1 << k) ? (a >= 0 && d[a] === bit) : (a < 0 || !(d[a] & bit))) continue rotation;
              }
              center |= bit;
              for (let k = 0; k < 4; k++) support[k] |= walls & (1 << k) ? ~bit : bit;
            }
          }
          if (!center) return;
          if (center !== d[f.at]) {
            d[f.at] = center;
            changed = true;
          }
          for (let k = 0; k < 4; k++) {
            const a = f.adj[k];
            if (a >= 0 && d[a] & ~support[k]) {
              if (!(d[a] &= support[k])) return;
              changed = true;
            }
          }
        }
        for (let j = 0; j < seeds.length; j++) {
          const bit = 1 << j,
            seed = idx[seeds[j]];
          if (single) {
            for (let h = 0; h < anchors.length; h++) if (d[idx[anchors[h].cell]] === bit) {
              let last = -1;
              for (const a of frames[h]) if (d[a] & bit) {
                if (last >= 0) { last = -2; break; }
                last = a;
              }
              if (last === -1) return;
              if (last >= 0 && d[last] !== bit) { d[last] = bit; changed = true; }
            }
            let aspect;
            for (const c of calipers) if (d[idx[c.cell]] === bit) {
              if (aspect && aspect !== c.aspect) return;
              aspect = c.aspect;
            }
            if (aspect) {
              for (const c of calipers) if (c.aspect !== aspect && d[idx[c.cell]] & bit) {
                if (!(d[idx[c.cell]] &= ~bit)) return;
                changed = true;
              }
              let x0 = n, y0 = n, x1 = 0, y1 = 0, u0 = n, v0 = n, u1 = 0, v1 = 0;
              for (const a of ids) if (d[a] & bit) for (const i of root.compById[a]!.cells) {
                const x = i % g.w, y = Math.floor(i / g.w);
                u0 = Math.min(u0, x); v0 = Math.min(v0, y);
                u1 = Math.max(u1, x); v1 = Math.max(v1, y);
                if (d[a] === bit) {
                  x0 = Math.min(x0, x); y0 = Math.min(y0, y);
                  x1 = Math.max(x1, x); y1 = Math.max(y1, y);
                }
              }
              if (aspect === 'wide' ? u1 - u0 <= y1 - y0 :
                aspect === 'tall' ? v1 - v0 <= x1 - x0 : u1 - u0 < y1 - y0 || v1 - v0 < x1 - x0) return;
            }
          }
          let graph = ports ?? adj;
          if (sections) {
            const result = sections(d, j);
            if (result < 0) return;
            if (result & 1) changed = true;
            if (result & 2) graph = cross;
          }
          for (const domain of pinned) {
            let fixed = 0,
              count = 0,
              last = -1;
            for (const a of domain)
              if (d[a] & bit) {
                count++;
                last = a;
                if (d[a] === bit) fixed++;
              }
            if (!count || fixed > 1) return;
            if (count === 1 && !fixed) {
              d[last] = bit;
              changed = true;
            }
            if (fixed && count > 1)
              for (const a of domain)
                if (d[a] !== bit && d[a] & bit) {
                  d[a] &= ~bit;
                  changed = true;
                }
          }
          if (balances.length) {
            let lean;
            for (const c of balances)
              if (d[idx[c.cell]] === bit) {
                if (lean && lean !== c.lean) return;
                lean = c.lean;
              }
            if (lean) {
              for (const c of balances)
                if (c.lean !== lean && d[idx[c.cell]] & bit) {
                  if (!(d[idx[c.cell]] &= ~bit)) return;
                  changed = true;
                }
              let dl = 0,
                dh = 0,
                ll = 0,
                lh = 0;
              for (const a of ids)
                if (d[a] & bit) {
                  dh += dark[a];
                  lh += light[a];
                  if (d[a] === bit) {
                    dl += dark[a];
                    ll += light[a];
                  }
                }
              if (lean === 'equal' ? ll > dh || dl > lh : lean === 'pristine' ? lh <= dl : dh <= ll) return;
              if (lean === 'equal' && (ll === dh || dl === lh)) {
                for (const a of ids)
                  if (d[a] & bit && d[a] !== bit) {
                    if ((ll === dh && dark[a]) || (dl === lh && light[a])) {
                      d[a] = bit;
                      changed = true;
                    } else if ((ll === dh && light[a]) || (dl === lh && dark[a])) {
                      d[a] &= ~bit;
                      changed = true;
                    }
                  }
              }
              if (sparse && lean === 'equal') {
                const missing = new Set<number>();
                for (const a of ids)
                  if (d[a] === bit)
                    for (const i of root.compById[a]!.cells)
                      for (const { key, cell } of proj[i]) if (cell < 0 || !(d[cell] & bit)) missing.add(key);
                if (missing.size > 2) return;
                for (const a of ids)
                  if (d[a] & bit)
                    for (const i of root.compById[a]!.cells) {
                      let waste = missing.size;
                      for (const { key, cell } of proj[i]) if ((cell < 0 || !(d[cell] & bit)) && !missing.has(key)) waste++;
                      if (waste > 2) {
                        if (!(d[a] &= ~bit)) return;
                        changed = true;
                        break;
                      }
                      if (d[a] === bit && waste === 2)
                        for (const { cell } of proj[i])
                          if (cell >= 0 && d[cell] & bit && d[cell] !== bit) {
                            d[cell] = bit;
                            changed = true;
                          }
                    }
              }
            }
          }
          if (tight || (limit !== undefined && bit !== extra)) {
            let w = 0,
              b = 0,
              l = 0;
            for (const a of ids)
              if (d[a] === bit) {
                w += weight[a];
                b += dark[a];
                l += light[a];
              }
            if ((tight && (w >= k || b > numbers[j].value)) || (limit !== undefined && l > limit)) return;
            for (const a of ids)
              if (
                d[a] !== bit &&
                d[a] & bit &&
                ((tight && (w + weight[a] >= k || b + dark[a] > numbers[j].value)) ||
                  (limit !== undefined && l + light[a] > limit))
              ) {
                d[a] &= ~bit;
                changed = true;
              }
          }
          // Every required vertex must reach the seed. A DFS child with no
          // back edge above its parent can only reach it through that parent.
          disc.fill(0);
          let clock = 0;
          function visit(a: number, parent: number) {
            disc[a] = low[a] = ++clock;
            required[a] = +(d[a] === bit);
            for (const b of graph[a])
              if (b !== parent && d[b] & bit) {
                if (disc[b]) {
                  if (disc[b] < low[a]) low[a] = disc[b];
                  continue;
                }
                visit(b, a);
                if (low[b] < low[a]) low[a] = low[b];
                required[a] += required[b];
                if (required[b] && low[b] >= disc[a] && d[a] !== bit) {
                  d[a] = bit;
                  changed = true;
                }
              }
          }
          visit(seed, -1);
          for (const a of ids)
            if (!disc[a] && d[a] & bit) {
              if (!(d[a] &= ~bit)) return;
              changed = true;
            }
        }
      }
      let pivot = -1,
        best = -Infinity;
      for (const a of ids)
        if (!unit(d[a])) {
          let size = 0,
            near = 0;
          for (let m = d[a]; m; m &= m - 1) size++;
          for (const v of adj[a]) if (unit(d[v]) && d[v] & d[a] && d[v] !== extra) near++;
          const score =
            (match ? -200 * size : 0) +
            (rose && !balances.length && symbol[a] ? 300 : 0) +
            (sparse && mark[a] ? 500 : 0) +
            (sparse && dark[a] ? 20 : 0) +
            (near ? 100 : 0) -
            10 * size -
            near -
            adj[a].length +
            (dark[a] && tiles ? 200 : 0) +
            (weight[a] ? 200 : 0);
          if (score > best) {
            best = score;
            pivot = a;
          }
        }
      if (pivot < 0) {
        if (extra) {
          const child = root.clone();
          for (let i = 0; i < g.edges; i++) {
            const a = d[idx[g.edgeA[i]]],
              b = d[idx[g.edgeB[i]]];
            if ((a !== extra || b !== extra) && !child.setEdge(i, a === b ? JOIN : WALL)) return;
          }
          if (!propagate(e, child)) return;
          const r = proofSearch(e, child, 'growth', end, budget - nodes, pref, accept);
          nodes += r.nodes;
          if (!r.exhausted) throw cutoff;
        } else {
          const l = Int32Array.from(g.active, (v, i) => (v ? 31 - Math.clz32(d[idx[i]]) : -1));
          if (verify(e, l) && accept(l)) throw cutoff;
        }
        return;
      }
      for (let m = d[pivot]; m; m &= m - 1) {
        const next = d.slice();
        next[pivot] = m & -m;
        paint(next);
      }
    }
    if (!tiles) {
      paint(d);
      return;
    }
    const glass = Array.from(g.active.keys()).filter((i) => g.active[i] && etched[i]);
    const spare = glass.length - shapes.reduce((v, c) => v + parseKey(c.shape).length, 0);
    if (spare < 0) return;
    // These badges are separated either by Solitude or by different
    // shape keys. Their entire etched footprints must be disjoint.
    const options = shapes.map((c) => {
      const list: number[][] = [];
      for (const points of keyOrientations(c.shape))
        for (const cell of glass) {
          tick();
          const dx = (cell % g.w) - points[0][0],
            dy = Math.floor(cell / g.w) - points[0][1];
          if (points.some(([x]) => x + dx < 0 || x + dx >= g.w)) continue;
          const part = points.map(([x, y]) => x + dx + (y + dy) * g.w);
          if (part.every((i) => etched[i] && g.active[i])) list.push(part);
        }
      return list;
    });
    const occupied = new Uint8Array(n);
    function place(mask: number, d: Int32Array) {
      tick();
      if (!mask) {
        const next = d.slice();
        for (const i of glass) if (!occupied[i] && !(next[idx[i]] &= extra)) return;
        paint(next);
        return;
      }
      let best = Infinity,
        pivot = -1,
        rows: number[][] = [];
      for (let j = 0; j < seeds.length; j++)
        if (mask & (1 << j)) {
          const choices = options[j].filter((r) => r.every((i) => !occupied[i] && d[idx[i]] & (1 << j)));
          if (!choices.length) return;
          if (choices.length < best) {
            best = choices.length;
            pivot = j;
            rows = choices;
          }
        }
      for (const row of rows) {
        const next = d.slice();
        for (const i of row) {
          occupied[i] = 1;
          next[idx[i]] = 1 << pivot;
        }
        place(mask ^ (1 << pivot), next);
        for (const i of row) occupied[i] = 0;
      }
    }
    place((1 << seeds.length) - 1, d);
  }
  try {
    run();
    return { nodes, exhausted: Date.now() < end };
  } catch (err) {
    if (err !== cutoff) throw err;
    return { nodes, exhausted: false };
  }
}
