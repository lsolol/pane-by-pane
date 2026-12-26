import { WALL, type State } from '../state.ts';

/** Enumerate congruent outlines together. A symmetry and the image of
 * the first marker determine the entire mapping. Every valid pair starts
 * with both marker components and can grow by adjoining cells. Include
 * joined components on both sides until closure, even across gaps.
 * An unfinished inventory never contributes a deduction. */
export function pairedOutlines(state: State, a: number, b: number, deadline = Infinity, etched?: Uint8Array) {
  const g = state.grid;
  const bits = Array.from(g.active, (_, c) => 1n << BigInt(c));
  const cells = Array.from(g.active.keys()).filter((c) => g.active[c]);
  const results = new Map<bigint, [number[], number[]]>();
  const max = Math.min(state.comp(a).hi, state.comp(b).hi);
  const min = Math.max(state.comp(a).lo, state.comp(b).lo);
  const walls = cells.flatMap((c) =>
    g.adj[c].flatMap((d, j) => (d > c && state.edge[g.adjEdge[c][j]] === WALL ? [bits[c] | bits[d]] : [])),
  );
  let work = 0;
  for (let t = 0; t < 8; t++)
    for (const dest of cells) {
      if (Date.now() >= deadline) return;
      const image = new Int32Array(g.cells).fill(-1),
        inverse = image.slice();
      for (const c of cells) {
        const dx = (c % g.w) - (a % g.w),
          dy = Math.floor(c / g.w) - Math.floor(a / g.w);
        const x = (dest % g.w) + (t & 1 ? -1 : 1) * (t & 4 ? dy : dx);
        const y = Math.floor(dest / g.w) + (t & 2 ? -1 : 1) * (t & 4 ? dx : dy);
        const d = y * g.w + x;
        if (x >= 0 && x < g.w && y >= 0 && y < g.h && g.active[d] && c !== d && (!etched || etched[c] === etched[d])) {
          image[c] = d;
          inverse[d] = c;
        }
      }
      if (inverse[b] < 0) continue;
      const seen = new Set<bigint>();
      const layer: number[][] = [];
      function add(seed: number[]) {
        if (++work > 150000) return;
        const left: number[] = [],
          right: number[] = [];
        let l = 0n,
          r = 0n;
        for (const c of seed) {
          if (c < 0) return;
          if (l & bits[c]) continue;
          const d = image[c];
          if (d < 0 || r & bits[c] || l & bits[d]) return;
          l |= bits[c];
          r |= bits[d];
          left.push(c);
          right.push(d);
          if (left.length > max) return;
          for (const x of state.comp(c).cells) if (!(l & bits[x])) seed.push(x);
          for (const x of state.comp(d).cells) if (!(r & bits[x])) seed.push(inverse[x]);
        }
        if (seen.has(l)) return;
        seen.add(l);
        for (const w of walls) if ((l & w) === w || (r & w) === w) return;
        // Disconnected seeds can still be connected by a later extension.
        layer.push(left);
        if (left.length < min) return;
        const queue = [a];
        let reached = bits[a];
        for (const c of queue)
          for (const x of g.adj[c])
            if (l & bits[x] && !(reached & bits[x])) {
              reached |= bits[x];
              queue.push(x);
            }
        if (reached === l) results.set((l << BigInt(g.cells)) | r, [left, right]);
      }
      add([a, inverse[b]]);
      for (const left of layer) {
        if (work > 150000 || Date.now() >= deadline) return;
        if (left.length >= max) continue;
        for (const c of left) for (const x of g.adj[c]) if (!left.includes(x)) add([...left, x]);
      }
    }
  if (work > 150000 || Date.now() >= deadline) return;
  return [...results.values()];
}
