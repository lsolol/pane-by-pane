import { buildEtchedMask, meticulousFreeKey } from './rules/dlc.ts';
import { canCompareOwners, ownerCases } from './ownerCases.ts';
import { propagate, verify, type Engine } from './engine.ts';
import { JOIN, WALL, State } from './state.ts';
import type { Deduction } from './rules/rule.ts';
import { vertexCells, makeGrid, edgeBetween } from './grid.ts';
import { twinSupport } from './rules/shapeSupport.ts';
import { isRectangle, type BoxyRule } from './rules/boxy.ts';
import { regionOptions } from './rules/regionOptions.ts';
import { symbolCells } from './rules/solitude.ts';
import { regionKey } from './shape.ts';

interface Cover {
  used: bigint;
  joins: bigint;
  walls: bigint;
  shapes: bigint;
  pairs: number[];
}

// A number larger than half the board names a unique region. Place
// minimum-size regions around it and keep a connected space for it.
export function majoritySizes(engine: Engine) {
  const { clues } = engine.puzzle;
  const size = clues.find(c => c.type === 'range')?.min;
  if (clues.some(c => c.type === 'meticulous') || !size || size > 5 || !clues.some(c => c.type === 'mismatch') ||
      !clues.some(c => c.type === 'sizeSeparation')) return;
  const numbers = clues.filter(c => c.type === 'areaNumber');
  const large = numbers.find(c => 2 * c.value > engine.grid.activeCount)?.value;
  if (!large || size >= large || numbers.some(c => c.value !== size && c.value !== large)) return;
  const small = numbers.filter(c => c.value === size).map(c => c.cell);
  if (!small.length || small.length > 30) return;
  return { size, large, small, big: numbers.filter(c => c.value === large).map(c => c.cell) };
}

function majoritySupport(engine: Engine, state: State, deadline: number,
  { size, large, small, big }: NonNullable<ReturnType<typeof majoritySizes>>): Deduction[] {
  const g = engine.grid;
  const ids = new Set([...state.comps.values()].filter(c => c.lo <= size && c.hi >= size).map(c => c.id));
  const lists: number[][][] = [];
  if (!regionOptions(state, engine.rules, [], false, lists, { ids, deadline, target: size }) ||
      lists.length !== ids.size) return [];
  const flags = Array.from(g.active.keys(), c => 1n << BigInt(c));
  const mask = (cells: number[]) => cells.reduce((m, c) => m | flags[c], 0n);
  const forbidden = mask(small), required = mask(big);
  const board = mask(Array.from(g.active.keys()).filter(c => g.active[c]));
  const east = mask(Array.from(g.active.keys()).filter(c => c % g.w !== g.w - 1));
  const west = east << 1n, width = BigInt(g.w);
  // Ignoring internal walls overestimates reach and cannot exclude a solution.
  function fits(used: bigint) {
    const allowed = board & ~(used | forbidden);
    let reached = flags[big[0]], old = 0n;
    while (reached !== old) {
      old = reached;
      reached |= ((old >> width) | (old << width) | ((old & east) << 1n) | ((old & west) >> 1n)) & allowed;
    }
    if ((required & reached) !== required) return false;
    let count = 0;
    for (let m = reached; m; m &= m - 1n) count++;
    return count >= large;
  }
  interface Placement { cells: bigint; blocked: bigint; shape: number; marks: number }
  const shapes = new Map<string, number>(), seen = new Set<bigint>();
  const columns: Placement[][] = small.map(() => []);
  const fillers: Placement[] = [];
  for (const list of lists) for (const cells of list) {
    if (cells.length !== size) continue;
    const bits = mask(cells);
    if (seen.has(bits) || (bits & required)) continue;
    seen.add(bits);
    const border = mask(cells.flatMap(c => g.adj[c])) & ~bits;
    if (border & forbidden) continue;
    const key = regionKey(g.w, cells);
    if (!shapes.has(key)) shapes.set(key, 1 << shapes.size);
    const marks = small.reduce((m, c, i) => bits & flags[c] ? m | (1 << i) : m, 0);
    const tile = { cells: bits, blocked: bits | border, shape: shapes.get(key)!, marks };
    if (!marks) fillers.push(tile);
    else for (let i = 0; i < small.length; i++) if (marks & (1 << i)) columns[i].push(tile);
  }
  const full = (1 << small.length) - 1;
  let layer: Placement[] = [{ cells: 0n, blocked: 0n, shape: 0, marks: 0 }];
  const support = new Uint8Array(g.edges);
  let tableMaxWidth = 1;
  for (let spare = g.activeCount - large; spare >= 0 && layer.length; spare -= size) {
    const next: Placement[] = [];
    for (const row of layer) {
      if (Date.now() >= deadline || next.length > 40000) return [];
      if (row.marks === full && !spare) {
        // Two small regions cannot touch. Every border therefore
        // separates a small region from the single remaining region.
        for (let e = 0; e < g.edges; e++)
          support[e] |= !!(row.cells & flags[g.edgeA[e]]) === !!(row.cells & flags[g.edgeB[e]]) ? JOIN : WALL;
        continue;
      }
      if (spare < size) continue;
      // More unclaimed space could contain regions of other sizes.
      // Abandon the deduction instead of assuming they are all small.
      if (row.marks === full && spare > size) return [];
      let options: Placement[] | undefined;
      for (let rem = full ^ row.marks; rem; rem &= rem - 1) {
        const col = columns[31 - Math.clz32(rem & -rem)];
        const available = col.filter(t => !(t.cells & row.blocked) && !(t.shape & row.shape));
        if (!options || options.length > available.length) options = available;
        if (!options.length) break;
      }
      for (const t of options ?? fillers) {
        if ((t.cells & row.blocked) || (t.shape & row.shape)) continue;
        const cells = row.cells | t.cells;
        if (fits(cells)) next.push({ cells, blocked: row.blocked | t.blocked,
          marks: row.marks | t.marks, shape: row.shape | t.shape });
      }
    }
    tableMaxWidth = Math.max(tableMaxWidth, next.length);
    layer = next;
  }
  const out: Deduction[] = [];
  for (const [edge, value] of support.entries()) if (!state.edge[edge] && (value === JOIN || value === WALL))
    out.push({ edge, value, technique: 'cover-table', tier: 6, tableMaxWidth });
  return Date.now() >= deadline ? [] : out;
}

