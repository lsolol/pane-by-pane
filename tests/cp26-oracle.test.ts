import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createEngine, initialState, verify } from '../src/engine/engine.ts';
import { State, JOIN, WALL } from '../src/engine/state.ts';
import { edgeBetween } from '../src/engine/grid.ts';
import { finalWitness } from '../src/engine/finalWitnesses.ts';
import { solve } from '../src/engine/solver.ts';
import type { Puzzle, Labels } from '../src/engine/types.ts';

const section: Puzzle = {
  width: 3,
  height: 3,
  etched: [2, 3, 4, 6],
  clues: [
    { type: 'sectioned', count: 4 },
    { type: 'calipers', cell: 0, aspect: 'tall' },
    { type: 'anchor', cell: 0, side: 'down' },
    { type: 'anchor', cell: 0, side: 'up' },
    { type: 'areaAffinity', cell: 0, material: 'etched', value: 2 },
    { type: 'crossbridge', x: 1, y: 1, pair: 'main' },
  ],
};
const pair: Puzzle = {
  width: 3,
  height: 3,
  etched: [0, 1, 2, 3, 4, 5, 6, 7, 8],
  clues: [
    { type: 'gemini', edge: { a: 0, b: 1 } },
    { type: 'meticulous' },
    { type: 'calipers', cell: 6, aspect: 'wide' },
    { type: 'pristineNonBoxy' },
  ],
};
const tower: Puzzle = {
  width: 2,
  height: 2,
  walls: [{ a: 0, b: 1 }],
  clues: [
    { type: 'watchtower', x: 1, y: 1, count: 2 },
    { type: 'anchor', cell: 0, side: 'down' },
    { type: 'anchor', cell: 0, side: 'up' },
    { type: 'anchor', cell: 1, side: 'down' },
    { type: 'anchor', cell: 3, side: 'up' },
  ],
};
function key(l: Labels) {
  const ids = new Map<number, number>();
  return Array.from(l, (i) => {
    if (!ids.has(i)) ids.set(i, ids.size);
    return ids.get(i);
  }).join();
}
// Enumerate unlabeled set partitions independently of the solver, grid and rule code.
function oracle(p: Puzzle) {
  const w = p.width,
    n = w * p.height,
    x = (i: number) => i % w,
    y = (i: number) => Math.floor(i / w),
    etched = (i: number) => !!p.etched?.includes(i);
  const cross = p.clues.some((c) => c.type === 'crossbridge');
  const adj = (a: number, b: number) =>
    Math.abs(x(a) - x(b)) + Math.abs(y(a) - y(b)) === 1 ||
    (cross && [0, 1, w, w + 1].includes(a) && a + b === w + 1);
  function parts(cells: number[], material = false) {
    const left = new Set(cells),
      groups: number[][] = [];
    for (const i of left) {
      const row = [i];
      left.delete(i);
      for (const a of row)
        for (const b of left)
          if (adj(a, b) && (!material || etched(a) === etched(b))) {
            left.delete(b);
            row.push(b);
          }
      groups.push(row);
    }
    return groups;
  }
  function extent(r: number[], coord: (i: number) => number) {
    return Math.max(...r.map(coord)) - Math.min(...r.map(coord));
  }
  function same(a: number[], b: number[]) {
    if (a.length !== b.length) return false;
    for (const swap of [true, false])
      for (const dx of [-1, 1])
        for (const dy of [-1, 1])
          for (const base of b) {
            if (
              a.every((i) =>
                b.some(
                  (j) =>
                    etched(i) === etched(j) &&
                    x(j) - x(base) === dx * ((swap ? y : x)(i) - (swap ? y : x)(a[0])) &&
                    y(j) - y(base) === dy * ((swap ? x : y)(i) - (swap ? x : y)(a[0])),
                ),
              )
            )
              return true;
          }
    return false;
  }
  const answers: string[] = [],
    l = new Int32Array(n),
    groups: number[][] = [];
  function visit(i: number) {
    if (i < n) {
      const m = groups.length;
      for (let id = 0; id <= m; id++) {
        if (id === m) groups.push([]);
        groups[id].push(i);
        l[i] = id;
        visit(i + 1);
        groups[id].pop();
        if (id === m) groups.pop();
      }
      return;
    }
    if (cross && (l[0] !== l[w + 1] || l[1] !== l[w])) return;
    if (p.walls?.some(({ a, b }) => l[a] === l[b])) return;
    for (const c of p.clues) {
      if (c.type === 'crossbridge' && [0, w + 1].some((a) => [1, w].some((b) => l[a] === l[b]))) return;
      if (c.type === 'sectioned' && groups.some((r) => r.length < 4 || parts(r, true).length !== c.count))
        return;
      if (c.type === 'watchtower' && new Set(l).size !== c.count) return; // the only vertex on 2x2
      if (c.type === 'gemini') {
        const { a, b } = c.edge;
        if (l[a] === l[b] || !same(groups[l[a]], groups[l[b]])) return;
      }
      if (
        c.type === 'pristineNonBoxy' &&
        groups.some((r) =>
          parts(r.filter((i) => !etched(i))).some(
            (q) => q.length === (extent(q, x) + 1) * (extent(q, y) + 1),
          ),
        )
      )
        return;
      if ('cell' in c) {
        const r = groups[l[c.cell]];
        if (
          c.type === 'anchor' &&
          !r.some(
            (j) =>
              ({ up: y(j) === 0, down: y(j) === p.height - 1, left: x(j) === 0, right: x(j) === w - 1 })[
                c.side
              ],
          )
        )
          return;
        if (
          c.type === 'areaAffinity' &&
          r.filter((j) => etched(j) === (c.material === 'etched')).length !== c.value
        )
          return;
        if (c.type === 'calipers') {
          const diff = extent(r, x) - extent(r, y);
          if (c.aspect !== (diff === 0 ? 'equal' : diff > 0 ? 'wide' : 'tall')) return;
        }
      }
    }
    if (groups.every((r) => parts(r).length === 1)) answers.push(l.join());
  }
  visit(0);
  return answers.sort();
}
function run(
  p: Puzzle,
  decisions: [number, number, 1 | 2][] = [],
  budget = 12000,
  end = Infinity,
  raw = false,
) {
  const e = createEngine(p),
    s = raw ? new State(e.grid) : initialState(e)!;
  for (const [a, b, v] of decisions) assert.ok(s.setEdge(edgeBetween(e.grid, a, b), v));
  const snapshot = () => JSON.stringify([s.edge, s.compOf, [...s.comps.values()], s.unknownCount, p]);
  const before = snapshot(),
    hits: Labels[] = [];
  const nodes = finalWitness(e, s, end, budget, (l) => {
    assert.ok(verify(e, l));
    assert.ok(s.edge.every((v, k) => !v || v === (l[e.grid.edgeA[k]] === l[e.grid.edgeB[k]] ? JOIN : WALL)));
    hits.push(l);
  });
  assert.equal(snapshot(), before);
  assert.ok(hits.length <= 1 && nodes <= budget);
  return { nodes, hits };
}

