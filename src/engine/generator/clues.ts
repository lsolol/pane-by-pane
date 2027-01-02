import type { Grid } from '../grid.ts';
import type { Rng } from '../random.ts';
import { isRectangleKey, regionKey, type ShapeKey } from '../shape.ts';
import type { Clue, Labels, RuleKind, Side } from '../types.ts';
import { buildEtchedMask, materialSections, meticulousFreeKey, regionAspect, touchesFrameSide, translationKey } from '../rules/dlc.ts';
import { isRectangle } from '../rules/boxy.ts';
import { neighbourInDirection, vertexCells } from '../grid.ts';
import { canonicalFenceSides } from '../rules/foreign.ts';
import { adjacentRegions, findTips, hasCross, regionsOf } from './partition.ts';

/**
 * Step ②: from a solution, derive every clue that would be *true* for it.
 * Clues are grouped into removable units so the minimiser can drop them one
 * at a time. A unit may offer weaker alternatives (e.g. Range → Max only)
 * that are tried when the whole unit cannot be removed.
 */
export interface ClueUnit {
  kind: RuleKind;
  clues: Clue[];
  weaker?: Clue[][];
  /** never removed by the minimiser (a rule the puzzle was asked to feature) */
  required?: boolean;
}

export interface ClueOptions {
  rules: RuleKind[];
  /** Rose: number of symbol kinds (default 2; 1 = a one-symbol rose window) */
  roseSymbols?: number;
  /**
   * Rose: only offer the rose unit when the symbols can be placed so that every
   * cell without a symbol is a bridge inside its region (see `roseSymbolCells`).
   * Used when rose is the only rule that outlines regions.
   */
  roseForced?: boolean;
  /** Shape Bank: extra shapes not used by the solution */
  bankDecoys?: ShapeKey[];
  /** Area Number: max number clues per region offered to the minimiser (default: every cell) */
  numbersPerRegion?: number;
  /** Polyomino: max polyomino clues per region (default 1) */
  polyominoesPerRegion?: number;
  /** Gemini/Delta: max marker candidates per bordering pair (default 2) */
  markersPerPair?: number;
  /** Palisade: max tile candidates per region (default: every cell) */
  palisadesPerRegion?: number;
  /** Compass: max compass candidates per region (default: 2 when combined with other cell clues, else every cell) */
  compassesPerRegion?: number;
  /** Watchtower: max vertex candidates per region (default 2) */
  towersPerRegion?: number;
  /** Etched glass cells for Lunar Lights DLC rules. */
  etched?: readonly number[];
  /** Prefer polyomino/polyominoAffinity outlines up to this cell count. */
  maxOutline?: number;
}

/** The Palisade tile of a cell in a solution: which of its sides are borders (N=1, E=2, S=4, W=8). */
export function palisadeSides(g: Grid, labels: Labels, cell: number): number {
  let sides = 0;
  for (let dir = 0; dir < 4; dir++) {
    const n = neighbourInDirection(g, cell, dir);
    if (n < 0 || labels[n] !== labels[cell]) sides |= 1 << dir;
  }
  return sides;
}

/** Compass directional counts for `cell` within its `region`. */
export function compassClueFor(g: Grid, region: readonly number[], cell: number): { type: 'compass'; cell: number; up: number; down: number; left: number; right: number } {
  const x = cell % g.w;
  const y = (cell - x) / g.w;
  let up = 0;
  let down = 0;
  let left = 0;
  let right = 0;
  for (let i = 0; i < region.length; i++) {
    const c = region[i];
    if (c === cell) continue;
    const px = c % g.w;
    const py = (c - px) / g.w;
    if (py < y) up++;
    else if (py > y) down++;
    if (px < x) left++;
    else if (px > x) right++;
  }
  return { type: 'compass', cell, up, down, left, right };
}

