import { paintGlassClue, crossbridgeVertex, paintEtching, type GlassClue } from './glassClues.ts';
import type { Puzzle, RuleKind } from '../engine/types.ts';
import {
  compassIcon,
  differenceBadgeIcon,
  edgeBadgeIcon,
  fenceDiamondIcon,
  inequalityBadgeIcon,
  palisadeIcon,
  roseSymbolIcon,
  shapeIcon,
  watchtowerBadgeIcon,
} from './board.ts';
import type { Lang } from './i18n.ts';
import { GUIDE } from './beginnerTips.ts';
import {
  EXTRA_TIPS,
  ORIGINAL_METADATA,
  RULE_GROUPS,
  RULE_GROUP_ORDER,
  TOOL_LABELS,
  type RuleGroup,
  type TipCopy,
  type TipGroup,
} from './tipCatalog.ts';
import { SCENES, type LessonId, type Scene, type SceneCellClue } from './tipScenes.ts';

export type Lesson = {
  id: LessonId;
  group: TipGroup;
  ruleGroup: RuleGroup;
  rules: readonly RuleKind[];
  related: readonly LessonId[];
  copy: TipCopy;
};
type Mode = 'all' | 'relevant';
type RuleFilter = 'all' | RuleGroup;

export function allLessons(language: Lang): Lesson[] {
  const old: Lesson[] = GUIDE[language].tips.map((tip) => {
    const meta = ORIGINAL_METADATA[tip.id];
    return { id: tip.id, group: meta.group, ruleGroup: meta.ruleGroup, rules: meta.rules, related: meta.related, copy: tip };
  });
  const next: Lesson[] = EXTRA_TIPS.map((tip) => ({
    id: tip.id,
    group: tip.group,
    ruleGroup: tip.ruleGroup,
    rules: tip.rules,
    related: tip.related,
    copy: tip.copy[language],
  }));
  const groupRank = new Map<RuleGroup, number>(RULE_GROUP_ORDER.map((g, i) => [g, i]));
  const tierRank: Record<TipGroup, number> = { basics: 0, rules: 1, advanced: 2 };
  return [...old, ...next].sort(
    (a, b) => (groupRank.get(a.ruleGroup) ?? 99) - (groupRank.get(b.ruleGroup) ?? 99) || tierRank[a.group] - tierRank[b.group],
  );
}

function relevant(tip: Lesson, puzzle: Puzzle): boolean {
  const kinds = new Set<RuleKind>(puzzle.clues.map((c) => c.type));
  const exact = puzzle.clues.find(c => c.type === 'range' && c.min !== undefined && c.min === c.max);
  const sections = puzzle.clues.find(c => c.type === 'sectioned')?.count;
  switch (tip.id) {
    case 'replicaFusion': return kinds.has('replicas') && (kinds.has('mingle') || kinds.has('sizeSeparation'));
    case 'bridgeTally': return kinds.has('crossbridge') && kinds.has('areaAffinity');
    case 'equalSections': return sections === 2 && kinds.has('submatch');
    case 'quotaIsland': return kinds.has('etchedPrecision') && kinds.has('areaNumber');
    case 'sectionSingles': return exact?.type === 'range' && exact.min === sections;
    case 'sharedBend': return sections === 2 && kinds.has('submatch') && !kinds.has('crossbridge') &&
      !puzzle.cornerBridges?.length && (kinds.has('etchedNonBoxy') || kinds.has('pristineNonBoxy'));
    case 'anchorBalloon': return kinds.has('anchor') && kinds.has('balloon');
    case 'caliperFactors': return kinds.has('calipers') && kinds.has('boxy') && (!!exact || kinds.has('areaNumber'));
    case 'compassRemainder': return kinds.has('compass') && (!!exact || kinds.has('areaNumber'));
    case 'tetrominoParity': return puzzle.clues.some(c => c.type === 'shapeBank' &&
      c.shapes.some(shape => shape.split(';').length === 4));
  }
  if (tip.id === 'parityFence') return kinds.has('loopy') && kinds.has('fenceShape');
  if (tip.id === 'brickySizeSep') return kinds.has('bricky') && kinds.has('sizeSeparation');
  // Only a global exact-area clue makes the division argument unconditional.
  if (tip.id === 'areaRemainder') return puzzle.clues.some((c) => c.type === 'range' && c.min !== undefined && c.min === c.max);
  return tip.rules.some((rule) => kinds.has(rule));
}

