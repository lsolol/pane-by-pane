import test from 'node:test';
import assert from 'node:assert/strict';
import { organizeLevels, flattenedLevels, levelLocation, compareChapters, type LevelEntry } from '../src/web/levelCatalog.ts';
import { readLevelProgress, saveLevelProgress, completeLevel, chapterProgress } from '../src/web/levelProgress.ts';
import type { PresetLevel } from '../src/presets.ts';

const make = (id: string, origin = 'betaller'): LevelEntry => ({
  key: `${origin}:${id}`, label: id, packName: origin,
  level: { id, title: id, puzzle: {width:2,height:2,clues:[]},solution:[0,0,0,0],stars:1,difficulty:1 } as PresetLevel,
});

test('Zone 1/2/3, numbered chapters 1/2/10, then numerically sorted file names', () => {
  const raw = [
    make('Zone2/10-mixed/1000'), make('Zone1/10-mixed/0100'),
    make('Zone1/2-shape/0527'), make('Zone3/1-tatami/0021'),
    make('Zone1/1-single/0067B'), make('Zone1/1-single/0008'),
    make('Zone1/2-shape/0049'), make('Zone1/1-single/0067'),
  ];
  const zones = organizeLevels(raw);
  assert.deepEqual(zones.map(z => z.key), ['Zone1','Zone2','Zone3']);
  assert.deepEqual(zones[0].chapters.map(c => c.name), ['1-single','2-shape','10-mixed']);
  assert.deepEqual(zones[0].chapters[0].levels.map(l => l.level.id.split('/').at(-1)), ['0008','0067','0067B']);
  assert.deepEqual(flattenedLevels(zones).map(e => e.key).slice(0,3), [
    'betaller:Zone1/1-single/0008','betaller:Zone1/1-single/0067','betaller:Zone1/1-single/0067B',
  ]);
  assert.ok(compareChapters('2-foo','10-bar') < 0);
});

test('custom imports are still selectable and never mistaken for a Zone', () => {
  const extra = make('custom1','personal');
  extra.level.chapter = 'My work';
  const zone = organizeLevels([extra])[0];
  assert.equal(zone.key, 'custom:personal');
  assert.equal(zone.chapters[0].name, 'My work');
  assert.equal(levelLocation(make('Zone1/1-single/0008')).zone, 'Zone1');
});

test('completion persists by stable ID across restart and reordered packs', () => {
  const kv = new Map<string,string>();
  const storage = {getItem: (k: string) => kv.get(k) ?? null, setItem:(k:string,v:string) => {kv.set(k,v)}};
  const state = readLevelProgress(storage);
  const key = 'betaller:Zone1/1-single/0008';
  assert.equal(completeLevel(state,key),true);
  assert.equal(completeLevel(state,key),false);
  state.recent = key;
  assert.ok(saveLevelProgress(storage,state));
  const restored = readLevelProgress(storage);
  assert.equal(restored.completed.has(key),true);
  assert.equal(restored.recent,key);
  assert.equal(chapterProgress(['other',key],restored.completed),1);
  assert.equal(readLevelProgress({getItem:()=>'{bad json'}).completed.size,0);
});

test('Lunar Light follows Zone 3 and groups levels by alphabetical prefix before imports', () => {
  const prefixes = ['AFF', 'ANC', 'BAL', 'BLO', 'CAL', 'EBX', 'FIN', 'GRD', 'MET', 'QTA', 'REP', 'SEC', 'SUB', 'TSQ', 'XB'];
  const lunar = prefixes.map(prefix => make(prefix + '-001', 'lunarLight')).reverse();
  const zones = organizeLevels([
    make('local', 'personal'), ...lunar, make('Zone3/1-test/001'),
    make('Zone1/1-test/001'), make('Zone2/1-test/001'), make('AFF-002', 'lunarLight'),
  ]);
  assert.deepEqual(zones.map(z => z.key), ['Zone1', 'Zone2', 'Zone3', 'LunarLight', 'custom:personal']);
  assert.equal(zones[3].name, 'Lunar Light');
  assert.deepEqual(zones[3].chapters.map(c => c.name), prefixes);
  assert.equal(zones[3].chapters[0].levels.length, 2);
  const explicit = make('alternate-id', 'lunarLight');
  explicit.level.chapter = 'BAL';
  assert.deepEqual(levelLocation(explicit), { zone: 'LunarLight', chapter: 'BAL' });
});

test('Lunar Light keeps unrated puzzles in natural ID order while Betaller uses difficulty first', () => {
  const rated = (entry: LevelEntry, difficulty: number) => {
    entry.level.difficulty = entry.level.stars = difficulty;
    return entry;
  };
  const zones = organizeLevels([
    rated(make('XB-010', 'lunarLight'), 0), rated(make('XB-002', 'lunarLight'), 2),
    rated(make('XB-001', 'lunarLight'), 5), rated(make('XB-11', 'lunarLight'), 0),
    rated(make('Zone1/1-test/001'), 5), rated(make('Zone1/1-test/002'), 2),
  ]);
  assert.deepEqual(flattenedLevels(zones).map(e => e.level.id), [
    'Zone1/1-test/002', 'Zone1/1-test/001', 'XB-001', 'XB-002', 'XB-010', 'XB-11',
  ]);
});