/** Weaker partial-direction variants of a compass clue (blanking 1–2 directions with -1). */
function weakerCompasses(
  clue: { type: 'compass'; cell: number; up: number; down: number; left: number; right: number },
  rng: Rng,
  allowBlank: boolean,
): Clue[][] {
  const dirs = ['up', 'down', 'left', 'right'] as const;
  const out: Clue[][] = [];
  // Try dropping 2 directions first (leaving 2 orthogonal directions), then dropping 1 direction.
  const pairs: [typeof dirs[number], typeof dirs[number]][] = rng.shuffle([
    ['up', 'left'],
    ['up', 'right'],
    ['down', 'left'],
    ['down', 'right'],
  ]);
  for (const [d1, d2] of pairs.slice(0, 2)) {
    out.push([{ ...clue, [d1]: -1, [d2]: -1 }]);
  }
  for (const d of rng.shuffle([...dirs]).slice(0, 2)) {
    out.push([{ ...clue, [d]: -1 }]);
  }
  if (allowBlank) {
    out.push([{ type: 'compass', cell: clue.cell, up: -1, down: -1, left: -1, right: -1 }]);
  }
  return out;
}

export function deriveClueUnits(g: Grid, labels: Labels, rng: Rng, opt: ClueOptions): ClueUnit[] {
  const regions = regionsOf(labels);
  const keys = regions.map((r) => regionKey(g.w, r));
  const sizes = regions.map((r) => r.length);
  const pairs = adjacentRegions(g, labels);
  const units: ClueUnit[] = [];
  const has = (k: RuleKind) => opt.rules.includes(k);
  // A cell carries at most one symbol. Rose symbols are placed first (their
  // cells are constrained and the unit is never minimised away), then one
  // polyomino per region, then the numbers take what is left.
  const taken = new Set<number>();
  const someCells = (r: number, n: number) => {
    const cells = rng.shuffle(regions[r].filter((c) => !taken.has(c))).slice(0, n);
    for (const c of cells) taken.add(c);
    return cells;
  };

  if (has('rose')) {
    const k = opt.roseSymbols ?? 2;
    if (regions.every((r) => r.length >= k)) {
      const symbols: { cell: number; symbol: number }[] = [];
      let ok = true;
      for (const r of regions) {
        const cells = roseSymbolCells(g, r, k, rng, opt.roseForced ?? false);
        if (!cells) {
          ok = false;
          break;
        }
        rng.shuffle(cells).forEach((cell, symbol) => symbols.push({ cell, symbol }));
      }
      // Rose is what the puzzle is about when asked for: keep it through minimisation.
      if (ok) {
        units.push({ kind: 'rose', clues: [{ type: 'rose', symbolCount: k, symbols }], required: true });
        for (const sym of symbols) taken.add(sym.cell);
      }
    }
  }

  // Solitude: every region holds exactly one symbol, so each region gets one
  // cell clue (a number or a polyomino tile, whichever rules are on) and no
  // other; none of them can be minimised away. Rose is not combined with it.
  if (has('solitude')) {
    const kinds: RuleKind[] = [];
    if (has('areaNumber')) kinds.push('areaNumber');
    if (has('polyomino')) kinds.push('polyomino');
    if (has('palisade')) kinds.push('palisade');
    if (has('fenceShape')) kinds.push('fenceShape');
    if (has('compass')) kinds.push('compass');
    if (kinds.length && !has('rose')) {
      // Guarantee every requested cell-clue kind appears at least once when regions.length >= kinds.length.
      const assignedKinds: RuleKind[] = [];
      if (regions.length >= kinds.length) {
        assignedKinds.push(...kinds);
        while (assignedKinds.length < regions.length) assignedKinds.push(rng.pick(kinds));
        rng.shuffle(assignedKinds);
      } else {
        for (let i = 0; i < regions.length; i++) assignedKinds.push(rng.pick(kinds));
      }
      for (let r = 0; r < regions.length; r++) {
        const [cell] = someCells(r, 1);
        const kind = assignedKinds[r];
        if (kind === 'compass') {
          const clue = compassClueFor(g, regions[r], cell);
          units.push({ kind, clues: [clue], weaker: weakerCompasses(clue, rng, true), required: true });
        } else {
          const clue: Clue =
            kind === 'areaNumber' ? { type: 'areaNumber', cell, value: sizes[r] }
            : kind === 'polyomino' ? { type: 'polyomino', cell, shape: keys[r] }
            : kind === 'fenceShape' ? { type: 'fenceShape', cell, sides: canonicalFenceSides(palisadeSides(g, labels, cell)) }
            : { type: 'palisade', cell, sides: palisadeSides(g, labels, cell) };
          units.push({ kind, clues: [clue], required: true });
        }
      }
      units.push({ kind: 'solitude', clues: [{ type: 'solitude' }], required: true });
    }
    return finish(units);
  }

  // Cell clues: offer several per region; the minimiser keeps only what is needed.
  if (has('polyomino')) {
    for (const r of regions.keys()) {
      for (const cell of someCells(r, opt.polyominoesPerRegion ?? 1)) {
        units.push({ kind: 'polyomino', clues: [{ type: 'polyomino', cell, shape: keys[r] }] });
      }
    }
  }

  if (has('fenceShape')) {
    for (const r of regions.keys()) {
      const avail = regions[r].filter((c) => !taken.has(c)).length;
      const limit = opt.palisadesPerRegion ?? (has('areaNumber') ? Math.max(1, Math.floor(avail / 2)) : sizes[r]);
      for (const cell of someCells(r, limit)) {
        units.push({ kind: 'fenceShape', clues: [{ type: 'fenceShape', cell, sides: canonicalFenceSides(palisadeSides(g, labels, cell)) }] });
      }
    }
  }

  if (has('palisade')) {
    for (const r of regions.keys()) {
      const avail = regions[r].filter((c) => !taken.has(c)).length;
      const limit = opt.palisadesPerRegion ?? (has('areaNumber') ? Math.max(1, Math.floor(avail / 2)) : sizes[r]);
      for (const cell of someCells(r, limit)) {
        units.push({ kind: 'palisade', clues: [{ type: 'palisade', cell, sides: palisadeSides(g, labels, cell) }] });
      }
    }
  }

  if (has('compass')) {
    for (const r of regions.keys()) {
      const avail = regions[r].filter((c) => !taken.has(c)).length;
      const limit = opt.compassesPerRegion ?? (has('areaNumber') ? Math.max(1, Math.floor(avail / 2)) : Math.min(avail, Math.max(2, Math.ceil(sizes[r] / 2))));
      for (const cell of someCells(r, limit)) {
        const clue = compassClueFor(g, regions[r], cell);
        units.push({ kind: 'compass', clues: [clue], weaker: weakerCompasses(clue, rng, false) });
      }
    }
  }

  // Lunar Lights DLC cell clues (placed before areaNumber so they aren't starved of cells)
  const etched = buildEtchedMask(g, opt.etched);
  const allSides: readonly Side[] = ['up', 'right', 'down', 'left'];
  if (has('replicas')) {
    const keyToSym = new Map<string, number>();
    let nextSym = 0;
    for (const r of regions.keys()) {
      const tk = translationKey(g.w, regions[r]);
      let sym = keyToSym.get(tk);
      if (sym === undefined) {
        sym = nextSym++;
        keyToSym.set(tk, sym);
      }
      const [cell] = someCells(r, 1);
      if (cell !== undefined) units.push({ kind: 'replicas', clues: [{ type: 'replicas', cell, symbol: sym }] });
    }
  }
  if (has('calipers')) {
    for (const r of regions.keys()) {
      const aspect = regionAspect(g.w, regions[r]);
      const [cell] = someCells(r, 1);
      if (cell !== undefined) units.push({ kind: 'calipers', clues: [{ type: 'calipers', cell, aspect }] });
    }
  }
  if (has('anchor')) {
    for (const r of regions.keys()) {
      const sides = allSides.filter((s) => regions[r].some((c) => touchesFrameSide(g, c, s)));
      if (!sides.length) continue;
      const [cell] = someCells(r, 1);
      if (cell !== undefined) units.push({ kind: 'anchor', clues: [{ type: 'anchor', cell, side: rng.pick(sides) }] });
    }
  }
  if (has('balloon')) {
    for (const r of regions.keys()) {
      const sides = allSides.filter((s) => !regions[r].some((c) => touchesFrameSide(g, c, s)));
      if (!sides.length) continue;
      const [cell] = someCells(r, 1);
      if (cell !== undefined) {
        // A near miss against the frame rules out more placements than
        // pointing away from a distant side of the window.
        const distance = (s: Side) => s === 'up' ? Math.floor(cell / g.w) :
          s === 'down' ? g.h - 1 - Math.floor(cell / g.w) :
          s === 'left' ? cell % g.w : g.w - 1 - cell % g.w;
        const side = rng.shuffle(sides).sort((a, b) => distance(a) - distance(b))[0];
        units.push({ kind: 'balloon', clues: [{ type: 'balloon', cell, side }] });
      }
    }
  }
  if (has('balance')) {
    for (const r of regions.keys()) {
      const ec = regions[r].filter((c) => etched[c] === 1).length;
      const pc = regions[r].length - ec;
      const lean = ec > pc ? 'etched' : pc > ec ? 'pristine' : 'equal';
      const [cell] = someCells(r, 1);
      if (cell !== undefined) units.push({ kind: 'balance', clues: [{ type: 'balance', cell, lean }] });
    }
  }
  if (has('areaAffinity')) {
    for (const r of regions.keys()) {
      const ec = regions[r].filter((c) => etched[c] === 1).length;
      const pc = regions[r].length - ec;
      const mats: ('etched' | 'pristine')[] = [];
      if (ec > 0) mats.push('etched');
      if (pc > 0) mats.push('pristine');
      if (!mats.length) continue;
      const mat = rng.pick(mats);
      const val = mat === 'etched' ? ec : pc;
      const [cell] = someCells(r, 1);
      if (cell !== undefined) units.push({ kind: 'areaAffinity', clues: [{ type: 'areaAffinity', cell, material: mat, value: val }] });
    }
  }
  if (has('polyominoAffinity')) {
    for (const r of regions.keys()) {
      const eCells = regions[r].filter((c) => etched[c] === 1);
      const pCells = regions[r].filter((c) => etched[c] === 0);
      let choices: { mat: 'etched' | 'pristine'; cells: number[] }[] = [];
      if (eCells.length) choices.push({ mat: 'etched', cells: eCells });
      if (pCells.length) choices.push({ mat: 'pristine', cells: pCells });
      if (opt.maxOutline !== undefined) {
        const small = choices.filter((ch) => ch.cells.length <= opt.maxOutline!);
        if (small.length) choices = small;
      }
      if (!choices.length) continue;
      const pick = rng.pick(choices);
      const [cell] = someCells(r, 1);
      if (cell !== undefined) {
        units.push({ kind: 'polyominoAffinity', clues: [{ type: 'polyominoAffinity', cell, material: pick.mat, shape: regionKey(g.w, pick.cells) }] });
      }
    }
  }

  if (has('areaNumber')) {
    for (const r of regions.keys()) {
      for (const cell of someCells(r, opt.numbersPerRegion ?? sizes[r])) {
        units.push({ kind: 'areaNumber', clues: [{ type: 'areaNumber', cell, value: sizes[r] }] });
      }
    }
  }

  return finish(units);

  /** Units that do not depend on the cell clues: global rules and area markers. */
  function finish(units: ClueUnit[]): ClueUnit[] {
    if (has('range')) {
      const min = Math.min(...sizes);
      const max = Math.max(...sizes);
      // A rule the puzzle was asked for stays (it may still be weakened to Maximum / Minimum).
      units.push({
        kind: 'range',
        clues: [{ type: 'range', min, max }],
        weaker: min === max ? [] : [[{ type: 'range', max }], [{ type: 'range', min }]],
        required: true,
      });
    }

    if (has('shapeBank')) {
      const shapes = [...new Set([...keys, ...(opt.bankDecoys ?? [])])];
      if (!has('match') || shapes.length > 1) {
        units.push({ kind: 'shapeBank', clues: [{ type: 'shapeBank', shapes: rng.shuffle(shapes) }], required: has('match') || undefined });
      }
    }
    if (has('sectioned')) {
      const counts = regions.map((reg) => materialSections(g, reg, etched).length);
      if (counts.length && counts.every((n) => n === counts[0])) {
        units.push({ kind: 'sectioned', clues: [{ type: 'sectioned', count: counts[0] }], required: true });
      }
    }
    if (has('submatch')) {
      const ok = regions.every((reg) => {
        const secs = materialSections(g, reg, etched);
        if (secs.length <= 1) return true;
        const k0 = regionKey(g.w, secs[0]);
        return secs.every((s) => regionKey(g.w, s) === k0);
      });
      if (ok) units.push({ kind: 'submatch', clues: [{ type: 'submatch' }], required: true });
    }
    for (const type of ['etchedRange', 'pristineRange'] as const) {
      if (!has(type)) continue;
      const dark = type === 'etchedRange';
      const counts = regions.map(reg => reg.filter(c => !!etched[c] === dark).length);
      const min = Math.min(...counts), max = Math.max(...counts);
      if (max > 0) units.push({ kind: type, clues: [{ type, ...(min ? { min } : {}), max }], required: true });
    }
    if (has('etchedPrecision')) {
      const counts = regions.map((reg) => reg.filter((c) => etched[c] === 1).length);
      if (counts.length && counts[0] > 0 && counts.every((n) => n === counts[0])) {
        units.push({ kind: 'etchedPrecision', clues: [{ type: 'etchedPrecision', count: counts[0] }], required: true });
      }
    }
    if (has('meticulous')) {
      units.push({ kind: 'meticulous', clues: [{ type: 'meticulous' }], required: true });
    }
    if (has('crossbridge')) {
      // Find any interior 2x2 vertex where diagonal cells differ from orthogonal neighbors
      const candidates: { x: number; y: number; pair: 'main' | 'anti' }[] = [];
      for (let vy = 1; vy < g.h; vy++) {
        for (let vx = 1; vx < g.w; vx++) {
          const tl = (vy - 1) * g.w + (vx - 1);
          const tr = (vy - 1) * g.w + vx;
          const bl = vy * g.w + (vx - 1);
          const br = vy * g.w + vx;
          if (!g.active[tl] || !g.active[tr] || !g.active[bl] || !g.active[br]) continue;
          if (g.extraEdges?.length && !g.extraEdges.some(([a,b]) => a === tl && b === br)) continue;
          if (labels[tl] === labels[br] && labels[tr] === labels[bl] && labels[tl] !== labels[tr]) {
            candidates.push({ x: vx, y: vy, pair: 'main' });
          }
        }
      }
      if (candidates.length) {
        const pick = rng.pick(candidates);
        units.push({ kind: 'crossbridge', clues: [{ type: 'crossbridge', ...pick }], required: true });
      }
    }
    for (const type of ['etchedBoxy', 'etchedNonBoxy', 'pristineBoxy', 'pristineNonBoxy'] as const) {
      if (!has(type)) continue;
      const dark = type === 'etchedBoxy' || type === 'etchedNonBoxy';
      const rectangular = type === 'etchedBoxy' || type === 'pristineBoxy';
      const ok = regions.every(reg => materialSections(g, reg, etched)
        .every(s => !!etched[s[0]] !== dark || isRectangle(g.w, s) === rectangular));
      if (ok) units.push({ kind: type, clues: [{ type }], required: true });
    }

    // Track edges that already carry a border marker so two markers never stack on the same edge.
    const usedEdges = new Set<number>();
    const hasShapeMarker = has('gemini') || has('delta');
    const hasAreaMarker = has('inequality') || has('difference');
    if (hasShapeMarker || hasAreaMarker) {
      const perPair = opt.markersPerPair ?? 2;
      for (const [key, edges] of pairs) {
        const [a, b] = key.split('-').map(Number);
        const shuffledEdges = rng.shuffle(edges.slice());
        let cursor = 0;

        if (hasShapeMarker) {
          const same = keys[a] === keys[b];
          const kind: RuleKind = same ? 'gemini' : 'delta';
          if (has(kind)) {
            let placed = 0;
            // When area markers are also active on this pair and there are >= 2 edges, leave room for them.
            const maxForShape = hasAreaMarker && shuffledEdges.length >= 2 ? Math.max(1, Math.min(perPair, shuffledEdges.length - 1)) : perPair;
            while (cursor < shuffledEdges.length && placed < maxForShape) {
              const e = shuffledEdges[cursor++];
              if (usedEdges.has(e)) continue;
              usedEdges.add(e);
              units.push({ kind, clues: [{ type: kind, edge: { a: g.edgeA[e], b: g.edgeB[e] } }] });
              placed++;
            }
          }
        }

        if (hasAreaMarker) {
          const wantIneq = has('inequality') && sizes[a] !== sizes[b];
          const wantDiff = has('difference');
          if (wantIneq || wantDiff) {
            let placed = 0;
            // Alternate inequality and difference across distinct edges when both are enabled.
            let nextIneq = rng.chance(0.5);
            while (cursor < shuffledEdges.length && placed < perPair) {
              const e = shuffledEdges[cursor++];
              if (usedEdges.has(e)) continue;
              usedEdges.add(e);
              const edge = { a: g.edgeA[e], b: g.edgeB[e] };
              const sa = sizes[labels[edge.a]];
              const sb = sizes[labels[edge.b]];
              const emitIneq = wantIneq && (!wantDiff || nextIneq);
              if (emitIneq) {
                units.push({ kind: 'inequality', clues: [{ type: 'inequality', edge, larger: sa > sb ? 'a' : 'b' }] });
              } else {
                units.push({ kind: 'difference', clues: [{ type: 'difference', edge, value: Math.abs(sa - sb) }] });
              }
              nextIneq = !nextIneq;
              placed++;
            }
          }
        }
      }
    }

    if (has('sizeSeparation')) {
      let ok = true;
      for (const key of pairs.keys()) {
        const [a, b] = key.split('-').map(Number);
        if (sizes[a] === sizes[b]) { ok = false; break; }
      }
      if (ok) units.push({ kind: 'sizeSeparation', clues: [{ type: 'sizeSeparation' }], required: true });
    }

    const shapeKeys = has('meticulous') ? regions.map((r) => meticulousFreeKey(g.w, r, etched)) : keys;
    if (has('mingle')) {
      let ok = true;
      for (const key of pairs.keys()) {
        const [a, b] = key.split('-').map(Number);
        if (shapeKeys[a] === shapeKeys[b]) { ok = false; break; }
      }
      if (ok) units.push({ kind: 'mingle', clues: [{ type: 'mingle' }], required: true });
    }

    if (has('match') && shapeKeys.every((k) => k === shapeKeys[0])) units.push({ kind: 'match', clues: [{ type: 'match' }], required: true });
    if (has('mismatch') && new Set(shapeKeys).size === shapeKeys.length) units.push({ kind: 'mismatch', clues: [{ type: 'mismatch' }], required: true });
    if (has('bricky') && !hasCross(g, labels)) units.push({ kind: 'bricky', clues: [{ type: 'bricky' }], required: true });
    if (has('loopy') && isLoopy(g, labels)) units.push({ kind: 'loopy', clues: [{ type: 'loopy' }], required: true });

    // Watchtowers: vertices on a region's boundary, a couple per region, with the number of regions they touch.
    if (has('watchtower')) {
      const perRegion = opt.towersPerRegion ?? 2;
      const used = new Set<string>();
      for (const r of regions.keys()) {
        const localSeen = new Set<string>();
        const verts: [number, number, number][] = [];
        for (const c of regions[r]) {
          const cx = c % g.w;
          const cy = (c - cx) / g.w;
          for (const [vx, vy] of [[cx, cy], [cx + 1, cy], [cx, cy + 1], [cx + 1, cy + 1]]) {
            const vk = `${vx},${vy}`;
            if (used.has(vk) || localSeen.has(vk)) continue;
            localSeen.add(vk);
            const around = vertexCells(g, vx, vy).filter((x) => x >= 0);
            if (around.length < 2) continue;
            const count = new Set(around.map((x) => labels[x])).size;
            if (count < 2) continue;
            verts.push([vx, vy, count]);
          }
        }
        for (const [vx, vy, count] of rng.shuffle(verts).slice(0, perRegion)) {
          used.add(`${vx},${vy}`);
          units.push({ kind: 'watchtower', clues: [{ type: 'watchtower', x: vx, y: vy, count }] });
        }
      }
    }

    if (has('boxy') && keys.every(isRectangleKey)) units.push({ kind: 'boxy', clues: [{ type: 'boxy' }], required: true });
    if (has('nonBoxy') && !keys.some(isRectangleKey)) units.push({ kind: 'nonBoxy', clues: [{ type: 'nonBoxy' }], required: true });

    return units;
  }
}

