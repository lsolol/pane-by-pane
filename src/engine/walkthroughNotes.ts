import { directRound, type Engine } from './engine.ts';
import { JOIN, WALL, type State } from './state.ts';
import type { Deduction } from './rules/rule.ts';
import { vertexCells, type Grid } from './grid.ts';
import { isRectangle } from './rules/boxy.ts';

export interface Note { en: string; zh: string; ko: string }
const note = (en: string, zh: string, ko: string): Note => ({ en, zh, ko });
const coord = (g: Grid, c: number) => `R${1 + Math.floor(c / g.w)}C${1 + c % g.w}`;
const pair = (g: Grid, e: number) => coord(g, g.edgeA[e]) + '–' + coord(g, g.edgeB[e]);
const list = (g: Grid, cells: readonly number[]) => cells.slice(0, 10).map(c => coord(g, c)).join(', ') + (cells.length > 10 ? '…' : '');
const mark = (g: Grid, e: number, v: number) => coord(g, g.edgeA[e]) + (v === JOIN ? ' ↔ ' : ' | ') + coord(g, g.edgeB[e]);

// Replay only direct implications of a case. Never branch again or use a solution.
function branch(engine: Engine, state: State, pivot: number, value: 1 | 2, edge: number) {
  const sim = state.clone(), g = state.grid;
  const path = [mark(g, pivot, value)];
  if (!sim.setEdge(pivot, value)) return;
  for (let i = 0; i < 32; i++) {
    const ds: Deduction[] = [];
    if (directRound(engine, sim, ds) || !ds.length) return;
    const fresh = ds.filter(d => !sim.edge[d.edge]);
    if (!fresh.length) return;
    const round: string[] = [];
    for (const d of fresh) {
      if (sim.edge[d.edge]) continue;
      if (!sim.setEdge(d.edge, d.value)) return;
      round.push(mark(g, d.edge, d.value));
      if (sim.edge[edge]) break;
    }
    if (!round.length) return;
    path.push(round.join(', '));
    if (sim.edge[edge]) return { path: path.join(' → '), value: sim.edge[edge] };
  }
}

