import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createEngine, initialState, verify } from '../src/engine/engine.ts';
import { namedQuotaProof } from '../src/engine/dlcCover.ts';
import { compassSections } from '../src/engine/sectionCover.ts';
import { sectionTrees } from '../src/engine/sectionTrees.ts';
import { seamProof } from '../src/engine/seamProof.ts';
import { seedProof } from '../src/engine/seedProof.ts';
import { terminalProof } from '../src/engine/terminalProof.ts';
import { twinProof } from '../src/engine/twinProof.ts';
import { solve } from '../src/engine/solver.ts';
import type { Clue, Labels, Puzzle } from '../src/engine/types.ts';

function key(l: Labels) {
  const names = new Map<number, number>();
  return l.map(v => {
    if (v < 0) return -1;
    if (!names.has(v)) names.set(v, names.size);
    return names.get(v)!;
  }).join(',');
}

// Restricted-growth enumeration does not use the solver or its edge deductions.
function check(name: string, puzzle: Puzzle, method?: typeof terminalProof, witness?: number[]) {
  test('CP29 exhaustive ' + name, () => {
    const e = createEngine(puzzle), g = e.grid;
    const cells = Array.from(g.active.keys()).filter(a => g.active[a]);
    const expected = new Set<string>(), l = new Int32Array(g.cells).fill(-1);
    function visit(i: number, next: number) {
      if (i === cells.length) {
        if (verify(e, l)) expected.add(l.join(','));
        return;
      }
      for (let v = 0; v <= next; v++) {
        l[cells[i]] = v;
        visit(i + 1, Math.max(next, v + 1));
      }
    }
    visit(0, 0);
    if (witness) assert.ok(expected.has(witness.join(',')));
    const result = solve(e, { limit: expected.size + 1, nodeLimit: 1000000 });
    assert.equal(result.aborted, false);
    assert.deepEqual(new Set(result.solutions.map(key)), expected);
    if (!method) return;
    const root = initialState(e);
    assert.ok(root);
    const snapshot = () => structuredClone([root.edge, root.version, root.unknownCount, root.compOf,
      root.compIds.map(i => {
        const { shapeKey, ...facts } = root.compById[i]!;
        return facts;
      })]);
    const before = snapshot();
    for (const [end, cap, limit] of [[0, 500], [Infinity, 0], [Infinity, 1], [Infinity, 3],
      [Infinity, 1000000, 2], [Infinity, 1000000, Infinity]]) {
      const seen = new Set<string>();
      const r = method(e, root, end, cap, new Int32Array(g.cells).fill(1234), labels => {
        assert.ok(expected.has(key(labels)));
        seen.add(key(labels));
        return seen.size >= limit;
      });
      assert.ok(r);
      assert.ok(r.nodes <= cap);
      if (!end || !cap) assert.equal(r.exhausted, false);
      if (r.exhausted) assert.deepEqual(seen, expected);
      if (limit !== undefined) {
        assert.equal(seen.size, Math.min(expected.size, limit));
        assert.equal(r.exhausted, expected.size < limit);
      }
      assert.deepEqual(snapshot(), before);
    }
  });
}

const small = { width: 3, height: 2 };
const rose = (symbolCount: number, ...cells: number[]): Clue => ({ type: 'rose', symbolCount,
  symbols: cells.map((cell, i) => ({ cell, symbol: i % symbolCount })) });
const gem: Clue = { type: 'gemini', edge: { a: 0, b: 1 } };
const one: Clue = { type: 'polyominoAffinity', cell: 4, material: 'etched', shape: '0,0' };
const quota = (cell: number, value: number): Clue => ({ type: 'areaAffinity', cell, material: 'etched', value });
const tower = (x: number, y: number): Clue => ({ type: 'watchtower', x, y, count: 2 });
const replica = (cell: number): Clue => ({ type: 'replicas', cell, symbol: 0 });

