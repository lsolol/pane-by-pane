import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { generate, pairwiseRuleConflict, ruleConflict } from '../src/engine/generator/generate.ts';
import { createEngine, verify } from '../src/engine/engine.ts';
import { solveLogically } from '../src/engine/logical.ts';
import { Rng } from '../src/engine/random.ts';
import { isRectangleKey, regionKey, shapeSize } from '../src/engine/shape.ts';
import { regionsFromLabels } from '../src/engine/state.ts';
import { parsePresetPack } from '../src/presets.ts';
import { organizeLevels, compareChapters, type LevelEntry } from '../src/web/levelCatalog.ts';
import { formatDifficultyBadge } from '../src/web/difficultyStars.ts';
import { M, lang, setLang } from '../src/web/i18n.ts';
import { zh } from '../src/web/zh.ts';
import { buildTrueRandomOptions, RANDOM_GENERATOR_RULES, RandomRuleCycle } from '../src/web/randomGenerator.ts';
import { FENCE_DIAMOND_SIDES, ROSE_GLYPHS, WATCHTOWER_DOTS } from '../src/web/board.ts';
import { boardPalette } from '../src/web/boardPalette.ts';
import { findViolations } from '../src/web/analysis.ts';
import { PlayerState, WALL } from '../src/web/model.ts';

const root = resolve(import.meta.dirname, '..');

test('official Chinese rule names and original-game clue visuals are wired cleanly', () => {
  assert.deepEqual(
    {
      areaNumber: zh.rule.areaNumber,
      precision: zh.rule.precision,
      range: zh.rule.range,
      shapeBank: zh.rule.shapeBank,
      polyomino: zh.rule.polyomino,
      gemini: zh.rule.gemini,
      delta: zh.rule.delta,
      rose: zh.rule.rose,
      sizeSeparation: zh.rule.sizeSeparation,
      solitude: zh.rule.solitude,
      boxy: zh.rule.boxy,
      nonBoxy: zh.rule.nonBoxy,
      inequality: zh.rule.inequality,
      difference: zh.rule.difference,
      mingle: zh.rule.mingle,
      match: zh.rule.match,
      mismatch: zh.rule.mismatch,
      fenceShape: zh.rule.fenceShape,
      compass: zh.rule.compass,
      bricky: zh.rule.bricky,
      loopy: zh.rule.loopy,
      watchtower: zh.rule.watchtower,
    },
    {
      areaNumber: '面积',
      precision: '精确',
      range: '范围',
      shapeBank: '形状池',
      polyomino: '拼块',
      gemini: '双生',
      delta: '异生',
      rose: '玫瑰窗',
      sizeSeparation: '差异化',
      solitude: '独居',
      boxy: '方块',
      nonBoxy: '非方块',
      inequality: '不等号',
      difference: '差值',
      mingle: '混合',
      match: '相同',
      mismatch: '相异',
      fenceShape: '围栏',
      compass: '罗盘',
      bricky: '砖纹',
      loopy: '环纹',
      watchtower: '望塔',
    },
  );
  // Watchtower shows 1..4 dice dots instead of numbers
  assert.equal(WATCHTOWER_DOTS[1].length, 1);
  assert.equal(WATCHTOWER_DOTS[2].length, 2);
  assert.equal(WATCHTOWER_DOTS[3].length, 3);
  assert.equal(WATCHTOWER_DOTS[4].length, 4);
  // Palisade diamond covers all 6 canonical side bitmasks
  for (const k of [0, 1, 3, 5, 7, 15]) {
    assert.equal(FENCE_DIAMOND_SIDES[k].length, 4);
  }
  assert.deepEqual([...ROSE_GLYPHS], ['○', '△', '□', '☆', '◇', '♡']);
});

test('setLang updates live bindings without reloading the page', () => {
  const original = lang;
  try {
    setLang('zh');
    assert.equal(lang, 'zh');
    assert.equal(M.rule.watchtower, '望塔');
    setLang('ko');
    assert.equal(lang, 'ko');
    assert.equal(M.rule.watchtower, '감시탑');
    setLang('en');
    assert.equal(lang, 'en');
    assert.equal(M.rule.watchtower, 'Watchtower');
  } finally {
    setLang(original);
  }
});

