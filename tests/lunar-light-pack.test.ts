import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parsePresetPack } from '../src/presets.ts';

test('Lunar Light ships all official levels with canonical, verified solutions', () => {
  const raw = JSON.parse(readFileSync(new URL('../public/presets/lunar-light.json', import.meta.url), 'utf8'));
  const pack = parsePresetPack(raw, 'Lunar Light', { verifySolutions: true });
  assert.equal(pack.name, 'Lunar Light');
  assert.equal(pack.levels.length, 804);
  assert.deepEqual(pack, raw); // Import must not need to renumber any stored solution.
  assert.deepEqual(new Set(pack.levels.map(l => l.chapter)),
    new Set('AFF ANC BAL BLO CAL EBX FIN GRD MET QTA REP SEC SUB TSQ XB'.split(' ')));
  assert.equal(pack.levels.filter(l => l.puzzle.cornerBridges?.length).length, 19);
  assert.equal(pack.levels.filter(l => l.stars === 0).length, 32);
  assert.equal(pack.levels.filter(l => l.stars >= 1 && l.stars <= 7).length, 772);
  for (const { id, chapter, stars, difficulty, puzzle, solution } of pack.levels) {
    assert.equal(id.split('-')[0], chapter);
    assert.equal(stars, difficulty, id);
    const holes = new Set(puzzle.holes);
    solution.forEach((label, i) => assert.equal(label === -1, holes.has(i), id));
    for (const { a, b } of puzzle.cornerBridges ?? []) {
      assert.equal(Math.abs(a % puzzle.width - b % puzzle.width), 1, id);
      assert.equal(Math.abs(Math.floor(a / puzzle.width) - Math.floor(b / puzzle.width)), 1, id);
    }
  }
});

function parseBoard(clues: unknown[], cornerBridges?: unknown) {
  return parsePresetPack({
    puzzle: { width: 3, height: 2, clues, cornerBridges },
    solution: [0, 0, 0, 0, 0, 0],
  }, 'test', { verifySolutions: false });
}

for (const type of ['etchedRange', 'pristineRange']) {
  test(type + ' requires ordered nonnegative integer bounds', () => {
    for (const bounds of [{ min: 0 }, { max: 0 }, { min: 1, max: 1 }, { min: 0, max: 2 }]) {
      parseBoard([{ type, ...bounds }]);
    }
    for (const bounds of [{}, { min: 2, max: 1 }, { min: -1 }, { max: -1 },
      { min: 0.5 }, { max: 1.5 }, { min: null }, { max: '2' }]) {
      assert.throws(() => parseBoard([{ type, ...bounds }]), /malformed clue/);
    }
  });
}

test('ordinary area ranges still require positive bounds', () => {
  assert.throws(() => parseBoard([{ type: 'range', min: 0 }]), /malformed clue/);
});

test('pristine box rules are standalone flags', () => {
  for (const type of ['pristineBoxy', 'pristineNonBoxy']) {
    parseBoard([{ type }]);
    assert.throws(() => parseBoard([{ type: type + '?' }]), /unknown or malformed clue/);
  }
});

test('polyominoAffinity separate is an optional boolean', () => {
  const clue = { type: 'polyominoAffinity', cell: 0, material: 'etched', shape: '0,0' };
  parseBoard([clue]);
  for (const separate of [true, false]) parseBoard([{ ...clue, separate }]);
  for (const separate of [null, 0, 'false']) {
    assert.throws(() => parseBoard([{ ...clue, separate }]), /malformed clue/);
  }
});

test('corner bridges must join in-bounds diagonal neighbors', () => {
  parseBoard([], []);
  parseBoard([], [{ a: 0, b: 4 }, { a: 3, b: 1 }]);
  for (const bridges of [null, {}, [null], [{ a: 0 }], [{ a: 0, b: '4' }],
    [{ a: 0.5, b: 4.5 }], [{ a: -1, b: 0 }], [{ a: 4, b: 6 }],
    [{ a: 0, b: 1 }], [{ a: 0, b: 3 }], [{ a: 0, b: 5 }], [{ a: 2, b: 3 }]]) {
    assert.throws(() => parseBoard([], bridges), /invalid corner bridges/);
  }
});