interface Row extends Cover {
  wtCounts: number[];
  frontierBySize: bigint[];
}

interface Tile extends Cover {
  size: number;
  adjMask: bigint;
}

// A disjoint wall pair excludes at least one cell from a large region.
// When those exclusions exhaust the complement, each pair contributes
// exactly one outside cell and every unmatched square is inside.
function majorityOutlines(state: State, all: number[], anchor: number, deadline: number) {
  const g = state.grid;
  const outside = all.length - state.comp(anchor).lo;
  if (outside < 1 || outside > 14 || outside * 2 >= all.length) return;
  const paired = new Uint8Array(g.cells);
  const pairs: number[][] = [];
  for (let e = 0; e < g.edges; e++) {
    const a = g.edgeA[e], b = g.edgeB[e];
    if (state.edge[e] !== WALL || paired[a] || paired[b]) continue;
    paired[a] = paired[b] = 1;
    pairs.push([a, b]);
  }
  if (pairs.length !== outside) return;
  const lists: number[][] = [];
  const inside = new Uint8Array(g.cells);
  const seen = new Int32Array(g.cells);
  choices: for (let mask = 0; mask < 1 << outside; mask++) {
    if (Date.now() >= deadline) return;
    inside.fill(1);
    pairs.forEach((p, i) => inside[p[(mask >> i) & 1]] = 0);
    if (!inside[anchor]) continue;
    for (let e = 0; e < g.edges; e++) {
      const a = inside[g.edgeA[e]], b = inside[g.edgeB[e]];
      if (state.edge[e] === WALL && a && b || state.edge[e] === JOIN && a !== b) continue choices;
    }
    // The main outline must connect. Every remaining pocket must be
    // large enough to accommodate each of its component minima.
    for (const start of all) {
      if (seen[start] === mask + 1) continue;
      const queue = [start];
      seen[start] = mask + 1;
      for (const a of queue) for (let j = 0; j < g.adj[a].length; j++) {
        const b = g.adj[a][j];
        if (inside[a] !== inside[b] || seen[b] === mask + 1 || state.edge[g.adjEdge[a][j]] === WALL) continue;
        seen[b] = mask + 1;
        queue.push(b);
      }
      if (inside[start] && queue.length !== all.length - outside) continue choices;
      if (queue.some(c => state.comp(c).lo > queue.length)) continue choices;
    }
    lists.push(all.filter(c => inside[c]));
  }
  return lists;
}

export function fullTowers({ grid: g, puzzle: { clues } }: Engine): number[][] {
  const range = clues.find(c => c.type === 'range');
  if (!range?.min || range.min !== range.max) return [];
  const count = g.activeCount / range.min;
  const groups = clues.flatMap(c => c.type === 'watchtower' && c.count === count
    ? [vertexCells(g, c.x, c.y).filter(a => a >= 0)] : []);
  return groups.filter(group => group.length === count);
}

