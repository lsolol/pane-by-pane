import { edgeBetween, makeGrid, puzzleGrid, vertexEdges, otherCell, type Grid } from '../engine/grid.ts';
import type { Puzzle } from '../engine/types.ts';

/**
 * The player's marks on a board.
 *
 *   paint[c]   0 = unpainted, otherwise a paint-region id (cells with the same
 *              id are claimed to be one region; kept connected)
 *   edge[e]    NONE / WALL (border drawn)
 *
 * Painting and borders are independent notations, like the original game:
 * either one alone can complete a puzzle (see analysis.ts).
 */
export const NONE = 0;
export const WALL = 1;
export type EdgeMark = typeof NONE | typeof WALL;

export interface Snapshot {
  paint: Int32Array;
  edge: Uint8Array;
  hue: number[];
  stamp: Int32Array;
}
export interface PlayerCheckpoint {
  state: Snapshot;
  history: Snapshot[];
  future: Snapshot[];
  nextId: number;
  clock: number;
}
function copySnapshot(s: Snapshot): Snapshot {
  return { paint: s.paint.slice(), edge: s.edge.slice(), hue: s.hue.slice(), stamp: s.stamp.slice() };
}

/** Pastel fills for paint regions; neighbouring regions get different ones. */
/** glass colours: jewel tones, light enough for the clue ink to stay readable */
export const HUES = [
  '#5d8fe6', // sapphire
  '#4fbf8c', // emerald
  '#f0c04a', // amber
  '#ee7fae', // rose
  '#9c86e8', // violet
  '#f28c4e', // orange
  '#43bfc4', // teal
  '#e46060', // ruby
  '#7cc0f2', // sky
  '#a7cf4f', // lime
];
/** hues that look alike side by side (same family); avoided as neighbours when another hue is free */
const HUE_FAMILY = [0, 1, 2, 3, 4, 2, 1, 3, 0, 1];

/**
 * Hues not in `used` (hues of regions sharing an edge). Preferred, in order:
 *   1. a family used by no edge or diagonal neighbour
 *   2. a family used by no edge neighbour, and not an exact diagonal hue
 *   3. a family used by no edge neighbour
 *   4. neither an exact edge hue nor an exact diagonal hue
 *   5. any hue no edge neighbour has
 */
export function huePool(used: Set<number>, corner: Set<number> = new Set()): number[] {
  const all = HUES.map((_, i) => i);
  const families = (hs: Iterable<number>) => new Set([...hs].map((h) => HUE_FAMILY[h]));
  const edgeFam = families(used);
  const bothFam = families([...used, ...corner]);
  const tier1 = all.filter((i) => !bothFam.has(HUE_FAMILY[i]));
  if (tier1.length) return tier1;
  const tier2 = all.filter((i) => !edgeFam.has(HUE_FAMILY[i]) && !corner.has(i));
  if (tier2.length) return tier2;
  const tier3 = all.filter((i) => !edgeFam.has(HUE_FAMILY[i]));
  if (tier3.length) return tier3;
  const tier4 = all.filter((i) => !used.has(i) && !corner.has(i));
  if (tier4.length) return tier4;
  return all.filter((i) => !used.has(i));
}

/** A hue from the pool, keeping `prefer` when it qualifies. */
function freeHue(used: Set<number>, corner: Set<number>, prefer?: number): number | undefined {
  const pool = huePool(used, corner);
  if (!pool.length) return undefined;
  if (prefer !== undefined && pool.includes(prefer)) return prefer;
  return pool[Math.floor(Math.random() * pool.length)];
}

export class PlayerState {
  readonly grid: Grid;
  /** borders that belong to the board (1 = fixed wall); never toggled by the player */
  readonly fixed: Uint8Array;
  paint: Int32Array;
  edge: Uint8Array;
  /** hue index per paint id (sparse) */
  hue: number[] = [];
  /** order in which marks were made (for error attribution) */
  stamp: Int32Array;
  private clock = 1;
  private nextId = 1;
  private history: Snapshot[] = [];
  private future: Snapshot[] = [];
  /** Monotonic counter bumped on every history/state transition so UI gestures can detect stale state. */
  revision = 0;

  // Only shared sides can carry player marks. The bridge links appended
  // to the grid participate in connectivity and never enter save files.
  readonly sideEdges: number;