test('separator cutoff cannot publish partial support tables, even across interleaved signatures', () => {
  const fixed: [number, number, 1 | 2][] = [
    [0, 2, JOIN],
    [1, 3, JOIN],
    [2, 3, WALL],
  ];
  assert.deepEqual(run(tower, [], 12000, Infinity, true), { nodes: 0, hits: [] });
  const conflict: Puzzle = { ...tower, clues: [...tower.clues, { type: 'anchor', cell: 0, side: 'right' }] };
  assert.deepEqual(run(conflict, fixed, 12000, Infinity, true), { nodes: 0, hits: [] });
  assert.deepEqual(run(tower, fixed, 1, Infinity, true), { nodes: 1, hits: [] });
  assert.equal(run(tower, [...fixed, [0, 1, WALL]], 12000, Infinity, true).hits.length, 1);
  const rebuilt = run(tower, fixed, 12000, Infinity, true);
  assert.ok(rebuilt.nodes > 1);
  assert.equal(rebuilt.hits.length, 1);
  assert.equal(run(tower, fixed, 12000, Infinity, true).nodes, 1);
});
for (const [name, p] of Object.entries({ section, pair, mixedPair: { ...pair, etched: [0, 1] }, tower }))
  test(name + ' agrees with exhaustive partitions and deduplicates witnesses', () => {
    const expected = oracle(p);
    assert.ok(expected.length);
    const hits = run(p).hits;
    assert.equal(hits.length, 1);
    assert.ok(expected.includes(key(hits[0])));
    const exact = solve(p, { limit: 10000 });
    assert.equal(exact.aborted, false);
    assert.deepEqual(exact.solutions.map(key).sort(), expected);
    if (p === section) assert.equal(createEngine(p).grid.extraEdges?.length, 2);
  });
