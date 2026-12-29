import { visibleCell, type BoardRotation } from './boardGeometry.ts';
import { initialState, propagate, verify, type Engine } from '../engine/engine.ts';
import { allDeductions } from '../engine/logical.ts';
import type { Deduction } from '../engine/rules/rule.ts';
import { M } from './i18n.ts';
import { JOIN, State, UNKNOWN, WALL as EWALL } from '../engine/state.ts';
import { WALL, type PlayerState } from './model.ts';
import { edgeBetween, neighbourInDirection, vertexCells, vertexEdges } from '../engine/grid.ts';
import { isRectangle } from '../engine/rules/boxy.ts';
import { fenceRotations } from '../engine/rules/foreign.ts';
import { buildEtchedMask, materialSections, meticulousFreeKey, meticulousTranslationKey, regionAspect, touchesFrameSide, translationKey } from '../engine/rules/dlc.ts';
import { canonical, parseKey, regionKey, shapeSize } from '../engine/shape.ts';
import type { Puzzle } from '../engine/types.ts';
import { ROSE_GLYPHS } from './board.ts';

/**
 * Bridge between the player's marks and the puzzle engine: completion in
 * either notation, error attribution, and logical hints.
 */

export type Completion = { done: true; by: 'borders' | 'paint' } | { done: false; reason: 'dangling' | 'incomplete' | 'wrong' };

/** Completion, like the original game: all borders drawn, or all cells painted. */
export function checkCompletion(engine: Engine, ps: PlayerState): Completion {
  const g = ps.grid;
  // Method 1: borders. Every wall must separate two different regions.
  const byWalls = ps.labelsByWalls();
  const regions = new Set(byWalls.filter((l) => l >= 0)).size;
  let dangling = false;
  // only the player's own walls can dangle; fixed walls are part of the board
  for (let e = 0; e < g.edges; e++) if (ps.edge[e] === WALL && byWalls[g.edgeA[e]] === byWalls[g.edgeB[e]]) dangling = true;
  if (!dangling && regions > 1 && verify(engine, byWalls)) return { done: true, by: 'borders' };

  // Method 2: paint. Every cell painted, no wall inside a paint region.
  const byPaint = ps.labelsByPaint();
  const allPainted = byPaint.every((l) => l !== -2);
  if (allPainted) {
    let wallInside = false;
    for (let e = 0; e < g.edges; e++) if (ps.isWall(e) && byPaint[g.edgeA[e]] === byPaint[g.edgeB[e]]) wallInside = true;
    if (!wallInside && verify(engine, byPaint)) return { done: true, by: 'paint' };
    return { done: false, reason: 'wrong' };
  }
  if (dangling) return { done: false, reason: 'dangling' };
  return { done: false, reason: 'incomplete' };
}

/** Facts the player has asserted, as engine edges, in the order they were made. */
function playerFacts(ps: PlayerState): { edge: number; value: 1 | 2; stamp: number; cell?: number }[] {
  const g = ps.grid;
  const facts: { edge: number; value: 1 | 2; stamp: number; cell?: number }[] = [];
  for (let e = 0; e < g.edges; e++) if (ps.edge[e] === WALL) facts.push({ edge: e, value: EWALL, stamp: ps.stamp[g.cells + e] });
  // Paint: two adjacent cells with the same paint id are joined (the later-painted cell is blamed).
  for (let e = 0; e < g.edges; e++) {
    const a = g.edgeA[e];
    const b = g.edgeB[e];
    if (ps.paint[a] && ps.paint[a] === ps.paint[b] && ps.edge[e] !== WALL) {
      const later = ps.stamp[a] >= ps.stamp[b] ? a : b;
      facts.push({ edge: e, value: JOIN, stamp: ps.stamp[later], cell: later });
    }
  }
  return facts.sort((x, y) => x.stamp - y.stamp);
}

/** Engine state with the player's facts applied and propagated, or null if they contradict. */
export function stateFromPlayer(engine: Engine, ps: PlayerState): State | null {
  const state = initialState(engine);
  if (!state) return null;
  for (const f of playerFacts(ps)) if (!state.setEdge(f.edge, f.value)) return null;
  return propagate(engine, state) ? state : null;
}

/**
 * Explicit rule violations in the player's marks. Deliberately *not* based on
 * the solver or the solution, so it never reveals anything the player could
 * not check by hand:
 *
 *   wall regions   (cells enclosed by walls; they can only be subdivided later)
 *                  → too small for a number / range / bank / polyomino, missing rose symbol;
 *                    once no bigger than the largest bank shape, the shape must be in the bank;
 *                    a polyomino clue whose region is exactly the shape's size must match it
 *   claimed regions (cells joined by paint; they can only grow)
 *                  → too big, two different numbers, duplicate rose symbol, two polyominoes
 *   definite regions (a wall region that is exactly one claimed region)
 *                  → exact checks: number, range, bank shape, polyomino, rose set,
 *                    plus pairwise Size Separation / Gemini / Delta / Inequality / Difference
 *                    between definite neighbours; Boxy / Non-Boxy shape checks
 *   solitude       → a wall region without a symbol, a claimed region with two
 *   markers        → paint across a Gemini/Delta/Inequality/Difference marker
 *   fixed walls    → paint across a wall that belongs to the board (the wall is flagged)
 *
 * Returns the violating cells and edges.
 */
