import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { parsePresetPack } from '../src/presets.ts';

// Run with node --no-maglev --experimental-strip-types scripts/build-lunar-light-pack.mjs
const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const { puzzles } = read('../../dlc-puzzle-json/INDEX.json');
assert.equal(puzzles.length, 804);
const paired = read('../../cp29/cp29-paired.json');
const solutions = new Map(paired.results.map(row => [row.id, row.solutions?.[0]]));
let proofs;

const levels = puzzles.map(({ id, prefix, file }) => {
  const { source, levels: [lv] } = read('../../dlc-puzzle-json/' + file);
  assert.equal(lv.id, id);
  let solution = solutions.get(id);
  if (!solution) {
    proofs ??= read('../../cp29/offline-proofs.json').results;
    solution = proofs.find(row => row.id === id)?.witness;
  }
  assert.ok(solution, 'Missing solution for ' + id);
  const stars = lv.officialDifficulty ?? 0;
  return { id, chapter: prefix, title: lv.title, source, puzzle: lv.puzzle, solution, stars, difficulty: stars };
});

// The importer canonicalizes each solution before verifying it against the engine.
const pack = parsePresetPack(levels, 'Lunar Light', { verifySolutions: true });
const json = JSON.stringify(pack);
writeFileSync(new URL('../public/presets/lunar-light.json', import.meta.url), json);
console.log('Verified ' + pack.levels.length + ' levels, wrote ' + Buffer.byteLength(json) + ' bytes');