test('True Random generator produces valid, conflict-free, varied sizes and rules for every difficulty', () => {
  const rng = new Rng(20261214);
  const rand = () => rng.next();
  const sizes = new Set<string>();
  const ruleCombos = new Set<string>();

  for (let star = 1; star <= 7; star++) {
    for (let i = 0; i < 30; i++) {
      const opts = buildTrueRandomOptions([star, star], rand);
      assert.deepEqual(opts.stars, [star, star]);
      assert.ok(opts.rules.length >= 1 && opts.rules.length <= 3);
      assert.equal(ruleConflict(opts.rules), null, `conflict for ${opts.rules.join(',')}`);
      const [min, max] = star === 7 ? [10, 20] : [4, 20];
      assert.ok(opts.width >= min && opts.width <= max);
      assert.ok(opts.height >= min && opts.height <= max);
      assert.ok(Math.abs(opts.width - opts.height) <= 2);
      sizes.add(`${opts.width}x${opts.height}`);
      ruleCombos.add([...opts.rules].sort().join('+'));
    }
  }
  assert.ok(sizes.size >= 8, `expected varied sizes, got ${sizes.size}`);
  assert.ok(ruleCombos.size >= 15, `expected varied rule sets, got ${ruleCombos.size}`);

  // End-to-end smoke test: True Random options actually generate a playable puzzle
  const smokeRng = new Rng(77);
  const smoke = buildTrueRandomOptions([2, 3], () => smokeRng.next());
  const res = generate({ ...smoke, seed: 42, attempts: 60, maxMs: 5000 });
  assert.ok(res !== null, `True Random smoke failed for ${smoke.width}x${smoke.height} ${smoke.rules.join(',')}`);
});

test('True Random size bands are respected across all difficulties', () => {
  const rng = new Rng(8192);
  for (const [size, min, max] of [['small',4,6],['medium',7,11],['large',12,20]] as const) {
    const fallback = buildTrueRandomOptions([7,7], () => rng.next(), size, true);
    assert.ok([fallback.width, fallback.height].every(n => n >= min && n <= max));
    assert.deepEqual(fallback.stars, [7,7]);
    for (let star = 1; star <= 7; star++) for (let i = 0; i < 100; i++) {
      const o = buildTrueRandomOptions([star,star], () => rng.next(), size);
      assert.ok([o.width,o.height].every(n => n >= min && n <= max));
      assert.equal(ruleConflict(o.rules), null);
    }
  }
});

test('exact True Random dimensions survive every difficulty and retry', () => {
  const rng = new Rng(945);
  for (let side = 4; side <= 20; side++) for (let star = 1; star <= 7; star++) {
    for (const retry of [false, true]) {
      const opts = buildTrueRandomOptions([star, star], () => rng.next(), `${side}`, retry);
      assert.deepEqual([opts.width, opts.height], [side, side]);
      assert.equal(ruleConflict(opts.rules), null);
    }
  }
});

test('seven-star draws include several distinct families without polyomino clues', () => {
  const rng = new Rng(77);
  const draws = Array.from({ length: 100 }, () => buildTrueRandomOptions([7, 7], () => rng.next()));
  const others = draws.filter(o => !o.rules.includes('polyomino'));
  assert.ok(others.length > 50 && others.length < draws.length);
  for (const rule of ['compass', 'fenceShape', 'rose'] as const) {
    assert.ok(others.some(o => o.rules.includes(rule)));
  }
});

test('hard draws rotate rule families independently of retries, size and difficulty', () => {
  const rng = new Rng(871);
  const cycle = new RandomRuleCycle();
  for (const stars of [[6, 6], [6, 7], [7, 7]] as const) {
    for (const size of ['auto', 'small', 'medium', 'large', '20'] as const) {
      const draws = Array.from({ length: size === 'large' || size === '20' ? 5 : 10 }, () => {
        buildTrueRandomOptions(stars, () => rng.next(), size, true, cycle);
        return buildTrueRandomOptions(stars, () => rng.next(), size, false, cycle);
      });
      assert.ok(draws.some(o => o.rules.includes('bricky')));
      assert.ok(draws.some(o => o.rules.includes('loopy')));
      assert.equal(draws.filter(o => o.rules.includes('polyomino')).length, 1);
      assert.equal(new Set(draws.map(o => [...o.rules].sort().join('+'))).size, draws.length);
      for (const o of draws) assert.equal(ruleConflict(o.rules), null);
    }
    const found = new Set(Array.from({ length: 500 }, () =>
      buildTrueRandomOptions(stars, () => rng.next(), 'auto', false, cycle)).flatMap(o => o.rules));
    assert.deepEqual(found, new Set(RANDOM_GENERATOR_RULES));
  }
});