export interface Violations {
  cells: Set<number>;
  edges: Set<number>;
}

export function findViolations(puzzle: Puzzle, ps: PlayerState): Violations {
  const g = ps.grid;
  const bad = new Set<number>();
  const badEdges = new Set<number>();
  const numbers = new Map<number, number>();
  const polys = new Map<number, string>();
  let rangeMin = 1;
  let rangeMax = Infinity;
  let bank: Set<string> | null = null;
  let bankMin = Infinity;
  let bankMax = 0;
  type Marker = { edge: number; kind: 'gemini' | 'delta' | 'inequality' | 'difference'; larger?: number; value?: number };
  const markers: Marker[] = [];
  let rose: { k: number; symbolOf: Int8Array } | null = null;
  let sizeSep = false;
  let solitude = false;
  let mingle = false;
  let match = false;
  let mismatch = false;
  let bricky = false;
  let loopy = false;
  const palisades: { cell: number; sides: number }[] = [];
  const fenceShapes: { cell: number; sides: number }[] = [];
  const compasses: { cell: number; up: number; down: number; left: number; right: number }[] = [];
  const towers: { x: number; y: number; count: number }[] = [];
  const etched = buildEtchedMask(g, puzzle.etched);
  const dlcReplicas: { cell: number; symbol: number }[] = [];
  const dlcCalipers: { cell: number; aspect: 'tall' | 'wide' | 'equal' }[] = [];
  const dlcAnchors: { cell: number; side: 'up' | 'right' | 'down' | 'left' }[] = [];
  const dlcBalloons: { cell: number; side: 'up' | 'right' | 'down' | 'left' }[] = [];
  const dlcBalances: { cell: number; lean: 'equal' | 'etched' | 'pristine' }[] = [];
  const dlcAreaAff: { cell: number; material: 'etched' | 'pristine'; value: number }[] = [];
  const dlcPolyAff: { cell: number; material: 'etched' | 'pristine'; shape: string }[] = [];
  let dlcSectioned: number | null = null;
  let dlcSubmatch = false;
  let dlcEtchedPrecision: number | null = null;
  let dlcMeticulous = false;
  const ranges = puzzle.clues.filter(c => c.type === 'etchedRange' || c.type === 'pristineRange');
  const pristineBoxy = puzzle.clues.some(c => c.type === 'pristineBoxy');
  const pristineNonBoxy = puzzle.clues.some(c => c.type === 'pristineNonBoxy');
  let dlcEtchedBoxy = false;
  let dlcEtchedNonBoxy = false;
  let boxy = false;
  let nonBoxy = false;
  for (const c of puzzle.clues) {
    switch (c.type) {
      case 'areaNumber':
        numbers.set(c.cell, c.value);
        break;
      case 'polyomino':
        polys.set(c.cell, canonical(parseKey(c.shape)));
        break;
      case 'range':
        if (c.min !== undefined) rangeMin = Math.max(rangeMin, c.min);
        if (c.max !== undefined) rangeMax = Math.min(rangeMax, c.max);
        break;
      case 'shapeBank': {
        const nextBank = new Set(c.shapes.map((k) => canonical(parseKey(k))));
        if (bank === null) bank = nextBank;
        else {
          const prev: Set<string> = bank;
          bank = new Set([...prev].filter((k) => nextBank.has(k)));
        }
        break;
      }
      case 'gemini':
      case 'delta':
        markers.push({ edge: edgeBetween(g, c.edge.a, c.edge.b), kind: c.type });
        break;
      case 'inequality':
        markers.push({ edge: edgeBetween(g, c.edge.a, c.edge.b), kind: 'inequality', larger: c.larger === 'a' ? c.edge.a : c.edge.b });
        break;
      case 'difference':
        markers.push({ edge: edgeBetween(g, c.edge.a, c.edge.b), kind: 'difference', value: c.value });
        break;
      case 'solitude':
        solitude = true;
        break;
      case 'mingle':
        mingle = true;
        break;
      case 'match':
        match = true;
        break;
      case 'mismatch':
        mismatch = true;
        break;
      case 'bricky':
        bricky = true;
        break;
      case 'loopy':
        loopy = true;
        break;
      case 'palisade':
        palisades.push({ cell: c.cell, sides: c.sides });
        break;
      case 'fenceShape':
        fenceShapes.push({ cell: c.cell, sides: c.sides });
        break;
      case 'compass':
        compasses.push({ cell: c.cell, up: c.up, down: c.down, left: c.left, right: c.right });
        break;
      case 'watchtower':
        towers.push({ x: c.x, y: c.y, count: c.count });
        break;
      case 'replicas':
        dlcReplicas.push({ cell: c.cell, symbol: c.symbol });
        break;
      case 'calipers':
        dlcCalipers.push({ cell: c.cell, aspect: c.aspect });
        break;
      case 'anchor':
        dlcAnchors.push({ cell: c.cell, side: c.side });
        break;
      case 'balloon':
        dlcBalloons.push({ cell: c.cell, side: c.side });
        break;
      case 'balance':
        dlcBalances.push({ cell: c.cell, lean: c.lean });
        break;
      case 'sectioned':
        dlcSectioned = c.count;
        break;
      case 'submatch':
        dlcSubmatch = true;
        break;
      case 'areaAffinity':
        dlcAreaAff.push({ cell: c.cell, material: c.material, value: c.value });
        break;
      case 'polyominoAffinity':
        dlcPolyAff.push({ cell: c.cell, material: c.material, shape: canonical(parseKey(c.shape)) });
        break;
      case 'etchedPrecision':
        dlcEtchedPrecision = c.count;
        break;
      case 'meticulous':
        dlcMeticulous = true;
        break;
      case 'etchedBoxy':
        dlcEtchedBoxy = true;
        break;
      case 'etchedNonBoxy':
        dlcEtchedNonBoxy = true;
        break;
      case 'boxy':
        boxy = true;
        break;
      case 'nonBoxy':
        nonBoxy = true;
        rangeMin = Math.max(rangeMin, g.extraEdges?.length ? 2 : 3);
        break;
      case 'rose': {
        const symbolOf = new Int8Array(g.cells).fill(-1);
        for (const s of c.symbols) symbolOf[s.cell] = s.symbol;
        rose = { k: c.symbolCount, symbolOf };
        break;
      }
      case 'sizeSeparation':
        sizeSep = true;
        break;
    }
  }
  if (bank) {
    for (const k of bank) {
      bankMin = Math.min(bankMin, shapeSize(k));
      bankMax = Math.max(bankMax, shapeSize(k));
    }
  }
  const minSize = Math.max(rangeMin, bank ? bankMin : 1);
  const maxSize = Math.min(rangeMax, bank ? bankMax : Infinity);
  const compassByCell = new Map(compasses.map((cp) => [cp.cell, cp]));
  const compassCounts = (cell: number, cells: number[]) => {
    const cx = cell % g.w;
    const cy = (cell - cx) / g.w;
    let up = 0, down = 0, left = 0, right = 0;
    for (const c of cells) {
      if (c === cell) continue;
      const px = c % g.w;
      const py = (c - px) / g.w;
      if (py < cy) up++;
      if (py > cy) down++;
      if (px < cx) left++;
      if (px > cx) right++;
    }
    return { up, down, left, right };
  };
  // Solitude counts every cell clue as a symbol
  const symbolCells = new Set<number>([
    ...numbers.keys(),
    ...polys.keys(),
    ...palisades.map((p) => p.cell),
    ...fenceShapes.map((f) => f.cell),
    ...compasses.map((cp) => cp.cell),
  ]);
  if (rose) for (let c = 0; c < g.cells; c++) if (rose.symbolOf[c] >= 0) symbolCells.add(c);
  const symbolCount = (cells: number[]) => cells.filter((c) => symbolCells.has(c)).length;

  const groups = (labels: Int32Array): number[][] => {
    const out: number[][] = [];
    for (let c = 0; c < g.cells; c++) if (labels[c] >= 0) (out[labels[c]] ??= []).push(c);
    return out.filter(Boolean);
  };
  const symbolMask = (cells: number[]): { mask: number; dup: boolean } => {
    let mask = 0;
    let dup = false;
    if (rose) for (const c of cells) {
      const s = rose.symbolOf[c];
      if (s < 0) continue;
      if (mask & (1 << s)) dup = true;
      mask |= 1 << s;
    }
    return { mask, dup };
  };
  const flag = (cells: number[]) => {
    for (const c of cells) bad.add(c);
  };

  // Separate regions at explicit walls (drawn or fixed) AND at boundaries between
  // two different painted regions, so adjacent differently-coloured painted tiles
  // are evaluated as distinct regions even before walls are drawn between them.
  for (const [a, b] of g.extraEdges ?? []) {
    if (ps.paint[a] && ps.paint[b] && ps.paint[a] !== ps.paint[b]) {
      bad.add(a);
      bad.add(b);
    }
  }
  const isSeparated = (e: number): boolean => {
    if (e >= ps.sideEdges) return false;
    if (ps.isWall(e)) return true;
    const a = g.edgeA[e];
    const b = g.edgeB[e];
    return ps.paint[a] !== 0 && ps.paint[b] !== 0 && ps.paint[a] !== ps.paint[b];
  };
  const byWalls = ps.components((e) => !isSeparated(e));
  const wallRegions = groups(byWalls);
  for (const cells of wallRegions) {
    const n = cells.length;
    let v = n < minSize;
    const key = bank || polys.size ? regionKey(g.w, cells) : '';
    // A walled pocket of size n can only be guaranteed indivisible under Shape Bank
    // when n < 2 * bankMin (otherwise it may still split into smaller bank shapes,
    // e.g. a 1x4 strip splitting into two 1x2 dominoes).
    if (bank && n <= bankMax && n < 2 * bankMin && !bank.has(key)) v = true;
    for (const c of cells) {
      const num = numbers.get(c);
      if (num !== undefined && n < num) v = true;
      const pk = polys.get(c);
      if (pk !== undefined && (n < shapeSize(pk) || (n === shapeSize(pk) && key !== pk))) v = true;
      const cp = compassByCell.get(c);
      if (cp) {
        const cnt = compassCounts(c, cells);
        if ((cp.up >= 0 && cnt.up < cp.up) || (cp.down >= 0 && cnt.down < cp.down) ||
            (cp.left >= 0 && cnt.left < cp.left) || (cp.right >= 0 && cnt.right < cp.right)) v = true;
      }
    }
    if (rose && symbolMask(cells).mask !== (1 << rose.k) - 1) v = true;
    if (solitude && symbolCount(cells) === 0) v = true;
    if (v) flag(cells);
  }

  // claimed regions (paint): can only grow
  const claimed = ps.components((e) => {
    if (e >= ps.sideEdges) return true;
    if (ps.isWall(e)) return false;
    const a = g.edgeA[e];
    return ps.paint[a] !== 0 && ps.paint[a] === ps.paint[g.edgeB[e]];
  });
  const claimedRegions = groups(claimed).filter((cells) => cells.length > 1 || ps.paint[cells[0]] !== 0);
  for (const cells of claimedRegions) {
    const n = cells.length;
    let v = n > maxSize;
    const nums = new Set<number>();
    const ps2 = new Set<string>();
    for (const c of cells) {
      const num = numbers.get(c);
      if (num !== undefined) {
        nums.add(num);
        if (n > num) v = true;
      }
      const pk = polys.get(c);
      if (pk !== undefined) {
        ps2.add(pk);
        if (n > shapeSize(pk)) v = true;
      }
      const cp = compassByCell.get(c);
      if (cp) {
        const cnt = compassCounts(c, cells);
        if ((cp.up >= 0 && cnt.up > cp.up) || (cp.down >= 0 && cnt.down > cp.down) ||
            (cp.left >= 0 && cnt.left > cp.left) || (cp.right >= 0 && cnt.right > cp.right)) v = true;
      }
    }
    if (nums.size > 1 || ps2.size > 1) v = true;
    if (rose && symbolMask(cells).dup) v = true;
    if (solitude && symbolCount(cells) > 1) v = true;
    if (v) flag(cells);
  }

  // definite regions: a wall region whose cells are one claimed region
  const definite = new Map<number, number[]>(); // wall label -> cells
  for (const cells of wallRegions) {
    const l = claimed[cells[0]];
    if (l >= 0 && cells.every((c) => claimed[c] === l) && cells.length === claimedRegions.find((r) => claimed[r[0]] === l)?.length) definite.set(byWalls[cells[0]], cells);
  }
  const shapeOf = new Map<number, string>();
  for (const [label, cells] of definite) {
    const n = cells.length;
    const key = regionKey(g.w, cells);
    shapeOf.set(label, dlcMeticulous ? meticulousFreeKey(g.w, cells, etched) : key);
    let v = n < rangeMin || n > rangeMax;
    if (bank && !bank.has(key)) v = true;
    for (const c of cells) {
      const num = numbers.get(c);
      if (num !== undefined && num !== n) v = true;
      const pk = polys.get(c);
      if (pk !== undefined && pk !== key) v = true;
      const cp = compassByCell.get(c);
      if (cp) {
        const cnt = compassCounts(c, cells);
        if ((cp.up >= 0 && cnt.up !== cp.up) || (cp.down >= 0 && cnt.down !== cp.down) ||
            (cp.left >= 0 && cnt.left !== cp.left) || (cp.right >= 0 && cnt.right !== cp.right)) v = true;
      }
    }
    if (rose) {
      const { mask, dup } = symbolMask(cells);
      if (dup || mask !== (1 << rose.k) - 1) v = true;
    }
    if (solitude && symbolCount(cells) !== 1) v = true;
    if (boxy && !isRectangle(g.w, cells)) v = true;
    if (nonBoxy && isRectangle(g.w, cells)) v = true;
    // Lunar Lights DLC definite-region checks
    if (ranges.length) {
      const dark = cells.filter(c => etched[c]).length;
      for (const range of ranges) {
        const count = range.type === 'etchedRange' ? dark : n - dark;
        if (count < (range.min ?? 0) || count > (range.max ?? Infinity)) v = true;
      }
    }
    if (pristineBoxy || pristineNonBoxy) {
      for (const part of materialSections(g, cells, etched)) {
        if (!etched[part[0]] && (isRectangle(g.w, part) ? pristineNonBoxy : pristineBoxy)) v = true;
      }
    }
    if (dlcSectioned !== null && materialSections(g, cells, etched).length !== dlcSectioned) v = true;
    if (dlcEtchedPrecision !== null && cells.filter((x) => etched[x] === 1).length !== dlcEtchedPrecision) v = true;
    if (dlcEtchedBoxy && materialSections(g, cells, etched).some((sec) => etched[sec[0]] === 1 && !isRectangle(g.w, sec))) v = true;
    if (dlcEtchedNonBoxy && materialSections(g, cells, etched).some((sec) => etched[sec[0]] === 1 && isRectangle(g.w, sec))) v = true;
    if (dlcSubmatch) {
      const secs = materialSections(g, cells, etched);
      if (secs.length > 1) {
        const k0 = regionKey(g.w, secs[0]);
        if (secs.some((sec) => regionKey(g.w, sec) !== k0)) v = true;
      }
    }
    for (const c of cells) {
      for (const cal of dlcCalipers) if (cal.cell === c && regionAspect(g.w, cells) !== cal.aspect) v = true;
      for (const anc of dlcAnchors) if (anc.cell === c && !cells.some((x) => touchesFrameSide(g, x, anc.side))) v = true;
      for (const bal of dlcBalloons) if (bal.cell === c && cells.some((x) => touchesFrameSide(g, x, bal.side))) v = true;
      for (const bl of dlcBalances) {
        if (bl.cell !== c) continue;
        const ec = cells.filter((x) => etched[x] === 1).length;
        const pc = cells.length - ec;
        if ((bl.lean === 'equal' && ec !== pc) || (bl.lean === 'etched' && ec <= pc) || (bl.lean === 'pristine' && pc <= ec)) v = true;
      }
      for (const aa of dlcAreaAff) {
        if (aa.cell !== c) continue;
        const want = aa.material === 'etched' ? 1 : 0;
        if (cells.filter((x) => etched[x] === want).length !== aa.value) v = true;
      }
      for (const pa of dlcPolyAff) {
        if (pa.cell !== c) continue;
        const want = pa.material === 'etched' ? 1 : 0;
        const mc = cells.filter((x) => etched[x] === want);
        if (mc.length !== shapeSize(pa.shape) || regionKey(g.w, mc) !== pa.shape) v = true;
      }
    }
    if (v) flag(cells);
  }
  // pairwise between definite neighbours
  if (sizeSep || mingle || markers.length) {
    for (let e = 0; e < g.edges; e++) {
      if (!isSeparated(e)) continue;
      const la = byWalls[g.edgeA[e]];
      const lb = byWalls[g.edgeB[e]];
      if (la === lb) continue;
      const A = definite.get(la);
      const B = definite.get(lb);
      if (!A || !B) continue;
      let bad = sizeSep && A.length === B.length;
      if (mingle && shapeOf.get(la) === shapeOf.get(lb)) bad = true;
      for (const m of markers) {
        if (m.edge !== e) continue;
        const sameShape = shapeOf.get(la) === shapeOf.get(lb);
        if (m.kind === 'gemini' && !sameShape) bad = true;
        if (m.kind === 'delta' && sameShape) bad = true;
        if (m.kind === 'inequality') {
          const big = byWalls[m.larger!] === la ? A : B;
          const small = big === A ? B : A;
          if (big.length <= small.length) bad = true;
        }
        if (m.kind === 'difference' && Math.abs(A.length - B.length) !== m.value) bad = true;
      }
      if (bad) {
        flag(A);
        flag(B);
      }
    }
  }
  // match / mismatch among definite regions
  if ((match || mismatch) && definite.size >= 2) {
    const entries = [...definite.entries()];
    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        const same = shapeOf.get(entries[i][0]) === shapeOf.get(entries[j][0]);
        if ((match && !same) || (mismatch && same)) {
          flag(entries[i][1]);
          flag(entries[j][1]);
        }
      }
    }
  }
  // Replicas: same letter must match shape+orientation; different letters must differ
  if (dlcReplicas.length >= 2) {
    for (let i = 0; i < dlcReplicas.length; i++) {
      const a = dlcReplicas[i], A = definite.get(byWalls[a.cell]);
      if (!A) continue;
      const ka = dlcMeticulous ? meticulousTranslationKey(g.w, A, etched) : translationKey(g.w, A);
      for (let j = i + 1; j < dlcReplicas.length; j++) {
        const b = dlcReplicas[j], B = definite.get(byWalls[b.cell]);
        if (!B) continue;
        const kb = dlcMeticulous ? meticulousTranslationKey(g.w, B, etched) : translationKey(g.w, B);
        if ((a.symbol === b.symbol && ka !== kb) || (a.symbol !== b.symbol && ka === kb)) {
          flag(A);
          flag(B);
        }
      }
    }
  }
  // palisade: a border on a side that joins, or paint across a side that is a border
  for (const p of palisades) {
    for (let dir = 0; dir < 4; dir++) {
      const n = neighbourInDirection(g, p.cell, dir);
      if (n < 0) continue;
      const e = edgeBetween(g, p.cell, n);
      const wall = ((p.sides >> dir) & 1) === 1;
      if (!wall && isSeparated(e)) bad.add(p.cell);
      if (wall && ps.paint[p.cell] !== 0 && ps.paint[p.cell] === ps.paint[n]) bad.add(p.cell);
    }
  }
  // fenceShape: rotation-invariant palisade — flag if no rotation is compatible with current walls/paint/frame
  for (const f of fenceShapes) {
    const anyValid = fenceRotations(f.sides).some((r) => {
      for (let dir = 0; dir < 4; dir++) {
        const n = neighbourInDirection(g, f.cell, dir);
        const wall = ((r >> dir) & 1) === 1;
        if (n < 0) {
          if (!wall) return false;
          continue;
        }
        const e = edgeBetween(g, f.cell, n);
        if (!wall && isSeparated(e)) return false;
        if (wall && ps.paint[f.cell] !== 0 && ps.paint[f.cell] === ps.paint[n]) return false;
      }
      return true;
    });
    if (!anyValid) bad.add(f.cell);
  }
  // bricky: four borders at a vertex; loopy: a border touching the frame, or a vertex whose edges are all decided with an odd border count
  if (bricky || loopy) {
    for (let y = 0; y <= g.h; y++) {
      for (let x = 0; x <= g.w; x++) {
        const edges = vertexEdges(g, x, y);
        if (!edges.length) continue;
        const walls = edges.filter((e) => isSeparated(e)).length;
        const joins = edges.filter((e) => !isSeparated(e) && ps.paint[g.edgeA[e]] !== 0 && ps.paint[g.edgeA[e]] === ps.paint[g.edgeB[e]]).length;
        const cells = vertexCells(g, x, y).filter((c) => c >= 0);
        if (bricky && ((edges.length === 4 && walls === 4) || (cells.length === 3 && edges.length === 2 && walls === 2))) flag(cells);
        if (loopy && walls % 2 === 1 && (edges.length === 1 || walls + joins === edges.length)) flag(cells);
      }
    }
  }
  // watchtower: flag immediate contradictions (too few possible regions via paint,
  // or split around a 1-dot tower) as well as exact count once all incident cells are definite.
  for (const t of towers) {
    const cells = vertexCells(g, t.x, t.y).filter((c) => c >= 0);
    if (!cells.length) continue;
    // Count upper bound on distinct regions given cells already merged by paint.
    const paintGroups = new Set<number>();
    let unpainted = 0;
    for (const c of cells) {
      if (ps.paint[c]) paintGroups.add(ps.paint[c]);
      else unpainted++;
    }
    if (paintGroups.size + unpainted < t.count) {
      flag(cells);
      continue;
    }
    // For count === 1, every incident cell belongs to the same region, so any wall
    // or colour split on an edge touching this vertex immediately breaks the tower.
    if (t.count === 1 && (new Set(cells.map((c) => byWalls[c])).size > 1 || vertexEdges(g, t.x, t.y).some((e) => isSeparated(e)))) {
      flag(cells);
      continue;
    }
    if (!cells.every((c) => definite.has(byWalls[c]))) continue;
    if (new Set(cells.map((c) => byWalls[c])).size !== t.count) flag(cells);
  }
  // Both bridge orientations separate the same four orthogonal pairs.
  // Only flag when the player joins an orthogonal pair across the vertex.
  for (const c of puzzle.clues) {
    if (c.type !== 'crossbridge') continue;
    for (const e of vertexEdges(g, c.x, c.y)) {
      const a = g.edgeA[e], b = g.edgeB[e];
      if (claimed[a] === claimed[b] || (ps.paint[a] !== 0 && ps.paint[a] === ps.paint[b])) {
        bad.add(a);
        bad.add(b);
      }
    }
  }
  // paint across a marker
  for (const m of markers) {
    const a = g.edgeA[m.edge];
    const b = g.edgeB[m.edge];
    if (ps.paint[a] !== 0 && ps.paint[a] === ps.paint[b]) {
      bad.add(a);
      bad.add(b);
    }
  }
  // paint across a fixed wall: the wall itself is flagged
  for (let e = 0; e < g.edges; e++) {
    if (!ps.fixed[e]) continue;
    const a = g.edgeA[e];
    if (ps.paint[a] !== 0 && ps.paint[a] === ps.paint[g.edgeB[e]]) badEdges.add(e);
  }
  return { cells: bad, edges: badEdges };
}

