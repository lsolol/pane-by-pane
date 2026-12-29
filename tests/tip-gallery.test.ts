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
  assert.equal(EXTRA_TIPS.length, 66);
  assert.equal(expectedTotal, 71);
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

test('Lunar Lights lessons require their actual rule combinations', () => {
  const tips = (...clues: Puzzle['clues']) => levelTipIds({ width: 3, height: 2, clues });
  const a = { type: 'replicas', cell: 0, symbol: 0 } as const;
  assert.ok(!tips(a).includes('replicaFusion'));
  assert.ok(tips(a, { type: 'mingle' }).includes('replicaFusion'));
  assert.ok(tips(a, { type: 'sizeSeparation' }).includes('replicaFusion'));
  const sub = { type: 'submatch' } as const;
  assert.ok(!tips(sub, { type: 'sectioned', count: 3 }).includes('equalSections'));
  assert.ok(tips(sub, { type: 'sectioned', count: 2 }).includes('equalSections'));
  assert.ok(!tips({ type: 'sectioned', count: 3 }, { type: 'range', min: 2, max: 3 }).includes('sectionSingles'));
  assert.ok(tips({ type: 'sectioned', count: 3 }, { type: 'range', min: 3, max: 3 }).includes('sectionSingles'));
  assert.ok(!tips({ type: 'areaNumber', cell: 0, value: 4 }).includes('caliperFactors'));
});

test('Every forced edge in the new guide follows from the illustrated givens', async () => {
  const { createEngine, verify } = await import('../src/engine/engine.ts');
  const { glassScenes } = await import('../src/web/glassScenes.ts');
  const section: Puzzle['clues'] = [{ type: 'sectioned', count: 2 }, { type: 'submatch' }];
  const cases: [keyof typeof glassScenes, Puzzle['clues'], number][] = [
    ['dlcReplicasMatch', [], 1], ['dlcCalipersSpan', [], 1], ['dlcAnchorPath', [], 1],
    ['dlcBalloonExclude', [], 0], ['dlcBalanceCount', [{ type: 'range', max: 4 }], 1],
    ['dlcSectionedBounds', [{ type: 'sectioned', count: 1 }], 0], ['dlcSubmatchShape', section, 1],
    ['dlcAreaAffinityCap', [], 1], ['dlcPolyAffinityFit', [], 0], ['dlcEtchedQuota', [{type:'etchedPrecision', count:2}], 1],
    ['dlcCrossbridge', [], 0], ['dlcEtchedBoxy', [{type:'etchedBoxy'}], 1],
    ['replicaFusion', [{type:'mingle'}], 0], ['replicaFusion', [{type:'sizeSeparation'}], 0],
    ['replicaBudget', [], 0], ['bridgeTally', [], 0], ['balanceConflict', [], 0],
    ['equalSections', section, 1], ['sectionSingles', [{type:'sectioned',count:3},{type:'range',min:3,max:3}], 0],
    ['quotaIsland', [{type:'etchedPrecision',count:2},{type:'areaNumber',cell:0,value:4}], 0],
    ['quotaPocket', [{type:'etchedPrecision',count:2}], 0], ['anchorBalloon', [], 0],
    ['caliperFactors', [{type:'boxy'},{type:'areaNumber',cell:1,value:6}], 0],
    ['affinityConflict', [], 0], ['sharedBend', [...section,{type:'pristineNonBoxy'}], 0],
    ['compassRemainder', [{type:'compass',cell:4,up:3,right:-1,left:-1,down:-1},{type:'areaNumber',cell:3,value:5}], 1],
  ];
  for (const [id, rules, premise] of cases) {
    const given = glassScenes[id][premise], last = glassScenes[id][2];
    const { etched, clues = [], bridge } = given.glass!;
    const width = given.grid[0].length, height = given.grid.length;
    const holes = [...given.grid.join('')].flatMap((c,i) => c === '#' ? [i] : []);
    const endpoints = (edge: string) => {
      const [y,x,d] = edge.split(',');
      const a = Number(y) * width + Number(x);
      return { a, b: a + (d === 'D' ? width : 1) };
    };
    const walls = (given.walls ?? []).map(endpoints);
    const puzzle: Puzzle = { width, height, holes, etched, walls, clues: [...rules,...clues] };
    if (bridge) puzzle.clues.push({type:'crossbridge', x:bridge[0], y:bridge[1], pair:'main'});
    const engine = createEngine(puzzle);
    const labels = new Int32Array(width * height).fill(-1);
    let witnesses = 0;
    function enumerate(cell: number, next: number) {
      if (cell < labels.length) {
        if (holes.includes(cell)) return enumerate(cell+1,next);
        for (let i=0;i<=next;i++) {
          labels[cell]=i;
          enumerate(cell+1, Math.max(next,i+1));
        }
        return;
      }
      const joined = (edge: string) => {
        const {a,b}=endpoints(edge);
        return labels[a] === labels[b];
      };
      if (!(given.open ?? []).every(joined) || !verify(engine,labels)) return;
      witnesses++;
      for (const edge of last.walls ?? []) assert.ok(!joined(edge), id + ' wall ' + edge);
      for (const edge of last.open ?? []) assert.ok(joined(edge), id + ' join ' + edge);
    }
    enumerate(0,0);
    assert.ok(witnesses, id);
  }
});

test('The three pattern diagrams show the required transition budget, mask and parity', async () => {
  const { glassScenes } = await import('../src/web/glassScenes.ts');
  const { createEngine, verify } = await import('../src/engine/engine.ts');
  const { regionKey } = await import('../src/engine/shape.ts');
  const budget = glassScenes.sectionBudget[2];
  const etched = budget.glass!.etched!;
  const engine = createEngine({ width: 3, height: 4, etched, clues: [{type:'sectioned', count:3}] });
  // Four transitions permit at most two connected regions. Test every
  // two-coloring without relying on search ordering or symmetry breaking.
  let valid = 0;
  for (let m = 0; m < 4096; m++) {
    const labels = Int32Array.from({length:12}, (_,i) => m >> i & 1);
    if (!verify(engine,labels)) continue;
    valid++;
    for (const mark of budget.open!) {
      const [r,c,dir] = mark.split(',');
      const a = Number(r)*3 + Number(c);
      assert.equal(labels[a],labels[a+(dir==='R'?1:3)]);
    }
  }
  assert.ok(valid > 0);
  const mask = glassScenes.dlcMeticulousMatch[2];
  const letters = mask.glass!.clues!;
  const labels = Int32Array.of(0,0,0,1,1,1);
  const pair = { width:3, height:2, etched:mask.glass!.etched, clues:letters };
  assert.ok(verify(createEngine(pair),labels));
  assert.ok(mask.invalid && !verify(createEngine({...pair,clues:[...letters,{type:'meticulous'}]}),labels));
  const parity = glassScenes.tetrominoParity[2];
  const cells = parity.focus!.map(x => {
    const [r,c]=x.split(',').map(Number);
    return r*3+c;
  });
  assert.equal(cells.filter(i=>parity.grid.join('')[i]==='0').length,3);
  assert.equal(regionKey(3,cells),regionKey(3,[0,1,2,4]));
});