for (const [roll, family] of [[0.01, 'loopy'], [0.13, 'bricky']] as const) {
  test(`True Random returns a real hard ${family} puzzle`, () => {
    const seq = [0, roll, 0.5];
    let step = 0;
    const opts = buildTrueRandomOptions([6, 7], () => seq[step++] ?? 0.5);
    assert.ok(opts.rules.includes(family));
    const result = generate({ ...opts, seed: 42, maxMs: 12_000 });
    assert.ok(result && !result.missed);
    assert.ok(result.puzzle.clues.some(c => c.type === family));
    const replay = solveLogically(result.puzzle);
    assert.ok(replay.solved && replay.stars >= 6);
    assert.ok(verify(createEngine(result.puzzle), result.solution));
  });
}

for (const [roll, family] of [[0.25, 'fenceShape'], [0.65, 'polyomino']] as const) {
  test(`seven-star True Random with ${family} survives an independent logical solve`, () => {
    const opts = buildTrueRandomOptions([7, 7], () => roll);
    assert.ok(opts.rules.includes(family));
    // Seed 42's fence chains no longer qualify on settled-edge count alone.
    const seed = family === 'fenceShape' ? 30 : 42;
    const result = generate({ ...opts, seed, maxMs: 15_000 });
    assert.ok(result && !result.missed);
    assert.equal(result.analysis.stars, 7);
    const { clues } = result.puzzle;
    const polys = clues.filter(c => c.type === 'polyomino');
    assert.equal(polys.length > 0, family === 'polyomino');
    assert.ok(polys.every(c => shapeSize(c.shape) <= 6));
    const engine = createEngine(result.puzzle);
    assert.ok(clues.length <= Math.ceil(engine.grid.activeCount / 2));
    assert.ok(verify(engine, result.solution));
    const replay = solveLogically(engine);
    assert.ok(replay.solved);
    assert.equal(replay.stars, 7);
  });
}

test('difficulty badge renders clearly across all languages and ranges', () => {
  assert.equal(formatDifficultyBadge(1, 'zh'), '1/7 简单');
  assert.equal(formatDifficultyBadge(3, 'en'), '3/7 Medium');
  assert.equal(formatDifficultyBadge(7, 'ko'), '7/7 마스터');
  assert.equal(formatDifficultyBadge(0, 'en'), '0/7 Intro');
  assert.equal(formatDifficultyBadge(12, 'zh'), '12★ 极限');
  assert.equal(formatDifficultyBadge(-1, 'en'), '');
});

test('HTML structure places Generator between Levels and Settings, shows difficulty badge, and removes Eraser', () => {
  const html = readFileSync(resolve(root, 'index.html'), 'utf8');
  const levelsIdx = html.indexOf('id="levels-entry"');
  const genIdx = html.indexOf('id="generator-entry"');
  const settingsIdx = html.indexOf('id="settings-entry"');
  assert.ok(levelsIdx > 0 && genIdx > levelsIdx && settingsIdx > genIdx, 'Generator button must be between Levels and Settings');
  assert.ok(!html.includes('id="generator-tools"'), 'Generator must be separated from Settings');
  assert.ok(html.includes('id="generator-dialog"'), 'Generator must have its own dialog');
  assert.ok(html.includes('id="generate-random"'), 'True Random button must exist in Generator');
  assert.ok(!html.includes('id="eraser"'), 'Eraser button should be removed');

  const starsIdx = html.indexOf('id="stars"');
  const diffIdx = html.indexOf('id="difficulty-badge"');
  assert.ok(starsIdx > 0 && diffIdx > starsIdx && diffIdx - starsIdx < 120, 'Difficulty badge must appear immediately right of stars');
  assert.ok(html.includes('V21a2 2 0 1 1-4 0'), 'Settings gear SVG must be symmetric and centered around (12, 12)');

  const mainTs = readFileSync(resolve(root, 'src/web/main.ts'), 'utf8');
  assert.ok(!mainTs.includes("location.reload"), 'Language switch must not reload or close Settings');
});