export function levelTipIds(puzzle: Puzzle): LessonId[] {
  return allLessons('zh').filter((tip) => relevant(tip, puzzle)).map((tip) => tip.id);
}

function elt<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', value = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (value) node.textContent = value;
  return node;
}

function section(title: string, content: string, cls: string, language: Lang): HTMLElement {
  const p = elt('p', cls);
  p.append(elt('strong', '', title + (language === 'zh' ? '：' : ': ')), document.createTextNode(content));
  return p;
}

function buildCellClueNode(clue: SceneCellClue): HTMLElement {
  switch (clue.type) {
    case 'fenceShape':
      return fenceDiamondIcon(clue.sides, 28);
    case 'palisade':
      return palisadeIcon(clue.sides, 26);
    case 'compass':
      return compassIcon(clue.up, clue.right, clue.down, clue.left, 30);
    case 'rose':
      return roseSymbolIcon(clue.symbol, 22);
    case 'polyomino':
      return shapeIcon(clue.shape, 7, '#191512', { maxHeight: 22 });
  }
}

function glassCanvas(etched: boolean, clue?: GlassClue, bridge = false) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 96;
  canvas.className = 'tip-glass-canvas';
  const ctx = canvas.getContext('2d')!;
  ctx.scale(3, 3);
  if (etched) paintEtching(ctx, 0, 0, 32, false);
  if (clue) paintGlassClue(ctx, 16, 16, 32, clue);
  if (bridge) crossbridgeVertex(ctx, 16, 16, 32, 'main', '#e6dfd0');
  return canvas;
}