  constructor(puzzle: Puzzle) {
    this.sideEdges = makeGrid(puzzle.width, puzzle.height, puzzle.holes ?? []).edges;
    this.grid = puzzleGrid(puzzle);
    this.paint = new Int32Array(this.grid.cells);
    this.edge = new Uint8Array(this.grid.edges);
    this.fixed = new Uint8Array(this.grid.edges);
    for (const w of puzzle.walls ?? []) {
      const e = edgeBetween(this.grid, w.a, w.b);
      if (e >= 0) this.fixed[e] = 1;
    }
    // Border-marker clues always sit on a region boundary: treat their edge as a fixed border
    // for official presets, custom JSON imports, and generated puzzles alike.
    for (const c of puzzle.clues) {
      if (c.type === 'crossbridge') {
        for (const e of vertexEdges(this.grid, c.x, c.y)) this.fixed[e] = 1;
      }
      if (c.type === 'difference' || c.type === 'inequality' || c.type === 'gemini' || c.type === 'delta') {
        const e = edgeBetween(this.grid, c.edge.a, c.edge.b);
        if (e >= 0) this.fixed[e] = 1;
      }
    }
    this.stamp = new Int32Array(this.grid.cells + this.grid.edges);
  }

  // -- snapshots -------------------------------------------------------------

  snapshot(): Snapshot {
    return { paint: this.paint.slice(), edge: this.edge.slice(), hue: this.hue.slice(), stamp: this.stamp.slice() };
  }

  restore(s: Snapshot): void {
    this.paint = s.paint.slice();
    this.edge = s.edge.slice();
    this.hue = s.hue.slice();
    this.stamp = s.stamp.slice();
    this.nextId = Math.max(1, ...Array.from(this.paint)) + 1;
  }

  /** Checkpoint includes history, so cancelling a hypothesis restores redo too. */
  checkpoint(): PlayerCheckpoint {
    return { state: this.snapshot(), history: this.history.map(copySnapshot),
      future: this.future.map(copySnapshot), nextId: this.nextId, clock: this.clock };
  }

  rollbackTo(checkpoint: PlayerCheckpoint): void {
    this.restore(checkpoint.state);
    this.history = checkpoint.history.map(copySnapshot);
    this.future = checkpoint.future.map(copySnapshot);
    this.nextId = checkpoint.nextId;
    this.clock = checkpoint.clock;
    this.revision++;
  }

  /** Accept a hypothetical sequence as one undoable action. */
  commitFrom(checkpoint: PlayerCheckpoint): void {
    const changed = this.paint.some((v, i) => v !== checkpoint.state.paint[i])
      || this.edge.some((v, i) => v !== checkpoint.state.edge[i])
      || JSON.stringify(this.hue) !== JSON.stringify(checkpoint.state.hue);
    this.history = checkpoint.history.map(copySnapshot);
    this.future = changed ? [] : checkpoint.future.map(copySnapshot);
    if (changed) {
      this.history.push(copySnapshot(checkpoint.state));
      if (this.history.length > 200) this.history.shift();
    }
    this.revision++;
  }

  /** Call before a gesture that changes state. */
  beginChange(): void {
    this.history.push(this.snapshot());
    if (this.history.length > 200) this.history.shift();
    this.future = [];
    this.revision++;
  }

  /** Revert the most recent change without pushing a redo entry (used when double-tap replaces an erase). */
  discardLastChange(): boolean {
    const s = this.history.pop();
    if (!s) return false;
    this.restore(s);
    this.revision++;
    return true;
  }

  undo(): boolean {
    const s = this.history.pop();
    if (!s) return false;
    this.future.push(this.snapshot());
    this.restore(s);
    this.revision++;
    return true;
  }

  redo(): boolean {
    const s = this.future.pop();
    if (!s) return false;
    this.history.push(this.snapshot());
    this.restore(s);
    this.revision++;
    return true;
  }

  get canUndo(): boolean {
    return this.history.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }

  clear(): void {
    this.beginChange();
    this.paint.fill(0);
    this.edge.fill(NONE);
    this.hue = [];
    this.stamp.fill(0);
  }

  isEmpty(): boolean {
    return this.paint.every((p) => p === 0) && this.edge.every((e) => e === NONE);
  }

  // -- paint -----------------------------------------------------------------

