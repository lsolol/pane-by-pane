import { JOIN as ENGINE_JOIN, WALL as ENGINE_WALL } from '../engine/state.ts';
import type { Puzzle } from '../engine/types.ts';
import {
  buildWalkthrough,
  explainContradictionChain,
  explainWalkthroughStep,
  type WalkthroughResult,
} from '../engine/walkthrough.ts';
import type { Board } from './board.ts';
import { M, lang } from './i18n.ts';
import { HUES, huePool, PlayerState, WALL as PLAYER_WALL } from './model.ts';
import type { LessonId } from './tipScenes.ts';

type Phase = 'explain' | 'applied';

/**
 * Convert an engine edge snapshot (`UNKNOWN=0, JOIN=1, WALL=2`) into a read-only
 * `PlayerState` suitable for `board.reveal`. Draws all settled walls and paints
 * any component that is joined (size >= 2) or completely enclosed by walls/frame.
 */
export function playerStateFromEdges(puzzle: Puzzle, edges: Uint8Array): PlayerState {
  const ps = new PlayerState(puzzle);
  const g = ps.grid;
  for (let e = 0; e < g.edges; e++) {
    if (edges[e] === ENGINE_WALL) ps.edge[e] = PLAYER_WALL;
  }

  const compOf = new Int32Array(g.cells).fill(-1);
  const comps: { minCell: number; cells: number[]; closed: boolean }[] = [];
  const queue: number[] = [];

  for (let seed = 0; seed < g.cells; seed++) {
    if (!g.active[seed] || compOf[seed] >= 0) continue;
    const id = comps.length;
    compOf[seed] = id;
    queue.length = 0;
    queue.push(seed);
    let closed = true;
    let minCell = seed;

    for (let head = 0; head < queue.length; head++) {
      const c = queue[head];
      if (c < minCell) minCell = c;
      const nbs = g.adj[c];
      const es = g.adjEdge[c];
      for (let i = 0; i < nbs.length; i++) {
        const val = edges[es[i]];
        if (val === ENGINE_JOIN) {
          const nb = nbs[i];
          if (compOf[nb] < 0) {
            compOf[nb] = id;
            queue.push(nb);
          }
        } else if (val !== ENGINE_WALL) {
          closed = false;
        }
      }
    }

    comps.push({ minCell, cells: queue.slice(), closed });
  }

  const paintable = comps
    .map((comp, id) => ({ comp, id }))
    .filter(({ comp }) => comp.closed || comp.cells.length >= 2);
  paintable.sort((a, b) => a.comp.minCell - b.comp.minCell);

  const compPaintId = new Int32Array(comps.length);
  const hueByPaint: number[] = [];
  let nextPaintId = 1;

  for (const { comp, id } of paintable) {
    const used = new Set<number>();
    for (const c of comp.cells) {
      for (const nb of g.adj[c]) {
        const oid = compOf[nb];
        if (oid >= 0 && oid !== id && compPaintId[oid] > 0) {
          used.add(hueByPaint[compPaintId[oid]]);
        }
      }
    }
    const pool = huePool(used);
    const chosenHue = pool.length ? pool[comp.minCell % pool.length] : comp.minCell % HUES.length;
    const pid = nextPaintId++;
    compPaintId[id] = pid;
    hueByPaint[pid] = chosenHue;
    ps.hue[pid] = chosenHue;
    for (const c of comp.cells) ps.paint[c] = pid;
  }

  return ps;
}

export interface WalkthroughUiOptions {
  board: Board;
  panel: HTMLElement;
  titleEl: HTMLElement;
  progressEl: HTMLElement;
  chatEl: HTMLElement;
  closeBtn: HTMLButtonElement;
  firstBtn: HTMLButtonElement;
  prevBtn: HTMLButtonElement;
  nextBtn: HTMLButtonElement;
  lastBtn: HTMLButtonElement;
  onOpenGuide: (lessonId: LessonId) => void;
  onStateChange: () => void;
}

