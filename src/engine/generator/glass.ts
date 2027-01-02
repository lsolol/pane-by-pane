import { makeGrid, type Grid } from '../grid.ts';
import type { Labels, RuleKind } from '../types.ts';
import type { Rng } from '../random.ts';
import { materialSections, meticulousFreeKey, translationKey } from '../rules/dlc.ts';
import { isRectangle } from '../rules/boxy.ts';
import { regionKey } from '../shape.ts';
import { regionsFromLabels } from '../state.ts';

/** Exchange the ends of two parallel strips without changing either area.
 * The diagonal links replace the lost contacts. Reject exchanges that
 * disconnect another part of either strip. */
export function crossStrips(g: Grid, labels: Labels, rng: Rng) {
  const positions: number[] = [];
  for (let i = 0; i + g.w + 1 < g.cells; i++) {
    if (i % g.w === g.w - 1) continue;
    const a = labels[i],
      b = labels[i + 1],
      c = labels[i + g.w],
      d = labels[i + g.w + 1];
    if (Math.min(a, b, c, d) >= 0 && a !== d && ((a === b && c === d) || (a === c && b === d)))
      positions.push(i);
  }
  const sizes = new Map(regionsFromLabels(labels).map((r) => [labels[r[0]], r.length]));
  for (const i of rng.shuffle(positions)) {
    const j = i + 1,
      k = i + g.w,
      l = k + 1;
    const grid = makeGrid(g.w, g.h, g.holes.slice(), [
      [i, l],
      [j, k],
    ]);
    const horizontal = labels[i] === labels[j];
    for (const [a, b] of rng.shuffle(
      horizontal
        ? [
            [i, k],
            [j, l],
          ]
        : [
            [i, j],
            [k, l],
          ]
    )) {
      const solution = labels.slice();
      [solution[a], solution[b]] = [solution[b], solution[a]];
      const connected = (seed: number) => {
        const seen = new Set([seed]);
        for (const u of seen) for (const v of grid.adj[u]) if (solution[v] === solution[seed]) seen.add(v);
        return seen.size === sizes.get(solution[seed]);
      };
      if (connected(a) && connected(b)) return { grid, solution };
    }
  }
}

/** Build compatible patterns locally. Retrying a single region avoids
 * throwing away a whole board because the last pane failed a shape test. */