  /** Start a new paint region at an unpainted cell; returns its id. */
  newRegion(cell: number, preferredHue?: number): number {
    const id = this.nextId++;
    if (preferredHue !== undefined && preferredHue >= 0 && preferredHue < HUES.length) {
      this.hue[id] = preferredHue;
    } else {
      // If the cell sits inside a bounded unpainted pocket (e.g. already walled),
      // avoid colours of every painted region bordering that pocket right away.
      const pocket = this.areaOf(cell).cells;
      const scope = pocket.length > 1 && pocket.length <= 16 ? pocket : [cell];
      const { used, corner } = this.neighbourHues(scope, id);
      const picked = freeHue(used, corner);
      this.hue[id] = picked !== undefined ? picked : this.pickHue([cell], id);
    }
    this.setPaint(cell, id);
    return id;
  }

  /** Change an existing paint region's colour to a specific palette hue. */
  recolorRegion(id: number, hueIndex: number): boolean {
    if (id <= 0 || hueIndex < 0 || hueIndex >= HUES.length) return false;
    if (this.hue[id] === hueIndex) return false;
    this.hue[id] = hueIndex;
    return true;
  }

  /** True if region `id` touches `cell` across an edge that is neither drawn nor fixed. */
  canExtend(cell: number, id: number): boolean {
    if (!this.grid.active[cell] || this.paint[cell] === id) return false;
    const g = this.grid;
    for (let i = 0; i < g.adj[cell].length; i++) {
      if (!this.isWall(g.adjEdge[cell][i]) && this.paint[g.adj[cell][i]] === id) return true;
    }
    return false;
  }

  /**
   * Paint `cell` with region `id` if it touches that region across a non-wall
   * edge. If the cell already belongs to another region, that whole region is
   * absorbed into `id` (dragging the brush over a region recolours it).
   */
  extend(cell: number, id: number, preserveHue = false): boolean {
    if (!this.canExtend(cell, id)) return false;
    const old = this.paint[cell];
    if (old) {
      for (const c of this.regionCells(old)) this.setPaint(c, id);
      delete this.hue[old];
    } else this.setPaint(cell, id);
    if (!preserveHue) this.ensureDistinctHue(id);
    return true;
  }

  /**
   * A region that has grown may now touch another region of the same hue,
   * which reads as one region. Recolour it with a hue none of its neighbours
   * use (like the original's auto palette).
   */
  private ensureDistinctHue(id: number): void {
    const cells: number[] = [];
    for (let c = 0; c < this.grid.cells; c++) if (this.paint[c] === id) cells.push(c);
    const { used, corner } = this.neighbourHues(cells, id);
    const current = this.hue[id];
    // Only recolour an existing region when it actually collides across an edge.
    if (current !== undefined && HUES[current] !== undefined && !used.has(current)) return;
    const h = freeHue(used, corner, current);
    this.hue[id] = h !== undefined ? h : this.pickHue(cells, id);
  }