// An outline must meet every required group (a full tower or a single
// forced cell). Distance to each group bounds the additional area needed.
function placementFilter(state: State, groups: number[][], size: number, demand?: Int32Array) {
  const g = state.grid;
  const distances = groups.map(group => {
    const d = new Int32Array(g.cells).fill(g.cells + 1);
    for (const c of group) d[c] = 0;
    const queue = group.slice();
    for (const a of queue) for (let j = 0; j < g.adj[a].length; j++) {
      const b = g.adj[a][j];
      if (d[b] <= d[a] + 1 || state.edge[g.adjEdge[a][j]] === WALL) continue;
      d[b] = d[a] + 1;
      queue.push(b);
    }
    return d;
  });
  const seen = new Int32Array(g.cells), queue = new Int32Array(g.cells);
  let stamp = 0;
  return (cells: number[], inside: Int32Array) => {
    for (const d of distances) if (!cells.some(c => d[c] <= size - cells.length)) return true;
    if (cells.length !== size) return false;
    // Each pocket outside a finished placement must fit whole regions.
    stamp++;
    for (let c = 0; c < g.cells; c++) {
      if (!g.active[c] || inside[c] || seen[c] === stamp) continue;
      queue[0] = c;
      seen[c] = stamp;
      let n = 1, total = 0;
      for (let i = 0; i < n; i++) {
        const a = queue[i];
        if (demand) total += demand[a];
        for (let j = 0; j < g.adj[a].length; j++) {
          const b = g.adj[a][j];
          if (inside[b] || seen[b] === stamp || state.edge[g.adjEdge[a][j]] === WALL) continue;
          seen[b] = stamp;
          queue[n++] = b;
        }
      }
      if (demand ? n !== total : n % size) return true;
    }
    return false;
  };
}

// Removing whole placements leaves every other region in a single
// connected pocket. Even using the entire pocket must satisfy the
// minimum area and every directional count of its remaining clues.
function compassPockets(engine: Engine, state: State, flags: bigint[], leaves: Set<number>) {
  const g = engine.grid;
  const seen = new Int32Array(g.cells), queue = new Int32Array(g.cells);
  const clues = engine.puzzle.clues.filter(c => c.type === 'compass' || c.type === 'areaNumber');
  let stamp = 0;
  return (used: bigint) => {
    for (const clue of clues) {
      const a = clue.cell;
      if (used & flags[a]) continue;
      stamp++;
      queue[0] = a;
      seen[a] = stamp;
      let count = 1, up = 0, down = 0, left = 0, right = 0;
      const x = a % g.w, y = Math.floor(a / g.w);
      for (let i = 0; i < count; i++) {
        const c = queue[i], cx = c % g.w, cy = Math.floor(c / g.w);
        if (cx < x) left++;
        if (cx > x) right++;
        if (cy < y) up++;
        if (cy > y) down++;
        if (c !== a && leaves.has(c)) continue;
        for (let j = 0; j < g.adj[c].length; j++) {
          const b = g.adj[c][j];
          if (seen[b] === stamp || state.edge[g.adjEdge[c][j]] === WALL || (used & flags[b])) continue;
          seen[b] = stamp;
          queue[count++] = b;
        }
      }
      if (count < state.comp(a).lo) return false;
      if (clue.type === 'compass' &&
          (up < clue.up || down < clue.down || left < clue.left || right < clue.right)) return false;
    }
    return true;
  };
}

/** A placement table, folded one required cell at a time. Histories
 * occupying the same cells and carrying the same pending shape constraints
 * admit the same continuations. Intersect, never union, their forced marks. */