/**
 * A hint, designed from the player's side: first *where* to look, then *what*
 * follows and *why*, and finally the option to apply it.
 */
export interface Hint {
  kind: 'step';
  edge: number;
  /** what the edge must be */
  value: 'wall' | 'join';
  /** cells of the region the reasoning is about (tinted at stage 1) */
  region: number[];
  /** cells on the other side of the edge */
  other: number[];
  /** for a join: the cell that must be added to `region` */
  focus: number;
  /** stage 1 text: where to look */
  where: string;
  /** stage 2 text: what follows and why */
  reason: string;
  technique: string;
  tier: number;
}

/** The player's marks contradict each other: this mark is wrong. */
export interface Mistake {
  kind: 'mistake';
  /** a wrongly drawn wall, or -1 */
  edge: number;
  /** cells wrongly painted as one region (empty for a wall) */
  cells: number[];
}

/** Short name for a component as the player sees it: by its clue if it has one. */
function describe(puzzle: Puzzle, cells: number[], grid: PlayerState['grid'], rotation: BoardRotation): string {
  const set = new Set(cells);
  for (const c of puzzle.clues) {
    if (c.type === 'areaNumber' && set.has(c.cell)) return M.h.withNumber(c.value);
    if (c.type === 'polyomino' && set.has(c.cell)) return M.h.withPolyomino;
    if ((c.type === 'replicas' || c.type === 'calipers' || c.type === 'anchor' || c.type === 'balloon' ||
        c.type === 'balance' || c.type === 'areaAffinity' || c.type === 'polyominoAffinity') && set.has(c.cell)) {
      const [row, col] = visibleCell(grid, c.cell, rotation);
      return M.h.withClue(M.rule[c.type], M.h.cellAt(row, col));
    }
    if (c.type === 'rose') for (const s of c.symbols) if (set.has(s.cell)) return M.h.withSymbol(ROSE_GLYPHS[s.symbol] ?? '');
  }
  if (cells.length === 1) {
    const [row, col] = visibleCell(grid, cells[0], rotation);
    return M.h.cellAt(row, col);
  }
  return M.h.ofSize(cells.length);
}