check('one region can contain repeated numbered clues', {
  ...small, etched: [0, 2, 3, 5], clues: [{ type: 'etchedPrecision', count: 2 },
    { type: 'areaNumber', cell: 0, value: 2 }, { type: 'areaNumber', cell: 3, value: 2 }],
}, namedQuotaProof, [0, 1, 1, 0, 1, 1]);
check('unnamed complement can be disconnected', {
  ...small, etched: [0, 1, 2], clues: [{ type: 'etchedPrecision', count: 1 },
    { type: 'areaNumber', cell: 1, value: 2 }],
}, namedQuotaProof);
check('coloring with pristine frame reach and calipers', {
  ...small, etched: [0, 5], clues: [{ type: 'etchedPrecision', count: 1 },
    { type: 'anchor', cell: 0, side: 'right' }, { type: 'calipers', cell: 1, aspect: 'wide' }],
}, seedProof);
check('rose material sections need separate rectangles', {
  width: 3, height: 3, etched: [0, 2, 3, 4], clues: [{ type: 'etchedBoxy' }, rose(2, 0, 6, 4, 8)],
}, seedProof);
check('submatch with both singleton and larger templates', {
  width: 3, height: 3, etched: [1, 3, 4, 8], clues: [{ type: 'submatch' }, rose(1, 0, 8)],
}, seedProof);
check('multiple symbols through independent crossing channels', {
  ...small, clues: [rose(2, 0, 4, 1, 3), { type: 'crossbridge', x: 1, y: 1, pair: 'main' }],
}, terminalProof);
check('more than two terminals in one color', {
  width: 3, height: 3, clues: [rose(3, 0, 1, 2, 6, 7, 8)],
}, terminalProof);
check('a self-contained spare has no mandatory exit', {
  ...small, etched: [0, 1, 2], clues: [one, quota(0, 2)],
}, terminalProof, [0, 0, 1, 2, 1, 1]);
check('split spare terminals in one island route through pristine cells', {
  width: 3, height: 3, etched: [0, 1, 2], clues: [one, quota(0, 2)],
}, terminalProof, [0, 1, 0, 0, 1, 0, 0, 0, 0]);
check('a covered quota leaves arbitrary spare regions', {
  ...small, etched: [0, 1, 2], clues: [one, quota(1, 1)],
}, undefined, [0, 1, 2, 3, 1, 4]);
check('a seam permits pure material regions', {
  ...small, etched: [0, 3], clues: [quota(1, 1), { type: 'areaAffinity', cell: 0, material: 'pristine', value: 1 },
    { type: 'watchtower', x: 1, y: 1, count: 3 }],
}, seamProof, [0, 0, 1, 2, 3, 4]);
check('quota twins can extend through an articulation', {
  width: 2, height: 3, etched: [0, 1, 4, 5], clues: [gem, { type: 'etchedRange', min: 2 }],
}, twinProof);
check('local walls and bridges on congruent outlines', {
  ...small, cornerBridges: [{ a: 0, b: 4 }], clues: [gem, replica(0), replica(4)],
}, twinProof);
check('a translated marker need not map to its partner', {
  ...small, walls: [{ a: 0, b: 3 }], clues: [replica(0), replica(5)],
}, undefined, [0, 0, 0, 1, 1, 1]);
check('an asymmetric wall permits repeated markers in one copy', {
  ...small, walls: [{ a: 0, b: 1 }], clues: [replica(0), replica(3), replica(4)],
}, undefined, [0, 1, 2, 0, 1, 3]);
check('directional counts with unmarked three-section regions', {
  ...small, etched: [1, 4], clues: [{ type: 'sectioned', count: 3 },
    { type: 'compass', cell: 1, left: 1, right: -1, up: -1, down: -1 }],
}, compassSections, [0, 0, 0, 1, 1, 1]);
check('a two-region watchtower with a hole', {
  ...small, holes: [0], clues: [tower(1, 1)],
});
check('a bridge permits alternating watchtower colors', {
  ...small, clues: [tower(1, 1), { type: 'crossbridge', x: 1, y: 1, pair: 'main' }],
}, undefined, [0, 1, 1, 1, 0, 0]);
check('an unanchored loop can enclose a singleton', {
  width: 3, height: 3, clues: [tower(1, 1), tower(2, 1), tower(1, 2), tower(2, 2)],
}, undefined, [0, 0, 0, 0, 1, 0, 0, 0, 0]);

test('CP29 three etched cells can support eleven sections', () => {
  const e = createEngine({ width: 7, height: 3, holes: [0, 1, 2, 4, 5, 6, 14, 16, 18, 20],
    etched: [8, 10, 12], clues: [{ type: 'sectioned', count: 11 }] });
  assert.ok(verify(e, Int32Array.from(e.grid.active, v => v ? 0 : -1)));
});

test('CP29 tight contact enumeration distinguishes cutoff and exhaustion', () => {
  const e = createEngine({ width: 3, height: 2, etched: [0, 1, 2], clues: [{ type: 'sectioned', count: 2 }] });
  const root = initialState(e)!;
  const edges = Array.from(e.grid.edgeA.keys()).filter(i => e.grid.edgeB[i] - e.grid.edgeA[i] === 3);
  for (const i of edges) assert.ok(root.setEdge(i, 1));
  const before = root.edge.slice();
  for (const [end, cap] of [[0, 1000], [Infinity, 0], [Infinity, 1], [Infinity, 1000]]) {
    const seen = new Set<string>();
    const r = sectionTrees(e, root, edges, 2, end, cap, l => { seen.add(key(l)); return false; });
    assert.equal(r.exhausted, end > 0 && cap === 1000);
    if (r.exhausted) assert.deepEqual([...seen], ['0,1,2,0,1,2']);
    assert.deepEqual(root.edge, before);
  }
});

for (const id of ['GRD-002', 'GRD-008', 'TSQ-005', 'QTA-050', 'ANC-009', 'SUB-051']) {
  test('CP29 official proof ' + id, () => {
    const url = new URL('../dlc-puzzle-json/' + id.slice(0, 3) + '/' + id + '.json', import.meta.url);
    const e = createEngine(JSON.parse(readFileSync(url, 'utf8')).levels[0].puzzle);
    const r = solve(e, { limit: 2, deadlineMs: Date.now() + 15000 });
    assert.ok(!r.aborted && r.solutions.length === 1 && verify(e, r.solutions[0]));
  });
}