export function dealGlass(g: Grid, labels: Labels, rules: RuleKind[], rng: Rng, hard = false): number[] {
  const regions = regionsFromLabels(labels);
  const has = (r: RuleKind) => rules.includes(r);
  const precise = has('etchedPrecision'),
    sectioned = has('sectioned'),
    match = has('submatch');
  const compact = g.activeCount >= 180 && regions.every(r => r.length <= 3);
  const minimum = Math.min(...regions.map((r) => r.length));
  const etched = new Uint8Array(g.cells);
  const darkBox = has('etchedBoxy'),
    lightBox = has('pristineBoxy');
  const darkIrregular = has('etchedNonBoxy'),
    lightIrregular = has('pristineNonBoxy');
  const needShape = darkBox || lightBox || darkIrregular || lightIrregular || match || sectioned;
  const template = has('meticulous') && (has('replicas') || has('match'));
  const distinctMeticulous = has('meticulous') && has('mismatch');
  const retries = sectioned || match || template || distinctMeticulous || has('crossbridge') || precise ? 12 : 5;
  const minQuota = darkIrregular ? 3 : 1;
  if (precise && minimum < minQuota) return [];
  const L = hard ? Math.ceil(.20*g.activeCount) : 0, H = hard ? Math.floor(.50*g.activeCount) : g.activeCount;
  const target = Math.round(.35*g.activeCount);
  const quotas = rng.shuffle(Array.from({ length: minimum - minQuota + 1 }, (_, i) => minQuota + i))
    .filter(q => !precise || (q*regions.length >= L && q*regions.length <= H));
  if (precise && !quotas.length) return [];
  for (let trial = 0; trial < retries; trial++) {
    const quota = precise ? quotas[trial % quotas.length] : 0;
    const count = sectioned && !compact && minimum > 1 && trial < retries - 1
      ? (minimum >= 3 && trial % 3 === 2 ? 3 : 2) : 1;
    const patterns = new Map<string, number[]>();
    const usedMeticulous = distinctMeticulous ? new Set<string>() : null;
    etched.fill(0);
    let failed = false,
      multi = false;
    let used = 0, remaining = g.activeCount;
    for (const cells of regions) {
      remaining -= cells.length;
      const lower = Math.max(0,L-used-remaining), upper = Math.min(cells.length,H-used);
      if (lower > upper) { failed = true; break; }
      const preferred = cells.length*(target-used)/(cells.length+remaining);
      const key = template ? translationKey(g.w, cells) : '';
      const repeat = patterns.get(key);
      if (repeat) {
        if (used+repeat.length > H || used+repeat.length+remaining < L) { failed = true; break; }
        used += repeat.length;
        for (const offset of repeat) etched[cells[0] + offset] = 1;
        continue;
      }
      let accepted = false;
      // On short outlines try every assignment before abandoning a
      // template. Mixed panes go first, then uniform legal fallbacks.
      const masks = (needShape || distinctMeticulous) && cells.length <= 7
        ? rng.shuffle(Array.from({ length: (1 << cells.length) - 2 }, (_, i) => i + 1)).concat([0, (1 << cells.length) - 1])
        : undefined;
      // Vary how many panes carry restrictive shapes. A few isolated
      // regular panes leave room for competing translations elsewhere.
      if (masks && compact && sectioned && !precise) {
        // Leave the bulk of the board coupled. A small patch of the
        // second material still makes the one-section constraint visible.
        masks.unshift(rng.chance(0.08) ? (1 << cells.length) - 1 : 0);
      } else if (masks && compact && (darkIrregular || lightIrregular) && !precise && !sectioned) {
        const irregular = !isRectangle(g.w, cells) && rng.chance(0.12);
        masks.unshift(irregular === darkIrregular ? (1 << cells.length) - 1 : 0);
      } else if (masks && compact && match && !sectioned && rng.chance(0.85)) {
        masks.unshift(cells.reduce((m,c,i) => m | (((c % g.w + Math.floor(c / g.w)) % 2) << i), 0));
      } else if (masks && g.activeCount >= 180 && !precise && !sectioned && rng.chance(0.55)) {
        if (match) masks.unshift(rng.chance(0.5) ? 0 : (1 << cells.length) - 1);
        else if (darkIrregular) masks.unshift(0);
        else if (lightIrregular) masks.unshift((1 << cells.length) - 1);
      }
      if (hard && masks) {
        const distance = (bits: number) => Math.abs(bits.toString(2).replaceAll('0','').length-preferred);
        masks.sort((a,b) => distance(a)-distance(b));
      }
      for (let attempt = 0; attempt < (masks?.length ?? 48); attempt++) {
        if (masks) {
          let n = 0;
          for (let i = 0; i < cells.length; i++) n += etched[cells[i]] = (masks[attempt] >> i) & 1;
          if (precise && n !== quota) continue;
        } else {
          const order = rng.shuffle(cells.slice());
          let n = precise ? quota : rng.int(cells.length + 1);
          if (compact && !precise && !sectioned && (has('etchedRange') || has('pristineRange')) && rng.chance(0.17)) n = has('etchedRange') ? 0 : cells.length;
          else if (!precise && attempt < 12 && cells.length > 1) n = rng.range(1, cells.length - 1);
          if (sectioned && count === 1 && !precise) n = rng.int(2) * cells.length;
          if (hard && !precise && !(sectioned && count === 1))
            n = attempt < 8 ? Math.max(lower,Math.min(upper,Math.round(preferred)+(attempt%2 ? 1 : -1)*Math.ceil(attempt/2))) : rng.range(lower,upper);
          if (n > cells.length) break;
          for (let i = 0; i < order.length; i++) etched[order[i]] = Number(i < n);
        }
        const pop = cells.reduce((sum,c) => sum+etched[c],0);
        if (pop < lower || pop > upper) continue;
        if (needShape) {
          const parts = materialSections(g, cells, etched);
          if (sectioned && parts.length !== count) continue;
          if (match && parts.length > 1) {
            const first = regionKey(g.w, parts[0]);
            if (parts.some((p) => regionKey(g.w, p) !== first)) continue;
          }
          if (
            parts.some((p) => {
              const dark = etched[p[0]];
              const box = dark ? darkBox : lightBox,
                irregular = dark ? darkIrregular : lightIrregular;
              return (box || irregular) && isRectangle(g.w, p) !== box;
            })
          )
            continue;
          if (parts.length > 1) multi = true;
        }
        if (usedMeticulous) {
          const mk = meticulousFreeKey(g.w, cells, etched);
          if (usedMeticulous.has(mk)) continue;
          usedMeticulous.add(mk);
        }
        used += pop;
        accepted = true;
        break;
      }
      if (!accepted) {
        failed = true;
        break;
      }
      if (template)
        patterns.set(
          key,
          cells.filter((c) => etched[c]).map((c) => c - cells[0])
        );
    }
    if (failed || used < L || used > H || (match && !multi)) continue;
    const result: number[] = [];
    for (let i = 0; i < g.cells; i++) if (etched[i]) result.push(i);
    if (result.length && result.length < g.activeCount) return result;
  }
  return [];
}