function explain(technique: string, value: 'wall' | 'join', A: string, B: string, n: number, target: string): string {
  const h = M.h;
  switch (technique) {
    case 'fixed-wall':
      return h.fixedWall;
    case 'marker-wall':
      return h.markerWall;
    case 'same-symbol':
      return h.sameSymbol;
    case 'one-symbol':
      return h.oneSymbol;
    case 'pocket-count':
      return h.pocketCount;
    case 'boxy-fill':
      return h.boxyFill(A);
    case 'palisade':
      return h.palisade;
    case 'compass':
      return h.compass;
    case 'mismatch-count':
      return h.mismatchCount;
    case 'bricky':
      return h.bricky;
    case 'loopy':
      return h.loopy;
    case 'watchtower':
      return h.watchtower;
    case 'size-full':
      return h.sizeFull(A, n);
    case 'merge-conflict':
      return h.mergeConflict(A, B);
    case 'forced-exit':
      return h.forcedExit(A);
    case 'reach-exact':
      return h.reachExact(A, target);
    case 'shape-place':
      return value === 'wall' ? h.shapePlaceWall(A) : h.shapePlaceJoin(A);
    case 'lookahead':
      return value === 'wall' ? h.lookaheadWall : h.lookaheadJoin;
    case 'bifurcation':
      return value === 'wall' ? h.bifurcationWall : h.bifurcationJoin;
    default:
      return `${h.technique[technique] ?? technique} ${value === 'wall' ? h.isBorder : h.isSame}`;
  }
}

