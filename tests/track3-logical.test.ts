import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { dlcCover, outlineRows } from '../src/engine/dlcCover.ts';
import { createEngine, initialState, propagate, verify } from '../src/engine/engine.ts';
import { allDeductions, nextDeduction, solveLogically } from '../src/engine/logical.ts';
import { nestedCases } from '../src/engine/nestedCases.ts';
import { outlineLinks } from '../src/engine/outlineLinks.ts';
import { outlineSupport } from '../src/engine/outlineSupport.ts';
import { solve } from '../src/engine/solver.ts';
import { JOIN, WALL, type State } from '../src/engine/state.ts';
import type { Labels, Puzzle } from '../src/engine/types.ts';
import { buildWalkthrough } from '../src/engine/walkthrough.ts';

function fixture(id: string): Puzzle {
  const url = new URL('../dlc-puzzle-json/' + id.split('-')[0] + '/' + id + '.json', import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')).levels[0].puzzle;
}

test('BAL-022 keeps nested proofs out of single-layer hints and reports search honestly', () => {
  const p = fixture('BAL-022');
  const w = buildWalkthrough(p, { deadlineMs: Date.now() + 15000 });
  assert(w.solved && !w.broken && w.usedSearchFallback);
  const step = w.steps.find(x => x.technique === 'complete-search');
  assert(step && !step.contradictionChain);
  const e = createEngine(p), s = initialState(e);
  assert(s);
  step.beforeEdges.forEach((v, i) => {
    if (v) {
      assert(v === JOIN || v === WALL);
      assert(s.setEdge(i, v));
    }
  });
  assert(propagate(e, s));
  assert.equal(s.unknownCount, 50);
  const before = s.edge.slice();
  assert.deepEqual(nestedCases(e, s, Infinity, 84, 1), []);
  assert(nestedCases(e, s, Infinity, 84, 2).length > 0);
  assert.deepEqual(allDeductions(e, s), []);
  assert.equal(nextDeduction(e, s), null);
  for (const [budget, depth, end] of [[0, 3, Infinity], [84, 0, Infinity], [84, 3, 0]]) {
    assert.deepEqual(nestedCases(e, s, end, budget, depth), []);
  }
  const capped = nestedCases(e, s, Infinity, 84, 3);
  assert.deepEqual(nestedCases(e, s, Infinity, 2048, 20), capped);
  assert.deepEqual(s.edge, before);
  for (const x of w.steps.filter(x => x.technique === 'bifurcation')) {
    const c = x.contradictionChain;
    assert(c?.conflictRule);
    assert.equal(c.assumption.edge, c.conclusion.edge);
    assert.notEqual(c.assumption.value, c.conclusion.value);
    assert.equal(x.afterEdges[c.conclusion.edge], c.conclusion.value);
  }
});

test('logical limits apply before the dilemma', () => {
  const p = fixture('BAL-022');
  for (const opts of [{ allowBifurcation: false }, { maxBifurcations: 0 }, { deadlineMs: 0 }]) {
    assert.equal(solveLogically(p, opts).bifurcations, 0);
  }
});

for (const id of ['QTA-029', 'SUB-033', 'XB-036']) {
  test(id + ' solves logically within a generous timed round', () => {
    const e = createEngine(fixture(id));
    const result = solveLogically(e, { deadlineMs: Date.now() + 5000 });
    assert(result.solved && !result.broken && result.labels && verify(e, result.labels));
  });
}

// Independent oracle for solid rectangles. Enumerate each set partition once
// in first-appearance order, then check connectivity and clues from coordinates.
function partitions(p: Puzzle) {
  const labels = new Int32Array(p.width * p.height);
  const valid: Labels[] = [];
  const dark = (i: number) => !!p.etched?.includes(i);
  const x = (i: number) => i % p.width, y = (i: number) => Math.floor(i / p.width);
  function parts(region: number[], byMaterial: boolean) {
    const rest = new Set(region);
    let count = 0;
    while (rest.size) {
      count++;
      const queue = [rest.values().next().value!];
      rest.delete(queue[0]);
      for (const i of queue) for (const j of rest) {
        if (byMaterial && dark(i) !== dark(j)) continue;
        if (Math.abs(x(i) - x(j)) + Math.abs(y(i) - y(j)) === 1) {
          queue.push(j);
          rest.delete(j);
        }
      }
    }
    return count;
  }
  function translation(r: number[]) {
    return r.map(i => [x(i) - x(r[0]), y(i) - y(r[0])].join(',')).join('|');
  }
  const replicas = p.clues.filter(c => c.type === 'replicas');
  function allowed() {
    const regions: number[][] = [];
    labels.forEach((id, i) => (regions[id] ??= []).push(i));
    const at = (i: number) => regions[labels[i]];
    if (regions.some(r => parts(r, false) !== 1)) return false;
    if (p.walls?.some(({ a, b }) => labels[a] === labels[b])) return false;
    return p.clues.every(c => {
      switch (c.type) {
        case 'sectioned': return regions.every(r => parts(r, true) === c.count);
        case 'replicas': return replicas.every(b =>
          (b.symbol === c.symbol) === (translation(at(b.cell)) === translation(at(c.cell))));
        case 'areaNumber': return at(c.cell).length === c.value;
        case 'areaAffinity': return at(c.cell).filter(i => dark(i) === (c.material === 'etched')).length === c.value;
        case 'etchedPrecision': return regions.every(r => r.filter(dark).length === c.count);
        case 'pristineRange':
        case 'etchedRange': return regions.every(r => {
          const n = r.filter(i => dark(i) === (c.type === 'etchedRange')).length;
          return n >= (c.min ?? 0) && n <= (c.max ?? Infinity);
        });
        default: throw Error('Unsupported oracle clue ' + c.type);
      }
    });
  }
  function visit(i: number, next: number) {
    if (i === labels.length) {
      if (allowed()) valid.push(labels.slice());
      return;
    }
    for (let id = 0; id <= next; id++) {
      labels[i] = id;
      visit(i + 1, Math.max(next, id + 1));
    }
  }
  visit(0, 0);
  return valid;
}

function canonical(labels: Labels) {
  const ids = new Map<number, number>();
  return Array.from(labels, id => {
    if (!ids.has(id)) ids.set(id, ids.size);
    return ids.get(id);
  }).join(',');
}

function mark(s: State, labels: Labels, edge: number) {
  return labels[s.grid.edgeA[edge]] === labels[s.grid.edgeB[edge]] ? JOIN : WALL;
}

const stripes: Puzzle = { width: 3, height: 2, etched: [0, 1, 2], clues: [{ type: 'sectioned', count: 2 }] };
const numbers: Puzzle = {
  width: 2, height: 2, clues: [{ type: 'areaNumber', cell: 0, value: 2 }, { type: 'areaNumber', cell: 1, value: 2 }],
};

test('cold and warm cover catalogs give the same nonempty, supported cuts', () => {
  const e = createEngine(stripes), s = initialState(e, { propagate: false });
  assert(s);
  const valid = partitions(stripes), before = s.edge.slice();
  // Rows are rebuilt each call. Reuse the same rule caches and grid scratch,
  // including after a different component layout has occupied the scratch.
  const cold = outlineLinks(e, s, Infinity);
  const rows = outlineRows(e, s, Infinity);
  assert(rows?.length && cold.length && valid.length);
  const child = s.clone();
  assert(child.setEdge(cold[0].edge, cold[0].value));
  outlineRows(e, child, Infinity);
  assert.deepEqual(outlineRows(e, s, Infinity), rows);
  assert.deepEqual(outlineLinks(e, s, Infinity), cold);
  for (const d of cold) for (const l of valid) assert.equal(d.value, mark(s, l, d.edge));
  assert.deepEqual(s.edge, before);
});

test('partial size bounds and interrupted catalogs cannot publish cuts', () => {
  const large: Puzzle = { width: 3, height: 3, clues: [{ type: 'match' }] };
  for (const [p, end] of [[large, Infinity], [stripes, 0]] as const) {
    const e = createEngine(p), s = initialState(e, { propagate: false });
    assert(s);
    const before = s.edge.slice();
    assert(dlcCover(e, s, end, 100, 50000)?.aborted);
    assert.equal(outlineRows(e, s, end), undefined);
    assert.deepEqual(outlineLinks(e, s, end), []);
    assert.deepEqual(s.edge, before);
  }
});

test('one-number-per-region witnesses cannot force a border between equal clues', () => {
  const e = createEngine(numbers), s = initialState(e, { propagate: false });
  assert(s);
  const before = s.edge.slice(), witnesses = dlcCover(e, s, Infinity, 100, 50000);
  assert(witnesses?.aborted && witnesses.solutions.length);
  assert(witnesses.solutions.every(l => l[0] !== l[1]));
  assert(partitions(numbers).some(l => l[0] === l[1]));
  assert(outlineRows(e, s, Infinity)?.some(r => r.cells.includes(0) && r.cells.includes(1)));
  assert.deepEqual(outlineLinks(e, s, Infinity), []);
  assert.deepEqual(s.edge, before);
});

test('exact sets and all logical cuts agree with every surviving small-board partition', () => {
  const boards: Puzzle[] = [numbers, stripes,
    { width: 3, height: 2, walls: [{ a: 0, b: 1 }], clues: [{ type: 'areaNumber', cell: 0, value: 2 }] },
    { width: 3, height: 2, clues: [0, 1, 4, 5].map((cell, i) => ({ type: 'replicas', cell, symbol: i % 2 })) },
  ];
  for (const etched of [[0, 1, 3], [0, 2, 4], [0, 4]]) {
    const clues: Puzzle['clues'][] = [
      [{ type: 'sectioned', count: 2 }],
      [{ type: 'areaAffinity', cell: 1, material: 'etched', value: 2 }],
      [{ type: 'etchedPrecision', count: 1 }],
      [{ type: 'pristineRange', min: 1, max: 2 }, { type: 'etchedRange', min: 1, max: 2 }],
    ];
    for (const rules of clues) boards.push({ width: 3, height: 2, etched, clues: rules });
  }
  const counts = [0, 0, 0];
  const values = new Set<number>();
  for (const p of boards) {
    const valid = partitions(p), exact = solve(p, { limit: valid.length + 1 });
    assert(valid.length && !exact.aborted, JSON.stringify(p));
    assert.equal(exact.solutions.length, valid.length);
    assert.deepEqual(new Set(exact.solutions.map(canonical)), new Set(valid.map(canonical)));
    const e = createEngine(p), root = initialState(e, { propagate: false });
    assert(root);
    function check(s: State, survivors: Labels[]) {
      const before = s.edge.slice();
      const order = Array.from(before.keys()).filter(i => !before[i]);
      const groups = [outlineLinks(e, s, Infinity), outlineSupport(e, s, Infinity),
        nestedCases(e, s, Infinity, 84, 3, order)];
      assert.deepEqual(s.edge, before);
      groups.forEach((ds, k) => {
        counts[k] += ds.length;
        for (const d of ds) {
          assert.equal(before[d.edge], 0);
          values.add(d.value);
          for (const l of survivors) assert.equal(d.value, mark(s, l, d.edge), JSON.stringify({ p, d, l }));
        }
      });
      assert(propagate(e, s));
      for (const l of survivors) s.edge.forEach((v, i) => {
        if (v) assert.equal(v, mark(s, l, i));
      });
    }
    check(root.clone(), valid);
    for (const [i, v] of root.edge.entries()) if (!v) for (const choice of [JOIN, WALL] as const) {
      const survivors = valid.filter(l => mark(root, l, i) === choice);
      if (!survivors.length) continue;
      const child = root.clone();
      assert(child.setEdge(i, choice));
      check(child, survivors);
    }
  }
  assert(counts.every(n => n > 0));
  assert.deepEqual(values, new Set([JOIN, WALL]));
});