export function describeMark(engine: Engine, state: State, d: Deduction,
  changes: readonly { edge: number; value: number }[]): Note | undefined {
  const { grid: g, puzzle: { clues } } = engine;
  const a = g.edgeA[d.edge], b = g.edgeB[d.edge];
  const A = state.comp(a), B = state.comp(b);
  const cell = (v: number) => coord(g, v);
  const t = d.technique;
  if (t === 'pocket-count' && d.count) {
    const bounds = engine.rules.map(r => r.regionSizes?.()).filter(r => !!r);
    const sizes = Array.from({length: g.activeCount}, (_, i) => i + 1).filter(n =>
      bounds.every(b => n >= (b.lo ?? 1) && n <= (b.hi ?? g.activeCount) && (!b.sizes || b.sizes.includes(n))));
    const available = sizes.filter(n => n <= d.count!);
    const key = available.length ? available.join(', ') : '∅';
    return note(`A wall cuts off ${d.count} cells. Allowed sizes that fit: ${key}. No sum of them fills the pocket exactly.`,
      `画墙会隔出 ${d.count} 格。放得下的允许面积为 ${key}，无法相加凑出 ${d.count} 格。`,
      `막으면 ${d.count}칸이 고립됩니다. 들어갈 수 있는 넓이(${key})를 더해도 정확히 채울 수 없습니다.`);
  }
  if (d.rotations && d.source !== undefined) {
    const at = cell(d.source), options = [];
    if (d.rotations === 1) return note(`The fence at ${at} has no walls. All four sides must be open.`,
      `${at} 的围栏没有实线，四面都必须连通。`, `${at}의 울타리는 벽이 없어 네 면 모두 연결됩니다.`);
    for (let r = 0; r < 16; r++) if (d.rotations & (1 << r)) {
      options.push('[' + ['↑','→','↓','←'].filter((_,i) => r & (1 << i)).join('') + ']');
    }
    const walls = options.join(' / ');
    return note(`At ${at}, the possible wall directions are ${walls} (each bracket is one rotation, including the frame). Compare the marked sides across all rotations.`,
      `${at} 的可行围栏方向为 ${walls}。每组括号表示一种旋转，箭头指向有墙的一侧，外框也算墙。比较各组中标出的边。`,
      `${at}에서 가능한 벽 방향은 ${walls}입니다. 괄호마다 한 회전이며 테두리도 포함합니다. 각 경우의 표시된 변을 비교하세요.`);
  }
  if (t === 'mismatch-count' && d.minimum && d.count) {
    const eq = `${d.minimum} + ${d.minimum} > ${d.count}`;
    return note(`After excluding shapes reserved elsewhere, each piece needs at least ${d.minimum} cells. Two pieces cannot fit here (${eq}).`,
      `排除已被占用的形状后，每块至少需要 ${d.minimum} 格。此处放不下两块（${eq}）。`,
      `이미 쓰인 모양을 빼면 한 조각에 최소 ${d.minimum}칸이 필요합니다. 두 조각은 들어가지 않습니다(${eq}).`);
  }
  if (t === 'rose-bridge' && d.source !== undefined && d.count) {
    const rose = clues.find(c => c.type === 'rose');
    const symbol = rose?.symbols.find(s => s.symbol === d.symbol);
    const at = cell(d.source);
    if (symbol) {
      const example = cell(symbol.cell);
      return note(`${at} needs a symbol of the kind shown at ${example}. Blocking this edge cuts off every reachable copy (${d.count}).`,
        `${at} 还缺少与 ${example} 同类的符号。能到达的 ${d.count} 个同类符号都在此边另一侧。`,
        `${at}에는 ${example}과 같은 기호가 필요합니다. 도달 가능한 ${d.count}개가 모두 이 변 너머에 있습니다.`);
    }
  }
  if (t === 'pocket-indivisible' && d.count) {
    const min = clues.find(c => c.type === 'range')?.min;
    if (min && min * 2 > d.count) return note(
      `This pocket has ${d.count} cells. Even two minimum regions would need ${min} + ${min}, so keep it together.`,
      `这里共 ${d.count} 格，分成两个区域至少需要 ${min} + ${min} 格，只能连成一区。`,
      `이 공간은 ${d.count}칸입니다. 둘로 나누려면 최소 ${min} + ${min}칸이 필요하므로 모두 연결합니다.`);
  }
  if (t === 'merge-conflict') {
    if (state.wallBetween(A, B)) {
      const wall = A.cells.flatMap(c => g.adjEdge[c]).find(e => state.edge[e] === WALL &&
        (state.comp(g.edgeA[e]) === B || state.comp(g.edgeB[e]) === B));
      if (wall !== undefined) {
        const p = pair(g,wall);
        return note(`These groups already face each other across ${p}. Joining here would bypass that wall.`,
          `这两块已被 ${p} 的墙隔开，此处连通会绕过这道墙。`, `두 구역은 이미 ${p}에서 벽으로 나뉩니다. 이으면 그 벽을 우회합니다.`);
      }
    }
    const total = A.cells.length + B.cells.length, cap = Math.min(A.hi, B.hi);
    const min = Math.max(A.lo, B.lo);
    const eq = min > cap ? `${min} > ${cap}` : `${A.cells.length} + ${B.cells.length} > ${cap}`;
    if (min > cap || total > cap) return note(
      `The minimum area after joining would exceed the allowed maximum (${eq}).`,
      `合并后所需的最小面积超过上限（${eq}）。`,
      `합친 뒤 필요한 최소 넓이가 상한을 넘습니다(${eq}).`);
    const rose = clues.find(c => c.type === 'rose');
    if (rose) for (const s of rose.symbols) {
      if (state.comp(s.cell) !== A) continue;
      const other = rose.symbols.find(o => o.symbol === s.symbol && state.comp(o.cell) === B);
      if (other) return note(`Joining would put matching symbols at ${cell(s.cell)} and ${cell(other.cell)} in one region.`,
        `连通会使 ${cell(s.cell)} 和 ${cell(other.cell)} 的同类符号落入同一区域。`,
        `연결하면 ${cell(s.cell)}와 ${cell(other.cell)}의 같은 기호가 한 구역에 들어갑니다.`);
    }
    if (A.shapes && B.shapes && ![...A.shapes].some(k => B.shapes!.has(k))) {
      const x = list(g,A.cells), y = list(g,B.cells);
      return note(`[${x}] and [${y}] have no common permitted shape, even after rotation or reflection.`,
        `[${x}] 与 [${y}] 的可用形状即使旋转或翻转也没有交集。`,
        `[${x}]와 [${y}]는 회전하거나 뒤집어도 공통으로 가능한 모양이 없습니다.`);
    }
    if (clues.some(c => c.type === 'boxy')) {
      const cells = A.cells.concat(B.cells);
      const xs = cells.map(c => c % g.w), ys = cells.map(c => Math.floor(c/g.w));
      const width = Math.max(...xs) - Math.min(...xs) + 1;
      const height = Math.max(...ys) - Math.min(...ys) + 1;
      const bounds = width + ' × ' + height + ' > ' + cap;
      if (width * height > cap) return note(`The smallest rectangle containing both groups is too large (${bounds}).`,
        `能包住两块的最小矩形已经超出上限（${bounds}）。`, `두 구역을 포함하는 최소 직사각형이 너무 큽니다(${bounds}).`);
      if (engine.rules.some(r => r.kind === 'boxy' && r.mergeConflict?.(state,A,B))) {
        const corners = cell(Math.min(...ys)*g.w+Math.min(...xs)) + '–' + cell(Math.max(...ys)*g.w+Math.max(...xs));
        return note(`The required rectangle ${corners} contains a hole or an internal wall.`,
          `合并所需的矩形 ${corners} 内有空洞或分界线。`, `필요한 직사각형 ${corners} 안에 구멍이나 벽이 있습니다.`);
      }
    }
    const both = [...A.cells, ...B.cells];
    if (clues.some(c => c.type === 'solitude')) {
      const symbols = clues.flatMap(c => 'cell' in c && both.includes(c.cell) ? [c.cell] : []);
      if (symbols.length > 1) {
        const ids = list(g, symbols);
        return note(`Joining puts the clues at ${ids} together. Solitude permits only one per region.`,
          `连通会使 ${ids} 的线索同区。独居要求每区恰好一个线索。`,
          `연결하면 ${ids}의 기호가 한 구역에 모입니다. 한 구역에는 기호 하나만 허용됩니다.`);
      }
    }
    for (const clue of clues) {
      if (clue.type === 'watchtower') {
        const ids = new Set(vertexCells(g,clue.x,clue.y).filter(x => x >= 0).map(x => state.compOf[x]));
        if (ids.has(A.id) && ids.has(B.id) && ids.size === clue.count) {
          const at = '(' + clue.x + ', ' + clue.y + ')', k = clue.count;
          return note(`The tower at ${at} needs ${k} regions. Joining leaves at most ${k-1}.`,
            `${at} 的望塔需接触 ${k} 区，连通后最多只有 ${k-1} 区。`,
            `${at}의 탑에는 ${k}개 구역이 필요하지만 이으면 최대 ${k-1}개입니다.`);
        }
      }
      if (clue.type !== 'compass' || !both.includes(clue.cell)) continue;
      const limits = [clue.up,clue.right,clue.down,clue.left];
      for (const [i,limit] of limits.entries()) {
        if (limit < 0) continue;
        const distances = both.map(x => {
          const dx = x % g.w - clue.cell % g.w, dy = Math.floor(x/g.w) - Math.floor(clue.cell/g.w);
          return [-dy,dx,dy,-dx][i];
        });
        const need = Math.max(...distances, distances.filter(v => v > 0).length);
        if (need <= limit) continue;
        const at = cell(clue.cell) + ' ' + '↑→↓←'[i];
        return note(`At ${at}, joining needs at least ${need} cells in that direction, including the path. The limit is ${limit}.`,
          `${at} 限额为 ${limit} 格，连通后算上必经路径，该方向至少需要 ${need} 格。`,
          `${at} 한도는 ${limit}칸이지만 연결 경로까지 최소 ${need}칸이 필요합니다.`);
      }
    }
    if (A.areaMask !== undefined || B.areaMask !== undefined) {
      const common = (A.areaMask ?? -1n) & (B.areaMask ?? -1n);
      const minSize = Math.max(total,min);
      if ((common & ((1n << BigInt(cap+1)) - (1n << BigInt(minSize)))) === 0n) {
        const span = minSize + '–' + cap;
        return note(`A merged group needs an area in ${span}. No size in that range is allowed by both groups.`,
          `合并后面积必须在 ${span} 之间，但两块在此范围内没有共同允许的面积。`,
          `합치면 넓이가 ${span}여야 하지만 두 구역에 공통으로 허용되는 값이 없습니다.`);
      }
    }
    if (A.shapes || B.shapes) {
      const possible = [...(A.shapes ?? B.shapes!)].some(k =>
        (!B.shapes || B.shapes.has(k)) && !A.notShapes.has(k) && !B.notShapes.has(k));
      if (!possible) return note(
        `Every shape available at ${cell(a)} or ${cell(b)} is ruled out on the other side. A merged region would need a shared shape.`,
        `${cell(a)} 与 ${cell(b)} 两侧的允许形状互相排斥，合并后没有可用形状。`,
        `${cell(a)}와 ${cell(b)} 양쪽 모두에 허용되는 모양이 없어 합칠 수 없습니다.`);
    }
    for (const r of engine.rules) {
      if (!r.mergeConflict?.(state,A,B)) continue;
      if (r.kind === 'gemini') return note(
        'Joining completes a chain of matching shapes across a Delta marker. Its two sides must differ.',
        '连通后，双生线索会迫使异生标记两侧同形，但这两侧必须异形。',
        '이으면 쌍둥이 연결로 인해 서로 달라야 하는 두 모양이 같아집니다.');
      if (r.kind === 'inequality' || r.kind === 'difference') return note(
        `The comparison chain forces different areas at ${cell(a)} and ${cell(b)}. Joining would make the difference zero.`,
        `比较链要求 ${cell(a)} 与 ${cell(b)} 面积不同，而连通会使面积差变为零。`,
        `비교 조건에 따라 ${cell(a)}와 ${cell(b)}의 넓이가 달라야 하지만 이으면 차이가 0이 됩니다.`);
    }
  }
  if (d.areas) {
    const values = (m: bigint) => {
      const sizes: number[] = [];
      for (let n = 1; m >> BigInt(n); n++) if (m & (1n << BigInt(n))) sizes.push(n);
      return '{' + sizes.join(', ') + '}';
    };
    const [x,y] = d.areas;
    const origins = clues.flatMap(c => {
      if (c.type === 'areaNumber' && [A,B].includes(state.comp(c.cell))) return [cell(c.cell) + '=' + c.value];
      if (c.type !== 'difference') return [];
      const u = state.comp(c.edge.a), v = state.comp(c.edge.b);
      if (![A,B].includes(u) && ![A,B].includes(v)) return [];
      const other = [A,B].includes(u) ? v : u;
      return [`|${cell(c.edge.a)} − ${cell(c.edge.b)}| = ${c.value}` +
        (other.lo === other.hi ? ` (${cell(other.cells[0])}=${other.lo})` : '')];
    });
    const facts = origins.length ? origins.join(', ') + ' → ' : '';
    const sizes = facts + cell(a) + ' ' + values(x) + ', ' + cell(b) + ' ' + values(y);
    const n = A.cells.length + B.cells.length;
    return x & y
      ? note(`Possible areas ${sizes}. No common size fits all ${n} cells.`, `可选面积 ${sizes}。共同面积都装不下合并后的 ${n} 格。`, `가능한 넓이 ${sizes}. 공통 넓이로는 ${n}칸을 담을 수 없습니다.`)
      : note(`Possible areas ${sizes}. The sets do not overlap, so the cells cannot join.`, `可选面积 ${sizes}。两组面积没有交集，因此不能连通。`, `가능한 넓이 ${sizes}. 공통 넓이가 없어 연결할 수 없습니다.`);
  }
  if (d.source !== undefined) {
    const c = state.comp(d.source), id = cell(d.source), n = c.cells.length;
    if (t === 'forced-exit' && n < c.lo) {
      const dest = cell(c === A ? b : a);
      return note(`Area at ${id} is ${n}, below the minimum of ${c.lo}. Only the group at ${dest} can extend it.`,
        `${id} 所在区域有 ${n} 格，至少需要 ${c.lo} 格。只有接入 ${dest} 所在的块才能扩展。`,
        `${id} 구역은 ${n}칸이고 최소 ${c.lo}칸이 필요합니다. ${dest} 쪽으로만 확장할 수 있습니다.`);
    }
    if (t === 'size-full') return note(`${id} has reached its limit of ${n} cells. Close its remaining exits.`, `${id} 已达到 ${n} 格上限，封住剩余出口。`, `${id} 구역이 상한인 ${n}칸에 도달해 남은 출구를 막습니다.`);
    if (t === 'reach-bridge' && d.count !== undefined) return note(
      `Blocking this edge leaves ${id} at most ${d.count} reachable cells. It needs ${c.lo}.`,
      `封住此边后，${id} 最多能到达 ${d.count} 格，少于所需的 ${c.lo} 格。`,
      `이 변을 막으면 ${id}에서 최대 ${d.count}칸에 닿지만 ${c.lo}칸이 필요합니다.`);
    if (t === 'reach-exact') return note(`${id} can reach only ${c.lo} cells and needs all ${c.lo}. Join the marked cells.`, `${id} 只能到达 ${c.lo} 格，恰好达到下限，必须全部连通。`, `${id}에서 닿는 ${c.lo}칸이 모두 필요하므로 연결합니다.`);
    if (t === 'shape-place' && d.count) {
      const rect = clues.some(x => x.type === 'boxy');
      const samples = c.plc?.length === d.count ? c.plc.slice(0, 2).map(p => '[' + list(g, p.cells) + ']').join(' / ') : '';
      const targets = changes.map(ch => cell(state.comp(g.edgeA[ch.edge]) === c ? g.edgeB[ch.edge] : g.edgeA[ch.edge])).join(', ');
      return note(`Candidate ${rect ? 'rectangles' : 'shapes'} at ${id} total ${d.count}. ${samples} ${d.value === JOIN ? 'All include' : 'None include'} ${targets}.`,
        `${id} 有 ${d.count} 种${rect ? '矩形' : '形状'}摆法。${samples} ${d.value === JOIN ? '全部包含' : '都不包含'} ${targets}。`,
        `${id}의 가능한 ${rect ? '직사각형' : '도형'} 배치는 ${d.count}개입니다. ${samples} ${targets} 칸은 ${d.value === JOIN ? '항상 포함됩니다' : '포함되지 않습니다'}.`);
    }
    if (t === 'compass' || t === 'compass-reach') {
      const clue = clues.find(x => x.type === 'compass' && x.cell === d.source);
      if (clue?.type !== 'compass') return;
      const dirs = ['↑','→','↓','←'];
      if (d.quota) {
        const [k,need,avail] = d.quota, label = id + ' ' + dirs[k];
        return need > avail ? note(`${label} needs ${need} more. Blocking here leaves only ${avail}.`, `${label} 还需 ${need} 格。封住此边后只剩 ${avail} 格可达。`, `${label}에 ${need}칸이 더 필요하지만 막으면 ${avail}칸만 남습니다.`)
          : note(`${label} needs all ${need} remaining reachable cells, including the neighbouring group.`, `${label} 还需 ${need} 格，恰好只剩 ${need} 格可达，必须接入相邻块。`, `${label}에 남은 ${need}칸이 모두 필요해 옆 구역을 연결합니다.`);
      }
      const counts = (cells: number[]) => [0,1,2,3].map(i => cells.filter(v => [Math.floor(v/g.w) < Math.floor(clue.cell/g.w),v%g.w > clue.cell%g.w,Math.floor(v/g.w) > Math.floor(clue.cell/g.w),v%g.w < clue.cell%g.w][i]).length);
      const limits = [clue.up,clue.right,clue.down,clue.left];
      const sums = counts(A.cells.concat(B.cells));
      const k = limits.findIndex((v,i) => v >= 0 && sums[i] > v);
      if (k >= 0 && changes.length === 1) {
        const eq = id + ' ' + dirs[k] + ' ' + sums[k] + ' > ' + limits[k];
        return note(`Joining would exceed the compass count at ${eq}.`, `连通后将超过罗盘限额，${eq}。`, `이으면 나침반 한도를 넘습니다. ${eq}.`);
      }
    }
  }
  if (d.vertex) {
    const v = d.vertex;
    if (d.diagonal) {
      const [x,y] = d.diagonal.map(cell), at = '(' + v.x + ', ' + v.y + ')';
      return note(`Tower ${at} requires ${x} and ${y} to meet. Every route avoiding the other groups at the tower passes through this edge.`,
        `望塔 ${at} 要求 ${x} 和 ${y} 同区。避开顶点处其他区域后，所有连接路线都经过此边。`,
        `탑 ${at}에서 ${x}와 ${y}는 같은 구역입니다. 탑에 닿는 다른 구역을 피하면 모든 경로가 이 변을 지납니다.`);
    }
    const tower = clues.find(x => x.type === 'watchtower' && x.x === v.x && x.y === v.y);
    if (tower?.type === 'watchtower' && d.count && t === 'watchtower-local') {
      if (d.groups?.length) {
        const cells = vertexCells(g,v.x,v.y).filter(c => c >= 0).map(cell).join(', ');
        const cases = d.groups.join(' / ');
        return note(
          `The tower needs ${tower.count} regions. In order [${cells}], equal digits mean the same region. The possible groupings are ${cases}. Compare the marked neighbours in each.`,
          `顶点要求 ${tower.count} 个区域。按 [${cells}] 排列，同一数字表示同一区域。可行分组为 ${cases}。逐组比较标记两端的数字。`,
          `이 꼭짓점에는 ${tower.count}개 구역이 필요합니다. [${cells}] 순서에서 같은 숫자는 같은 구역입니다. 가능한 묶음 ${cases}에서 표시된 양쪽 숫자를 비교하세요.`);
      }
      return note(`The tower needs ${tower.count} regions. Checking the known marks leaves ${d.count} possible grouping${d.count === 1 ? '' : 's'}. They agree here.`,
        `该顶点必须接触 ${tower.count} 个区域。排除与已有连线和边界冲突的分组后，还剩 ${d.count} 种，标出的边在每种情况下都相同。`,
        `이 꼭짓점에는 ${tower.count}개 구역이 필요합니다. 기존 연결과 벽에 맞는 ${d.count}가지 배치가 이 변에서 일치합니다.`);
    }
    if (t === 'bricky' && 'concave' in v && v.concave) return note(
      'Two frame segments and one wall already meet here. A fourth wall is forbidden.',
      '此处已有两段外框和一条分界线，不能再添第四条边界。', '테두리 두 변과 벽 하나가 만나므로 네 번째 벽을 놓을 수 없습니다.');
  }
  if (d.links?.length) {
    const paths = d.links.map(path => path.map(k => mark(g,k >> 1,(k & 1) + 1)).join(' → ')).join(' / ');
    if (d.linkFailure) return note(
      `Follow the linked marks (↔ join, | wall). ${paths}. Applying them together causes a conflict with {rule}, so reverse the initial mark.`,
      `按以下推理链检查（↔ 连通，| 分界线）。${paths}。同时应用这些标记会与{rule}冲突，因此起始边应取相反状态。`,
      `연결된 표시를 따라갑니다(↔ 연결, | 벽). ${paths}. 함께 적용하면 {rule} 조건과 충돌하므로 처음 표시를 뒤집습니다.`);
    return note(`Follow the implications (↔ join, | wall). ${paths}. The last marks conflict, ruling out the starting assumption.`,
      `沿两条推理链检查（↔ 连通，| 分界线）。${paths}。末尾两种标记互相冲突，故起始假设不成立。`,
      `두 경로를 따라갑니다(↔ 연결, | 벽). ${paths}. 마지막 표시가 충돌하므로 처음 가정은 틀렸습니다.`);
  }
  if (d.pivot !== undefined && (t === 'edge-links' || t === 'both-ways')) {
    const p = pair(g,d.pivot);
    if (d.edge === d.pivot) return note(`The opposite mark on ${p} gives incompatible implications. Reject it.`, `${p} 取相反状态会推得互相冲突的标记，故排除。`, `${p}의 반대 표시에서 모순이 생겨 제외합니다.`);
    const j = branch(engine,state,d.pivot,JOIN,d.edge), w = branch(engine,state,d.pivot,WALL,d.edge);
    const detail = j?.value === d.value && w?.value === d.value ? j.path + ' / ' + w.path : '';
    return note(`Compare a join and a wall at ${p} (↔ join, | wall). ${detail} Both force ${mark(g,d.edge,d.value)}.`,
      `在 ${p} 分别试连通和画墙（↔ 连通，| 分界线）。${detail} 两种情况都推出 ${mark(g,d.edge,d.value)}。`,
      `${p}에 연결과 벽을 각각 시도합니다(↔ 연결, | 벽). ${detail} 두 경우 모두 ${mark(g,d.edge,d.value)}입니다.`);
  }
  if (d.table?.widths.length) {
    const {start,widths,samples} = d.table;
    const first = cell(start), seq = (widths.length > 9 ? [...widths.slice(0,4),'…',...widths.slice(-4)] : widths).join(' → ');
    const choices = samples?.map(s => '[' + list(g,s) + ']').join(' / ');
    if (d.table.rejected) {
      const rejected = list(g, d.table.rejected), n = d.table.survivors, p = pair(g,d.edge);
      if (d.table.failures) {
        const paths = d.table.failures.length, lost = list(g, [...new Set(d.table.failures)]);
        return note(`Try [${rejected}] at ${p}. Cover the cell with the fewest compatible outlines next. All ${paths} branches leave at least one of [${lost}] uncovered. Every surviving cover requires ${mark(g,d.edge,d.value)}.`,
          `在 ${p} 试放 [${rejected}]，每轮先覆盖候选最少的格子。共 ${paths} 条分支，每条都使 [${lost}] 中至少一格无法覆盖。所有可行组合均要求 ${mark(g,d.edge,d.value)}。`,
          `${p}에 [${rejected}]를 놓고 후보가 가장 적은 칸부터 덮습니다. ${paths}가지 모두 [${lost}] 중 한 칸 이상을 덮지 못합니다. 따라서 ${mark(g,d.edge,d.value)}입니다.`);
      }
      if (d.table.blocked !== undefined) {
        const blocked = cell(d.table.blocked);
        const path = [rejected, ...(d.table.forced ?? []).map(cells => list(g,cells))].join('] → [');
        return note(`The opposite mark at ${p} leads to [${path}]. Together these cells overlap every way to cover ${blocked}. After checking all combinations, every surviving cover requires ${mark(g,d.edge,d.value)}.`,
          `在 ${p} 取相反标记会依次迫使 [${path}]，这些格子与所有能覆盖 ${blocked} 的轮廓重叠。检查全部组合后，所有可行覆盖都要求 ${mark(g,d.edge,d.value)}。`,
          `${p}에 반대 표시를 두면 [${path}] 순으로 정해지지만 ${blocked}을 덮는 모든 후보와 겹칩니다. 모든 조합을 확인하면 ${mark(g,d.edge,d.value)}가 필요합니다.`);
      }
      return note(`For ${p}, the opposite mark occurs in [${rejected}]. No compatible cover extends it. After removing overlaps and clue conflicts, ${n} final table ${n === 1 ? 'state remains' : 'states remain'}. Every surviving cover requires ${mark(g,d.edge,d.value)}.`,
        `在 ${p} 取相反标记的候选轮廓有 [${rejected}]，无法扩展为兼容的覆盖。排除重叠和线索冲突后剩余 ${n} 个表格状态，全部要求 ${mark(g,d.edge,d.value)}。`,
        `${p}에 반대 표시를 주는 [${rejected}] 후보로는 덮을 수 없습니다. 겹침과 단서 충돌을 제외하면 최종 상태 ${n}개가 남으며 모두 ${mark(g,d.edge,d.value)}입니다.`);
    }
    if (choices) return note(`Consider outlines covering ${first}, for example ${choices}. Drop overlaps and incompatible clues. Distinct table states by round: ${seq}. Every surviving state requires the marked edges.`,
      `检查覆盖 ${first} 的轮廓，例如 ${choices}。排除重叠或违反线索的组合。各轮不同状态数为 ${seq}。所有剩余状态都要求这些标记。`,
      `${first}을 덮는 후보 예시 ${choices}. 겹치거나 단서에 어긋나는 조합을 제외하면 단계별 상태 수는 ${seq}입니다. 남은 상태의 공통 표시입니다.`);
    return note(`Sweep from ${first}. Discard partial groups that close too early or break a clue. Distinct frontier states: ${seq}. These marks survive every remaining case.`,
      `从 ${first} 开始扫描，排除提前封闭或违反线索的分组。各步前沿状态数为 ${seq}，所有剩余情况都要求这些标记。`,
      `${first}부터 훑으며 일찍 닫히거나 단서를 위반하는 경우를 제외합니다. 경계 상태 수는 ${seq}입니다. 남은 모든 경우에 같은 표시가 필요합니다.`);
  }
}

