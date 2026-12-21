import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GUIDE } from '../src/web/beginnerTips.ts';
import { EXTRA_TIPS, RULE_GROUPS, RULE_GROUP_ORDER, TOOL_LABELS } from '../src/web/tipCatalog.ts';
import { allLessons, levelTipIds } from '../src/web/tipGallery.ts';
import { SCENES, validateScenes } from '../src/web/tipScenes.ts';
import type { Puzzle } from '../src/engine/types.ts';

test('all three languages contain all unique rule-grouped techniques with valid related links', () => {
  const expectedTotal = GUIDE.en.tips.length + EXTRA_TIPS.length;
  assert.equal(EXTRA_TIPS.length, 51);
  assert.equal(expectedTotal, 56);
  for (const lang of ['zh', 'en', 'ko'] as const) {
    const lessons = allLessons(lang);
    const idSet = new Set(lessons.map((x) => x.id));
    assert.equal(lessons.length, expectedTotal);
    assert.equal(idSet.size, expectedTotal);
    assert.deepEqual(lessons.map((x) => x.id), allLessons('zh').map((x) => x.id));
    for (const lesson of lessons) {
      assert.doesNotMatch(lesson.copy.title, /^\d+\s*[·.]/, `Unexpected numbered prefix in ${lang}/${lesson.id}`);
    }
    for (const rg of RULE_GROUP_ORDER) {
      assert.ok(RULE_GROUPS[lang][rg].trim().length > 0, `missing ruleGroup label ${lang}/${rg}`);
      assert.ok(lessons.some((l) => l.ruleGroup === rg), `ruleGroup ${rg} has no lessons`);
    }
    for (const lesson of lessons) {
      for (const value of Object.values(lesson.copy)) assert.ok(value.trim().length >= 4, lang + '/' + lesson.id);
      assert.ok(lesson.rules.length > 0, 'missing relevant rule ' + lesson.id);
      assert.ok(lesson.related.length > 0, 'missing related links ' + lesson.id);
      for (const relId of lesson.related) {
        assert.ok(idSet.has(relId), `broken related link ${lesson.id} -> ${relId}`);
        assert.notEqual(relId, lesson.id, `self related link ${lesson.id}`);
      }
    }
    assert.ok(TOOL_LABELS[lang].next);
    assert.ok(TOOL_LABELS[lang].related);
    assert.ok(TOOL_LABELS[lang].allRules);
    assert.equal(GUIDE[lang].tips.length, 5);
  }
});

test('each lesson has three geometrically valid illustrated stages, including borders and joins', () => {
  assert.ok(validateScenes());
  assert.deepEqual(Object.keys(SCENES).sort(), allLessons('en').map((x) => x.id).sort());
  for (const [id, stages] of Object.entries(SCENES)) {
    assert.equal(stages.length, 3, id);
    assert.ok(stages.some((s) => s.focus?.length || s.walls?.length || s.open?.length), id);
  }
  assert.equal(SCENES.vertex[2].walls?.length, 4);
  assert.equal(SCENES.brickyThree[2].walls?.length, 3);
  assert.deepEqual(SCENES.brickyThree[2].open, ['1,0,R']);
  assert.equal(SCENES.diagonal[2].invalid, true);
  assert.equal(SCENES.areaRemainder[2].invalid, true);
  for (const [id, stages] of Object.entries(SCENES)) {
    for (const s of stages) {
      for (const row of s.grid) {
        assert.doesNotMatch(row, /[◇×○△|=≠><]/, `Placeholder character left in ${id}: ${row}`);
      }
    }
  }
  assert.ok(SCENES.fenceRotate[0].cellClues?.length);
  assert.ok(SCENES.compassCount[0].cellClues?.length);
  assert.ok(SCENES.roseSeparate[0].cellClues?.length);
  assert.ok(SCENES.geminiDeltaChain[0].edgeClues?.length);
  assert.ok(SCENES.ineqNoCycle[1].edgeClues?.length);
  assert.ok(SCENES.diffParityBounds[0].edgeClues?.length);
  assert.ok(SCENES.towerExtreme[0].vertexClues?.length);
  assert.ok(SCENES.towerMid[0].vertexClues?.length);
});

test('current-level filtering matches only rules actually in this puzzle', () => {
  const simple: Puzzle = { width: 4, height: 4, clues: [{ type: 'boxy' }] };
  const ids = levelTipIds(simple);
  assert.ok(ids.includes('boxyBounds'));
  assert.ok(ids.includes('boxyFactorOwner'));
  assert.ok(!ids.includes('vertex'));
  const mixed: Puzzle = { width: 4, height: 4, clues: [{ type: 'loopy' }, { type: 'fenceShape', cell: 5, sides: 3 }] };
  const subset = levelTipIds(mixed);
  for (const id of ['vertex', 'parity', 'loopyCorner', 'fenceRotate', 'fenceOpen', 'fenceSameComp', 'parityFence']) {
    assert.ok(subset.includes(id as typeof subset[number]), id);
  }
  assert.ok(!subset.includes('brickyThree'));
  assert.ok(!levelTipIds({ width: 3, height: 3, clues: [{ type: 'loopy' }] }).includes('parityFence'));
  assert.ok(!levelTipIds({ width: 3, height: 3, clues: [{ type: 'loopy' }] }).includes('brickyThree'));
  assert.ok(!levelTipIds({ width: 3, height: 3, clues: [{ type: 'areaNumber', cell: 0, value: 3 }] }).includes('areaRemainder'));
});

test('important deductions are explicitly conditional, not a promise of unique solutions', () => {
  const zh = allLessons('zh');
  const byId = new Map(zh.map((x) => [x.id, x.copy]));
  assert.match(byId.get('areaRemainder')!.warning, /全盘统一的固定面积/);
  assert.match(byId.get('brickyThree')!.warning, /并不违反砖纹/);
  assert.match(byId.get('roseSeparate')!.warning, /不同符号/);
  assert.match(byId.get('compassCount')!.warning, /重复计数/);
  assert.match(byId.get('fenceRotate')!.warning, /定向围栏/);
  assert.match(TOOL_LABELS.zh.note, /不以“题目只有唯一解”/);
});

test('stepper controls, rule-group sections, and related jump links are wired in gallery', () => {
  const main = readFileSync(new URL('../src/web/main.ts', import.meta.url), 'utf8');
  const gallery = readFileSync(new URL('../src/web/tipGallery.ts', import.meta.url), 'utf8');
  assert.match(main, /renderBeginnerTips\(\$\('tips-content'\), lang, current\?\.puzzle\)/);
  assert.match(gallery, /states\.set\(lesson\.id/);
  assert.match(gallery, /next\.addEventListener\('click'/);
  assert.match(gallery, /levelTipIds/);
  assert.match(gallery, /tip-rule-section/);
  assert.match(gallery, /tip-jump-btn/);
  assert.match(gallery, /jumpToLesson/);
  assert.match(gallery, /aria-pressed/);
});