/**
 * Next hint from the player's current marks.
 *
 *   - If any mark disagrees with the solution, point at the earliest such
 *     mark. Deducing from a wrong premise would only lead the player further
 *     astray. (The player asked for this; the passive error display never
 *     consults the solution.)
 *   - Otherwise the cheapest deduction relative to what the player has marked;
 *     among equally cheap ones, the one nearest to the player's latest mark.
 *   - null when nothing is left to deduce (the puzzle is complete).
 */
export function nextHint(engine: Engine, ps: PlayerState, solution: ArrayLike<number>, rotation: BoardRotation = 0): Hint | Mistake | null {
  const g = ps.grid;
  const facts = playerFacts(ps);
  for (const f of facts) {
    const a = g.edgeA[f.edge];
    const b = g.edgeB[f.edge];
    const sameInSolution = solution[a] === solution[b];
    if (f.value === EWALL && sameInSolution) return { kind: 'mistake', edge: f.edge, cells: [] };
    if (f.value === JOIN && !sameInSolution) return { kind: 'mistake', edge: -1, cells: [a, b] };
  }
  if (!stateFromPlayer(engine, ps)) return { kind: 'mistake', edge: -1, cells: [] };
  if (checkCompletion(engine, ps).done) return null;
  // Deduce relative to what the player has marked, not to everything the
  // engine could already infer — otherwise every hint would be a what-if.
  // Keep non-fixed init deductions (marker-wall, same-symbol, one-symbol,
  // palisade, watchtower) as unmarked tier-1 candidates until the player marks them.
  const state = new State(engine.grid);
  const initOut: Deduction[] = [];
  for (const r of engine.rules) if (!r.init(state, initOut)) return null;
  for (const d of initOut) {
    if ((d.technique === 'fixed-wall' || d.technique === 'bridge-join') && !state.setEdge(d.edge, d.value)) return null;
  }
  for (const f of facts) if (!state.setEdge(f.edge, f.value)) return null;
  const paintSeparated = (e: number): boolean => {
    const a = g.edgeA[e];
    const b = g.edgeB[e];
    return ps.paint[a] !== 0 && ps.paint[b] !== 0 && ps.paint[a] !== ps.paint[b] && solution[a] !== solution[b];
  };
  let ds: Deduction[] = [];
  const seenInit = new Set<number>();
  for (const d of initOut) {
    if (d.technique === 'fixed-wall' || d.technique === 'bridge-join') continue;
    if (d.value === EWALL && paintSeparated(d.edge)) continue;
    if (state.edge[d.edge] === UNKNOWN && !seenInit.has(d.edge)) {
      seenInit.add(d.edge);
      ds.push(d);
    }
  }
  if (!ds.length) {
    for (const d of initOut) {
      if (state.edge[d.edge] === UNKNOWN && !state.setEdge(d.edge, d.value)) return null;
    }
    for (let e = 0; e < g.edges; e++) {
      if (state.edge[e] === UNKNOWN && paintSeparated(e) && !state.setEdge(e, EWALL)) return null;
    }
    if (state.isComplete()) return null;
    const more = allDeductions(engine, state);
    if (!more || !more.length) return null;
    ds = more;
  }
  // nearest to the latest mark
  let lastCell = -1;
  let lastStamp = 0;
  for (let c = 0; c < g.cells; c++) if (ps.stamp[c] > lastStamp) { lastStamp = ps.stamp[c]; lastCell = c; }
  for (let e = 0; e < g.edges; e++) if (ps.stamp[g.cells + e] > lastStamp) { lastStamp = ps.stamp[g.cells + e]; lastCell = g.edgeA[e]; }
  const dist = (c: number) => (lastCell < 0 ? 0 : Math.abs((c % g.w) - (lastCell % g.w)) + Math.abs(Math.floor(c / g.w) - Math.floor(lastCell / g.w)));
  const best = ds.reduce((p, d) => (d.tier < p.tier || (d.tier === p.tier && dist(g.edgeA[d.edge]) < dist(g.edgeA[p.edge])) ? d : p));
  const a = g.edgeA[best.edge];
  const b = g.edgeB[best.edge];
  const ca = state.comp(a);
  const cb = state.comp(b);
  // the "subject" is the side with more information (a clue, or more cells)
  const clueCells = new Set<number>();
  for (const c of engine.puzzle.clues) {
    if ('cell' in c) clueCells.add(c.cell);
    if (c.type === 'rose') for (const s of c.symbols) clueCells.add(s.cell);
  }
  const info = (cells: number[]) => cells.filter((c) => clueCells.has(c)).length * 100 + cells.length;
  const subjectIsA = info(ca.cells) >= info(cb.cells);
  const subj = subjectIsA ? ca : cb;
  const oth = subjectIsA ? cb : ca;
  const A = describe(engine.puzzle, subj.cells, g, rotation);
  const B = describe(engine.puzzle, oth.cells, g, rotation);
  const value = best.value === EWALL ? 'wall' : 'join';
  return {
    kind: 'step',
    edge: best.edge,
    value,
    region: subj.cells.slice(),
    other: oth.cells.slice(),
    focus: value === 'join' ? (subjectIsA ? b : a) : -1,
    where: M.h.where(A),
    reason: explain(best.technique, value, A, B, subj.cells.length, subj.lo === subj.hi ? M.h.exactly(subj.lo) : subj.lo > 1 ? M.h.atLeast(subj.lo) : M.h.needed),
    technique: best.technique,
    tier: best.tier,
  };
}