/**
 * Which cells of a region carry the rose symbols.
 *
 * `forced` (rose outlines the regions by itself): a cell without a symbol can
 * move to a neighbouring region without breaking the rose rule unless removing
 * it would cut its own region in two, so the symbols go on the cells that are
 * *not* cut cells (a path's two ends, a T's three tips), and the rest are
 * bridges. When the region has more such cells than symbols this is
 * impossible and null is returned.
 *
 * Otherwise another rule outlines the regions and the symbol cells are the
 * ones *without* a number (one symbol per cell). A symbol cell on a border can
 * trade places with the like symbol across it without changing any number, so
 * the symbols go to the innermost cells (fewest neighbours in other regions)
 * and the numbers keep the borders. Measured on plain 7x7-9x9 boards with two
 * symbols this makes the full clue set unique several times as often as
 * placing them on the tips.
 */
export function roseSymbolCells(g: Grid, region: number[], k: number, rng: Rng, forced: boolean): number[] | null {
  if (!forced) {
    const inRegion = new Set(region);
    const foreign = (c: number) => g.adj[c].filter((n) => !inRegion.has(n)).length;
    return rng.shuffle(region.slice()).sort((a, b) => foreign(a) - foreign(b)).slice(0, k);
  }
  const tips = findTips(g, region);
  if (tips.length > k) return null;
  const tipSet = new Set(tips);
  const rest = rng.shuffle(region.filter((c) => !tipSet.has(c)));
  return [...tips, ...rest.slice(0, k - tips.length)];
}