test('official Betaller puzzle pack is bundled and organized into Zone 1-3', (t) => {
  // Zone 3 orders 7-zone3-mixed before 7-finalboss
  assert.ok(compareChapters('7-zone3-mixed', '7-finalboss') < 0);
  const betallerPath = resolve(root, 'public/presets/betaller.json');
  if (!existsSync(betallerPath)) {
    t.skip('public/presets/betaller.json is gitignored and pulled during CI build');
    return;
  }
  const raw = JSON.parse(readFileSync(betallerPath, 'utf8'));
  const pack = parsePresetPack(raw, 'Glimmith');
  assert.ok(pack.levels.length >= 1200, `expected >= 1200 official levels, got ${pack.levels.length}`);
  const entries: LevelEntry[] = pack.levels.map((level) => ({
    key: `betaller:${level.id}`,
    label: level.title,
    level,
    packName: pack.name,
  }));
  const zones = organizeLevels(entries);
  assert.deepEqual(zones.map((z) => z.key), ['Zone1', 'Zone2', 'Zone3']);
  assert.equal(zones.reduce((sum, z) => sum + z.count, 0), pack.levels.length);
});

test('visual & state audit regressions: dark walls contrast, watchtower immediate violation, empty pack rejection, no emoji fallback', () => {
  // 1. Dark theme walls must be high-contrast light silver, not invisible dark charcoal
  const night = boardPalette('dark');
  assert.notEqual(night.playerWall, '#12151c');
  assert.notEqual(night.initialWall, '#06070a');
  // 2. No Unicode zodiac emoji (♊) in desc.gemini across all languages
  const orig = lang;
  try {
    for (const l of ['zh', 'en', 'ko'] as const) {
      setLang(l);
      assert.ok(!M.desc.gemini.includes('\u264A'), `${l} desc.gemini must not contain emoji U+264A`);
      assert.ok(!M.desc.palisade.startsWith(M.rule.palisade), `${l} desc.palisade must not duplicate its heading`);
    }
  } finally {
    setLang(orig);
  }
  // 3. Empty preset pack is rejected
  assert.throws(() => parsePresetPack({ version: 1, name: 'Empty', levels: [] }));
  // 4. Watchtower flags immediate contradiction (4-dot tower with two cells painted the same region)
  const wtPuzzle = {
    width: 2,
    height: 2,
    clues: [{ type: 'watchtower' as const, x: 1, y: 1, count: 4 }],
  };
  const ps = new PlayerState(wtPuzzle);
  const r = ps.newRegion(0);
  ps.extend(1, r);
  assert.equal(findViolations(wtPuzzle, ps).cells.size, 4);
  // 1-dot watchtower flags immediately when a wall separates two incident cells
  const wt1 = {
    width: 2,
    height: 2,
    clues: [{ type: 'watchtower' as const, x: 1, y: 1, count: 1 }],
  };
  const ps1 = new PlayerState(wt1);
  ps1.setEdge(0, WALL);
  assert.equal(findViolations(wt1, ps1).cells.size, 4);
});