export function coverSupport(engine: Engine, state: State, deadline: number,
  budget?: { anchors: number[]; masks: Uint8Array }, explain = false): Deduction[] {
  if (Date.now() >= deadline) return [];
  const sizesForMajority = majoritySizes(engine);
  if (sizesForMajority) return majoritySupport(engine, state, deadline, sizesForMajority);
  const {
    grid: g,
    puzzle: { clues },
    rules,
  } = engine;
  const box = rules.find((r) => r.kind === 'boxy') as BoxyRule | undefined;
  const rose = clues.find((c) => c.type === 'rose');
  const range = clues.find((c) => c.type === 'range');
  const groups = fullTowers(engine);
  const owners = budget ? budget.anchors : clues.some((c) => c.type === 'solitude')
    ? symbolCells(clues)
    : rose?.symbols.filter((s) => s.symbol === 0).map((s) => s.cell) ?? groups[0];
  const etched = clues.some(c => c.type === 'meticulous') ? buildEtchedMask(g, engine.puzzle.etched) : undefined;
  const distinct = clues.some((c) => c.type === 'mismatch');
  const pairs = clues.filter((c) => c.type === 'gemini' || c.type === 'delta');
  const nums = clues.filter((c) => c.type === 'areaNumber').map((c) => c.cell);
  // Large, incomplete catalogs of numbered regions compete with local
  // proofs for time. Bound this pass and discard it if unfinished.
  if (Number.isFinite(deadline) && !owners && nums.length >= 16 && !clues.some(c => c.type === 'polyomino'))
    deadline = Math.min(deadline, Date.now() + 180);
  const all = Array.from({ length: g.cells }, (_, i) => i).filter((c) => g.active[c]);
  const shapesOnly = clues.filter(c => c.type === 'polyomino');
  const tiles = shapesOnly.map(c => c.cell);
  // Place the small fixed shapes first. Rose symbols left uncovered
  // then count the exact number of regions in the complement.
  const compareOwners = !budget && canCompareOwners(engine);
  const partial = rose?.symbolCount === 1 && tiles.length > 0 && !clues.some(c => c.type === 'solitude') &&
    tiles.length < rose.symbols.length && tiles.length + 2 >= rose.symbols.length;
  const separate = clues.some(c => c.type === 'sizeSeparation');
  const numbered = separate && rose && nums.length && !tiles.length && !range && !pairs.length;
  const complete = !compareOwners && !partial && !numbered && (!!owners || (range?.max ?? Infinity) <= 7 ||
    (!!box && !nums.length && !clues.some(c => c.type === 'polyomino' || c.type === 'gemini')));
  const twinCells = pairs.filter((c) => c.type === 'gemini').flatMap((c) => [c.edge.a, c.edge.b]);
  const marked = [...twinCells, ...tiles];
  const compass = !complete && !owners && !marked.length && clues.some(c => c.type === 'compass');
  const leaves = new Set(compass ? clues.flatMap(c =>
    c.type === 'fenceShape' && [7, 11, 13, 14].includes(c.sides) ? [c.cell] : []) : []);
  const bounded = compass ? clues.flatMap(c => (c.type === 'compass' || c.type === 'areaNumber') &&
    (leaves.size || state.comp(c.cell).hi <= 24 || state.unknownCount <= 60 && state.comp(c.cell).lo > 1) ? [c.cell] : []) : nums;
  const anchors = compareOwners || partial ? tiles : numbered ? nums : owners ?? (complete ? all : marked.length ? marked : bounded);
  const hooks = rules.filter(r => r.placementConflict);
  if (!anchors.length && !compareOwners) return [];
  const ids = new Set(anchors.map((c) => state.compOf[c]));
  const lists: number[][][] = [];
  const majority = !compareOwners && !complete && anchors.length === 1 && majorityOutlines(state, all, anchors[0], deadline);
  if (budget) {
    // Distinct owners exhaust the board, so their minima are exact.
    // Each singleton mask is a required terminal for its owner's outline.
    const demand = new Int32Array(g.cells);
    for (const c of anchors) demand[c] = state.comp(c).lo;
    for (const [h, a] of anchors.entries()) {
      const bit = 1 << h;
      const fixed = all.filter(c => budget.masks[c] === bit);
      const reject = placementFilter(state, fixed.map(c => [c]), demand[a], demand);
      if (!regionOptions(state, rules, [], false, lists, {
        ids: new Set([state.compOf[fixed[0]]]), deadline, target: demand[a],
        allow: c => !!(budget.masks[c] & bit),
        reject,
      }) || lists.length !== h + 1) return [];
    }
  } else if (compass) {
    // Only require anchors whose entire catalog was generated. A failed
    // enumeration contributes neither placements nor a required column.
    const priority = (c: number) => state.comp(c).hi <= 24 ? state.comp(c).hi : 24 + state.comp(c).lo;
    anchors.sort((a, b) => priority(a) - priority(b));
    const candidates = anchors.splice(0);
    const reject = leaves.size ? (cells: number[], inside: Int32Array) => {
      for (const c of cells) if (leaves.has(c)) {
        let degree = 0;
        for (const b of g.adj[c]) if (inside[b] && ++degree > 1) return true;
      }
      return false;
    } : undefined;
    const cutoff = Math.min(deadline, Date.now() + 400);
    for (const c of candidates) {
      if (Date.now() >= cutoff) break;
      const id = state.compOf[c];
      if (!ids.delete(id)) continue;
      const local: number[][][] = [];
      if (!regionOptions(state, rules, [], false, local, { ids: new Set([id]), deadline: cutoff, reject }) || !local.length) continue;
      lists.push(local[0]);
      anchors.push(c);
    }
    if (!anchors.length) return [];
  } else if (majority) lists.push(majority);
  else if (box) {
    for (const a of anchors) {
      const list = box.ownerRectangles(state, a);
      if (!list || Date.now() >= deadline) return [];
      const inside = new Int32Array(g.cells);
      lists.push(
        list.filter((cells, i) => {
          for (const c of cells) inside[c] = i + 1;
          return !hooks.some((r) => r.placementConflict!(state, state.comp(a), cells, inside, i + 1));
        }),
      );
    }
  } else if (anchors.length) {
    const reject = groups.length ? placementFilter(state, groups, range!.min!) : undefined;
    if (!regionOptions(state, rules, [], false, lists, { ids, deadline, reject }) || lists.length !== ids.size) return [];
  }
  // If the two size bands cannot overlap, each Difference clue must
  // use exactly one small placement. Give that requirement a column
  // so scarce shapes are allocated before unrelated cells.
  const differences = clues.filter(c => c.type === 'difference');
  const low = range?.min ?? 1, high = range?.max ?? g.activeCount;
  const scarce = complete && distinct ? differences.filter(c => 2 * c.value > high - low) : [];
  const linksBySize = scarce.length ? differences : [];
  const flags = Array.from({ length: Math.max(g.edges, g.cells + scarce.length) }, (_, i) => 1n << BigInt(i));
  const full = all.reduce((x, c) => x | flags[c], 0n);
  const fitsCompass = compass ? compassPockets(engine, state, flags, leaves) : undefined;
  const needed = complete ? all.concat(scarce.map((_, i) => g.cells + i)) : anchors;
  const towers = clues.filter(c => c.type === 'watchtower').map(c => ({
    count: c.count,
    mask: vertexCells(g, c.x, c.y).reduce((m, a) => a < 0 ? m : m | flags[a], 0n),
  }));
  const sizes = new Map<number, number>();
  const neighbours = separate ? g.adj.map(ns => ns.reduce((m, n) => m | flags[n], 0n)) : [];
  // Equal-size regions cannot be diagonally adjacent in a full Bricky
  // quad: either a side joins them or four walls meet.
  if (separate && clues.some(c => c.type === 'bricky')) {
    for (let y = 1; y < g.h; y++) for (let x = 1; x < g.w; x++) {
      const quad = vertexCells(g, x, y);
      if (quad.every(c => c >= 0)) for (let i = 0; i < 4; i++) neighbours[quad[i]] |= flags[quad[3-i]];
    }
  }
  const columns: Tile[][] = Array.from({ length: g.cells + scarce.length }, () => []);
  const shapes = new Map<string, number>();
  const seen = new Set<bigint>();
  for (const list of lists)
    for (const cells of list) {
      let used = 0n;
      for (const c of cells) used |= flags[c];
      if (seen.has(used)) continue;
      if (seen.size >= 40000 || (seen.size % 256 === 0 && Date.now() >= deadline)) return [];
      seen.add(used);
      if (fitsCompass && !fitsCompass(used)) continue;
      let adjMask = 0n, joins = 0n,
        walls = 0n;
      for (const c of cells)
        for (let j = 0; j < g.adj[c].length; j++) {
          const e = g.adjEdge[c][j];
          if (used & flags[g.adj[c][j]]) joins |= flags[e];
          else {
            walls |= flags[e];
          }
        }
      if (separate) for (const c of cells) adjMask |= neighbours[c];
      let shape = 0;
      if (distinct || pairs.length) {
        const key = etched ? meticulousFreeKey(g.w, cells, etched) : regionKey(g.w, cells);
        if (!shapes.has(key)) shapes.set(key, shapes.size + 1);
        shape = shapes.get(key)!;
      }
      if (separate && !sizes.has(cells.length)) sizes.set(cells.length, sizes.size);
      for (const [i, q] of scarce.entries())
        if (cells.length <= high - q.value && (used & (flags[q.edge.a] | flags[q.edge.b])))
          used |= flags[g.cells + i];
      const tile = {
        size: cells.length, adjMask,
        used,
        joins,
        walls,
        shapes: distinct ? 1n << BigInt(shape) : 0n,
        pairs: pairs.map((q) => (used & (flags[q.edge.a] | flags[q.edge.b]) ? shape : 0))
          .concat(linksBySize.map(q => used & (flags[q.edge.a] | flags[q.edge.b]) ? cells.length : 0)),
      };
      for (const c of cells) columns[c].push(tile);
      for (let i = 0; i < scarce.length; i++)
        if (used & flags[g.cells + i]) columns[g.cells + i].push(tile);
    }
  const first: Row = { wtCounts: towers.map(() => 0), frontierBySize: Array<bigint>(sizes.size).fill(0n), used: 0n, joins: 0n, walls: 0n, shapes: 0n, pairs: Array<number>(pairs.length + linksBySize.length).fill(0) };
  const widths: number[] = [];
  let layer = new Map<string | bigint, Row>([[0n, first]]);
  let work = 0;
  const order = needed.slice().sort((a, b) => columns[a].length - columns[b].length);
  const signature = (r: Row) => distinct || pairs.length || towers.length || separate
    ? [r.used, r.shapes, ...r.pairs, ...r.wtCounts, ...r.frontierBySize].join('/') : r.used;
  function frontier(used: bigint) {
    let mask = 0n;
    for (const c of all) if ((used & flags[c]) && (neighbours[c] & ~used)) mask |= flags[c];
    return mask;
  }
  const required = order.reduce((mask, c) => mask | flags[c], 0n);
  // Distinct fixed shapes cannot share a region. If they and one
  // differently sized number exhaust the board, each disconnected
  // pocket must exactly fit the clues left inside it.
  const number = clues.find(c => c.type === 'areaNumber');
  const demand = new Int32Array(g.cells);
  const packed = !complete && tiles.length > 0 && nums.length === 1 && number &&
    new Set(shapesOnly.map(c => state.comp(c.cell).shapes?.values().next().value)).size === tiles.length &&
    shapesOnly.every(c => {
      const comp = state.comp(c.cell);
      demand[c.cell] = comp.lo;
      return comp.shapes?.size === 1 && comp.lo === comp.hi && comp.lo !== number.value;
    }) && tiles.reduce((sum, c) => sum + demand[c], number.value) === all.length;
  if (packed) demand[number.cell] = number.value;
  const visited = new Int32Array(g.cells);
  let stamp = 0;
  function fitsPockets(used: bigint) {
    stamp++;
    for (const start of all) {
      if (visited[start] === stamp || (used & flags[start])) continue;
      const queue = [start];
      visited[start] = stamp;
      let sum = 0;
      for (const a of queue) {
        sum += demand[a];
        for (let j = 0; j < g.adj[a].length; j++) {
          const b = g.adj[a][j];
          if (visited[b] === stamp || (used & flags[b]) || state.edge[g.adjEdge[a][j]] === WALL) continue;
          visited[b] = stamp;
          queue.push(b);
        }
      }
      if (sum !== queue.length) return false;
    }
    return true;
  }
  for (let round = 0; round < order.length; round++) {
    let settled = true;
    const next = new Map<string | bigint, Row>();
    function save(row: Row) {
      const key = signature(row),
        prev = next.get(key);
      if (!prev) next.set(key, row);
      else {
        prev.joins &= row.joins;
        prev.walls &= row.walls;
      }
    }
    for (const row of layer.values()) {
      if (next.size > 40000 || Date.now() >= deadline) return [];
      if ((required & row.used) === required) {
        save(row);
        continue;
      }
      settled = false;
      // Advance one tile per layer. Use the cell with the fewest supports
      // to keep the table narrow, including any newly isolated corners.
      let options: Tile[] | undefined;
      for (const c of order) {
        if (row.used & flags[c]) continue;
        const viable: Tile[] = [];
        for (const t of columns[c]) {
          if (++work > 24000000) return [];
          if (row.used & t.used || row.shapes & t.shapes) continue;
          if (separate && (row.frontierBySize[sizes.get(t.size)!] & t.adjMask)) continue;
          if (linksBySize.length && linksBySize.some((q, j) => {
            const k = pairs.length + j;
            return t.pairs[k] && row.pairs[k] && Math.abs(t.size - row.pairs[k]) !== q.value;
          })) continue;
          viable.push(t);
          if (options && viable.length >= options.length) break;
        }
        if (!options || viable.length < options.length) options = viable;
        if (options.length <= 1 || (!owners && options.length > 100)) break;
      }
      tiles: for (const t of options!) {
        if (next.size > 40000 || Date.now() >= deadline) return [];
        const links = row.pairs.slice();
        for (let j = 0; j < links.length; j++)
          if (t.pairs[j]) {
            if (j < pairs.length && links[j] && (links[j] === t.pairs[j]) !== (pairs[j].type === 'gemini')) continue tiles;
            links[j] = links[j] ? 0 : t.pairs[j];
          }
        const used = row.used | t.used;
        if (fitsCompass && row.used && !fitsCompass(used)) continue;
        if (!complete && number && !(used & flags[number.cell])) {
          // The numbered region is still entirely outside the placed
          // outlines. Any spare cells must fit at least one more region.
          let spare = -number.value;
          for (const c of all) if (!(used & flags[c])) spare++;
          if (spare < 0 || (spare > 0 && spare < (range?.min ?? 1))) continue;
        }
        if (packed && !fitsPockets(used)) continue;
        const wtCounts = row.wtCounts.slice();
        for (let j = 0; j < towers.length; j++) {
          const { mask, count } = towers[j];
          if (!(mask & t.used)) continue;
          let left = mask & ~used;
          const n = ++wtCounts[j];
          if (n > count) continue tiles;
          if (!left) wtCounts[j] = 0;
          let possible = n;
          while (left) {
            left &= left - 1n;
            possible++;
          }
          if (possible < count) continue tiles;
        }
        let frontierBySize = row.frontierBySize;
        if (separate) {
          const index = sizes.get(t.size)!;
          if (frontierBySize[index] & t.adjMask) continue;
          const cut = frontier(used);
          frontierBySize = frontierBySize.map((m, j) => (j === index ? m | t.used : m) & cut);
        }
        save({
          used, wtCounts, frontierBySize,
          joins: row.joins | t.joins,
          walls: row.walls | t.walls,
          shapes: row.shapes | t.shapes,
          pairs: links,
        });
      }
    }
    if (!next.size) return [];
    widths.push(next.size);
    layer = next;
    if (settled) break;
  }
  let joins = -1n,
    walls = -1n,
    found = false;
  let survivors = 0;
  const compare = compareOwners ? ownerCases(engine, state, flags, deadline) : undefined;
  for (const r of layer.values()) {
    if (complete && r.used !== required) continue;
    if (Date.now() >= deadline) return [];
    if (compare) {
      const feasible = compare(r);
      if (feasible === undefined) return [];
      if (!feasible) continue;
    } else if (!complete && r.used !== full) {
      const rem = all.filter(c => !(r.used & flags[c]));
      if (rem.length < (range?.min ?? 1)) continue;
      if (partial) {
        const free = owners!.filter(c => !(r.used & flags[c]));
        if (!free.length) continue;
        const twins = free.length === 2 && pairs.some(p => p.type === 'gemini' &&
          !(r.used & (flags[p.edge.a] | flags[p.edge.b])));
        if (twins || free.length === 1) {
          const grid = makeGrid(g.w, g.h, Array.from(g.active.keys()).filter(c => !g.active[c] || (r.used & flags[c])));
          const sub = new State(grid);
          const edges = Array.from(grid.edgeA, (a, e) => edgeBetween(g, a, grid.edgeB[e]));
          for (const [e, original] of edges.entries()) sub.edge[e] = state.edge[original];
          if (twins) {
            const marks: Deduction[] = [];
            if (!twinSupport(sub, marks, undefined, free)) continue;
            for (const d of marks) {
              if (d.value === JOIN) r.joins |= flags[edges[d.edge]];
              else r.walls |= flags[edges[d.edge]];
            }
          } else {
            if (edges.some(e => state.edge[e] === WALL)) continue;
            for (const e of edges) r.joins |= flags[e];
          }
        }
      }
      const clue = clues.find(c => c.type === 'areaNumber' && c.value === rem.length && !(r.used & flags[c.cell]));
      if (clue?.type === 'areaNumber') {
        const inside = new Int32Array(g.cells);
        const queue = [clue.cell];
        inside[clue.cell] = 1;
        for (const a of queue) for (let j = 0; j < g.adj[a].length; j++) {
          const b = g.adj[a][j];
          if (inside[b] || (r.used & flags[b]) || state.edge[g.adjEdge[a][j]] === WALL) continue;
          inside[b] = 1;
          queue.push(b);
        }
        if (queue.length !== rem.length || (box && !isRectangle(g.w, rem)) ||
            hooks.some(h => h.placementConflict!(state, state.comp(clue.cell), rem, inside, 1))) continue;
        let legal = true;
        for (let e = 0; e < g.edges; e++) if (inside[g.edgeA[e]] && inside[g.edgeB[e]]) {
          if (state.edge[e] === WALL) { legal = false; break; }
          r.joins |= flags[e];
        }
        if (!legal) continue;
      }
    }
    if (!compare && !complete && layer.size <= 800) {
      if (Date.now() >= deadline) return [];
      const s = state.clone();
      let ok = true;
      for (let e = 0; e < g.edges; e++)
        if (!s.edge[e] && (r.joins | r.walls) & flags[e]) {
          if (!s.setEdge(e, r.joins & flags[e] ? JOIN : WALL)) {
            ok = false;
            break;
          }
        }
      if (!ok || !propagate(engine, s, { settledRef: { count: 0 } }) || (s.isComplete() && !verify(engine, s.labels())))
        continue;
      for (let e = 0; e < g.edges; e++)
        if (s.edge[e] === JOIN) r.joins |= flags[e];
        else if (s.edge[e] === WALL) r.walls |= flags[e];
    }
    joins &= r.joins;
    walls &= r.walls;
    survivors++;
    found = true;
  }
  const out: Deduction[] = [];
  let tableMaxWidth = 0;
  if (!explain) for (const width of widths) tableMaxWidth = Math.max(tableMaxWidth, width);
  const cellsOf = (t: Tile) => all.filter(c => t.used & flags[c]);
  if (found)
    for (let e = 0; e < g.edges; e++)
      if (!state.edge[e] && (joins | walls) & flags[e]) {
        const value = joins & flags[e] ? JOIN : WALL;
        if (!explain) {
          out.push({ edge: e, value, technique: compare ? 'owner-cases' : 'cover-table', tier: 6,
            tableMaxWidth, tableSurvivors: survivors });
          continue;
        }
        // Use an outline touching this edge, not the first column in the
        // table. An opposite mark cannot extend to a surviving combination.
        const start = columns[g.edgeA[e]].length ? g.edgeA[e] : g.edgeB[e];
        const choices = columns[start].slice(0, 64);
        const contrary = choices.filter(t => (value === JOIN ? t.walls : t.joins) & flags[e]);
        let opposite = contrary[0], blocked: number | undefined;
        // On small tables look for a short explanation: choosing this
        // outline would overlap every remaining way to cover another cell.
        if (all.length <= 64) for (const tile of contrary.slice(0, 4)) {
          blocked = order.find(c => c < g.cells && !(tile.used & flags[c]) &&
            columns[c].length > 0 && columns[c].length <= 32 && columns[c].every(t => t.used & tile.used));
          if (blocked !== undefined) { opposite = tile; break; }
        }
        // Follow forced non-overlapping placements until a cell loses
        // its last candidate. Never infer a failure from a partial column.
        const forced: number[][] = [];
        if (opposite && blocked === undefined && all.length <= 64) {
          let used = opposite.used;
          for (let pass = 0; pass < 8; pass++) {
            let next: Tile | undefined;
            for (const c of order) {
              if (c >= g.cells || (used & flags[c]) || columns[c].length > 64) continue;
              const feasible = columns[c].filter(t => !(t.used & used));
              if (!feasible.length) { blocked = c; break; }
              if (feasible.length === 1) next = feasible[0];
            }
            if (blocked !== undefined || !next) break;
            forced.push(cellsOf(next));
            used |= next.used;
          }
        }
        const samples = choices.filter(t => (value === JOIN ? t.joins : t.walls) & flags[e]).slice(0, 2).map(cellsOf);
        out.push({ edge: e, value, technique: compare ? 'owner-cases' : 'cover-table', tier: 6,
          table: { start, widths, survivors, samples, blocked, forced, rejected: opposite && cellsOf(opposite),
            failures: opposite && blocked === undefined && all.length <= 64
              ? explainOverlap(opposite.used, order, columns, flags, g.cells) : undefined } });
      }
  return Date.now() >= deadline ? [] : out;
}

// Explanation only. List the uncovered cells at every dead end of a
// small exact-cover fork. Discard the entire explanation on budget expiry.
function explainOverlap(start: bigint, order: number[], columns: Tile[][], flags: bigint[], cells: number) {
  let budget = 80;
  const failures: number[] = [];
  function check(used: bigint, depth: number): boolean {
    if (--budget < 0 || depth > 12) return false;
    let choices: Tile[] | undefined;
    for (const c of order) {
      if (c >= cells || (used & flags[c]) || columns[c].length > 64) continue;
      const options = columns[c].filter(t => !(t.used & used));
      if (!options.length) { failures.push(c); return true; }
      if (!choices || options.length < choices.length) choices = options;
    }
    return !!choices && choices.every(t => check(used | t.used, depth + 1));
  }
  return check(start, 0) ? failures : undefined;
}