  /** Hues of other regions touching `cells` along an edge (`used`) or only at a corner (`corner`). */
  private neighbourHues(cells: number[], id: number): { used: Set<number>; corner: Set<number> } {
    const g = this.grid;
    const used = new Set<number>();
    const corner = new Set<number>();
    const hueAt = (c: number): number | undefined => {
      const p = this.paint[c];
      return p && p !== id ? this.hue[p] : undefined;
    };
    for (const c of cells) {
      for (const n of g.adj[c]) {
        const h = hueAt(n);
        if (h !== undefined) used.add(h);
      }
      const x = c % g.w;
      const y = (c - x) / g.w;
      for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= g.w || ny >= g.h) continue;
        const h = hueAt(ny * g.w + nx);
        if (h !== undefined) corner.add(h);
      }
    }
    for (const h of used) corner.delete(h);
    return { used, corner };
  }

  erasePaint(cell: number): boolean {
    const old = this.paint[cell];
    if (!old) return false;
    this.setPaint(cell, 0);
    this.recompact(old);
    return true;
  }

  private setPaint(cell: number, id: number): void {
    this.paint[cell] = id;
    this.stamp[cell] = id ? this.clock++ : 0;
  }

  /** Cells of a paint region. */
  regionCells(id: number): number[] {
    const out: number[] = [];
    for (let c = 0; c < this.grid.cells; c++) if (this.paint[c] === id) out.push(c);
    return out;
  }

  /**
   * After a cell is removed or a wall splits a region, the region may have
   * fallen apart: give each connected piece its own id (and a fresh hue for
   * the new pieces, like the original game).
   */
  private recompact(id: number): void {
    const g = this.grid;
    const cells = this.regionCells(id);
    if (cells.length === 0) {
      delete this.hue[id];
      return;
    }
    const seen = new Set<number>();
    let first = true;
    for (const start of cells) {
      if (seen.has(start)) continue;
      const comp: number[] = [];
      const stack = [start];
      seen.add(start);
      while (stack.length) {
        const c = stack.pop()!;
        comp.push(c);
        for (let i = 0; i < g.adj[c].length; i++) {
          const n = g.adj[c][i];
          if (this.paint[n] === id && !seen.has(n) && !this.isWall(g.adjEdge[c][i])) {
            seen.add(n);
            stack.push(n);
          }
        }
      }
      if (first) {
        first = false;
        continue;
      }
      const nid = this.nextId++;
      for (const c of comp) this.paint[c] = nid;
      this.hue[nid] = this.pickHue(comp, nid);
    }
  }

  private pickHue(cells: number[], id: number): number {
    const { used, corner } = this.neighbourHues(cells, id);
    const chosen = freeHue(used, corner);
    if (chosen !== undefined) return chosen;
    // All palette hues touch this region: pick one with the fewest adjacent contacts.
    const counts = new Int32Array(HUES.length);
    const g = this.grid;
    for (const c of cells) {
      for (const n of g.adj[c]) {
        const p = this.paint[n];
        if (p && p !== id) {
          const h = this.hue[p];
          if (h !== undefined && h >= 0 && h < HUES.length) counts[h]++;
        }
      }
    }
    let best = 0;
    for (let i = 1; i < HUES.length; i++) if (counts[i] < counts[best]) best = i;
    return best;
  }

  /**
   * Finish both visual notations after a partition has been verified as solved.
   * Keep as many of the player's paint IDs/colours as possible, then fill the
   * remaining cells and draw the missing boundaries. This is part of the
   * winning gesture (no new undo snapshot is created here).
   *
   * The caller must pass labels from the *winning* notation, never an unverified
   * solver/reveal result. Hole cells have negative labels.
   */
  finishSolvedPartition(labels: ArrayLike<number>): boolean {
    const g = this.grid;
    if (labels.length !== g.cells) throw new Error('Solved partition does not fit the board');

    const regions = new Map<number, number[]>();
    const counts = new Map<number, Map<number, number>>();
    let nextId = this.nextId;
    for (let c = 0; c < g.cells; c++) {
      if (!g.active[c]) continue;
      const label = labels[c];
      if (label < 0) throw new Error('Solved partition has an unassigned cell');
      if (!regions.has(label)) regions.set(label, []);
      regions.get(label)!.push(c);
      const id = this.paint[c];
      nextId = Math.max(nextId, id + 1);
      if (!id) continue;
      if (!counts.has(label)) counts.set(label, new Map());
      const regionCounts = counts.get(label)!;
      regionCounts.set(id, (regionCounts.get(id) ?? 0) + 1);
    }

    // Prefer the player's largest existing painted pieces. A paint ID must not
    // be reused for two different solved regions, even with inconsistent marks.
    const candidates = [...counts].flatMap(([label, ids]) =>
      [...ids].map(([id, count]) => ({ label, id, count })));
    candidates.sort((a, b) => b.count - a.count || a.label - b.label || a.id - b.id);
    const regionIds = new Map<number, number>();
    const usedIds = new Set<number>();
    for (const { label, id } of candidates) {
      if (regionIds.has(label) || usedIds.has(id)) continue;
      regionIds.set(label, id);
      usedIds.add(id);
    }
    for (const label of regions.keys()) {
      if (!regionIds.has(label)) regionIds.set(label, nextId++);
    }

    const finishedPaint = new Int32Array(g.cells);
    for (const [label, cells] of regions) {
      const id = regionIds.get(label)!;
      for (const c of cells) finishedPaint[c] = id;
    }

    // Colour neighbouring solved panes differently, retaining an existing hue
    // wherever it doesn't conflict. Prefer different diagonal hues as well.
    const finishedHue: number[] = [];
    for (const [label, cells] of regions) {
      const id = regionIds.get(label)!;
      const used = new Set<number>();
      const corner = new Set<number>();
      for (const c of cells) {
        for (const n of g.adj[c]) {
          const other = finishedPaint[n];
          if (other !== id && finishedHue[other] !== undefined) used.add(finishedHue[other]);
        }
        const x = c % g.w;
        const y = Math.floor(c / g.w);
        for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= g.w || ny >= g.h) continue;
          const other = finishedPaint[ny * g.w + nx];
          if (other && other !== id && finishedHue[other] !== undefined) corner.add(finishedHue[other]);
        }
      }
      const preferred = this.hue[id];
      if (preferred !== undefined && HUES[preferred] !== undefined && !used.has(preferred)) {
        finishedHue[id] = preferred;
      } else {
        const chosen = freeHue(used, corner);
        if (chosen !== undefined) {
          finishedHue[id] = chosen;
        } else {
          // All palette hues are edge-adjacent: pick the hue with fewest contacts.
          const contactCounts = new Int32Array(HUES.length);
          for (const c of cells) {
            for (const n of g.adj[c]) {
              const other = finishedPaint[n];
              const oh = other !== id ? finishedHue[other] : undefined;
              if (oh !== undefined && oh >= 0 && oh < HUES.length) contactCounts[oh]++;
            }
          }
          let best = 0;
          for (let i = 1; i < HUES.length; i++) if (contactCounts[i] < contactCounts[best]) best = i;
          finishedHue[id] = best;
        }
      }
    }

    let changed = false;
    for (let c = 0; c < g.cells; c++) {
      if (this.paint[c] !== finishedPaint[c]) {
        this.setPaint(c, finishedPaint[c]);
        changed = true;
      }
    }
    for (const [label] of regions) {
      const id = regionIds.get(label)!;
      if (this.hue[id] !== finishedHue[id]) changed = true;
    }
    if (changed) this.hue = finishedHue;
    this.nextId = nextId;

    // The paint IDs now match the final partition, so setEdge cannot split a
    // region while the missing walls are drawn. Fixed walls remain untouched.
    for (let e = 0; e < g.edges; e++) {
      if (this.fixed[e]) continue;
      const needed = labels[g.edgeA[e]] !== labels[g.edgeB[e]] ? WALL : NONE;
      if (this.edge[e] === needed) continue;
      this.setEdge(e, needed);
      changed = true;
    }
    return changed;
  }

  // -- edges -----------------------------------------------------------------

  setEdge(e: number, v: EdgeMark): void {
    if (e < 0 || e >= this.sideEdges || this.fixed[e] || this.edge[e] === v) return;
    this.edge[e] = v;
    this.stamp[this.grid.cells + e] = v === NONE ? 0 : this.clock++;
    if (v === WALL) {
      // A wall through a paint region splits it.
      const a = this.grid.edgeA[e];
      const b = this.grid.edgeB[e];
      if (this.paint[a] && this.paint[a] === this.paint[b]) this.recompact(this.paint[a]);
    }
  }

  toggleWall(e: number): void {
    this.setEdge(e, this.edge[e] === WALL ? NONE : WALL);
  }

  // -- derived partitions ------------------------------------------------------

  /** True if `e` separates cells: a drawn wall or a fixed one. */
  isWall(e: number): boolean {
    return this.edge[e] === WALL || this.fixed[e] === 1;
  }

  /** Region label per cell from walls (drawn or fixed) only (-1 for holes). */
  labelsByWalls(): Int32Array {
    return this.components((e) => !this.isWall(e));
  }

  /** Region label per cell from paint (unpainted cells get -2). */
  labelsByPaint(): Int32Array {
    const out = new Int32Array(this.grid.cells);
    const map = new Map<number, number>();
    for (let c = 0; c < this.grid.cells; c++) {
      if (!this.grid.active[c]) out[c] = -1;
      else if (!this.paint[c]) out[c] = -2;
      else {
        let l = map.get(this.paint[c]);
        if (l === undefined) {
          l = map.size;
          map.set(this.paint[c], l);
        }
        out[c] = l;
      }
    }
    return out;
  }

  /** Connected components over edges accepted by `pass`. */
  components(pass: (e: number) => boolean): Int32Array {
    const g = this.grid;
    const parent = Int32Array.from({ length: g.cells }, (_, i) => i);
    const find = (x: number): number => {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    };
    for (let e = 0; e < g.edges; e++) {
      if (!pass(e)) continue;
      const a = find(g.edgeA[e]);
      const b = find(g.edgeB[e]);
      if (a !== b) parent[a] = b;
    }
    const out = new Int32Array(g.cells);
    const map = new Map<number, number>();
    for (let c = 0; c < g.cells; c++) {
      if (!g.active[c]) {
        out[c] = -1;
        continue;
      }
      const r = find(c);
      let l = map.get(r);
      if (l === undefined) {
        l = map.size;
        map.set(r, l);
      }
      out[c] = l;
    }
    return out;
  }

  /**
   * The area under `cell`, as the player sees it: a painted cell's whole paint
   * region (walls or not), or for an empty cell the empty cells reachable from
   * it without crossing a wall or entering paint.
   */
  areaOf(cell: number): { count: number; cells: number[] } {
    const g = this.grid;
    if (this.paint[cell]) {
      const cells = this.regionCells(this.paint[cell]);
      return { count: cells.length, cells };
    }
    const seen = new Set<number>([cell]);
    const stack = [cell];
    while (stack.length) {
      const c = stack.pop()!;
      const es = g.adjEdge[c];
      for (let i = 0; i < es.length; i++) {
        if (this.isWall(es[i])) continue;
        const o = g.adj[c][i];
        if (this.paint[o] || seen.has(o)) continue;
        seen.add(o);
        stack.push(o);
      }
    }
    const cells = [...seen].sort((a, b) => a - b);
    return { count: cells.length, cells };
  }

  /**
   * Draw a wall on every border of a paint region, like the original's
   * Shift+click; when the region is already fully walled, take the drawn
   * walls away again. Fixed walls are left alone. Returns the number of
   * edges changed.
   */
  wallAround(id: number): number {
    const g = this.grid;
    const border: number[] = [];
    for (const c of this.regionCells(id)) {
      const es = g.adjEdge[c];
      for (let i = 0; i < es.length; i++) if (es[i] < this.sideEdges && this.paint[g.adj[c][i]] !== id && !this.fixed[es[i]]) border.push(es[i]);
    }
    const missing = border.filter((e) => this.edge[e] !== WALL);
    const targets = missing.length ? missing : border;
    for (const e of targets) this.setEdge(e, missing.length ? WALL : NONE);
    return targets.length;
  }

  // -- persistence -------------------------------------------------------------

  serialize(): string {
    return JSON.stringify({ paint: Array.from(this.paint), edge: Array.from(this.edge.subarray(0, this.sideEdges)), hue: this.hue });
  }

  deserialize(text: string): boolean {
    try {
      const d = JSON.parse(text) as { paint?: unknown; edge?: unknown; hue?: unknown };
      if (!d || !Array.isArray(d.paint) || !Array.isArray(d.edge) || !Array.isArray(d.hue)) return false;
      if (d.paint.length !== this.grid.cells || d.edge.length !== this.sideEdges) return false;
      const idMap = new Map<number, number>();
      let nextDense = 1;
      const paint = new Int32Array(this.grid.cells);
      const hue: number[] = [];
      for (let c = 0; c < this.grid.cells; c++) {
        if (!this.grid.active[c]) continue;
        const raw = d.paint[c];
        if (!Number.isInteger(raw) || (raw as number) <= 0 || (raw as number) > 0x7fffffff) continue;
        const rawId = raw as number;
        let mapped = idMap.get(rawId);
        if (mapped === undefined) {
          mapped = nextDense++;
          idMap.set(rawId, mapped);
          const rawHue = d.hue[rawId];
          if (Number.isInteger(rawHue) && (rawHue as number) >= 0 && (rawHue as number) < HUES.length) {
            hue[mapped] = rawHue as number;
          }
        }
        paint[c] = mapped;
      }
      const edge = new Uint8Array(this.grid.edges);
      edge.set(d.edge.map((v, e) => (!this.fixed[e] && v === WALL ? WALL : NONE)));
      this.paint = paint;
      this.edge = edge;
      this.hue = hue;
      this.nextId = Math.max(1, nextDense);
      // Split any painted regions that walls or disconnection broke apart in stored data.
      for (let id = 1; id < nextDense; id++) this.recompact(id);
      this.stamp.fill(0);
      this.history = [];
      this.future = [];
      this.revision++;
      return true;
    } catch {
      return false;
    }
  }
}

export { otherCell };