test('pairwiseRuleConflict disables contradicting rules, Workshop panel removed, hotkeys shown in info dialog', () => {
  // Mutual exclusions are flagged
  assert.equal(pairwiseRuleConflict(['gemini'], 'sizeSeparation'), 'gemini-sizeSeparation');
  assert.equal(pairwiseRuleConflict(['gemini'], 'mingle'), 'gemini-mingle');
  assert.equal(pairwiseRuleConflict(['gemini'], 'mismatch'), 'mismatch-gemini');
  assert.equal(pairwiseRuleConflict(['rose'], 'solitude'), 'rose-solitude');
  assert.equal(pairwiseRuleConflict(['boxy'], 'nonBoxy'), 'boxy-nonBoxy');
  assert.equal(pairwiseRuleConflict(['match'], 'mismatch'), 'match-mismatch');
  assert.equal(pairwiseRuleConflict(['match'], 'delta'), 'match-shapes');
  assert.equal(pairwiseRuleConflict(['match'], 'inequality'), 'match-shapes');
  // Non-conflicting and companion-requiring rules remain selectable
  assert.equal(pairwiseRuleConflict(['areaNumber'], 'boxy'), null);
  assert.equal(pairwiseRuleConflict([], 'solitude'), null);
  assert.equal(pairwiseRuleConflict(['boxy'], 'boxy'), null);

  const html = readFileSync(resolve(root, 'index.html'), 'utf8');
  assert.ok(!html.includes('id="community-panel"'), 'Workshop panel should be removed');
  assert.ok(!html.includes('id="levels-view-community"'), 'Workshop tab should be removed');
  assert.ok(html.includes('id="hotkey-list"'), 'Info dialog must display hotkeys section');

  const orig = lang;
  try {
    for (const l of ['zh', 'en', 'ko'] as const) {
      setLang(l);
      assert.ok(M.hotkeys.length >= 6, `${l} hotkeys should list all shortcuts`);
      assert.ok(M.ctl.some(([k]) => /Shift/i.test(k)), `${l} controls must document Shift + Left-click`);
      assert.ok(M.ctl.some(([k]) => /Ctrl/i.test(k)), `${l} controls must document Hold Ctrl`);
    }
  } finally {
    setLang(orig);
  }
});