export function describeFailure(engine: Engine, state: State, rule: string, cell?: number, edge?: number, reachable?: number, budget?: number[],
  tower?: { x: number; y: number; count: number; cells: number[] }, missing?: number, shortage?: [number, number, number]): Note | undefined {
  const g = state.grid;
  if (cell !== undefined && rule === 'compass') {
    const clue = engine.puzzle.clues.find(c => c.type === 'compass' && c.cell === cell);
    if (shortage) {
      const [k, need, available] = shortage, at = coord(g, cell) + ' ' + '↑→↓←'[k];
      return note(`${at} needs ${need} more cells, but only ${available} can still be reached.`,
        `${at} 还缺 ${need} 格，但只剩 ${available} 格可达。`,
        `${at}에 ${need}칸이 더 필요하지만 ${available}칸만 도달할 수 있습니다.`);
    }
    if (clue?.type === 'compass') {
      const group = state.comp(cell);
      for (const [k, limit] of [clue.up,clue.right,clue.down,clue.left].entries()) {
        if (limit < 0) continue;
        const distances = group.cells.map(c => {
          const dx = c%g.w - cell%g.w, dy = Math.floor(c/g.w) - Math.floor(cell/g.w);
          return [-dy,dx,dy,-dx][k];
        });
        const lower = Math.max(...distances, distances.filter(n => n > 0).length);
        if (lower <= limit && (!state.isClosed(group) || lower === limit)) continue;
        const eq = coord(g,cell) + ' ' + '↑→↓←'[k] + ' ' + lower + ' ≠ ' + limit;
        return note(`The region would give the wrong directional count (${eq}).`,
          `该区域的方向计数与罗盘不符（${eq}）。`, `이 구역의 방향별 칸 수가 맞지 않습니다(${eq}).`);
      }
    }
  }
  if (tower) {
    const ids = tower.cells.map(c => state.compOf[c]);
    const k = new Set(ids).size, n = tower.count;
    const at = '(' + tower.x + ', ' + tower.y + ')', cells = list(g,tower.cells);
    return k < n ? note(
      `Tower ${at} needs ${n} regions, but [${cells}] now belong to at most ${k}.`,
      `望塔 ${at} 要求 ${n} 区，但 [${cells}] 最多只剩 ${k} 区。`,
      `${at}에 ${n}개 구역이 필요하지만 [${cells}]에 최대 ${k}개만 남습니다.`)
      : note(`Tower ${at} needs ${n} regions. No grouping of [${cells}] into ${n} regions respects all borders and required connections.`,
        `望塔 ${at} 需要 ${n} 区。把 [${cells}] 分成 ${n} 区的每种方式都与边界或必需连线冲突。`,
        `${at}에서 [${cells}]을 ${n}개 구역으로 나누면 모든 경우에 벽이나 연결 조건을 위반합니다.`);
  }
  if (cell !== undefined && (rule === 'rose' || rule === 'solitude')) {
    const at = coord(g,cell);
    const rose = engine.puzzle.clues.find(c => c.type === 'rose');
    if (missing !== undefined) {
      const example = rose?.symbols.find(s => s.symbol === missing);
      const kind = example ? coord(g,example.cell) : '';
      return note(`The group at ${at} cannot reach any required symbol${kind ? ' of the kind shown at '+kind : ''} without breaking a wall or clue.`,
        `${at} 所在区域无法在不违反边界或线索的前提下接入所需符号${kind ? '（与 '+kind+' 同类）' : ''}。`,
        `${at}에서 벽과 단서를 지키면 필요한 기호${kind ? '('+kind+'와 같은 종류)' : ''}에 닿을 수 없습니다.`);
    }
    return note(`The group at ${at} now contains a duplicate symbol. Only one of each kind is allowed.`,
      `${at} 所在区域出现重复符号，每类符号只能有一个。`,
      `${at} 구역에 같은 기호가 두 개 있습니다. 종류마다 하나만 허용됩니다.`);
  }
  if (rule === 'mismatch' || rule === 'core') {
    const sealed = [...state.comps.values()].filter(c => state.isClosed(c));
    const mingle = engine.puzzle.clues.some(c => c.type === 'mingle');
    if (rule === 'mismatch' || mingle) for (const [i,a] of sealed.entries()) {
      const b = sealed.slice(i+1).find(b => state.shapeOf(a) === state.shapeOf(b) &&
        (rule === 'mismatch' || state.wallBetween(a,b)));
      if (b) {
        const where = '[' + list(g,a.cells) + '] / [' + list(g,b.cells) + ']';
        return note(`These finished regions ${rule === 'mismatch' ? 'repeat a shape' : 'touch and have identical shapes'}: ${where}.`,
          `两个已封闭区域${rule === 'mismatch' ? '形状重复' : '相邻且形状相同'}，即 ${where}。`,
          `완성된 두 구역 ${where}의 모양이 같습니다.`);
      }
    }
  }
  if (rule === 'reach-exact' && edge !== undefined) {
    const c = state.comp(g.edgeA[edge]);
    if (c.cells.length > c.hi) return note(`Joining through ${pair(g,edge)} requires ${c.cells.length} cells, above the limit of ${c.hi}.`,
      `经 ${pair(g,edge)} 连通后有 ${c.cells.length} 格，超过上限 ${c.hi}。`,
      `${pair(g,edge)}를 이으면 ${c.cells.length}칸으로 상한 ${c.hi}칸을 넘습니다.`);
  }
  if (budget) {
    const sum = budget.join(' + '), total = g.activeCount;
    if (cell === undefined) return note(`Separate regions require at least ${sum} > ${total} cells.`,
      `互不相容的区域至少需要 ${sum} > ${total} 格。`, `서로 다른 구역에 최소 ${sum} > ${total}칸이 필요합니다.`);
    const a = coord(g,cell);
    return note(`Separate regions already require ${sum} = ${total} cells, but none can take ${a}.`,
      `互不相容的区域已经占用 ${sum} = ${total} 格的全部配额，却都不能接纳 ${a}。`,
      `각 구역에 ${sum} = ${total}칸이 필요하지만 ${a}을 받을 곳이 없습니다.`);
  }
  // A geometrically open exit may lead back to a group already separated
  // by a wall somewhere else. Show that wall, even when it is far away.
  const separatingWall = (e: number) => {
    const a = state.compOf[g.edgeA[e]], b = state.compOf[g.edgeB[e]];
    for (let i = 0; i < g.edges; i++) {
      if (state.edge[i] !== WALL) continue;
      const x = state.compOf[g.edgeA[i]], y = state.compOf[g.edgeB[i]];
      if ((x === a && y === b) || (x === b && y === a)) return pair(g, i);
    }
  };
  if (edge !== undefined && rule === 'forced-exit') {
    const wall = separatingWall(edge), p = pair(g, edge);
    if (wall) return note(
      `The only exit ${p} would put both sides of the wall at ${wall} in the same region.`,
      `唯一出口 ${p} 会把已有分界线 ${wall} 两侧连成同一区域。`,
      `유일한 출구 ${p}를 이으면 ${wall} 벽 양쪽이 같은 구역이 됩니다.`);
  }
  if (rule === 'nonBoxy') {
    if (cell !== undefined) {
      const c = state.comp(cell), exits = state.openEdges(c);
      if (isRectangle(g.w,c.cells) && exits.every(e => state.mergeConflict(state.comp(g.edgeA[e]),state.comp(g.edgeB[e]))) && exits.length > 1) {
        const loc = list(g,c.cells), paths = exits.map(e => pair(g,e)).join(', ');
        return note(`[${loc}] is rectangular and must grow. Every exit (${paths}) crosses a separation or violates the permitted sizes or shapes.`,
          `[${loc}] 是矩形，必须扩展，但所有出口（${paths}）都与已有分界、面积或形状限制冲突。`,
          `[${loc}]은 직사각형이라 커져야 하지만 모든 출구(${paths})가 경계나 넓이·모양 조건과 충돌합니다.`);
      }
      if (isRectangle(g.w, c.cells) && exits.length === 1) {
        const a = list(g,c.cells), exit = pair(g,exits[0]), wall = separatingWall(exits[0]);
        if (wall) return note(
          `[${a}] is a rectangle and must grow. Its only exit ${exit} would reconnect the two sides of ${wall}.`,
          `[${a}] 是矩形，必须扩展。唯一出口 ${exit} 会绕过分界线 ${wall}，把两侧连通。`,
          `[${a}]은 직사각형이라 확장해야 합니다. 유일한 출구 ${exit}를 이으면 ${wall} 양쪽이 연결됩니다.`);
      }
    }
    // A pocket may contain several still-separate components. In fewer
    // than six cells even two minimum non-rectangles cannot fit.
    const seen = new Set<number>();
    for (const component of state.comps.values()) {
      const root = component.cells[0];
      if (seen.has(root)) continue;
      const cells = [root];
      seen.add(root);
      for (const c of cells) for (const [i, n] of g.adj[c].entries()) {
        if (seen.has(n) || state.edge[g.adjEdge[c][i]] === WALL) continue;
        seen.add(n);
        cells.push(n);
      }
      if (cells.length < 6 && isRectangle(g.w, cells)) {
        const group = list(g, cells);
        return note(`The pocket [${group}] is rectangular. Two non-rectangles need at least 6 cells, but only ${cells.length} fit.`,
          `封闭空间 [${group}] 是矩形。拆成两个非矩形至少需要 6 格，这里只有 ${cells.length} 格。`,
          `[${group}]은 직사각형입니다. 비직사각형 두 개에 최소 6칸이 필요하지만 ${cells.length}칸뿐입니다.`);
      }
    }
    for (const c of state.comps.values()) if (state.isClosed(c) && isRectangle(g.w,c.cells)) {
      const cells = list(g,c.cells);
      return note(`The sealed cells ${cells} form a rectangle, forbidden by Non-Boxy.`, `${cells} 被封成矩形，违反非矩形规则。`, `${cells}이 직사각형으로 닫혀 비직사각형 규칙을 위반합니다.`);
    }
  }
  if (cell !== undefined && rule === 'core') {
    const c = state.comp(cell), a = coord(g,cell), n = c.cells.length;
    if (reachable !== undefined && reachable < c.lo) return note(
      `The group at ${a} needs at least ${c.lo} cells. Even using every compatible exit, it can reach at most ${reachable}.`,
      `${a} 所在区域至少需要 ${c.lo} 格，即使用上所有可行出口，也最多只能到达 ${reachable} 格。`,
      `${a} 구역에는 최소 ${c.lo}칸이 필요하지만 가능한 모든 출구를 써도 최대 ${reachable}칸에만 닿습니다.`);
    if (n < c.lo && state.isClosed(c)) return note(`${a} is sealed with area ${n} but needs at least ${c.lo}.`, `${a} 被封闭时只有 ${n} 格，至少需要 ${c.lo} 格。`, `${a}이 ${n}칸으로 닫혔지만 최소 ${c.lo}칸이 필요합니다.`);
    if (c.shapes) return note(`At ${a}, no allowed outline fits the connected cells [${list(g,c.cells)}] and the remaining exits.`, `${a} 的已连通格 [${list(g,c.cells)}] 和剩余出口无法组成允许的轮廓。`, `${a}에서 연결된 [${list(g,c.cells)}]와 남은 출구로 허용된 모양을 만들 수 없습니다.`);
  }
  if (edge !== undefined && rule === 'forced-exit') {
    const p = pair(g,edge);
    return note(`${p} must be open for a region to grow, but another constraint requires a wall on that same edge.`, `区域扩展需要连通 ${p}，但另一条约束要求在同一处画墙。`, `구역 확장에 ${p} 연결이 필요하지만 다른 조건은 같은 변에 벽을 요구합니다.`);
  }
}