test('Gemini endpoint zero, player decisions and untouched fallback for the second solution', () => {
  const r = solve(pair, { limit: 2 });
  assert.equal(r.aborted, false);
  assert.equal(new Set(r.solutions.map(key)).size, 2);
  assert.equal(key(r.solutions[0]), key(run(pair).hits[0]));
  assert.equal(
    run(pair, [
      [0, 3, JOIN],
      [1, 4, WALL],
    ]).hits.length,
    1,
  );
  assert.equal(run(section, [[0, 4, WALL]], 12000, Infinity, true).hits.length, 0);
  assert.equal(run(section, [[0, 1, JOIN]], 12000, Infinity, true).hits.length, 0);
});

function preset(id: string): Puzzle {
  return JSON.parse(
    readFileSync(
      new URL('../dlc-puzzle-json/' + id.split('-')[0] + '/' + id + '.json', import.meta.url),
      'utf8',
    ),
  ).levels[0].puzzle;
}
test('deadline and node cutoffs leave each root unchanged and report incomplete exact search', () => {
  for (const id of ['FIN-005', 'FIN-003', 'ANC-044']) {
    const p = preset(id);
    assert.deepEqual(run(p, [], 12000, 0), { nodes: 0, hits: [] });
    assert.deepEqual(run(p, [], 1), { nodes: 1, hits: [] });
    for (const opts of [{ deadlineMs: 0 }, { nodeLimit: 1 }]) {
      const r = solve(p, opts);
      assert.equal(r.aborted, true);
      assert.equal(r.solutions.length, 0);
    }
  }
});
test('zero affinity is binding, and island indices over 64 are safe', () => {
  const zero: Puzzle = {
    ...section,
    clues: section.clues.map((c) => (c.type === 'areaAffinity' ? { ...c, value: 0 } : c)),
  };
  assert.deepEqual(oracle(zero), []);
  assert.deepEqual(run(zero, [], 12000, Infinity, true).hits, []);
  const large: Puzzle = {
    ...section,
    width: 10,
    height: 10,
    etched: Array.from({ length: 100 }, (_, i) => i).filter((i) => (i + Math.floor(i / 10)) % 2 === 1),
    clues: section.clues.map((c) => (c.type === 'anchor' ? { ...c, side: 'up' } : c)),
  };
  const result = run(large, [], 12000, Infinity, true);
  assert.ok(result.nodes > 1 && result.nodes < 12000);
});
test('exact gates reject missing or extra clues, repeated endpoints, holes and rectangles', () => {
  const rejected: Puzzle[] = [
    { ...pair, clues: [...pair.clues, { type: 'gemini', edge: { a: 0, b: 3 } }] },
    { ...pair, cornerBridges: [{ a: 0, b: 4 }] },
    { ...section, clues: section.clues.map((c) => (c.type === 'sectioned' ? { ...c, count: 3 } : c)) },
    { ...tower, clues: [...tower.clues, tower.clues[0]] },
    { ...tower, clues: tower.clues.map((c) => (c.type === 'watchtower' ? { ...c, count: 3 } : c)) },
  ];
  for (const p of [pair, section, tower]) {
    rejected.push(
      { ...p, width: p.width + 1 },
      { ...p, holes: [p.width * p.height - 1] },
      { ...p, clues: p.clues.slice(1) },
      { ...p, clues: [...p.clues, { type: 'solitude' }] },
    );
  }
  for (const p of rejected) assert.deepEqual(run(p, [], 12000, Infinity, true), { nodes: 0, hits: [] });
});
test('prefer bypasses restricted search and retains preferred labeling', async () => {
  const hook = registerHooks({
    resolve(spec, ctx, next) {
      if (spec === './finalWitnesses.ts' && ctx.parentURL?.endsWith('?prefer26'))
        return {
          shortCircuit: true,
          url:
            'data:text/javascript,' +
            encodeURIComponent('export function finalWitness(){throw Error("unexpected witness")}'),
        };
      return next(spec, ctx);
    },
  });
  try {
    const mod: typeof import('../src/engine/solver.ts') = await import(
      new URL('../src/engine/solver.ts?prefer26', import.meta.url).href
    );
    const prefer = solve(pair, { limit: 2 }).solutions[1];
    assert.equal(key(mod.solve(pair, { prefer, limit: 1 }).solutions[0]), key(prefer));
  } finally {
    hook.deregister();
  }
});
test('sparse bitset filtering agrees with direct pairwise overlap checks in original order', async () => {
  // Load the private function without changing production exports.
  const hook = registerHooks({
    load(url, ctx, next) {
      const result = next(url, ctx);
      if (!url.endsWith('sectionCover.ts?oracle26')) return result;
      return { ...result, source: result.source!.toString() + '\nexport {filterOverlaps};' };
    },
  });
  try {
    const { filterOverlaps } = await import(
      new URL('../src/engine/sectionCover.ts?oracle26', import.meta.url).href
    );
    for (const size of [1001, 1024, 1153]) {
      const cells = 68,
        vertices = Array.from({ length: cells }, (_, i) => i),
        bit = (i: number) => 1n << BigInt(i);
      const masks: bigint[] = [];
      for (let i = 1; i < cells && masks.length < size; i++)
        for (let j = i + 1; j < cells && masks.length < size; j++)
          masks.push(bit(i) | bit(j) | bit(((i * 13 + j * 17) % 67) + 1));
      masks.push(bit(0) | bit(31) | bit(63));
      let ref = masks.slice();
      for (let pass = 0; pass < 6 && ref.length > 1000; pass++) {
        const before = ref.length,
          sizes = vertices.map((i) => ref.filter((m) => m & bit(i)).length);
        for (const i of vertices.sort((a, b) => sizes[a] - sizes[b])) {
          const opts = ref.filter((m) => m & bit(i));
          if (!opts.length) {
            ref = [];
            break;
          }
          if (opts.length <= 300) ref = ref.filter((m) => m & bit(i) || opts.some((q) => !(q & m)));
        }
        if (before === ref.length) break;
      }
      const got: bigint[] = [];
      filterOverlaps(
        masks,
        Array.from({ length: cells }, (_, i) => i),
        cells,
        () => {},
        (row: number[]) => got.push(row.reduce((m, i) => m | bit(i), 0n)),
      );
      assert.ok(ref.length > 0 && ref.length < size);
      assert.deepEqual(got, ref);
    }
  } finally {
    hook.deregister();
  }
});
test('FIN-006 bypasses four-section routes and proves unique within 4000 ms', () => {
  const p = preset('FIN-006');
  assert.equal(p.holes?.length, 64);
  assert.ok(p.clues.some((c) => c.type === 'sectioned' && c.count === 3));
  assert.equal(run(p).nodes, 0);
  const start = performance.now(),
    r = solve(p, { limit: 2, deadlineMs: Date.now() + 4000 });
  assert.ok(performance.now() - start < 4000);
  assert.equal(r.aborted, false);
  assert.equal(r.nodes, 21602);
  assert.equal(r.solutions.length, 1);
  assert.ok(verify(createEngine(p), r.solutions[0]));
});