test('marker clues always carry fixed borders, compass generates cleanly, and match+nonBoxy is allowed', () => {
  // 1. Edge markers (difference, inequality, gemini, delta) always get a fixed border in puzzle.walls even with walls: false
  const edgeKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  for (const rules of [['areaNumber', 'difference'], ['areaNumber', 'inequality'], ['areaNumber', 'gemini', 'delta']] as const) {
    const gen = generate({ width: 6, height: 6, rules: [...rules], walls: false, seed: 77, stars: [1, 7], attempts: 40 });
    assert.ok(gen, `failed to generate ${rules.join('+')}`);
    const wallSet = new Set((gen.puzzle.walls ?? []).map((w) => edgeKey(w.a, w.b)));
    const markers = gen.puzzle.clues.filter((c) => c.type === 'difference' || c.type === 'inequality' || c.type === 'gemini' || c.type === 'delta');
    assert.ok(markers.length > 0, `expected markers in ${rules.join('+')}`);
    for (const m of markers) {
      assert.ok(wallSet.has(edgeKey(m.edge.a, m.edge.b)), `missing fixed border on ${m.type} edge`);
    }
  }

  // 2. Compass is exposed in UI + True Random and generates logically solvable puzzles (standalone & with solitude)
  const html = readFileSync(resolve(root, 'index.html'), 'utf8');
  assert.ok(html.includes('value="compass"'), 'Generator UI must include compass checkbox');
  assert.ok(RANDOM_GENERATOR_RULES.includes('compass'), 'True Random must include compass');

  const compSolo = generate({ width: 5, height: 5, rules: ['compass'], seed: 55, stars: [1, 7], attempts: 40 });
  assert.ok(compSolo, 'compass standalone puzzle should generate');
  assert.ok(compSolo.puzzle.clues.some((c) => c.type === 'compass'));
  assert.equal(verify(createEngine(compSolo.puzzle), compSolo.solution), true);
  assert.equal(solveLogically(createEngine(compSolo.puzzle)).solved, true);

  const compSolitude = generate({ width: 5, height: 5, rules: ['compass', 'solitude'], seed: 56, stars: [1, 7], attempts: 40 });
  assert.ok(compSolitude, 'compass + solitude puzzle should generate');
  assert.ok(compSolitude.puzzle.clues.some((c) => c.type === 'compass'));
  assert.ok(compSolitude.puzzle.clues.some((c) => c.type === 'solitude'));
  assert.equal(verify(createEngine(compSolitude.puzzle), compSolitude.solution), true);

  // 3. Match + Non-Boxy is no longer a conflict and generates identical non-rectangular regions
  assert.equal(ruleConflict(['match']), 'match-needs-size');
  assert.equal(ruleConflict(['match', 'nonBoxy']), null);
  assert.equal(pairwiseRuleConflict(['match'], 'nonBoxy'), null);
  assert.equal(pairwiseRuleConflict(['nonBoxy'], 'match'), null);
  const matchNonBoxy = generate({ width: 6, height: 6, rules: ['match', 'nonBoxy'], mask: 'symmetric', seed: 88, stars: [1, 7], attempts: 60 });
  assert.ok(matchNonBoxy, 'match + nonBoxy puzzle should generate');
  const regions = regionsFromLabels(matchNonBoxy.solution);
  const shapes = regions.map((r) => regionKey(matchNonBoxy.puzzle.width, r));
  assert.ok(shapes.every((k) => k === shapes[0]), 'all regions must match in shape');
  assert.equal(isRectangleKey(shapes[0]), false, 'matched shape must be non-rectangular');

  // 4. Official / un-walled puzzles with marker clues get fixed borders automatically in PlayerState
  const rawMarkerPuzzle = {
    width: 3,
    height: 1,
    clues: [
      { type: 'difference' as const, edge: { a: 0, b: 1 }, value: 1 },
      { type: 'inequality' as const, edge: { a: 1, b: 2 }, larger: 'a' as const },
    ],
  };
  const psMarkers = new PlayerState(rawMarkerPuzzle);
  assert.equal(psMarkers.fixed[0], 1, 'difference edge must be a fixed border');
  assert.equal(psMarkers.fixed[1], 1, 'inequality edge must be a fixed border');

  // 5. Rose Window limit raised to 5 in UI and generates cleanly with 5 symbols
  assert.ok(html.includes('id="rose" min="1" max="5"'), 'Rose symbol input max must be 5');
  const rose5 = generate({ width: 6, height: 6, rules: ['rose', 'areaNumber'], roseSymbols: 5, seed: 55, stars: [1, 7], attempts: 40 });
  assert.ok(rose5, '5-symbol rose + areaNumber puzzle should generate on 6x6');
  const roseClue = rose5.puzzle.clues.find((c) => c.type === 'rose');
  assert.ok(roseClue && roseClue.type === 'rose' && roseClue.symbolCount === 5);

  // 6. Match + Shape Bank always includes > 1 shape in the bank (decoys) while all regions match
  const matchBank = generate({ width: 6, height: 6, rules: ['match', 'shapeBank'], mask: 'symmetric', walls: true, seed: 91, stars: [1, 7], attempts: 60 });
  assert.ok(matchBank, 'match + shapeBank puzzle should generate');
  const bankClue = matchBank.puzzle.clues.find((c) => c.type === 'shapeBank');
  assert.ok(bankClue && bankClue.type === 'shapeBank' && bankClue.shapes.length > 1, `expected >1 shape in bank, got ${bankClue && bankClue.type === 'shapeBank' ? bankClue.shapes.length : 0}`);
  const mbShapes = regionsFromLabels(matchBank.solution).map((r) => regionKey(matchBank.puzzle.width, r));
  assert.ok(mbShapes.every((k) => k === mbShapes[0]), 'all match+shapeBank regions must share one shape');
  assert.ok(bankClue.shapes.includes(mbShapes[0]), 'matched shape must appear in the shape bank');

  // 7. Timer, pause cover overlay, and JSON export UI strings are wired cleanly
  assert.ok(html.includes('id="timer-box"') && html.includes('id="timer-toggle"'), 'Top-left timer and Stop button must be present');
  assert.ok(html.includes('id="pause-overlay"') && html.includes('id="pause-resume"'), 'Pause cover overlay and Resume button must be present');
  const prevLang = lang;
  try {
    setLang('en');
    assert.equal(M.timerStopped, 'Timer stopped');
    assert.equal(M.clickToResume, 'Click to resume');
    assert.match(M.share, /JSON/i);
  } finally {
    setLang(prevLang);
  }
  const exportedPack = {
    version: 1 as const,
    name: 'Export Test',
    levels: [{
      id: 'custom-export-1',
      title: '6x6',
      puzzle: matchBank.puzzle,
      solution: Array.from(matchBank.solution),
      stars: matchBank.analysis.stars,
      difficulty: matchBank.analysis.difficulty,
    }],
  };
  assert.equal(parsePresetPack(exportedPack).levels.length, 1);
});