function figure(scene: Scene, accessibleLabel: string, id: LessonId): HTMLElement {
  const fig = elt('figure', 'tip-example');
  fig.setAttribute('aria-label', accessibleLabel);
  const board = elt('div', 'tip-board');
  const rows = scene.grid, height = rows.length, width = rows[0].length;
  board.style.gridTemplateColumns = 'repeat(' + width + ', minmax(0, 34px))';
  board.style.position = 'relative';
  board.setAttribute('role', 'img');
  board.setAttribute('aria-label', accessibleLabel);
  const walls = new Set(scene.walls ?? []), opens = new Set(scene.open ?? []), focus = new Set(scene.focus ?? []);
  const clueByCell = new Map<string, SceneCellClue>();
  for (const cc of scene.cellClues ?? []) clueByCell.set(`${cc.r},${cc.c}`, cc);

  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
    const char = rows[row][col], cell = elt('span', 'tip-cell');
    const cc = clueByCell.get(`${row},${col}`);
    const index = row * width + col;
    const glassClue = scene.glass?.clues?.find(c => c.cell === index);
    const etched = !!scene.glass?.etched?.includes(index);
    if (etched || glassClue) cell.append(glassCanvas(etched, glassClue));
    if (cc) {
      cell.classList.add('tip-cell-clue');
      cell.append(buildCellClueNode(cc));
    } else if (etched && !glassClue && /[2-9]/.test(char)) {
      cell.append(elt('span', 'tip-glass-number', char));
    } else if (!glassClue && !etched) {
      cell.textContent = char === '.' || char === '#' || (scene.glass && /[ABCD]/.test(char)) ? '' : char;
    }
    if (char === '.' || char === '#') cell.classList.add('tip-cell-blank');
    else if (/[01ABCD]/.test(char) && char.length === 1) cell.classList.add('tip-cell-' + char);
    else cell.classList.add('tip-cell-symbol');
    if (char === '#') cell.classList.add('tip-cell-blocked');
    if (focus.has(row + ',' + col)) cell.classList.add('tip-cell-focus');
    // A/B region identities and 0/1 parity groups imply visible borders when adjacent.
    const auto = id === 'parity' || id === 'border' || id === 'diagonal';
    if (walls.has(row + ',' + col + ',R') ||
        (auto && col + 1 < width && /[AB01]/.test(char) && /[AB01]/.test(rows[row][col + 1]) && char !== rows[row][col + 1])) {
      cell.classList.add('tip-wall-right');
    }
    if (walls.has(row + ',' + col + ',D') ||
        (auto && row + 1 < height && /[AB01]/.test(char) && /[AB01]/.test(rows[row + 1][col]) && char !== rows[row + 1][col])) {
      cell.classList.add('tip-wall-bottom');
    }
    if (opens.has(row + ',' + col + ',R')) cell.classList.add('tip-open-right');
    if (opens.has(row + ',' + col + ',D')) cell.classList.add('tip-open-bottom');
    board.append(cell);
  }
  if (scene.glass?.bridge) {
    const [x, y] = scene.glass.bridge;
    const marker = elt('span', 'tip-vertex-clue tip-vertex-canvas-wrap');
    marker.style.left = (100 * x / width) + '%';
    marker.style.top = (100 * y / height) + '%';
    marker.append(glassCanvas(false, undefined, true));
    board.append(marker);
  }
  for (const ec of scene.edgeClues ?? []) {
    const match = /^(\d+),(\d+),([RD])$/.exec(ec.edge);
    if (!match) continue;
    const r = Number(match[1]), c = Number(match[2]), side = match[3];
    const badge = elt('span', 'tip-edge-clue');
    badge.style.left = `${((c + (side === 'R' ? 1 : 0.5)) / width) * 100}%`;
    badge.style.top = `${((r + (side === 'D' ? 1 : 0.5)) / height) * 100}%`;
    switch (ec.type) {
      case 'gemini':
      case 'delta':
        badge.append(edgeBadgeIcon(ec.type, 16));
        break;
      case 'inequality':
        badge.append(inequalityBadgeIcon(ec.dir, 17));
        break;
      case 'difference':
        badge.append(differenceBadgeIcon(ec.value, 18));
        break;
    }
    board.append(badge);
  }
  for (const vc of scene.vertexClues ?? []) {
    const vEl = elt('span', 'tip-vertex-clue tip-vertex-canvas-wrap');
    vEl.style.left = `${(vc.c / width) * 100}%`;
    vEl.style.top = `${(vc.r / height) * 100}%`;
    vEl.setAttribute('aria-label', String(vc.count));
    vEl.append(watchtowerBadgeIcon(vc.count, 22));
    board.append(vEl);
  }
  if (scene.vertex && !(scene.vertexClues?.length)) {
    const vEl = elt('span', 'tip-vertex-clue');
    const count = Number(scene.vertex);
    if (count >= 1 && count <= 4) {
      vEl.classList.add('tip-vertex-canvas-wrap');
      vEl.setAttribute('aria-label', scene.vertex);
      vEl.append(watchtowerBadgeIcon(count, 22));
    } else {
      vEl.textContent = scene.vertex;
    }
    board.append(vEl);
  }
  if (scene.invalid) board.append(elt('span', 'tip-invalid-stamp', '×'));
  fig.append(board);
  return fig;
}

const LINKS: Record<Lang, readonly (readonly [string, string])[]> = {
  zh: [
    ['塞德莎 · 常用技巧', 'https://www.bilibili.com/video/BV1XAdJB7EgR/'],
    ['塞德莎 · 环纹奇偶染色', 'https://www.bilibili.com/video/BV1CrQUBgECk/'],
    ['塞德莎 · 围栏专题', 'https://www.bilibili.com/video/BV1zWdSBLEqo/'],
    ['Steam · Loopy / Bricky 讨论', 'https://steamcommunity.com/app/4160210/discussions/0/796716542888934780/'],
  ],
  en: [
    ['Common techniques video (Bilibili, ZH)', 'https://www.bilibili.com/video/BV1XAdJB7EgR/'],
    ['Loopy parity coloring video (Bilibili, ZH)', 'https://www.bilibili.com/video/BV1CrQUBgECk/'],
    ['Palisade guide video (Bilibili, ZH)', 'https://www.bilibili.com/video/BV1zWdSBLEqo/'],
    ['Steam · Loopy / Bricky discussion', 'https://steamcommunity.com/app/4160210/discussions/0/796716542888934780/'],
  ],
  ko: [
    ['자주 쓰이는 요령 영상 (Bilibili, ZH)', 'https://www.bilibili.com/video/BV1XAdJB7EgR/'],
    ['질긴 고리 홀짝 색칠 영상 (Bilibili, ZH)', 'https://www.bilibili.com/video/BV1CrQUBgECk/'],
    ['울타리 공략 영상 (Bilibili, ZH)', 'https://www.bilibili.com/video/BV1zWdSBLEqo/'],
    ['Steam · Loopy / Bricky 토론', 'https://steamcommunity.com/app/4160210/discussions/0/796716542888934780/'],
  ],
};