/** Every legal frame symbol at a currently unmarked location. Alternatives
 * sharing the same cell are mutually exclusive when drawing from this pool. */
export function frameCandidates(g: Grid, solution: Labels, outlines: ClueUnit[], kind: 'anchor' | 'balloon') {
  const marked = new Set(flatten(outlines).flatMap(c => 'cell' in c ? [c.cell] : []));
  const units: ClueUnit[] = [];
  for (const cells of regionsOf(solution)) {
    for (const side of ['up', 'right', 'down', 'left'] as const) {
      if (cells.some(c => touchesFrameSide(g, c, side)) !== (kind === 'anchor')) continue;
      for (const cell of cells) if (!marked.has(cell)) units.push({ kind, clues: [{ type: kind, cell, side }] });
    }
  }
  return units;
}

/** Start with scattered true clues. Keep a reserve from the very same
 * placement to restore if the sparse deal fails to pin the partition. */
export function sampleClues(units: ClueUnit[], labels: Labels, rng: Rng) {
  const seen = new Set<string>(), main: ClueUnit[] = [], reserve: ClueUnit[] = [];
  for (const u of rng.shuffle(units.slice())) {
    const c = u.clues[0];
    const key = 'cell' in c ? c.type + labels[c.cell] : c.type;
    const sparse = 'cell' in c || 'edge' in c || c.type === 'watchtower';
    if (!u.required && sparse && seen.has(key) && rng.chance('cell' in c ? 0.48 : 0.8)) reserve.push(u);
    else main.push(u);
    seen.add(key);
  }
  return { main, reserve };
}

export function flatten(units: ClueUnit[]): Clue[] {
  return units.flatMap((u) => u.clues);
}

/** Loopy holds for a partition when every vertex has an even number of borders. */
export function isLoopy(g: Grid, labels: Labels): boolean {
  for (let y = 0; y <= g.h; y++) {
    for (let x = 0; x <= g.w; x++) {
      const [nw, ne, sw, se] = vertexCells(g, x, y);
      let walls = 0;
      const wall = (a: number, b: number) => a >= 0 && b >= 0 && labels[a] !== labels[b];
      if (wall(nw, ne)) walls++;
      if (wall(sw, se)) walls++;
      if (wall(nw, sw)) walls++;
      if (wall(ne, se)) walls++;
      if (walls % 2 === 1) return false;
    }
  }
  return true;
}
