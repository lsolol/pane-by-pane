import assert from 'node:assert/strict';
import test from 'node:test';
import { ruleConflict } from '../src/engine/generator/generate.ts';
import { Rng } from '../src/engine/random.ts';
import { DLC_RULE_KINDS } from '../src/engine/types.ts';
import { buildDlcRandomOptions, retryDlc, RandomRuleCycle, type RandomSize } from '../src/web/randomGenerator.ts';

const sizes: RandomSize[] = ['auto', 'small', 'medium', 'large'];
for (let side = 4; side <= 20; side++) sizes.push(`${side}`);

test('DLC cycles cover every primary rule once and respect size and backbone limits', () => {
  const rng = new Rng(487);
  const rand = () => rng.next();
  const cycle = new RandomRuleCycle();
  for (const size of sizes) for (let target = 1; target <= 7; target++) {
    const seen = new Set<string>();
    let numbers = 0, outlines = 0;
    for (let i = 0; i < DLC_RULE_KINDS.length; i++) {
      const o = buildDlcRandomOptions([target, target], rand, size, false, cycle);
      assert.equal(ruleConflict(o.rules), null);
      assert.deepEqual(o.stars, [target, target]);
      assert.equal(o.preferStar, undefined);
      assert.equal(o.seed, undefined);
      const features = DLC_RULE_KINDS.filter(k => o.rules.includes(k));
      if (features.includes('meticulous')) assert.deepEqual(features, ['replicas', 'meticulous']);
      else assert.equal(features.length, 1);
      seen.add(features.at(-1)!);
      const retry = retryDlc(o, rand);
      assert.equal(ruleConflict(retry.rules), null);
      assert.deepEqual(DLC_RULE_KINDS.filter(k => retry.rules.includes(k)), features);
      assert.notEqual(retry.rules[0], o.rules[0]);
      assert.deepEqual(retry.dimensionBounds, o.dimensionBounds);
      if (size !== 'auto') assert.deepEqual([retry.width, retry.height], [o.width, o.height]);
      numbers += Number(o.rules.includes('areaNumber'));
      outlines += Number(o.rules.includes('polyomino'));
      if ((i + 1) % 6 === 0) assert.equal(outlines, (i + 1) / 6);
      const exact = Number.isInteger(Number(size));
      const bounds = exact ? [Number(size), Number(size)] : size === 'medium' ? [7, 11]
        : size === 'large' ? [12, 20] : size === 'small' ? [4, 6] : [4, 20];
      assert.equal(o.autoDimensions, !exact);
      assert.deepEqual(o.dimensionBounds, exact || size === 'auto' ? undefined : bounds);
      assert.ok([o.width, o.height].every(n => n >= bounds[0] && n <= bounds[1]));
    }
    assert.deepEqual(seen, new Set(DLC_RULE_KINDS));
    if (target <= 3) assert.ok(numbers <= 6);
  }
});

test('DLC wide ranges shuffle preferred stars independently and retries leave both bags intact', () => {
  const control = new RandomRuleCycle(), cycle = new RandomRuleCycle();
  const rand = () => 0.43;
  for (const size of sizes) {
    const stars = new Set<number>();
    for (let i = 0; i < 7; i++) {
      const retry = buildDlcRandomOptions([7, 1], rand, size, true, cycle);
      assert.equal(ruleConflict(retry.rules), null);
      const o = buildDlcRandomOptions([7, 1], rand, size, false, cycle);
      assert.deepEqual(o, buildDlcRandomOptions([1, 7], rand, size, false, control));
      assert.deepEqual(o.stars, [1, 7]);
      stars.add(o.preferStar!);
    }
    assert.deepEqual(stars, new Set([1, 2, 3, 4, 5, 6, 7]));
  }
});

function autoCycle(target: number) {
  const cycle = new RandomRuleCycle();
  return DLC_RULE_KINDS.map(() => buildDlcRandomOptions([target, target], () => 0.43, 'auto', false, cycle));
}

test('one-star pocket retries preserve four-cell regions', () => {
  for (const first of autoCycle(1)) {
    if (first.rules.includes('replicas')) continue;
    const retry = retryDlc(first);
    assert.deepEqual([retry.minSize, retry.maxSize], [4, 4]);
  }
});

test('easy Auto races bound time spent on structural floors, including retries', () => {
  for (const target of [1, 2]) for (const first of autoCycle(target)) {
    const retry = retryDlc(first);
    assert.ok(first.maxMs! + retry.maxMs! <= (target === 1 ? 1200 : 2600));
  }
});

test('five-star glass shape retries use compact numbered regions', () => {
  const options = autoCycle(5);
  for (const kind of ['etchedBoxy', 'pristineBoxy', 'polyominoAffinity'] as const) {
    const first = options.find(o => o.rules.includes(kind))!;
    if (kind !== 'polyominoAffinity') assert.ok(first.width >= 9);
    const retry = retryDlc(first);
    assert.ok(retry.width < first.width && retry.height < first.height);
    assert.deepEqual(retry.rules, ['areaNumber', kind]);
    assert.equal(retry.numbersPerRegion, 1);
  }
});

test('six-star glass quotas leave room for a smaller retry', () => {
  const options = autoCycle(6);
  for (const kind of ['etchedPrecision', 'sectioned'] as const) {
    const first = options.find(o => o.rules.includes(kind))!;
    assert.ok(first.width <= (kind === 'sectioned' ? 10 : 7));
    const retry = retryDlc(first);
    assert.ok(retry.width <= first.width && retry.height <= first.height);
    assert.equal(retry.maxSize, 4);
  }
});

test('seven-star Auto DLC retries stay compact and preserve the drawn feature', () => {
  for (const first of autoCycle(7)) {
    const retry = retryDlc(first);
    for (const o of [first, retry]) {
      assert.ok(o.width >= 8 && o.width <= 10 && o.height >= 8 && o.height <= 10);
      assert.equal(ruleConflict(o.rules), null);
    }
    assert.deepEqual(DLC_RULE_KINDS.filter(k => retry.rules.includes(k)),
      DLC_RULE_KINDS.filter(k => first.rules.includes(k)));
    assert.ok(first.maxMs! + retry.maxMs! <= 11500);
  }
});

test('five-star Auto outline retries use short regions without adding a new outline', () => {
  for (const first of autoCycle(5).filter(o => o.rules.includes('polyomino'))) {
    const retry = retryDlc(first);
    assert.ok(retry.width >= 7 && retry.width <= 8);
    assert.ok(retry.height >= 7 && retry.height <= 8);
    assert.ok(retry.rules.includes('range') || retry.rules.includes('areaNumber'));
    assert.ok(!retry.rules.includes('polyomino'));
    assert.ok(retry.maxSize! <= 4);
  }
});
