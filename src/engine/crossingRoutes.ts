import { verify, type Engine } from './engine.ts';
import type { Labels } from './types.ts';

/** A witness search for Solitude with anchors and crossing routes.
 * Scan one row at a time. A path may begin at a frame exit before its
 * anchor is seen. Keep only its required side in the frontier; verify
 * the actual partition after reconstructing the paths. Requiring both
 * diagonal links to be used is a heuristic, not a deduction. */
export function crossingRoutes(
  engine: Engine,
  end: number,
  budget: number
): { labels?: Labels; nodes: number } {
  const { grid: g, puzzle } = engine;
  const { w, h, cells: n } = g;
  const skip = { nodes: 0 };
  if (
    w > 9 ||
    n > 180 ||
    g.activeCount !== n ||
    puzzle.walls?.length ||
    !puzzle.clues.some((c) => c.type === 'crossbridge') ||
    !puzzle.clues.some((c) => c.type === 'solitude') ||
    puzzle.clues.some((c) => !['anchor', 'solitude', 'crossbridge'].includes(c.type))
  )
    return skip;

  const mark = new Uint8Array(n),
    diagonal = new Int8Array(n),
    blocked = new Uint8Array(n);
  // 1..4 are anchors, 5..8 are frame exits in the same order.
  const sides = ['up', 'left', 'right', 'down'];
  const exits = Array.from({ length: n }, (_, i) => {
    const choices = [0];
    if (i < w) choices.push(5);
    if (i % w === 0) choices.push(6);
    if (i % w === w - 1) choices.push(7);
    if (i >= n - w) choices.push(8);
    return choices;
  });
  for (const c of puzzle.clues) {
    if (c.type === 'anchor') mark[c.cell] = 1 + sides.indexOf(c.side);
    if (c.type === 'crossbridge') {
      const i = (c.y - 1) * w + c.x - 1;
      if (diagonal[i] || diagonal[i + 1]) return skip;
      diagonal[i] = 1;
      diagonal[i + 1] = -1;
      blocked[i] = blocked[i + w] = 1;
    }
  }

  const LINK = 16;
  const front = new Uint8Array(w + 1),
    out = new Uint8Array(n);
  const saved = exits.map(() => front.slice());
  const cache = new Float64Array(1 << Math.min(20, w + 11));
  let work = 0,
    labels: Labels | undefined;

  function finish() {
    const ids = new Int32Array(n);
    const next = exits.map(() => [] as number[]);
    function connect(a: number, b: number) {
      next[a].push(b);
      next[b].push(a);
    }
    for (let i = 0; i < n; i++) {
      if (out[i] & 1) connect(i, i + 1);
      if (out[i] & 2) connect(i, i + w + diagonal[i]);
    }
    for (let i = 0; i < n; i++)
      if (mark[i]) {
        const route = [i];
        for (const u of route) {
          ids[u] = i + 1;
          for (const v of next[u]) if (!ids[v]) route.push(v);
        }
      }
    const queue = Array.from(ids.keys()).filter((i) => ids[i]);
    for (const u of queue)
      for (const v of g.adj[u])
        if (!ids[v]) {
          ids[v] = ids[u];
          queue.push(v);
        }
    if (verify(engine, ids)) labels = ids;
    return !!labels;
  }

  function link(a: number, b: number) {
    if (a >= LINK) front[a - LINK] = b;
    if (b >= LINK) front[b - LINK] = a;
  }

  function visit(i: number): boolean {
    if (i === n) return finish();
    if (work >= budget * 16 || ((work++ & 2047) === 0 && Date.now() >= end)) return true;
    const x = i % w,
      above = front[x],
      left = front[w],
      anchor = mark[i];
    if (above && left && (anchor || above === LINK + w)) return false;
    // Crossing paths need explicit partner indices, unlike planar brackets.
    // The width bound keeps this base-20 key within safe integer precision.
    let key = i + 1;
    for (let j = 0; j <= w; j++) key = key * 20 + (front[j] < LINK ? front[j] : front[j] - 7);
    const hash = Math.imul(key ^ Math.floor(key / 4294967296), 0x9e3779b1);
    const slot = (hash ^ (hash >>> 16)) & (cache.length - 1);
    if (cache[slot] === key) return false;
    cache[slot] = key;
    const old = saved[i];
    old.set(front);
    for (const exit of exits[i]) {
      const a = above || left || anchor || exit;
      const b = above ? left || anchor || exit : left ? anchor || exit : anchor ? exit : 0;
      const degree = Number(!!above) + Number(!!left) + Number(!!anchor) + Number(!!exit);
      if (degree > 2) continue;
      if (degree === 2 && a < LINK && b < LINK && Math.abs(a - b) !== 4) continue;
      for (let mask = 0; mask < 4; mask++) {
        if (mask & 1 && (blocked[i] || x === w - 1)) continue;
        if (mask & 2 && i + w >= n) continue;
        if (diagonal[i] && !(mask & 2)) continue;
        if (degree + (mask & 1) + (mask >> 1) !== 2 && (degree || mask)) continue;
        front[x] = front[w] = 0;
        if (mask === 3) link(LINK + x, LINK + w);
        else if (mask) link(a, mask === 1 ? LINK + w : LINK + x);
        else if (degree) link(a, b);
        out[i] = mask;
        if (diagonal[i] === -1) {
          // Swap the two downward ends and update their partners.
          for (let j = 0; j <= w; j++) {
            if (front[j] === LINK + x) front[j]--;
            else if (front[j] === LINK + x - 1) front[j]++;
          }
          const tmp = front[x - 1];
          front[x - 1] = front[x];
          front[x] = tmp;
        }
        if (visit(i + 1)) return true;
        front.set(old);
      }
    }
    return false;
  }
  visit(0);
  return { labels, nodes: Math.ceil(work / 16) };
}