export function renderTipGallery(container: HTMLElement, language: Lang, puzzle?: Puzzle, focusLessonId?: LessonId): void {
  const ui = TOOL_LABELS[language];
  const ruleGroups = RULE_GROUPS[language];
  const lessons = allLessons(language);
  const byId = new Map<LessonId, Lesson>(lessons.map((l) => [l.id, l]));
  const relevantIds = new Set(puzzle ? levelTipIds(puzzle) : []);
  let mode: Mode = puzzle && (!focusLessonId || relevantIds.has(focusLessonId)) ? 'relevant' : 'all';
  let filter: RuleFilter = 'all';
  const states = new Map<LessonId, number>();
  const cardById = new Map<LessonId, HTMLDetailsElement>();
  container.replaceChildren();

  container.append(
    elt('p', 'muted', GUIDE[language].intro),
    elt('p', 'tip-guidance', ui.note),
    elt('p', 'tip-legend', language === 'zh'
      ? '图例：深色实线＝边界｜绿色虚线＝确定连通｜橙框＝关注位置｜红叉＝矛盾'
      : language === 'ko'
        ? '범례: 진한 실선=경계｜초록 점선=연결｜주황 테두리=주목｜빨간 X=모순'
        : 'Legend: dark line = border | green dash = join | orange = focus | red X = contradiction'),
  );

  const bar = elt('div', 'tip-filter-bar');
  const modes = elt('div', 'tip-filter-row');
  const categories = elt('div', 'tip-filter-row tip-categories');
  const collection = elt('div', 'tip-lessons');
  const counter = elt('p', 'small muted');
  bar.append(modes, categories);
  container.append(bar, counter, collection);

  function button(label: string, chosen: boolean, click: () => void, disabled = false): HTMLButtonElement {
    const b = elt('button', 'tip-filter' + (chosen ? ' is-active' : ''), label);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(chosen));
    b.disabled = disabled;
    b.addEventListener('click', click);
    return b;
  }

  function jumpToLesson(targetId: LessonId): void {
    const targetLesson = byId.get(targetId);
    if (!targetLesson) return;
    let needsRepaint = false;
    if (mode === 'relevant' && !relevantIds.has(targetId)) {
      mode = 'all';
      needsRepaint = true;
    }
    if (filter !== 'all' && filter !== targetLesson.ruleGroup) {
      filter = 'all';
      needsRepaint = true;
    }
    if (needsRepaint || !cardById.has(targetId)) repaint();
    const card = cardById.get(targetId);
    if (!card) return;
    card.open = true;
    card.classList.remove('tip-card-pulse');
    void card.offsetWidth;
    card.classList.add('tip-card-pulse');
    if (typeof card.scrollIntoView === 'function') {
      card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  function lessonCard(lesson: Lesson): HTMLDetailsElement {
    const { title, idea, premise, deduction, warning } = lesson.copy;
    const details = elt('details', 'tip-card');
    details.dataset.lessonId = lesson.id;
    const summary = elt('summary', '', title);
    details.append(summary);
    const content = elt('div', 'tip-content');
    const exampleArea = elt('div', 'tip-step-area');
    const explanation = elt('p', 'tip-step-explanation');
    explanation.setAttribute('aria-live', 'polite');
    const controls = elt('div', 'tip-step-controls');
    const prev = elt('button', '', '');
    const next = elt('button', '', '');
    prev.type = 'button';
    next.type = 'button';
    const number = elt('span', 'tip-step-count');
    prev.addEventListener('click', () => { states.set(lesson.id, Math.max(0, (states.get(lesson.id) || 0) - 1)); update(); });
    next.addEventListener('click', () => { states.set(lesson.id, Math.min(2, (states.get(lesson.id) || 0) + 1)); update(); });
    controls.append(prev, number, next);

    function update(): void {
      const stage = states.get(lesson.id) || 0;
      const captions = [idea, premise, deduction];
      exampleArea.replaceChildren(figure(SCENES[lesson.id][stage], title + ' — ' + (stage + 1) + '/3', lesson.id));
      explanation.textContent = captions[stage];
      prev.textContent = ui.previous;
      next.textContent = ui.next;
      number.textContent = ui.step + ' ' + (stage + 1) + ' / 3';
      prev.disabled = stage === 0;
      next.disabled = stage === 2;
    }

    content.append(
      exampleArea,
      explanation,
      controls,
      section(GUIDE[language].premise, premise, 'tip-condition', language),
      section(GUIDE[language].deduction, deduction, 'tip-deduction', language),
      section(GUIDE[language].warning, warning, 'tip-warning', language),
    );

    if (lesson.related.length) {
      const relWrap = elt('div', 'tip-related');
      relWrap.append(elt('span', 'tip-related-label', ui.related + (language === 'zh' ? '：' : ': ')));
      for (const relId of lesson.related) {
        const relLesson = byId.get(relId);
        if (!relLesson) continue;
        const btn = elt('button', 'tip-jump-btn', relLesson.copy.title + ' →');
        btn.type = 'button';
        btn.dataset.jumpTo = relId;
        btn.addEventListener('click', () => jumpToLesson(relId));
        relWrap.append(btn);
      }
      content.append(relWrap);
    }

    details.append(content);
    update();
    cardById.set(lesson.id, details);
    return details;
  }

  function repaint(): void {
    const modeLessons = mode === 'all' ? lessons : lessons.filter((tip) => relevantIds.has(tip.id));
    const availableRuleGroups = RULE_GROUP_ORDER.filter((rg) => modeLessons.some((tip) => tip.ruleGroup === rg));
    if (filter !== 'all' && !availableRuleGroups.includes(filter)) filter = 'all';

    modes.replaceChildren(
      button(ui.all, mode === 'all', () => { mode = 'all'; repaint(); }),
      button(ui.relevant, mode === 'relevant', () => { mode = 'relevant'; repaint(); }, !puzzle),
    );
    categories.replaceChildren(
      button(ui.allRules, filter === 'all', () => { filter = 'all'; repaint(); }),
      ...availableRuleGroups.map((rg) =>
        button(ruleGroups[rg], filter === rg, () => { filter = rg; repaint(); }),
      ),
    );

    const chosen = modeLessons.filter((tip) => filter === 'all' || tip.ruleGroup === filter);
    counter.textContent = language === 'zh'
      ? '共 ' + chosen.length + ' 项 · 点击标题展开 · 逐步查看示意'
      : language === 'ko'
        ? chosen.length + '개 · 제목을 눌러 펼친 뒤 단계별로 보기'
        : chosen.length + ' techniques · Open a title and advance step by step';

    cardById.clear();
    if (!chosen.length) {
      collection.replaceChildren(elt('p', 'muted', ui.empty));
      return;
    }

    const sections: HTMLElement[] = [];
    for (const rg of availableRuleGroups) {
      if (filter !== 'all' && filter !== rg) continue;
      const groupTips = chosen.filter((tip) => tip.ruleGroup === rg);
      if (!groupTips.length) continue;
      const sec = elt('section', 'tip-rule-section');
      sec.dataset.ruleGroup = rg;
      const heading = elt('h3', 'tip-rule-heading', `${ruleGroups[rg]} (${groupTips.length})`);
      sec.append(heading, ...groupTips.map(lessonCard));
      sections.push(sec);
    }
    collection.replaceChildren(...sections);
  }
  repaint();
  if (focusLessonId) jumpToLesson(focusLessonId);

  const sources = elt('div', 'tip-sources');
  sources.append(elt('strong', '', GUIDE[language].sources));
  for (const [name, url] of LINKS[language]) {
    const a = elt('a', '', name);
    a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    sources.append(a);
  }
  container.append(sources);
}