export interface WalkthroughController {
  isActive(): boolean;
  open(puzzle: Puzzle): void;
  close(silent?: boolean): void;
  refreshLanguage(): void;
  handleKeyDown(e: KeyboardEvent): boolean;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createWalkthroughController(opts: WalkthroughUiOptions): WalkthroughController {
  let activePuzzle: Puzzle | null = null;
  let result: WalkthroughResult | null = null;
  let stepIndex = 0;
  let maxReachedIndex = 0;
  let phase: Phase = 'explain';
  let activeChain: { stepIdx: number; frame: number } | null = null;
  let active = false;
  let pending: Worker | undefined;
  function stopWorker() {
    pending?.terminate();
    pending = undefined;
    opts.panel.removeAttribute('aria-busy');
  }
  // A walkthrough's explanations are immutable until the language changes.
  // Keep the visible cards mounted so navigation preserves focus and scroll.
  const cards: { card: HTMLElement; badge: HTMLElement }[] = [];
  let lastIndex = -1;
  let finished: HTMLElement | undefined;
  function resetCards() {
    cards.length = 0;
    lastIndex = -1;
    finished = undefined;
    opts.chatEl.replaceChildren();
  }

  const isCompletedAll = (): boolean =>
    Boolean(result && (result.steps.length === 0 || (stepIndex === result.steps.length - 1 && phase === 'applied')));

  const updateStaticLabels = (): void => {
    opts.titleEl.textContent = M.wtTitle;
    opts.closeBtn.textContent = M.wtClose;
    opts.firstBtn.title = M.wtFirstTitle;
    opts.firstBtn.setAttribute('aria-label', M.wtFirstTitle);
    opts.prevBtn.textContent = M.wtPrev;
    opts.nextBtn.textContent = M.wtNext;
    opts.lastBtn.title = M.wtLastTitle;
    opts.lastBtn.setAttribute('aria-label', M.wtLastTitle);
  };

  const render = (): void => {
    if (!active || !activePuzzle) return;
    updateStaticLabels();
    if (!result) {
      opts.progressEl.textContent = '…';
      opts.chatEl.replaceChildren(el('div', 'wt-bubble', M.wtPreparing));
      opts.firstBtn.disabled = opts.lastBtn.disabled = opts.prevBtn.disabled = opts.nextBtn.disabled = true;
      return;
    }
    const grid = opts.board.grid;
    const steps = result.steps;
    const g = grid ?? new PlayerState(activePuzzle).grid;

    if (steps.length === 0) {
      opts.board.reveal = playerStateFromEdges(activePuzzle, result.initialEdges);
      opts.board.walkthrough = null;
      opts.board.requestDraw();
      opts.progressEl.textContent = '0 / 0';
      opts.chatEl.replaceChildren(el('div', 'wt-bubble is-active wt-done-bubble', result.solved ? M.wtEmptyNote : M.wtIncomplete));
      opts.firstBtn.disabled = true;
      opts.prevBtn.disabled = true;
      opts.nextBtn.disabled = true;
      opts.lastBtn.disabled = true;
      return;
    }

    const cur = steps[stepIndex];
    if (activeChain) {
      const chainStep = steps[activeChain.stepIdx];
      const chain = chainStep?.contradictionChain;
      if (!chain) {
        activeChain = null;
      } else {
        const totalFrames = chain.steps.length + 2;
        const frame = Math.max(0, Math.min(totalFrames - 1, activeChain.frame));
        activeChain.frame = frame;
        const assumeRole = chain.assumption.value === ENGINE_WALL ? 'assume-wall' : 'assume-join';
        const chainExp = explainContradictionChain(chain, activePuzzle, g, lang);

        let boardEdges: Uint8Array;
        let overlay: Board['walkthrough'];
        let frameBadge: string;
        let frameDesc: string;

        if (frame === 0) {
          boardEdges = chain.afterAssumptionEdges;
          overlay = {
            focusCells: [g.edgeA[chain.assumption.edge], g.edgeB[chain.assumption.edge]],
            focusEdges: [{ edge: chain.assumption.edge, role: assumeRole }],
            focusVertices: [],
            applied: false,
          };
          frameBadge = M.wtChainAssume;
          frameDesc = chainExp.assumptionText;
        } else if (frame <= chain.steps.length) {
          const sub = chain.steps[frame - 1];
          boardEdges = sub.afterEdges;
          overlay = {
            focusCells: sub.focusCells,
            focusEdges: sub.focusEdges,
            focusVertices: sub.focusVertices,
            applied: true,
          };
          frameBadge = `#${frame}`;
          frameDesc = chainExp.subSteps[frame - 1]?.detail ?? sub.technique;
        } else {
          boardEdges = chain.finalEdges;
          const ceEdges = chain.conflictEdges.filter((fe) => fe.edge !== chain.assumption.edge);
          ceEdges.unshift({ edge: chain.assumption.edge, role: assumeRole });
          overlay = {
            focusCells: chain.linkedSides ?? [g.edgeA[chain.assumption.edge], g.edgeB[chain.assumption.edge]],
            focusEdges: ceEdges,
            focusVertices: chain.conflictVertices,
            conflictCells: chain.conflictCells,
            applied: true,
          };
          frameBadge = M.wtChainConflict;
          frameDesc = `${chainExp.conflictText}. ${chainExp.conclusionText}`;
        }

        opts.board.reveal = playerStateFromEdges(activePuzzle, boardEdges);
        opts.board.walkthrough = overlay;
        opts.board.requestDraw();

        opts.progressEl.textContent = `${frame + 1} / ${totalFrames}`;
        opts.firstBtn.disabled = frame === 0;
        opts.prevBtn.disabled = frame === 0;
        opts.nextBtn.disabled = frame === totalFrames - 1;
        opts.lastBtn.disabled = frame === totalFrames - 1;

        const bar = el('div', 'wt-chain-bar');
        const barTop = el('div', 'wt-chain-bar-top');
        const barTitle = el('strong', '', `${M.wtChainTitle} · #${activeChain.stepIdx + 1}`);
        const exitBtn = el('button', 'wt-close-btn', M.wtChainExit);
        exitBtn.type = 'button';
        exitBtn.addEventListener('click', () => {
          activeChain = null;
          render();
        });
        barTop.append(barTitle, exitBtn);

        const barBody = el('p', 'wt-chain-bar-desc');
        barBody.append(el('span', 'wt-badge is-search', frameBadge), document.createTextNode(' ' + frameDesc));
        bar.append(barTop, barBody);

        const list = el('ol', 'wt-chain-list');
        const pushItem = (txt: string, cls: string, targetFrame: number) => {
          const li = el('li', `wt-chain-item${frame === targetFrame ? ' is-current' : ''}${cls ? ' ' + cls : ''}`, txt);
          li.addEventListener('click', () => {
            if (!activeChain) return;
            activeChain.frame = targetFrame;
            render();
          });
          list.append(li);
        };
        pushItem(chainExp.assumptionText, 'is-assume', 0);
        chainExp.subSteps.forEach((ss, idx) => pushItem(ss.detail, '', idx + 1));
        pushItem(chainExp.conflictText, 'is-conflict', totalFrames - 1);

        resetCards();
        opts.chatEl.replaceChildren(bar, list);
        const curItem = list.querySelector<HTMLElement>('.is-current');
        if (curItem && typeof curItem.scrollIntoView === 'function') {
          curItem.scrollIntoView({ block: 'nearest' });
        }
        return;
      }
    }

    const edges = phase === 'explain' ? cur.beforeEdges : cur.afterEdges;
    opts.board.reveal = playerStateFromEdges(activePuzzle, edges);
    // After clicking Next to apply a deduction, hide deduction markings and show only the board.
    opts.board.walkthrough =
      phase === 'explain'
        ? {
            focusCells: [...cur.focusCells, ...(cur.contradictionChain?.linkedSides ?? [])],
            focusEdges: [...cur.focusEdges, ...(cur.contradictionChain?.linkedSides ? cur.contradictionChain.conflictEdges : [])],
            conflictCells: cur.contradictionChain?.conflictCells,
            focusVertices: cur.focusVertices,
            applied: false,
          }
        : null;
    opts.board.requestDraw();

    opts.progressEl.textContent = `${stepIndex + 1} / ${steps.length}`;
    opts.firstBtn.disabled = stepIndex === 0 && phase === 'explain';
    opts.prevBtn.disabled = stepIndex === 0 && phase === 'explain';
    opts.nextBtn.disabled = stepIndex === steps.length - 1 && phase === 'applied';
    opts.lastBtn.disabled = stepIndex === steps.length - 1 && phase === 'applied';

    if (!cards.length) {
      // The contradiction viewer temporarily owns this container.
      opts.chatEl.replaceChildren();
      if (result.usedSearchFallback) opts.chatEl.append(el('div', 'wt-banner', M.wtSearchBanner));
    }

    const firstNew = cards.length;
    for (let i = firstNew; i <= maxReachedIndex && i < steps.length; i++) {
      const s = steps[i];
      const info = explainWalkthroughStep(s, activePuzzle, g, lang);
      const card = el('article', 'wt-bubble');
      card.tabIndex = 0;
      card.dataset.step = String(i);

      const head = el('div', 'wt-bubble-head');
      const num = el('span', 'wt-step-num', `#${i + 1}`);
      const title = el('strong', 'wt-skill-name', info.title);
      const badge = el('span', 'wt-badge');
      head.append(num, title, badge);
      card.append(head);

      if (info.chainExplanation) {
        const ce = info.chainExplanation;
        const list = el('ol', 'wt-chain-list');
        list.append(el('li', 'wt-chain-item is-assume', ce.assumptionText));
        for (const ss of ce.subSteps) list.append(el('li', 'wt-chain-item', ss.detail));
        list.append(el('li', 'wt-chain-item is-conflict', ce.conflictText));
        const concl = el('p', 'wt-chain-conclusion', ce.conclusionText);
        card.append(list, concl);
      } else {
        card.append(el('p', 'wt-bubble-text', info.summary));
      }

      const foot = el('div', 'wt-bubble-foot');
      const actionChip = el('span', 'wt-action-chip', info.actionLabel);
      const actions = el('div', 'wt-foot-actions');
      if (s.contradictionChain) {
        const chainBtn = el('button', 'wt-chain-btn', M.wtChainOpen);
        chainBtn.type = 'button';
        chainBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          stepIndex = i;
          maxReachedIndex = Math.max(maxReachedIndex, i);
          activeChain = { stepIdx: i, frame: 0 };
          render();
        });
        actions.append(chainBtn);
      }
      const guideBtn = el('button', 'wt-guide-link', M.wtGuide);
      guideBtn.type = 'button';
      guideBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        opts.onOpenGuide(info.lessonId as LessonId);
      });
      actions.append(guideBtn);
      foot.append(actionChip, actions);

      card.append(foot);
      card.addEventListener('click', () => {
        if (i === stepIndex) {
          phase = phase === 'applied' ? 'explain' : 'applied';
        } else {
          stepIndex = i;
          phase = 'explain';
        }
        render();
      });
      card.addEventListener('keydown', (ev) => {
        if (ev.target === card && ev.key === 'Enter') {
          ev.preventDefault();
          stepIndex = i;
          phase = 'explain';
          render();
        }
      });
      cards.push({ card, badge });
      opts.chatEl.append(card);
    }

    const from = Math.min(firstNew, stepIndex, Math.max(0, lastIndex));
    const to = firstNew < cards.length ? cards.length - 1 : Math.max(lastIndex, stepIndex);
    for (let i = from; i <= to; i++) {
      const { card, badge } = cards[i];
      const current = i === stepIndex;
      const done = i < stepIndex || (current && phase === 'applied');
      const search = steps[i].technique === 'complete-search';
      card.classList.toggle('is-active', current);
      card.classList.toggle('is-applied', done);
      badge.classList.toggle('is-search', search);
      badge.classList.toggle('is-done', done);
      badge.classList.toggle('is-pending', current && !done);
      badge.textContent = done ? M.wtPhaseApplied : !current ? M.wtPhaseUpcoming : search ? M.wtSearchBadge : M.wtPhaseInspect;
    }
    lastIndex = stepIndex;
    if (isCompletedAll() && !finished) {
      finished = el('div', 'wt-bubble wt-done-bubble is-active', result.solved ? M.wtDoneNote : M.wtIncomplete);
      opts.chatEl.append(finished);
    } else if (!isCompletedAll() && finished) {
      finished.remove();
      finished = undefined;
    }
    const activeNode = finished ?? cards[stepIndex].card;
    if (activeNode && typeof activeNode.scrollIntoView === 'function') {
      activeNode.scrollIntoView({ block: 'nearest' });
    }
  };

  const next = (): void => {
    if (!result || result.steps.length === 0) return;
    if (activeChain) {
      const chain = result.steps[activeChain.stepIdx]?.contradictionChain;
      if (!chain) {
        activeChain = null;
      } else if (activeChain.frame < chain.steps.length + 1) {
        activeChain.frame++;
      } else {
        return;
      }
      render();
      return;
    }
    if (phase === 'explain') {
      phase = 'applied';
    } else if (stepIndex < result.steps.length - 1) {
      stepIndex++;
      maxReachedIndex = Math.max(maxReachedIndex, stepIndex);
      phase = 'explain';
    } else {
      return;
    }
    render();
  };

  const prev = (): void => {
    if (!result || result.steps.length === 0) return;
    if (activeChain) {
      if (activeChain.frame > 0) {
        activeChain.frame--;
        render();
      }
      return;
    }
    if (phase === 'applied') {
      phase = 'explain';
    } else if (stepIndex > 0) {
      stepIndex--;
      phase = 'applied';
    } else {
      return;
    }
    render();
  };

  const goFirst = (): void => {
    if (!result || result.steps.length === 0) return;
    if (activeChain) {
      activeChain.frame = 0;
      render();
      return;
    }
    stepIndex = 0;
    phase = 'explain';
    render();
  };

  const goLast = (): void => {
    if (!result || result.steps.length === 0) return;
    if (activeChain) {
      const chain = result.steps[activeChain.stepIdx]?.contradictionChain;
      if (chain) activeChain.frame = chain.steps.length + 1;
      render();
      return;
    }
    stepIndex = result.steps.length - 1;
    maxReachedIndex = result.steps.length - 1;
    phase = 'applied';
    render();
  };

  const close = (silent = false): void => {
    if (!active) return;
    stopWorker();
    resetCards();
    active = false;
    activePuzzle = null;
    result = null;
    activeChain = null;
    opts.panel.hidden = true;
    opts.board.walkthrough = null;
    opts.board.reveal = null;
    opts.board.requestDraw();
    if (!silent) opts.onStateChange();
  };

  opts.nextBtn.addEventListener('click', next);
  opts.prevBtn.addEventListener('click', prev);
  opts.firstBtn.addEventListener('click', goFirst);
  opts.lastBtn.addEventListener('click', goLast);
  opts.closeBtn.addEventListener('click', () => close());

  return {
    isActive: () => active,
    open(puzzle: Puzzle): void {
      stopWorker();
      resetCards();
      activePuzzle = puzzle;
      result = null;
      stepIndex = 0;
      maxReachedIndex = 0;
      phase = 'explain';
      activeChain = null;
      active = true;
      opts.panel.hidden = false;
      const fallback = () => {
        stopWorker();
        result = buildWalkthrough(puzzle, { deadlineMs: Date.now() + 2500 });
        render();
      };
      try {
        const worker = new Worker(new URL('./walkthroughWorker.ts', import.meta.url), { type: 'module' });
        pending = worker;
        opts.panel.setAttribute('aria-busy', 'true');
        worker.onmessage = ({ data }: MessageEvent<WalkthroughResult>) => {
          if (worker !== pending) return;
          stopWorker();
          resetCards();
          result = data;
          render();
        };
        worker.onerror = worker.onmessageerror = () => {
          if (worker === pending) fallback();
        };
        worker.postMessage(puzzle);
      } catch {
        fallback();
      }
      render();
      opts.onStateChange();
    },
    close,
    refreshLanguage(): void {
      if (active) {
        resetCards();
        render();
      }
    },
    handleKeyDown(e: KeyboardEvent): boolean {
      if (!active) return false;
      if (e.metaKey || e.ctrlKey || e.altKey) return false;
      if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault();
        next();
        return true;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        prev();
        return true;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        if (activeChain) {
          activeChain = null;
          render();
        } else {
          close();
        }
        return true;
      }
      return false;
    },
  };
}
