import { glassIcon, type GlassClue } from './glassClues.ts';
import { createEngine } from '../engine/engine.ts';
import { shapeName, shapeSize } from '../engine/shape.ts';
import { RULE_KINDS, type Puzzle, type RuleKind } from '../engine/types.ts';
import { pairwiseRuleConflict, ruleConflict, type GenerateOptions, type RuleConflict } from '../engine/generator/generate.ts';
import { checkCompletion, findViolations, nextHint } from './analysis.ts';
import { Board, ROSE_GLYPHS, edgeBadgeIcon, refreshBoardPalette, shapeIcon, solutionView } from './board.ts';
import { boardPalette, tintedPane } from './boardPalette.ts';
import { HUES, PlayerState, WALL, type PlayerCheckpoint } from './model.ts';
import type { WorkerIn, WorkerOut } from './worker.ts';
import { M, applyStatic, lang, setLang } from './i18n.ts';
import { parsePresetPack, type PresetLevel, type PresetPack } from '../presets.ts';
import { readPersonalPack, savePersonalPack } from './presetStore.ts';
import { organizeLevels, flattenedLevels, levelLocation, type LevelEntry, type LevelZone } from './levelCatalog.ts';
import { readLevelProgress, saveLevelProgress, completeLevel, chapterProgress } from './levelProgress.ts';
import { encodeBoard, decodeBoard } from './sharedBoard.ts';
import { restoredPuzzleArgs, type LastPuzzle } from './lastPuzzle.ts';
import { formatDifficultyBadge, formatStars } from './difficultyStars.ts';
import { coupledLane, buildDlcRandomOptions, retryDlc, buildTrueRandomOptions, RandomRuleCycle, type RandomSize } from './randomGenerator.ts';
import { uniqueRuleClues } from './ruleHelp.ts';
import { renderBeginnerTips } from './beginnerTips.ts';
import { createWalkthroughController } from './walkthroughUi.ts';
import { chooseBackAction, installAndroidBack, type CapacitorBridge } from './androidBack.ts';
import { THEMES, getTheme, initTheme, setTheme } from './theme.ts';

initTheme();
applyStatic();
document.title = M.title;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const form = $<HTMLFormElement>('gen-form');
const genBtn = $<HTMLButtonElement>('generate');
const randomCycle = new RandomRuleCycle();
const dlcCycle = new RandomRuleCycle();
const randomSize = $<HTMLSelectElement>('random-size');
for (let side = 4; side <= 20; side++) randomSize.add(new Option(side + ' × ' + side, String(side)));
try {
  const saved = localStorage.getItem('pbp:randomSize');
  if (saved && [...randomSize.options].some(o => o.value === saved)) randomSize.value = saved;
} catch { /* storage unavailable */ }
randomSize.addEventListener('change', () => {
  try { localStorage.setItem('pbp:randomSize', randomSize.value); } catch { /* session only */ }
});
const genRandomBtn = $<HTMLButtonElement>('generate-random');
const genDlcBtn = $<HTMLButtonElement>('generate-random-dlc');
const genStatus = $('gen-status');
const genBanner = $('gen-banner');
const genBannerText = $('gen-banner-text');
const genCancelBtn = $<HTMLButtonElement>('gen-cancel');
const info = $('info');
const starsEl = $('stars');
const difficultyBadgeEl = $('difficulty-badge');
const timerBoxEl = $('timer-box');
const timerDisplayEl = $('timer-display');
const timerToggleBtn = $<HTMLButtonElement>('timer-toggle');
const pauseOverlayEl = $('pause-overlay');
const pauseResumeBtn = $<HTMLButtonElement>('pause-resume');
const goalAreaEl = $('goal-area');
const rulesInfo = $('rules-info');
const statusEl = $('status');
const doneEl = $('done');
const errorMode = $<HTMLSelectElement>('error-mode');
const ERROR_MODE_KEY = 'pbp:errorMode';
try {
  const savedErrMode = localStorage.getItem(ERROR_MODE_KEY);
  if (savedErrMode === 'always' || savedErrMode === 'check' || savedErrMode === 'off') {
    errorMode.value = savedErrMode;
  }
} catch { /* ignore */ }
const goalDialog = $<HTMLDialogElement>('goal-dialog');
const goalArea = $('goal-area');
const goalBar = $('goal-bar');
const coach = $('coach');
const revealDialog = $<HTMLDialogElement>('reveal-dialog');
const revealBtn = $<HTMLButtonElement>('reveal');
const warnDialog = $<HTMLDialogElement>('warn-dialog');
const settingsDialog = $<HTMLDialogElement>('settings-dialog');
const generatorDialog = $<HTMLDialogElement>('generator-dialog');
const tipsDialog = $<HTMLDialogElement>('tips-dialog');
renderBeginnerTips($('tips-content'), lang);

function openModal(dialog: HTMLDialogElement): void {
  if (!dialog.open) dialog.showModal();
}

let returnAfterTips: HTMLDialogElement | null = null;
function openTips(from: HTMLDialogElement): void {
  if (tipsDialog.open) return;
  renderBeginnerTips($('tips-content'), lang, current?.puzzle);
  from.close();
  returnAfterTips = from;
  openModal(tipsDialog);
}
$('tips-from-goal').addEventListener('click', () => openTips(goalDialog));
$('tips-from-settings').addEventListener('click', () => openTips(settingsDialog));
$('tips-close').addEventListener('click', () => tipsDialog.close());
tipsDialog.addEventListener('click', (event) => {
  if (event.target === tipsDialog) tipsDialog.close();
});
// Also handles Escape and the Android Back button. Restore the previous dialog.
tipsDialog.addEventListener('close', () => {
  const previous = returnAfterTips;
  returnAfterTips = null;
  if (previous && (previous !== goalDialog || current)) openModal(previous);
});

// The board keeps only playing controls. Settings and Generator live in dedicated dialogs.
$('settings-entry').addEventListener('click', () => {
  dismissCoach();
  if (generatorDialog.open) generatorDialog.close();
  openModal(settingsDialog);
});
$('settings-close').addEventListener('click', () => settingsDialog.close());
settingsDialog.addEventListener('click', (event) => {
  if (event.target === settingsDialog) settingsDialog.close();
});

$('generator-entry').addEventListener('click', () => {
  dismissCoach();
  if (settingsDialog.open) settingsDialog.close();
  if (levelsDialog.open) levelsDialog.close();
  openModal(generatorDialog);
});
$('generator-close').addEventListener('click', () => generatorDialog.close());
generatorDialog.addEventListener('click', (event) => {
  if (event.target === generatorDialog) generatorDialog.close();
});

/** A warning the user has to see: shown as a modal, not a status line. */
function warn(text: string, title = M.warnTitle): void {
  $('warn-title').textContent = title;
  $('warn-text').textContent = text;
  if (warnDialog.open) warnDialog.close();
  openModal(warnDialog);
}
$('warn-close').addEventListener('click', () => warnDialog.close());
warnDialog.addEventListener('click', (event) => {
  if (event.target === warnDialog) warnDialog.close();
});

/** Re-render every visible text node in-place after a language switch without closing Settings. */
function applyLanguageUi(): void {
  applyStatic();
  document.title = M.title;
  refreshPresetUi();
  buildColorPicker();
  syncRows();
  renderBeginnerTips($('tips-content'), lang, current?.puzzle);
  if (isGenerating()) {
    const busyText = lastGenAttempt > 0 ? M.generatingAttempt(lastGenAttempt) : M.generating;
    genBannerText.textContent = busyText;
    genStatus.textContent = busyText;
  } else if (lastGenSummary) {
    genStatus.textContent = lastGenSummary.seconds !== undefined
      ? M.generatedIn(lastGenSummary.seconds, lastGenSummary.seed)
      : `${M.seed} ${lastGenSummary.seed}`;
  }
  if (current) {
    refreshDifficultyDisplay(current.stars, current.difficulty);
    buildRulesInfo(current.puzzle);
    buildGoalBar(current.puzzle, current.stars);
    if (walkthrough.isActive()) {
      revealBtn.textContent = M.reveal;
      walkthrough.refreshLanguage();
      refreshStatus();
    } else {
      revealBtn.textContent = board.reveal ? M.hideSolution : M.reveal;
      resetHint();
      updateTimerUi();
      if (board.reveal) setStatus(M.revealing);
      else refreshStatus();
    }
    if (walkthrough.isActive()) updateTimerUi();
  }
}

// Cycle through Korean → English → Simplified Chinese; keeps Settings open in place.
$('lang').addEventListener('click', () => {
  setLang(lang === 'ko' ? 'en' : lang === 'en' ? 'zh' : 'ko');
  applyLanguageUi();
});

interface Current {
  puzzle: Puzzle;
  solution: Int32Array;
  engine: ReturnType<typeof createEngine>;
  ps: PlayerState;
  key: string;
  stars: number;
  difficulty: number;
  presetKey?: string;
}
let current: Current | null = null;
/** Levels whose solution was revealed this session. The reveal dialog promises they no longer count as solved. */
const revealedLevels = new Set<string>();
let timerElapsedMs = 0;
let timerLastTick = 0;
let timerPaused = false;
let timerSolved = false;
let timerInterval: number | null = null;

function formatTimer(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
}

function currentElapsedMs(): number {
  if (timerInterval !== null && !timerPaused && !timerSolved) {
    return timerElapsedMs + Math.max(0, Date.now() - timerLastTick);
  }
  return timerElapsedMs;
}

function updateTimerUi(): void {
  timerBoxEl.hidden = !current;
  timerDisplayEl.textContent = formatTimer(currentElapsedMs());
  const label = timerPaused ? M.timerResume : M.timerStop;
  timerToggleBtn.textContent = label;
  timerToggleBtn.title = label;
  timerToggleBtn.setAttribute('aria-label', label);
  timerToggleBtn.disabled = !current || timerSolved || walkthrough.isActive();
  pauseOverlayEl.hidden = !timerPaused;
  goalAreaEl.classList.toggle('is-paused', timerPaused);
}

function stopTimerInterval(): void {
  if (timerInterval !== null) {
    timerElapsedMs += Math.max(0, Date.now() - timerLastTick);
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

function startTimerInterval(): void {
  if (timerInterval !== null || timerPaused || timerSolved || !current || walkthrough.isActive()) return;
  timerLastTick = Date.now();
  timerInterval = window.setInterval(() => {
    timerDisplayEl.textContent = formatTimer(currentElapsedMs());
  }, 250);
}

function saveClock(): void {
  if (!current) return;
  try {
    localStorage.setItem(current.key + ':clock', JSON.stringify({ ms: currentElapsedMs(), paused: timerPaused }));
  } catch { /* Storage may be unavailable. */ }
}
window.addEventListener('pagehide', saveClock);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveClock(); });

function resetPuzzleTimer(alreadySolved = false): void {
  stopTimerInterval();
  timerElapsedMs = 0;
  timerPaused = false;
  timerSolved = alreadySolved;
  try {
    const saved = JSON.parse(localStorage.getItem(current!.key + ':clock') ?? 'null');
    if (Number.isSafeInteger(saved?.ms) && saved.ms >= 0) {
      timerElapsedMs = saved.ms;
      timerPaused = !alreadySolved && saved.paused === true;
    }
  } catch { /* Older saves have no clock. */ }
  if (!alreadySolved) startTimerInterval();
  updateTimerUi();
}

function pausePuzzleTimer(): void {
  if (!current || timerSolved || timerPaused) return;
  stopTimerInterval();
  timerPaused = true;
  saveClock();
  board.cancelInteraction();
  updateTimerUi();
  updateButtons();
}

function resumePuzzleTimer(): void {
  if (!current || !timerPaused) return;
  timerPaused = false;
  saveClock();
  if (!timerSolved) startTimerInterval();
  updateTimerUi();
  updateButtons();
}

function setTimerSolved(solved: boolean): void {
  if (solved === timerSolved) return;
  timerSolved = solved;
  if (solved) {
    stopTimerInterval();
    timerPaused = false;
    saveClock();
  } else if (!timerPaused) {
    startTimerInterval();
  }
  updateTimerUi();
}

timerToggleBtn.addEventListener('click', () => {
  if (timerPaused) resumePuzzleTimer();
  else pausePuzzleTimer();
});
pauseResumeBtn.addEventListener('click', resumePuzzleTimer);
const idleWorkers: Worker[] = [];
let activeWorkers: Worker[] = [];
let genRunId = 0;
let nextJobId = 1;
const isGenerating = () => activeWorkers.length > 0;
const maxWorkerPool = () => {
  const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2;
  return Math.min(4, Math.max(1, cores - 1));
};
function acquireWorker(): Worker {
  const warm = idleWorkers.pop();
  return warm ?? new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
}
function releaseWorker(w: Worker, terminate = false): void {
  w.onmessage = null;
  w.onerror = null;
  w.onmessageerror = null;
  const idx = activeWorkers.indexOf(w);
  if (idx >= 0) activeWorkers.splice(idx, 1);
  if (terminate || idleWorkers.length >= maxWorkerPool()) {
    w.terminate();
  } else {
    idleWorkers.push(w);
  }
}
function stopActiveWorkers(): void {
  genRunId++;
  const busy = activeWorkers;
  activeWorkers = [];
  for (const w of busy) {
    w.onmessage = null;
    w.onerror = null;
    w.onmessageerror = null;
    w.terminate();
  }
}
window.addEventListener('beforeunload', () => {
  stopActiveWorkers();
  while (idleWorkers.length) idleWorkers.pop()!.terminate();
});
let lastGenMode: 'manual' | 'random-base' | 'random-dlc' = 'manual';
let lastGenAttempt = 0;
let lastGenSummary: { seconds?: string; seed: number } | null = null;
let hypothesis: { key: string; checkpoint: PlayerCheckpoint } | null = null;

const board = new Board($<HTMLCanvasElement>('board'), {
  onChange: () => onChange(),
  onArea: (info) => {
    if (info) setStatus(M.areaOf(info.count));
    else refreshStatus();
  },
  onHintClear: () => {
    resetHint();
    refreshStatus();
  },
});

const walkthrough = createWalkthroughController({
  board,
  panel: $('walkthrough-panel'),
  titleEl: $('walkthrough-title'),
  progressEl: $('walkthrough-progress'),
  chatEl: $('walkthrough-chat'),
  closeBtn: $<HTMLButtonElement>('walkthrough-close'),
  firstBtn: $<HTMLButtonElement>('walkthrough-first'),
  prevBtn: $<HTMLButtonElement>('walkthrough-prev'),
  nextBtn: $<HTMLButtonElement>('walkthrough-next'),
  lastBtn: $<HTMLButtonElement>('walkthrough-last'),
  onOpenGuide: (lessonId) => {
    renderBeginnerTips($('tips-content'), lang, current?.puzzle, lessonId);
    returnAfterTips = null;
    openModal(tipsDialog);
  },
  onStateChange: () => {
    updateButtons();
    refreshStatus();
    if (!walkthrough.isActive()) startTimerInterval();
    updateTimerUi();
    board.layout();
  },
});

// A palette switch is purely visual: keep the current board, undo history and progress.
const themeButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-theme-choice]')];
function updateThemeButtons(): void {
  for (const button of themeButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.themeChoice === getTheme()));
  }
}
for (const button of themeButtons) {
  button.addEventListener('click', () => {
    const choice = button.dataset.themeChoice;
    if (!THEMES.some((theme) => theme === choice)) return;
    setTheme(choice as typeof THEMES[number]);
    refreshBoardPalette();
    refreshColorPicker();
    if (current) {
      buildRulesInfo(current.puzzle);
      buildGoalBar(current.puzzle, current.stars);
    }
    board.draw();
    updateThemeButtons();
  });
}
updateThemeButtons();

// -- options / URL -------------------------------------------------------------

function clampInt(value: number, lo: number, hi: number, fallback: number): number {
  const n = Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(hi, Math.max(lo, n));
}

function normalizeStars(loRaw: number, hiRaw: number): [number, number] {
  const a = clampInt(loRaw, 1, 7, 1);
  const b = clampInt(hiRaw, 1, 7, 7);
  return a <= b ? [a, b] : [b, a];
}

function parseSeedInput(raw: string): number | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  if (/^\d+$/.test(s)) return Number(s) >>> 0;
  // Hash non-numeric text deterministically so any seed string is repeatable.
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function readOptions(): GenerateOptions {
  const num = (id: string) => Number($<HTMLInputElement>(id).value);
  const width = clampInt(num('w'), 3, 20, 6);
  const height = clampInt(num('h'), 3, 20, 6);
  const large = width * height >= 144;
  const rules = [...form.querySelectorAll<HTMLInputElement>('#rules input:checked')].map((i) => i.value as RuleKind);
  const seedText = $<HTMLInputElement>('seed').value;
  return {
    width,
    height,
    rules,
    stars: normalizeStars(num('starLo'), num('starHi')),
    seed: parseSeedInput(seedText),
    mask: $<HTMLInputElement>('mask').checked ? 'symmetric' : 'rect',
    walls: $<HTMLInputElement>('walls').checked,
    roseSymbols: clampInt(num('rose'), 1, 5, 2),
    attempts: large ? 120 : 300,
    maxMs: large ? 25_000 : 20_000,
  };
}

function writeOptions(o: GenerateOptions): void {
  $<HTMLInputElement>('w').value = String(o.width);
  $<HTMLInputElement>('h').value = String(o.height);
  $<HTMLInputElement>('starLo').value = String(o.stars?.[0] ?? 1);
  $<HTMLInputElement>('starHi').value = String(o.stars?.[1] ?? 7);
  $<HTMLInputElement>('mask').checked = o.mask === 'symmetric';
  $<HTMLInputElement>('walls').checked = !!o.walls;
  $<HTMLInputElement>('rose').value = String(o.roseSymbols ?? 2);
  for (const i of form.querySelectorAll<HTMLInputElement>('#rules input')) i.checked = o.rules.includes(i.value as RuleKind);
  syncRows();
}

function optionsToHash(o: GenerateOptions): string {
  const q = new URLSearchParams({
    w: String(o.width),
    h: String(o.height),
    rules: o.rules.join(','),
    stars: `${o.stars?.[0] ?? 1}-${o.stars?.[1] ?? 7}`,
    mask: o.mask === 'symmetric' ? '1' : '0',
    walls: o.walls ? '1' : '0',
    rose: String(o.roseSymbols ?? 2),
    seed: String(o.seed ?? ''),
  });
  // region size is chosen by the generator; kept in the link only when set explicitly (older links)
  if (o.minSize !== undefined) q.set('min', String(o.minSize));
  if (o.maxSize !== undefined) q.set('max', String(o.maxSize));
  return `#${q}`;
}

function optionsFromHash(): GenerateOptions | null {
  if (!location.hash || location.hash.length < 2) return null;
  const q = new URLSearchParams(location.hash.slice(1));
  const rules = (q.get('rules') ?? '').split(',').filter((r): r is RuleKind => RULE_KINDS.includes(r as RuleKind));
  if (!rules.length || !q.get('seed')) return null;
  const [lo, hi] = (q.get('stars') ?? '1-7').split('-').map(Number);
  const width = clampInt(Number(q.get('w') ?? 6), 3, 20, 6);
  const height = clampInt(Number(q.get('h') ?? 6), 3, 20, 6);
  const large = width * height >= 144;
  const rawMin = q.has('min') ? Number(q.get('min')) : NaN;
  const rawMax = q.has('max') ? Number(q.get('max')) : NaN;
  const parsedSeed = parseSeedInput(q.get('seed') ?? '');
  if (parsedSeed === undefined) return null;
  return {
    width,
    height,
    rules,
    stars: normalizeStars(lo, Number.isFinite(hi) ? hi : lo),
    mask: q.get('mask') === '1' ? 'symmetric' : 'rect',
    walls: q.get('walls') === '1',
    roseSymbols: clampInt(Number(q.get('rose') ?? 2), 1, 5, 2),
    seed: parsedSeed,
    attempts: large ? 120 : 300,
    maxMs: large ? 25_000 : 20_000,
    ...(Number.isInteger(rawMin) && rawMin >= 1 && rawMin <= 400 ? { minSize: rawMin } : {}),
    ...(Number.isInteger(rawMax) && rawMax >= 1 && rawMax <= 400 ? { maxSize: rawMax } : {}),
  };
}

// -- generation ------------------------------------------------------------------

function setGeneratingButtons(busy: boolean, message = ''): void {
  genBtn.disabled = busy;
  genRandomBtn.disabled = genDlcBtn.disabled = busy;
  genBanner.hidden = !busy;
  genBannerText.textContent = busy ? message : '';
}

function cancelGeneration(): void {
  if (!isGenerating()) return;
  stopActiveWorkers();
  lastGenAttempt = 0;
  setGeneratingButtons(false);
  genStatus.textContent = '';
  refreshStatus();
}
genCancelBtn.addEventListener('click', cancelGeneration);

type DoneWorkerMsg = Extract<WorkerOut, { type: 'result' }>;

function starDistance(got: number, lo: number, hi: number): number {
  if (got < lo) return lo - got;
  if (got > hi) return got - hi;
  return 0;
}

function startGenerate(
  opts: GenerateOptions,
  scrollUp = false,
  randomMode?: 'base' | 'dlc',
  size: RandomSize = 'auto',
): void {
  stopActiveWorkers();
  const runId = ++genRunId;
  lastGenAttempt = 0;
  lastGenSummary = null;
  setGeneratingButtons(true, M.generating);
  genStatus.textContent = M.generating;
  const t0 = Date.now();
  const applyDone = (usedOpts: GenerateOptions, m: DoneWorkerMsg, startTime: number) => {
    const seconds = ((Date.now() - startTime) / 1000).toFixed(1);
    lastGenSummary = { seconds, seed: m.seed };
    genStatus.textContent = M.generatedIn(seconds, m.seed);
    const shared = { ...usedOpts, seed: m.seed };
    writeOptions(shared);
    const link = new URLSearchParams(optionsToHash(shared).slice(1));
    link.set('board', encodeBoard({
      puzzle: m.puzzle, solution: m.solution, stars: m.analysis.stars, difficulty: m.analysis.difficulty,
    }));
    history.replaceState(null, '', '#' + link);
    lastGenMode = randomMode === 'dlc' ? 'random-dlc' : randomMode === 'base' ? 'random-base' : 'manual';
    loadPuzzle(m.puzzle, Int32Array.from(m.solution), m.analysis.stars, m.analysis.difficulty);
    if (scrollUp) window.scrollTo({ top: 0, behavior: 'smooth' });
    saveLast({ puzzle: m.puzzle, solution: m.solution, stars: m.analysis.stars, difficulty: m.analysis.difficulty, hash: location.hash });
    const [lo, hi] = usedOpts.stars ?? [1, 7];
    if (m.missed) warn(raceTrueRandom
      ? M.warnRandomMissed(m.analysis.stars)
      : M.warnStarsMissed(lo, hi, m.analysis.stars), M.warnStarsMissedTitle);
  };

  const pool = maxWorkerPool();
  const starLo = opts.stars?.[0] ?? 1;
  const explicitSeed = opts.seed !== undefined;
  const trueRandomRetries = 3;
  const raceTrueRandom = !explicitSeed && randomMode !== undefined;
  const randomOptions = randomMode === 'dlc' ? buildDlcRandomOptions : buildTrueRandomOptions;
  const raceManualSeeds = !explicitSeed && !raceTrueRandom && (starLo >= 4 || opts.width * opts.height >= 64);
  // Give the selected family the full first race, even on a 6–7 range.
  const raceSameRules = raceTrueRandom && (randomMode === 'dlc' || starLo >= 6 || (opts.preferStar ?? 0) >= 6);
  const coupled = raceTrueRandom && opts.retryFamilies && opts.proofPolicy === 'v4';
  const lanes = coupled && starLo === 5 ? 1 : raceTrueRandom
    ? Math.min(pool, trueRandomRetries)
    : raceManualSeeds
      ? Math.min(pool, 3)
      : 1;

  let pending = lanes;
  let remainingRandom = raceTrueRandom && !coupled ? Math.max(0, trueRandomRetries + 1 - lanes) : 0;
  let bestFallback: { opts: GenerateOptions; msg: DoneWorkerMsg; dist: number } | null = null;
  let lastError: string | null = null;

  const finalizeIfDone = () => {
    if (runId !== genRunId || pending > 0) return;
    setGeneratingButtons(false);
    lastGenAttempt = 0;
    if (bestFallback) {
      applyDone(bestFallback.opts, bestFallback.msg, t0);
      return;
    }
    if (lastError) {
      genStatus.textContent = M.error(lastError);
      refreshStatus();
      warn(M.error(lastError));
      return;
    }
    genStatus.textContent = '';
    refreshStatus();
    warn(M.warnNoPuzzle);
  };

  const launchLane = (laneOpts: GenerateOptions) => {
    const w = acquireWorker();
    const jobId = nextJobId++;
    activeWorkers.push(w);
    const large = laneOpts.width * laneOpts.height >= 144;
    const payload: GenerateOptions = {
      ...laneOpts,
      maxMs: laneOpts.maxMs ?? (large ? 25_000 : 20_000),
    };

    const handleFinish = (terminate: boolean) => {
      releaseWorker(w, terminate);
      if (runId !== genRunId) return;
      if (remainingRandom > 0) {
        remainingRandom--;
        launchLane(randomMode === 'dlc' ? retryDlc(opts, Math.random) : randomOptions(opts.stars ?? [1, 7], Math.random, size, remainingRandom === 0, undefined, opts.proofPolicy));
        return;
      }
      pending--;
      finalizeIfDone();
    };

    w.onmessage = (ev: MessageEvent<WorkerOut>) => {
      const m = ev.data;
      if (runId !== genRunId || m.jobId !== jobId) return;
      if (m.type === 'progress') {
        if (m.attempt > lastGenAttempt) {
          lastGenAttempt = m.attempt;
          const progressText = M.generatingAttempt(lastGenAttempt);
          genStatus.textContent = progressText;
          genBannerText.textContent = progressText;
        }
        return;
      }
      if (m.type === 'result' && !m.missed) {
        if (coupled) (randomMode === 'dlc' ? dlcCycle : randomCycle).recordWinner(
          randomMode === 'dlc', m.puzzle.clues.map(c => c.type));
        // Exact hit! Keep the winning worker warm and abort all slower sibling racers.
        releaseWorker(w, false);
        stopActiveWorkers();
        setGeneratingButtons(false);
        lastGenAttempt = 0;
        applyDone(laneOpts, m, t0);
        return;
      }
      if (m.type === 'result' && m.missed) {
        const [lo, hi] = laneOpts.stars ?? [1, 7];
        const dist = starDistance(m.analysis.stars, lo, hi);
        if (!bestFallback || dist < bestFallback.dist) {
          bestFallback = { opts: laneOpts, msg: m, dist };
        }
        handleFinish(false);
        return;
      }
      if (m.type === 'error') {
        lastError = m.message;
        handleFinish(true);
        return;
      }
      handleFinish(false);
    };

    const onWorkerFailure = (msg: string) => {
      if (runId !== genRunId) return;
      lastError = msg;
      handleFinish(true);
    };
    w.onerror = (e) => onWorkerFailure(e.message || M.genFailed);
    w.onmessageerror = () => onWorkerFailure(M.genFailed);
    w.postMessage({ type: 'generate', jobId, opts: payload } satisfies WorkerIn);
  };

  for (let i = 0; i < lanes; i++) {
    if (raceTrueRandom) {
      launchLane(coupled ? coupledLane(opts, i) : i === 0 || raceSameRules ? opts : randomOptions(opts.stars ?? [1, 7], Math.random, size, false, undefined, opts.proofPolicy));
    } else if (raceManualSeeds && lanes > 1) {
      const baseAttempts = opts.attempts ?? (opts.width * opts.height >= 144 ? 120 : 300);
      launchLane({
        ...opts,
        seed: Math.floor(Math.random() * 0xffffffff),
        attempts: Math.max(40, Math.ceil(baseAttempts / lanes)),
      });
    } else {
      launchLane(opts);
    }
  }
}

// -- persistence -----------------------------------------------------------------

function saveLast(l: LastPuzzle): void {
  try {
    localStorage.setItem('pbp:last', JSON.stringify(l));
  } catch {
    /* ignore */
  }
}

function loadLast(): LastPuzzle | null {
  try {
    const t = localStorage.getItem('pbp:last');
    return t ? (JSON.parse(t) as LastPuzzle) : null;
  } catch {
    return null;
  }
}

function puzzleKey(p: Puzzle): string {
  const s = JSON.stringify(p);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return `pbp:marks:${(h >>> 0).toString(36)}`;
}

function saveMarks(): void {
  saveClock();
  if (!current) return;
  try {
    localStorage.setItem(current.key, current.ps.serialize());
  } catch {
    /* ignore */
  }
}

// -- personal and bundled preset levels -------------------------------------------

let bundledPack: PresetPack | null = null;
let betallerPack: PresetPack | null = null;
let lunarLightPack: PresetPack | null = null;
let privatePack: PresetPack | null = null;
let personalPack: PresetPack | null = null;
let presetEntries: LevelEntry[] = [];
let levelZones: LevelZone[] = [];
function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const progress = readLevelProgress(safeStorage());
const levelsDialog = $<HTMLDialogElement>('levels-dialog');
const presetStatus = $('preset-status');
const presetPrev = $<HTMLButtonElement>('preset-prev');
const presetNext = $<HTMLButtonElement>('preset-next');
const presetFile = $<HTMLInputElement>('preset-file');
let selectedZone = '';
let selectedChapter: string | null = null;

function presetText(zh: string, en: string, ko: string): string {
  return lang === 'zh' ? zh : lang === 'ko' ? ko : en;
}

const OFFICIAL_CHAPTER_NAMES: Record<string, readonly [string, string, string]> = {
  '1-single-shape': ['1 · 单一形状', '1 · Single Shape', '1 · 단일 도형'],
  '2-shape-bank': ['2 · 形状池', '2 · Shape Bank', '2 · 도형 창고'],
  '3-gemini-delta': ['3 · 双生与异生', '3 · Gemini & Delta', '3 · 쌍둥이 & 닮지 않은 둘'],
  '4-slash-pack': ['4 · 玫瑰窗', '4 · Rose Windows', '4 · 장미창'],
  '5-shape-bank': ['5 · 形状池进阶', '5 · Shape Bank II', '5 · 도형 창고 II'],
  '6-gemini-delta': ['6 · 双生与异生进阶', '6 · Gemini & Delta II', '6 · 쌍둥이 & 닮지 않은 둘 II'],
  '7-slash-pack': ['7 · 玫瑰窗进阶', '7 · Rose Windows II', '7 · 장미창 II'],
  '8-poly': ['8 · 拼块', '8 · Polyomino', '8 · 폴리오미노'],
  '9-region-size-x': ['9 · 精确', '9 · Precision', '9 · 정밀한 넓이'],
  '10-same-shape-no-touch': ['10 · 混合', '10 · Mingle Shape', '10 · 어우러진 모양'],
  '11-mixed-rules': ['11 · 第一区综合', '11 · Zone 1 Mixed', '11 · 구역 1 혼합'],
  '1-area-numbers': ['1 · 面积', '1 · Area Number', '1 · 넓이의 수'],
  '2-palisade': ['2 · 围栏', '2 · Palisade', '2 · 울타리'],
  '3-all-regions-same': ['3 · 相同', '3 · Match', '3 · 일치'],
  '4-all-regions-different': ['4 · 相异', '4 · Mismatch', '4 · 불일치'],
  '5-minmax': ['5 · 范围', '5 · Range', '5 · 넓이의 범위'],
  '6-same-size-no-touch': ['6 · 差异化', '6 · Size Separation', '6 · 넓이 구분'],
  '7-1SPR': ['7 · 独居', '7 · Solitude', '7 · 유일'],
  '8-all-rectangles': ['8 · 方块', '8 · Boxy', '8 · 사각틀'],
  '9-no-rectangles': ['9 · 非方块', '9 · Non-Boxy', '9 · 사각틀 금지'],
  '10-zone2-mixed': ['10 · 第二区综合', '10 · Zone 2 Mixed', '10 · 구역 2 혼합'],
  '1-tatami': ['1 · 砖纹', '1 · Bricky', '1 · 벽돌 무늬'],
  '2-loopy': ['2 · 环纹', '2 · Loopy', '2 · 질긴 고리'],
  '3-vertex-radar': ['3 · 望塔', '3 · Watchtower', '3 · 감시탑'],
  '4-difference': ['4 · 差值', '4 · Difference', '4 · 넓이의 차이'],
  '5-inequality': ['5 · 不等号', '5 · Inequality', '5 · 불평등'],
  '6-compass': ['6A · 罗盘', '6A · Compass', '6A · 나침반'],
  '6-compass-main': ['6B · 罗盘主线', '6B · Compass Main', '6B · 나침반 메인'],
  '7-zone3-mixed': ['7 · 第三区综合', '7 · Zone 3 Mixed', '7 · 구역 3 혼합'],
  '7-finalboss': ['★ · 终极首领', '★ · Final Boss', '★ · 최종 보스'],
  '8-endgame': ['8 · 终局谜题', '8 · Endgame', '8 · 엔드게임'],
  AFF: ['材质亲和力', 'Affinity', '재질 친화력'],
  ANC: ['铁锚', 'Anchor', '닻'],
  BAL: ['平衡', 'Balance', '균형'],
  BLO: ['气球', 'Balloon', '풍선'],
  CAL: ['卡尺', 'Calipers', '캘리퍼스'],
  EBX: ['蚀刻方块', 'Etched Boxy', '식각 사각틀'],
  MET: ['一丝不苟', 'Meticulous', '세심함'],
  QTA: ['蚀刻配额', 'Etched Quota', '식각 할당'],
  REP: ['复刻', 'Replicas', '레플리카'],
  SEC: ['分段', 'Sectioned', '구역 분할'],
  SUB: ['同构', 'Submatch', '동형 구역'],
  XB: ['交叉桥', 'Crossbridge', '교차 다리'],
  TSQ: ['月光综合', 'Lunar Light Mixed', '루나 라이트 혼합'],
  GRD: ['庭院大师', 'Grand Mastery', '그랜드 마스터'],
  FIN: ['★ · 终章', '★ · Finale', '★ · 피날레'],
};

const BUNDLED_TITLES: Record<string, readonly [string, string, string]> = {
  'sample-001': ['入门：三列玻璃', 'Intro: Three Panes', '입문: 세 유리창'],
  'sample-002': ['进深：面积与矩形', 'Step 2: Area & Boxy', '심화: 넓이와 사각틀'],
};

type PresetStatusState =
  | { kind: 'loading' }
  | { kind: 'ready'; count: number }
  | { kind: 'imported'; count: number }
  | { kind: 'playing'; key: string }
  | { kind: 'error'; detail: string };
let presetStatusState: PresetStatusState = { kind: 'loading' };

function formatZoneName(zone: LevelZone): string {
  if (zone.key === 'Zone1') return presetText('第一区', 'Zone 1', '구역 1');
  if (zone.key === 'Zone2') return presetText('第二区', 'Zone 2', '구역 2');
  if (zone.key === 'Zone3') return presetText('第三区', 'Zone 3', '구역 3');
  if (zone.key === 'LunarLight') return 'Lunar Light';
  if (zone.key === 'custom:bundled') return presetText('示例关卡', 'Sample Levels', '예시 레벨');
  if (zone.key === 'custom:private') return presetText('本地私有', 'Private Pack', '개인 팩');
  return zone.name;
}

function formatChapterName(name: string): string {
  const mapped = OFFICIAL_CHAPTER_NAMES[name];
  if (mapped) return presetText(mapped[0], mapped[1], mapped[2]);
  if (name === '示例') return presetText('示例', 'Samples', '예시');
  return name;
}

function formatLevelShortTitle(entry: LevelEntry): string {
  if (entry.key.startsWith('lunarLight:')) return entry.level.id;
  if (entry.key.startsWith('betaller:')) {
    const rawId = entry.level.id.split('/').at(-1) ?? entry.level.id;
    const cleaned = rawId.replace(/fix\d*$/i, '*');
    return `#${cleaned}`;
  }
  const bundled = BUNDLED_TITLES[entry.level.id];
  if (bundled) return presetText(bundled[0], bundled[1], bundled[2]);
  return entry.level.title || `#${entry.level.id}`;
}

function formatEntryLabel(entry: LevelEntry): string {
  const loc = levelLocation(entry);
  const zoneObj = levelZones.find((z) => z.key === loc.zone);
  const zoneLabel = zoneObj ? formatZoneName(zoneObj) : loc.zone;
  const chapterLabel = formatChapterName(loc.chapter);
  const titleLabel = formatLevelShortTitle(entry);
  if (entry.key.startsWith('betaller:') || entry.key.startsWith('lunarLight:')) {
    return `${zoneLabel} / ${chapterLabel} / ${titleLabel}`;
  }
  return `${zoneLabel} / ${titleLabel}`;
}

function renderPresetStatus(): void {
  const st = presetStatusState;
  if (st.kind === 'loading') {
    presetStatus.textContent = presetText('正在加载关卡…', 'Loading levels…', '레벨 로딩 중…');
  } else if (st.kind === 'ready') {
    presetStatus.textContent = presetText(
      `已内置 ${st.count} 道 Glimmith 关卡，可离线游玩`,
      `${st.count} Glimmith puzzles ready offline`,
      `글리미스 퍼즐 ${st.count}개를 오프라인으로 플레이할 수 있습니다`,
    );
  } else if (st.kind === 'imported') {
    presetStatus.textContent = presetText(
      `已导入并离线保存 ${st.count} 关`,
      `Imported and saved ${st.count} puzzles offline`,
      `${st.count}개 퍼즐을 오프라인에 저장했습니다`,
    );
  } else if (st.kind === 'playing') {
    const entry = presetEntries.find((e) => e.key === st.key);
    presetStatus.textContent = entry ? formatEntryLabel(entry) : '';
  } else {
    presetStatus.textContent = st.detail;
  }
}

/** Hypothesis marks remain in memory until accepted. Leaving a level drops them. */
function updateHypothesisUi(): void {
  const active = hypothesis !== null;
  const bar = $('hypothesis-bar');
  const wasVisible = !bar.hidden;
  bar.hidden = !active;
  $('board-wrap').classList.toggle('hypothesis-active', active);
  const button = $<HTMLButtonElement>('hypothesis');
  button.textContent = active
    ? presetText('假设中', 'Testing', '가설 중')
    : presetText('假设', 'What if', '가설');
  button.classList.toggle('active', active);
  button.disabled = active || !current || Boolean(board.reveal);
  $('hypothesis-label').textContent = presetText(
    '假设模式 · 修改暂不写入存档', 'Hypothesis · changes are not saved yet', '가설 · 아직 저장되지 않음',
  );
  $('hypothesis-commit').textContent = presetText('采纳', 'Apply', '적용');
  $('hypothesis-discard').textContent = presetText('放弃', 'Discard', '취소');
  if (wasVisible !== active && current) board.layout();
}

function countComplete(entries: readonly LevelEntry[]): number {
  return chapterProgress(entries.map((entry) => entry.key), progress.completed);
}

function entryOrigin(key: string): string {
  return key.split(':')[0] ?? '';
}

function adjacentPresetIndex(delta: -1 | 1): number {
  const index = presetEntries.findIndex((e) => e.key === current?.presetKey);
  if (index < 0) return -1;
  const target = index + delta;
  if (target < 0 || target >= presetEntries.length) return -1;
  // Stay within the same pack/campaign (don't jump from Zone 3 Endgame into sample/personal packs).
  if (entryOrigin(presetEntries[target].key) !== entryOrigin(presetEntries[index].key)) return -1;
  return target;
}

/** Update completion and navigation without rebuilding/sorting the full level catalog. */
function refreshCurrentPresetUi(): void {
  const index = presetEntries.findIndex((e) => e.key === current?.presetKey);
  presetPrev.disabled = adjacentPresetIndex(-1) < 0;
  presetNext.disabled = adjacentPresetIndex(1) < 0;
  $('preset-current').textContent = index < 0
    ? presetText('尚未选择关卡', 'No level selected', '선택한 레벨 없음')
    : `${formatEntryLabel(presetEntries[index])} · ${progress.completed.has(presetEntries[index].key)
      ? presetText('✓ 已完成', '✓ Completed', '✓ 완료')
      : presetText('○ 未完成', '○ Not completed', '○ 미완료')}`;
}

/** Rebuild only when an imported or bundled level pack actually changes. */
function rebuildPresetCatalog(): void {
  const packs: { origin: string; pack: PresetPack }[] = [];
  if (betallerPack) packs.push({ origin: 'betaller', pack: betallerPack });
  if (lunarLightPack) packs.push({ origin: 'lunarLight', pack: lunarLightPack });
  if (bundledPack) packs.push({ origin: 'bundled', pack: bundledPack });
  if (privatePack) packs.push({ origin: 'private', pack: privatePack });
  if (personalPack) packs.push({ origin: 'personal', pack: personalPack });
  const all = packs.flatMap(({ origin, pack }) =>
    pack.levels.map((level): LevelEntry => ({
      // Personal imports use puzzle content hash in the key so re-importing another pack
      // never collides on default `local-1` completion keys.
      key: origin === 'personal' ? `personal:${puzzleKey(level.puzzle)}:${level.id}` : `${origin}:${level.id}`,
      label: `${pack.name} / ${level.chapter ? level.chapter + ' / ' : ''}${level.title}`,
      level,
      packName: pack.name,
    })),
  );
  levelZones = organizeLevels(all);
  presetEntries = flattenedLevels(levelZones);
}

function refreshPresetUi(): void {
  $('preset-heading').textContent = presetText('关卡模式', 'Level mode', '스테이지 모드');
  $('preset-intro').textContent = presetText(
    '按分区和章节挑选官方关卡，完成情况自动保存在此设备。随机谜题请前往顶部“生成器”。',
    'Browse official zones and chapters. Your completed levels stay saved on this device.',
    '구역과 챕터별로 공식 퍼즐을 고르세요. 완료 기록은 이 기기에 저장됩니다.',
  );
  $('levels-entry-label').textContent = presetText('关卡', 'Levels', '레벨');
  $('levels-entry').title = presetText('选择关卡', 'Levels', '레벨 선택');
  $('settings-title').textContent = presetText('设置', 'Settings', '설정');
  $('settings-entry-label').textContent = presetText('设置', 'Settings', '설정');
  $('settings-entry').setAttribute('aria-label', $('settings-title').textContent || 'Settings');
  $('settings-entry').title = $('settings-title').textContent || 'Settings';
  $('settings-gameplay-heading').textContent = presetText('游玩选项', 'Play options', '게임 설정');
  $('theme-title').textContent = presetText('外观主题', 'Appearance', '화면 테마');
  $('theme-classic-label').textContent = presetText('经典', 'Classic', '클래식');
  $('theme-modern-label').textContent = presetText('现代', 'Modern', '모던');
  $('theme-dark-label').textContent = presetText('夜间', 'Dark', '다크');
  $('theme-description').textContent = presetText(
    '立即切换，无需重开关卡；下次启动保持选择。',
    'Applies instantly without resetting the puzzle. Saved for next time.',
    '퍼즐을 다시 시작하지 않고 즉시 적용되며 선택이 저장됩니다.',
  );
  const closeSettingsLabel = presetText('关闭设置', 'Close settings', '설정 닫기');
  $('settings-close').setAttribute('aria-label', closeSettingsLabel);
  $('settings-close').title = closeSettingsLabel;
  $('tips-title').textContent = presetText('推理技巧大全', 'Solving guide', '풀이 가이드');
  $('tips-close').setAttribute('aria-label', presetText('关闭技巧', 'Close tips', '팁 닫기'));
  $('tips-close').title = $('tips-close').getAttribute('aria-label') || '';
  for (const entry of [$('tips-from-goal'), $('tips-from-settings')]) {
    entry.textContent = presetText('推理技巧大全 · 分步演示', 'Solving guide · step-by-step', '풀이 가이드 · 단계별 예시');
  }
  $('levels-title').textContent = presetText('关卡选择', 'Select a level', '레벨 선택');
  $('levels-back').textContent = presetText('← 章节', '← Chapters', '← 챕터');
  $('levels-legend').textContent = presetText('✓ 已完成 · ○ 未完成 · ◆ 当前关卡', '✓ Completed · ○ Not completed · ◆ Current', '✓ 완료 · ○ 미완료 · ◆ 현재');
  $('preset-open').textContent = presetText('选择分区 / 章节 / 关卡', 'Browse zones / chapters / levels', '구역 / 챕터 / 레벨 선택');
  $('preset-import-label').textContent = presetText('导入本地 JSON 关卡包', 'Import a local JSON pack', '로컬 JSON 퍼즐 팩 가져오기');
  presetPrev.textContent = presetText('← 上一关', '← Previous', '← 이전');
  presetNext.textContent = presetText('下一关 →', 'Next →', '다음 →');

  refreshCurrentPresetUi();
  updateHypothesisUi();
  renderPresetStatus();
  if (levelsDialog.open) renderLevelBrowser();
}

function renderLevelBrowser(): void {
  const zoneButtons = $('level-zones');
  const chapterList = $('level-chapters');
  const tiles = $('level-grid');
  const title = $('levels-subtitle');
  const subprogress = $('levels-subprogress');
  zoneButtons.replaceChildren();
  chapterList.replaceChildren();
  tiles.replaceChildren();
  $('chapter-complete').hidden = true;

  $('levels-total').textContent = presetText(
    `共 ${countComplete(presetEntries)} / ${presetEntries.length} 关完成`,
    `${countComplete(presetEntries)} / ${presetEntries.length} levels completed`,
    `총 ${countComplete(presetEntries)} / ${presetEntries.length}개 완료`,
  );
  if (!levelZones.some((z) => z.key === selectedZone)) selectedZone = levelZones[0]?.key ?? '';
  const zone = levelZones.find((z) => z.key === selectedZone);
  if (!zone) {
    title.textContent = presetText('暂无关卡', 'No levels available', '레벨이 없습니다');
    $('levels-back').hidden = true;
    chapterList.hidden = true;
    tiles.hidden = true;
    subprogress.textContent = '';
    return;
  }

  for (const row of levelZones) {
    const complete = row.chapters.reduce((n, c) => n + countComplete(c.levels), 0);
    const btn = document.createElement('button');
    btn.type = 'button';
    const allDone = row.count > 0 && complete === row.count;
    btn.textContent = `${allDone ? '✓ ' : ''}${formatZoneName(row)} (${complete}/${row.count})`;
    btn.classList.toggle('is-complete', allDone);
    btn.setAttribute('aria-pressed', String(row.key === zone.key));
    btn.addEventListener('click', () => {
      selectedZone = row.key;
      selectedChapter = null;
      renderLevelBrowser();
    });
    zoneButtons.append(btn);
  }

  const chapter = zone.chapters.find((c) => c.key === selectedChapter);
  $('levels-back').hidden = !chapter;
  chapterList.hidden = !!chapter;
  tiles.hidden = !chapter;
  if (!chapter) {
    title.textContent = formatZoneName(zone);
    subprogress.textContent = presetText('选择章节', 'Choose a chapter', '챕터 선택');
    for (const row of zone.chapters) {
      const done = countComplete(row.levels);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'level-chapter';
      const allDone = row.levels.length > 0 && done === row.levels.length;
      btn.classList.toggle('is-complete', allDone);
      const name = document.createElement('strong');
      name.textContent = `${allDone ? '✦ ' : ''}${formatChapterName(row.name)}`;
      const count = document.createElement('span');
      count.className = 'level-count';
      count.textContent = allDone
        ? presetText('✓ 章节全部完成', '✓ Chapter complete', '✓ 챕터 완료')
        : presetText(
          `${done} / ${row.levels.length} 已完成`,
          `${done} / ${row.levels.length} completed`,
          `${done} / ${row.levels.length} 완료`,
        );
      const meter = document.createElement('span');
      meter.className = 'level-meter';
      const fill = document.createElement('span');
      fill.style.width = `${100 * done / row.levels.length}%`;
      meter.append(fill);
      btn.append(name, count, meter);
      btn.addEventListener('click', () => {
        selectedChapter = row.key;
        renderLevelBrowser();
      });
      chapterList.append(btn);
    }
    return;
  }
  title.textContent = formatChapterName(chapter.name);
  const finished = chapter.levels.length > 0 && countComplete(chapter.levels) === chapter.levels.length;
  subprogress.textContent = `${countComplete(chapter.levels)} / ${chapter.levels.length}`;
  $('chapter-complete').hidden = !finished;
  $('chapter-complete').textContent = finished
    ? presetText('✦ 本章节已全部通关！', '✦ Every level in this chapter is complete!', '✦ 이 챕터의 모든 퍼즐 완료!')
    : '';
  for (const row of chapter.levels) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'level-tile';
    const completed = progress.completed.has(row.key);
    if (completed) btn.classList.add('is-complete');
    if (row.key === current?.presetKey) btn.classList.add('is-current');
    const name = document.createElement('strong');
    const shortTitle = formatLevelShortTitle(row);
    name.textContent = shortTitle;
    name.title = row.level.id;
    const state = document.createElement('small');
    state.textContent = completed
      ? presetText('✓ 已完成', '✓ Complete', '✓ 완료')
      : row.key === progress.recent
        ? presetText('◆ 进行中', '◆ In progress', '◆ 진행 중')
        : presetText('○ 未完成', '○ Not done', '○ 미완료');
    const rating = document.createElement('small');
    rating.className = 'level-difficulty';
    const unrated = unratedLabel(row.level.stars, row.key);
    rating.textContent = unrated ? '☆' : row.level.stars ? `★ ${row.level.stars}` : '☆ 0';
    rating.title = unrated || (row.level.difficulty === row.level.stars
      ? formatDifficultyBadge(row.level.stars, lang) || `${row.level.stars}★`
      : M.difficultyLabel(String(row.level.stars), String(row.level.difficulty)));
    btn.setAttribute('aria-label', `${formatEntryLabel(row)}, ${rating.title}, ${state.textContent}`);
    btn.append(name, rating, state);
    btn.addEventListener('click', () => {
      const index = presetEntries.findIndex((e) => e.key === row.key);
      levelsDialog.close();
      playPreset(index);
    });
    tiles.append(btn);
  }
}

function openLevelBrowser(): void {
  const key = current?.presetKey ?? progress.recent;
  const entry = presetEntries.find((e) => e.key === key);
  if (entry) {
    const location = levelLocation(entry);
    selectedZone = location.zone;
    selectedChapter = `${location.zone}/${location.chapter}`;
  }
  renderLevelBrowser();
  // Do not leave Settings or Generator underneath the level picker on Android.
  if (settingsDialog.open) settingsDialog.close();
  if (generatorDialog.open) generatorDialog.close();
  if (!levelsDialog.open) levelsDialog.showModal();
}

function playPreset(index: number): void {
  const entry = presetEntries[index];
  if (!entry) return;
  if (settingsDialog.open) settingsDialog.close();
  if (generatorDialog.open) generatorDialog.close();
  if (isGenerating()) {
    stopActiveWorkers();
    lastGenAttempt = 0;
    setGeneratingButtons(false);
    genStatus.textContent = '';
  }
  lastGenMode = 'manual';
  const { puzzle, solution, stars, difficulty } = entry.level;
  history.replaceState(null, '', location.pathname + location.search);
  progress.recent = entry.key;
  saveLevelProgress(safeStorage(), progress);
  loadPuzzle(puzzle, Int32Array.from(solution), stars, difficulty, entry.key);
  saveLast({ puzzle, solution, stars, difficulty, hash: '', presetKey: entry.key });
  presetStatusState = { kind: 'playing', key: entry.key };
  refreshPresetUi();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

$('levels-entry').addEventListener('click', openLevelBrowser);
$('preset-open').addEventListener('click', openLevelBrowser);
$('levels-close').addEventListener('click', () => levelsDialog.close());
$('levels-back').addEventListener('click', () => {
  selectedChapter = null;
  renderLevelBrowser();
});
levelsDialog.addEventListener('click', (event) => {
  if (event.target === levelsDialog) levelsDialog.close();
});
// Escape goes up from a level grid to its chapter list before closing the dialog.
levelsDialog.addEventListener('cancel', (event) => {
  if (selectedChapter !== null) {
    event.preventDefault();
    selectedChapter = null;
    renderLevelBrowser();
  }
});
presetPrev.addEventListener('click', () => {
  const target = adjacentPresetIndex(-1);
  if (target >= 0) playPreset(target);
});
presetNext.addEventListener('click', () => {
  const target = adjacentPresetIndex(1);
  if (target >= 0) playPreset(target);
});
async function importLocalPack(input: HTMLInputElement): Promise<void> {
  const file = input.files?.[0];
  if (!file) return;
  try {
    if (file.size > 20 * 1024 * 1024) throw new Error(M.fileTooLarge);
    const pack = parsePresetPack(JSON.parse(await file.text()), file.name.endsWith('.json') ? file.name.slice(0, -5) : file.name);
    await savePersonalPack(pack);
    personalPack = pack;
    rebuildPresetCatalog();
    if (current?.presetKey?.startsWith('personal:') && !presetEntries.some((e) => e.key === current?.presetKey)) {
      current.presetKey = undefined;
    }
    selectedZone = 'custom:personal';
    selectedChapter = null;
    presetStatusState = { kind: 'imported', count: pack.levels.length };
    refreshPresetUi();
  } catch (err) {
    warn(presetText('导入失败：', 'Import failed: ', '가져오기 실패: ') + (err instanceof Error ? err.message : String(err)));
  } finally {
    input.value = '';
  }
}
presetFile.addEventListener('change', () => void importLocalPack(presetFile));

async function initPresets(openOnFirstVisit = false): Promise<void> {
  const fetchPack = async (url: string, fallbackName: string, verifySolutions: boolean): Promise<PresetPack | null> => {
    const response = await fetch(url);
    if (!response.ok) return null;
    return parsePresetPack(await response.json(), fallbackName, { verifySolutions });
  };
  const [bundledRes, betallerRes, lunarLightRes, privateRes, personalRes] = await Promise.allSettled([
    fetchPack('./presets/glimmith.json', 'Sample Levels', false),
    fetchPack('./presets/betaller.json', 'Glimmith', false),
    fetchPack('./presets/lunar-light.json', 'Lunar Light', false),
    fetchPack('./presets/private.json', 'Private Pack', true),
    readPersonalPack().then((imported) => (imported ? parsePresetPack(imported) : null)),
  ]);
  if (bundledRes.status === 'fulfilled') bundledPack = bundledRes.value;
  if (betallerRes.status === 'fulfilled') betallerPack = betallerRes.value;
  if (lunarLightRes.status === 'fulfilled') lunarLightPack = lunarLightRes.value;
  if (privateRes.status === 'fulfilled') privatePack = privateRes.value;
  if (personalRes.status === 'fulfilled') personalPack = personalRes.value;

  rebuildPresetCatalog();
  const officialCount = (betallerPack?.levels.length ?? 0) + (lunarLightPack?.levels.length ?? 0);
  if (officialCount) {
    presetStatusState = { kind: 'ready', count: officialCount };
  } else if (presetEntries.length) {
    presetStatusState = { kind: 'ready', count: presetEntries.length };
  } else {
    // Nothing loaded: either a fetch failed or both packs are missing (HTTP 404).
    presetStatusState = { kind: 'error', detail: presetText('预设关卡不可用', 'Presets unavailable', '프리셋을 불러올 수 없습니다') };
  }
  refreshPresetUi();
  if (current?.presetKey) refreshStatus();
  if (openOnFirstVisit && !current && !isGenerating() && !document.querySelector('dialog[open]')) {
    openLevelBrowser();
  }
}

// -- puzzle screen ----------------------------------------------------------------

function unratedLabel(stars: number, key?: string): string {
  return stars === 0 && key?.startsWith('lunarLight:') ? presetText('未评级', 'Unrated', '미평가') : '';
}

function refreshDifficultyDisplay(stars: number, difficulty: number): void {
  const unrated = unratedLabel(stars, current?.presetKey);
  const starsLabel = unrated ? '☆' : formatStars(stars);
  const badge = unrated || formatDifficultyBadge(stars, lang);
  starsEl.textContent = starsLabel;
  starsEl.title = difficulty === stars
    ? (badge || `${stars}★`)
    : M.difficultyLabel(String(stars), String(difficulty));
  difficultyBadgeEl.textContent = badge;
  difficultyBadgeEl.hidden = !badge;
  difficultyBadgeEl.title = starsEl.title;
  $('goal-stars').textContent = badge ? `${starsLabel} · ${badge}` : M.difficultyLabel(starsLabel, String(difficulty));
}

function loadPuzzle(p: Puzzle, solution: Int32Array, stars: number, difficulty: number, presetKey?: string): void {
  saveClock();
  walkthrough.close(true);
  const ps = new PlayerState(p);
  const key = puzzleKey(p);
  try {
    const saved = localStorage.getItem(key);
    if (saved) ps.deserialize(saved);
  } catch {
    /* ignore */
  }
  // Unsaved hypothetical edits never bleed into the next puzzle.
  hypothesis = null;
  current = { puzzle: p, solution, engine: createEngine(p), ps, key, stars, difficulty, presetKey };
  refreshCurrentPresetUi();
  refreshColorPicker();
  board.setPuzzle(p, ps);
  hideSolution();
  updateHypothesisUi();
  resetHint();
  info.hidden = false;
  refreshDifficultyDisplay(stars, difficulty);
  buildRulesInfo(p);
  buildGoalBar(p, stars);
  const initialComplete = checkCompletion(current.engine, ps).done;
  resetPuzzleTimer(initialComplete);
  refreshStatus();
  if (errorMode.value === 'always') {
    const v = findViolations(p, ps);
    board.errors = v.cells;
    board.errorEdges = v.edges;
    board.requestDraw();
  }
  updateButtons();
  if (!coachSeen()) showCoach();
}

/** Full rule explanations inside the goal dialog. */
const dlcRuleOrder = [
  'replicas', 'calipers', 'anchor', 'balloon', 'balance', 'sectioned', 'submatch',
  'areaAffinity', 'polyominoAffinity', 'etchedPrecision', 'meticulous', 'crossbridge', 'etchedBoxy', 'etchedNonBoxy',
  'pristineBoxy', 'pristineNonBoxy', 'etchedRange', 'pristineRange',
] as const;

function materialBounds(min?: number, max?: number): string {
  if (min === undefined) return '≤ ' + (max ?? '∞');
  if (max === undefined) return '≥ ' + min;
  return min === max ? '= ' + min : min + '–' + max;
}

function glassExamples(kind: typeof dlcRuleOrder[number], p: Puzzle): HTMLCanvasElement[] {
  if (kind === 'crossbridge') return [glassIcon('bridge')];
  if (kind.startsWith('etched')) return [glassIcon('etched')];
  if (kind.startsWith('pristine')) return [glassIcon('plain')];
  if (kind === 'meticulous' || kind === 'sectioned' || kind === 'submatch') return [glassIcon('etched'), glassIcon('plain')];
  const examples = new Map<string, GlassClue>();
  for (const c of p.clues) {
    if (c.type !== kind || !('cell' in c)) continue;
    const { cell, ...mark } = c;
    examples.set(JSON.stringify(mark), c);
    if (examples.size === 4) break;
  }
  return [...examples.values()].map(glassIcon);
}

function buildRulesInfo(p: Puzzle): void {
  rulesInfo.replaceChildren();
  const add = (name: string, text: string, extra?: HTMLElement[]) => {
    const div = document.createElement('div');
    div.className = 'rule';
    const b = document.createElement('b');
    b.textContent = name;
    div.append(b, text, ...(extra ?? []));
    rulesInfo.append(div);
  };
  const kinds = new Set(p.clues.map((c) => c.type));
  if (p.clues.some(c => ['match', 'mismatch', 'mingle', 'gemini', 'delta', 'shapeBank', 'polyomino', 'submatch', 'polyominoAffinity'].includes(c.type))) {
    const convention = document.createElement('p');
    convention.textContent = M.shapeConvention;
    rulesInfo.append(convention);
  }
  if (p.walls?.length) add(M.rule.fixedWalls, M.desc.fixedWalls);
  if (kinds.has('areaNumber')) add(M.rule.areaNumber, M.desc.areaNumber);
  // One explanation per rule kind, even when several cells carry the same clue.
  for (const c of uniqueRuleClues(p.clues)) {
    if (c.type === 'range') {
      const lo = c.min;
      const hi = c.max;
      if (lo !== undefined && hi !== undefined && lo === hi) add(M.rule.precision, M.desc.precision(lo));
      else add(M.rule.range, M.desc.range(lo, hi));
    } else if (c.type === 'shapeBank') {
      const ordered = [...c.shapes].sort((a, b) => shapeSize(a) - shapeSize(b) || shapeName(a).localeCompare(shapeName(b)));
      const iconFill = getTheme() === 'dark' ? '#e7eef9' : '#374151';
      const icons = ordered.map((k) => {
        const el = shapeIcon(k, 9, iconFill);
        el.title = shapeName(k);
        return el;
      });
      add(M.rule.shapeBank, M.desc.shapeBank, icons);
    } else if (c.type === 'rose') {
      add(M.rule.rose, M.desc.rose(ROSE_GLYPHS.slice(0, c.symbolCount).join(' ')));
    } else if (c.type === 'fenceShape') {
      add(M.rule.fenceShape, M.desc.fenceShape);
    } else if (c.type === 'compass') {
      add(M.rule.compass, M.desc.compass);
    } else if (c.type === 'sizeSeparation') {
      add(M.rule.sizeSeparation, M.desc.sizeSeparation);
    } else if (c.type === 'solitude') {
      add(M.rule.solitude, M.desc.solitude);
    } else if (c.type === 'boxy') {
      add(M.rule.boxy, M.desc.boxy);
    } else if (c.type === 'nonBoxy') {
      add(M.rule.nonBoxy, M.desc.nonBoxy);
    } else if (c.type === 'mingle') {
      add(M.rule.mingle, M.desc.mingle);
    } else if (c.type === 'match') {
      add(M.rule.match, M.desc.match);
    } else if (c.type === 'mismatch') {
      add(M.rule.mismatch, M.desc.mismatch);
    } else if (c.type === 'bricky') {
      add(M.rule.bricky, M.desc.bricky);
    } else if (c.type === 'loopy') {
      add(M.rule.loopy, M.desc.loopy);
    } else if (c.type === 'sectioned' || c.type === 'etchedPrecision') {
      add(M.rule[c.type], M.desc[c.type](c.count), glassExamples(c.type, p));
    } else if (c.type === 'pristineRange' || c.type === 'etchedRange') {
      add(M.rule[c.type], M.desc[c.type] + ' ' + materialBounds(c.min, c.max), glassExamples(c.type, p));
    }
  }
  for (const kind of dlcRuleOrder) {
    if (kind === 'sectioned' || kind === 'etchedPrecision' || kind === 'etchedRange' || kind === 'pristineRange') continue;
    if (kinds.has(kind)) add(M.rule[kind], M.desc[kind], glassExamples(kind, p));
  }
  if (kinds.has('polyomino')) add(M.rule.polyomino, M.desc.polyomino);
  if (kinds.has('gemini')) add(M.rule.gemini, M.desc.gemini, [edgeBadgeIcon('gemini', 18)]);
  if (kinds.has('delta')) add(M.rule.delta, M.desc.delta, [edgeBadgeIcon('delta', 18)]);
  if (kinds.has('inequality')) add(M.rule.inequality, M.desc.inequality);
  if (kinds.has('difference')) add(M.rule.difference, M.desc.difference);
  if (kinds.has('palisade')) add(M.rule.palisade, M.desc.palisade);
  if (kinds.has('watchtower')) add(M.rule.watchtower, M.desc.watchtower);
}

/** The goal strip: one short chip per rule so the goal is in view without opening the dialog. */
function buildGoalBar(p: Puzzle, stars: number): void {
  goalBar.replaceChildren();
  const chip = (text: string, extra?: HTMLElement[], cls = ''): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `chip ${cls}`.trim();
    b.title = M.chip.open;
    b.append(text, ...(extra ?? []));
    b.addEventListener('click', openGoal);
    goalBar.append(b);
    return b;
  };
  const unrated = unratedLabel(stars, current?.presetKey);
  const mobileDifficulty = unrated || formatDifficultyBadge(stars, lang);
  const starGlyphSpan = document.createElement('span');
  starGlyphSpan.className = 'star-glyphs';
  starGlyphSpan.textContent = unrated ? '☆' : formatStars(stars);
  const starNodes: HTMLElement[] = [starGlyphSpan];
  if (mobileDifficulty) {
    const diffSpan = document.createElement('span');
    diffSpan.className = 'star-diff-label';
    diffSpan.textContent = mobileDifficulty;
    starNodes.push(diffSpan);
  }
  chip('', starNodes, 'stars');
  // one chip per rule kind, in a fixed order (area first, then shapes, then relations)
  const specs = new Map<string, () => void>();
  for (const c of uniqueRuleClues(p.clues)) {
    if (c.type === 'areaNumber') specs.set('areaNumber', () => chip(M.chip.areaNumber));
    else if (c.type === 'range') {
      const { min, max } = c;
      specs.set('range', () => chip(min !== undefined && min === max ? M.chip.precision(min) : M.chip.range(min, max)));
    } else if (c.type === 'shapeBank') {
      const ordered = [...c.shapes].sort((a, b) => shapeSize(a) - shapeSize(b) || shapeName(a).localeCompare(shapeName(b)));
      const iconFill = getTheme() === 'classic' ? '#374151' : '#f3eee6';
      specs.set('shapeBank', () => chip(M.chip.shapeBank, ordered.map((k) => shapeIcon(k, 6, iconFill, { horizontal: true, maxHeight: 20 }))));
    }
    else if (c.type === 'rose') {
      specs.set('rose', () => chip(M.chip.rose(ROSE_GLYPHS.slice(0, c.symbolCount).join(''))));
    }
    else if (c.type === 'polyomino') specs.set('polyomino', () => chip(M.chip.polyomino));
    else if (c.type === 'gemini') specs.set('gemini', () => chip(M.chip.gemini, [edgeBadgeIcon('gemini', 14)]));
    else if (c.type === 'delta') specs.set('delta', () => chip(M.chip.delta, [edgeBadgeIcon('delta', 14)]));
    else if (c.type === 'fenceShape') specs.set('fenceShape', () => chip(M.chip.fenceShape));
    else if (c.type === 'compass') specs.set('compass', () => chip(M.chip.compass));
    else if (c.type === 'sizeSeparation') specs.set('sizeSeparation', () => chip(M.chip.sizeSeparation));
    else if (c.type === 'solitude') specs.set('solitude', () => chip(M.chip.solitude));
    else if (c.type === 'boxy') specs.set('boxy', () => chip(M.chip.boxy));
    else if (c.type === 'nonBoxy') specs.set('nonBoxy', () => chip(M.chip.nonBoxy));
    else if (c.type === 'inequality') specs.set('inequality', () => chip(M.chip.inequality));
    else if (c.type === 'difference') specs.set('difference', () => chip(M.chip.difference));
    else if (c.type === 'mingle') specs.set('mingle', () => chip(M.chip.mingle));
    else if (c.type === 'match') specs.set('match', () => chip(M.chip.match));
    else if (c.type === 'mismatch') specs.set('mismatch', () => chip(M.chip.mismatch));
    else if (c.type === 'palisade') specs.set('palisade', () => chip(M.chip.palisade));
    else if (c.type === 'bricky') specs.set('bricky', () => chip(M.chip.bricky));
    else if (c.type === 'loopy') specs.set('loopy', () => chip(M.chip.loopy));
    else if (c.type === 'sectioned' || c.type === 'etchedPrecision') specs.set(c.type, () => chip(M.chip[c.type](c.count)));
    else if (c.type === 'etchedRange' || c.type === 'pristineRange') specs.set(c.type, () => chip(M.chip[c.type] + ' ' + materialBounds(c.min, c.max)));
    else if (c.type === 'watchtower') specs.set('watchtower', () => chip(M.chip.watchtower));
  }
  for (const k of ['areaNumber', 'range', 'shapeBank', 'rose', 'solitude', 'polyomino', 'boxy', 'nonBoxy', 'gemini', 'delta', 'inequality', 'difference', 'mingle', 'match', 'mismatch', 'palisade', 'watchtower', 'fenceShape', 'compass', 'bricky', 'loopy', 'sizeSeparation']) specs.get(k)?.();
  const kinds = new Set(p.clues.map(c => c.type));
  for (const kind of dlcRuleOrder) {
    if (kind === 'sectioned' || kind === 'etchedPrecision' || kind === 'pristineRange' || kind === 'etchedRange') specs.get(kind)?.();
    else if (kinds.has(kind)) chip(M.chip[kind]);
  }
  chip('?', [], 'info').setAttribute('aria-label', M.chip.open);
  goalArea.hidden = false;
  board.layout();
}

function openGoal(): void {
  if (!current) return;
  dismissCoach();
  openModal(goalDialog);
}

// -- first-visit note ------------------------------------------------------------

function coachSeen(): boolean {
  try {
    return localStorage.getItem('pbp:coach') === '1';
  } catch {
    return true;
  }
}

function showCoach(): void {
  coach.hidden = false;
}

function dismissCoach(): void {
  if (coach.hidden) return;
  coach.hidden = true;
  try {
    localStorage.setItem('pbp:coach', '1');
  } catch {
    /* ignore */
  }
}
$('coach-ok').addEventListener('click', dismissCoach);

function setStatus(text: string, cls = ''): void {
  statusEl.textContent = text;
  statusEl.className = cls;
}

function refreshStatus(): void {
  if (!current) return;
  const c = checkCompletion(current.engine, current.ps);
  // Winning with either notation completes the other one too. Use the verified
  // player's partition, not the stored solution, and never finalize a hypothesis
  // or an explicit solution reveal.
  if (c.done && !board.reveal && !hypothesis) {
    const labels = c.by === 'borders' ? current.ps.labelsByWalls() : current.ps.labelsByPaint();
    if (current.ps.finishSolvedPartition(labels)) {
      saveMarks();
      board.requestDraw();
    }
  }
  board.setComplete(c.done && !board.reveal && !hypothesis);
  // A hypothesis is a sandbox: it neither finishes nor reopens the timed solve.
  if (!walkthrough.isActive() && !hypothesis) setTimerSolved(c.done && !board.reveal);
  const wasDone = !doneEl.hidden;
  const showDone = c.done && !hypothesis && !walkthrough.isActive();
  doneEl.hidden = !showDone;
  if (wasDone !== showDone) board.layout();
  if (c.done && current.presetKey && !board.reveal && !hypothesis && !revealedLevels.has(current.presetKey)) {
    if (completeLevel(progress, current.presetKey)) {
      saveLevelProgress(safeStorage(), progress);
      refreshCurrentPresetUi();
      // The picker is normally closed during play; only refresh it if visible.
      if (levelsDialog.open) renderLevelBrowser();
    }
  }
  $('done-new').textContent = current.presetKey
    ? presetText('下一关 →', 'Next level →', '다음 레벨 →')
    : M.newWindow;
  $('done-share').textContent = current.presetKey
    ? presetText('查看关卡地图', 'Browse levels', '레벨 선택')
    : M.share;
  // Completing every level in a chapter gets an unmistakable but compact reward.
  const chapterBanner = $('chapter-done');
  chapterBanner.hidden = true;
  if (c.done && current.presetKey && !hypothesis) {
    const entry = presetEntries.find((row) => row.key === current?.presetKey);
    if (entry) {
      const loc = levelLocation(entry);
      const chapter = levelZones.find((z) => z.key === loc.zone)
        ?.chapters.find((ch) => ch.key === `${loc.zone}/${loc.chapter}`);
      if (chapter?.levels.length && countComplete(chapter.levels) === chapter.levels.length) {
        chapterBanner.hidden = false;
        chapterBanner.textContent = presetText(
          '✦ 本章节全部通关！', '✦ Chapter complete!', '✦ 챕터 완료!',
        );
      }
    }
  }
  if (c.done) setStatus(hypothesis
    ? presetText('假设满足规则，可采纳结果', 'Hypothesis is valid · apply to save', '가설이 성립합니다 · 적용하여 저장')
    : M.complete, 'ok');
  else if (c.reason === 'dangling') setStatus(M.dangling);
  else if (c.reason === 'wrong') setStatus(M.wrong);
  else setStatus('');
}

function onChange(): void {
  if (!current) return;
  dismissCoach();
  if (board.reveal) hideSolution();
  resetHint();
  refreshStatus();
  // Inspect the completed marks, not the partial stroke before auto-fill.
  const v = errorMode.value === 'always' ? findViolations(current.puzzle, current.ps) : { cells: new Set<number>(), edges: new Set<number>() };
  board.errors = v.cells;
  board.errorEdges = v.edges;
  board.requestDraw();
  updateButtons();
  if (!hypothesis) saveMarks();
}

function updateButtons(): void {
  for (const id of ['undo', 'redo', 'clear', 'undo-mobile', 'redo-mobile', 'reveal', 'check', 'hint']) $<HTMLButtonElement>(id).disabled = !current;
  if (!current) return;
  const blocked = board.reveal !== null || timerPaused;
  $<HTMLButtonElement>('undo').disabled = !current.ps.canUndo || blocked;
  $<HTMLButtonElement>('redo').disabled = !current.ps.canRedo || blocked;
  $<HTMLButtonElement>('undo-mobile').disabled = !current.ps.canUndo || blocked;
  $<HTMLButtonElement>('redo-mobile').disabled = !current.ps.canRedo || blocked;
  $<HTMLButtonElement>('clear').disabled = current.ps.isEmpty() || blocked;
  $<HTMLButtonElement>('check').disabled = blocked || errorMode.value === 'off';
  $<HTMLButtonElement>('hint').disabled = blocked;
  revealBtn.disabled = hypothesis !== null || timerPaused || walkthrough.isActive();
  $<HTMLButtonElement>('hypothesis').disabled = hypothesis !== null || blocked;
}

// -- wiring --------------------------------------------------------------------------

function conflictMessage(conflict: RuleConflict): string {
  return {
    'gemini-sizeSeparation': M.warnGeminiSizeSep,
    'rose-solitude': M.warnRoseSolitude,
    'etched-boxy-nonboxy': M.warnEtchedBoxyNonBoxy,
    'boxy-etched-nonboxy': M.warnBoxyEtchedNonBoxy,
    'meticulous-needs-replicas': M.warnMeticulousNeedsReplicas,
    'boxy-nonBoxy': M.warnBoxyNonBoxy,
    'solitude-needs-symbols': M.warnSolitudeNeedsSymbols,
    'boxy-needs-size': M.warnBoxyNeedsSize,
    'gemini-mingle': M.warnGeminiMingle,
    'match-mismatch': M.warnMatchMismatch,
    'match-shapes': M.warnMatchShapes,
    'match-needs-size': M.warnMatchNeedsSize,
    'mismatch-gemini': M.warnMismatchGemini,
    'loopy-needs-size': M.warnLoopyNeedsSize,
  }[conflict];
}

const ruleInputs = [...form.querySelectorAll<HTMLInputElement>('#rules input[type="checkbox"]')];
const roseBox = form.querySelector<HTMLInputElement>('#rules input[value="rose"]')!;
function syncRows(): void {
  $('rose-row').hidden = !roseBox.checked;
  const selected = ruleInputs.filter((i) => i.checked).map((i) => i.value as RuleKind);
  for (const input of ruleInputs) {
    const candidate = input.value as RuleKind;
    const conflict = input.checked ? null : pairwiseRuleConflict(selected, candidate);
    input.disabled = conflict !== null;
    const label = input.closest('label');
    if (label) {
      label.classList.toggle('rule-disabled', conflict !== null);
      label.title = conflict ? conflictMessage(conflict) : '';
    }
  }
}
for (const input of ruleInputs) input.addEventListener('change', syncRows);
syncRows();

form.addEventListener('submit', (e) => {
  e.preventDefault();
  generateFromForm();
});

/** Build a window from the form, after the checks that need a word from the user. */
function generateFromForm(): void {
  const o = readOptions();
  if (!o.rules.length) {
    warn(M.warnNoRules);
    return;
  }
  const conflict = ruleConflict(o.rules);
  if (conflict) {
    warn(conflictMessage(conflict));
    return;
  }
  lastGenMode = 'manual';
  if (generatorDialog.open) generatorDialog.close();
  if (settingsDialog.open) settingsDialog.close();
  startGenerate(o, true);
}

/** Keep the chosen size band across worker retries. */
function generateTrueRandom(): void { generateRandom('base'); }
function generateDlcRandom(): void { generateRandom('dlc'); }

function generateRandom(mode: 'base' | 'dlc'): void {
  const num = (id: string) => Number($<HTMLInputElement>(id).value);
  const stars = normalizeStars(num('starLo'), num('starHi'));
  const size = randomSize.value as RandomSize;
  const o = mode === 'dlc'
    ? buildDlcRandomOptions(stars, Math.random, size, false, dlcCycle, 'v4')
    : buildTrueRandomOptions(stars, Math.random, size, false, randomCycle, 'v4');
  if (generatorDialog.open) generatorDialog.close();
  if (settingsDialog.open) settingsDialog.close();
  startGenerate(o, true, mode, size);
}

genRandomBtn.addEventListener('click', generateTrueRandom);
genDlcBtn.addEventListener('click', generateDlcRandom);

$('done-walkthrough').addEventListener('click', () => {
  if (!current || hypothesis || timerPaused) return;
  const c = checkCompletion(current.engine, current.ps);
  if (!c.done) return;
  board.cancelInteraction();
  resetHint();
  board.errors = new Set();
  board.errorEdges = new Set();
  // Freeze before computing the trace, without showing the manual pause overlay.
  stopTimerInterval();
  try {
    walkthrough.open(current.puzzle);
  } finally {
    if (!walkthrough.isActive()) startTimerInterval();
  }
});

// The finished window offers the next one (same settings or another true random, fresh seed) and a share.
$('done-new').addEventListener('click', () => {
  if (current?.presetKey) {
    const nextIdx = adjacentPresetIndex(1);
    if (nextIdx >= 0) playPreset(nextIdx);
    else openLevelBrowser();
    return;
  }
  if (lastGenMode === 'random-dlc') return generateDlcRandom();
  if (lastGenMode === 'random-base') {
    generateTrueRandom();
    return;
  }
  $<HTMLInputElement>('seed').value = '';
  generateFromForm();
});
function buildExportPuzzlePack(cur: Current): { filename: string; pack: PresetPack } {
  const { width, height } = cur.puzzle;
  const seedVal = lastGenSummary?.seed;
  const id = seedVal !== undefined ? `custom-${width}x${height}-${seedVal}` : `custom-${width}x${height}-${Date.now()}`;
  const title = seedVal !== undefined ? `${width}×${height} · #${seedVal}` : `${width}×${height}`;
  const filename = seedVal !== undefined
    ? `pane-by-pane-${width}x${height}-${seedVal}.json`
    : `pane-by-pane-${width}x${height}.json`;
  const pack: PresetPack = {
    version: 1,
    name: `Pane by Pane (${title})`,
    levels: [{
      id,
      title,
      puzzle: cur.puzzle,
      solution: Array.from(cur.solution),
      stars: cur.stars,
      difficulty: cur.difficulty,
    }],
  };
  return { filename, pack };
}

let shareTimer: number | null = null;
$('done-share').addEventListener('click', () => {
  if (!current) return;
  if (current.presetKey) {
    openLevelBrowser();
    return;
  }
  const btn = $<HTMLButtonElement>('done-share');
  try {
    const { filename, pack } = buildExportPuzzlePack(current);
    const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    return;
  }
  btn.textContent = M.copied;
  if (shareTimer !== null) clearTimeout(shareTimer);
  shareTimer = window.setTimeout(() => {
    shareTimer = null;
    btn.textContent = current?.presetKey ? presetText('查看关卡地图', 'Browse levels', '레벨 선택') : M.share;
  }, 1500);
});

$('goal-close').addEventListener('click', () => goalDialog.close());
goalDialog.addEventListener('click', (e) => {
  if (e.target === goalDialog) goalDialog.close();
});
$('undo').addEventListener('click', () => {
  if (!current || board.reveal) return;
  board.cancelInteraction();
  if (current.ps.undo()) onChange();
});
$('redo').addEventListener('click', () => {
  if (!current || board.reveal) return;
  board.cancelInteraction();
  if (current.ps.redo()) onChange();
});
// A single undo/redo action path for desktop header and the fixed mobile toolbar.
$('undo-mobile').addEventListener('click', () => $<HTMLButtonElement>('undo').click());
$('redo-mobile').addEventListener('click', () => $<HTMLButtonElement>('redo').click());
$('clear').addEventListener('click', () => {
  if (!current || board.reveal || current.ps.isEmpty()) return;
  board.cancelInteraction();
  current.ps.clear();
  onChange();
  if (settingsDialog.open) settingsDialog.close();
});
const colorPickerEl = $('color-picker');

function buildColorPicker(): void {
  colorPickerEl.replaceChildren();
  const autoBtn = document.createElement('button');
  autoBtn.type = 'button';
  autoBtn.className = 'color-swatch color-swatch-auto';
  autoBtn.dataset.hue = 'auto';
  autoBtn.title = M.autoColorTitle;
  autoBtn.setAttribute('aria-label', M.autoColorTitle);
  autoBtn.textContent = 'A';
  autoBtn.addEventListener('click', () => selectPaintHue(null));
  colorPickerEl.appendChild(autoBtn);

  HUES.forEach((hue, index) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'color-swatch';
    btn.dataset.hue = String(index);
    const keyHint = index === 9 ? '0' : String(index + 1);
    const label = `${M.hueNames[index] ?? `#${index + 1}`} (${keyHint})`;
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.style.setProperty('--swatch-color', hue);
    btn.addEventListener('click', () => selectPaintHue(index));
    colorPickerEl.appendChild(btn);
  });
  refreshColorPicker();
}

function selectPaintHue(hue: number | null): void {
  board.selectedHue = hue;
  refreshColorPicker();
}

function refreshColorPicker(): void {
  const pal = boardPalette(getTheme());
  const buttons = colorPickerEl.querySelectorAll<HTMLButtonElement>('.color-swatch');
  for (const btn of buttons) {
    const raw = btn.dataset.hue;
    if (raw === 'auto') {
      const active = board.selectedHue === null;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
      btn.textContent = active ? '✓' : 'A';
    } else {
      const idx = Number(raw);
      btn.style.setProperty('--swatch-color', tintedPane(HUES[idx] ?? HUES[0], pal));
      const active = board.selectedHue === idx;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
      btn.textContent = active ? '✓' : '';
    }
  }
}

buildColorPicker();

$('hypothesis').addEventListener('click', () => {
  if (!current || hypothesis || board.reveal) return;
  board.cancelInteraction();
  hypothesis = { key: current.key, checkpoint: current.ps.checkpoint() };
  resetHint();
  updateHypothesisUi();
  updateButtons();
  refreshStatus();
});
$('hypothesis-commit').addEventListener('click', () => {
  if (!current || !hypothesis || current.key !== hypothesis.key) return;
  board.cancelInteraction();
  current.ps.commitFrom(hypothesis.checkpoint);
  hypothesis = null;
  updateHypothesisUi();
  onChange(); // Only now do autosave and completion accounting.
});
$('hypothesis-discard').addEventListener('click', () => {
  if (!current || !hypothesis || current.key !== hypothesis.key) return;
  board.cancelInteraction();
  current.ps.rollbackTo(hypothesis.checkpoint);
  hypothesis = null;
  updateHypothesisUi();
  onChange();
});
$('check').addEventListener('click', () => {
  if (!current || board.reveal || errorMode.value === 'off') return;
  const v = findViolations(current.puzzle, current.ps);
  board.errors = v.cells;
  board.errorEdges = v.edges;
  board.requestDraw();
  setStatus(M.checkResult(v.cells.size, v.edges.size));
});
errorMode.addEventListener('change', () => {
  try { localStorage.setItem(ERROR_MODE_KEY, errorMode.value); } catch { /* ignore */ }
  // Only the error marks change. The full onChange() would also close a
  // solution reveal or a walkthrough frame (both use board.reveal).
  if (current && !board.reveal) {
    const v = errorMode.value === 'always' ? findViolations(current.puzzle, current.ps) : { cells: new Set<number>(), edges: new Set<number>() };
    board.errors = v.cells;
    board.errorEdges = v.edges;
    board.requestDraw();
  }
  updateButtons();
});
// Hints come in stages: where to look → what follows and why → apply it.
const hintBtn = $<HTMLButtonElement>('hint');
function resetHint(): void {
  board.hint = null;
  board.hintStage = 1;
  hintBtn.textContent = M.hint;
}
hintBtn.addEventListener('click', () => {
  if (!current) return;
  const h = board.hint;
  if (h?.kind === 'step' && board.hintStage === 1) {
    board.hintStage = 2;
    board.requestDraw();
    setStatus(h.reason);
    hintBtn.textContent = M.hintApply;
    return;
  }
  if (h?.kind === 'step' && board.hintStage === 2) {
    board.cancelInteraction();
    const ps = current.ps;
    ps.beginChange();
    if (h.value === 'wall') ps.setEdge(h.edge, WALL);
    else {
      const g = ps.grid;
      const a = g.edgeA[h.edge];
      const b = g.edgeB[h.edge];
      const from = h.focus === a ? b : a;
      const id = ps.paint[from] || ps.newRegion(from);
      if (ps.paint[h.focus] !== id) ps.extend(h.focus, id);
    }
    onChange();
    return;
  }
  const next = nextHint(current.engine, current.ps, current.solution, board.angle);
  if (!next) {
    resetHint();
    board.requestDraw();
    setStatus(checkCompletion(current.engine, current.ps).done ? M.hintDone : M.hintNone);
    return;
  }
  board.hint = next;
  board.hintStage = 1;
  board.requestDraw();
  if (next.kind === 'mistake') {
    setStatus(next.edge >= 0 ? M.mistakeWall : next.cells.length ? M.mistakeCells : M.mistakeOther);
    hintBtn.textContent = M.hint;
    return;
  }
  setStatus(next.where);
  hintBtn.textContent = M.hintMore;
});
function showSolution(): void {
  if (!current) return;
  board.cancelInteraction();
  if (current.presetKey) revealedLevels.add(current.presetKey);
  board.reveal = solutionView(current.puzzle, current.solution);
  board.setComplete(false);
  resetHint();
  board.errors = new Set();
  board.errorEdges = new Set();
  board.requestDraw();
  revealBtn.textContent = M.hideSolution;
  updateButtons();
  setStatus(M.revealing);
}

function hideSolution(): void {
  board.reveal = null;
  revealBtn.textContent = M.reveal;
  updateButtons();
}

revealBtn.addEventListener('click', () => {
  if (!current) return;
  if (settingsDialog.open) settingsDialog.close();
  if (board.reveal) {
    hideSolution();
    onChange();
    return;
  }
  openModal(revealDialog);
});
$('reveal-cancel').addEventListener('click', () => revealDialog.close());
$('reveal-confirm').addEventListener('click', () => {
  revealDialog.close();
  showSolution();
});
revealDialog.addEventListener('click', (e) => {
  if (e.target === revealDialog) revealDialog.close();
});

document.addEventListener('keydown', (e) => {
  if (!current || timerPaused) return;
  const target = e.target as HTMLElement | null;
  const isEditable = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable));
  const hasDialog = Boolean(document.querySelector('dialog[open]'));
  const key = e.key.toLowerCase();
  const code = e.code;
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (key === 'r' || code === 'KeyR')) {
    if (!isEditable) e.preventDefault();
    if (!isEditable && !hasDialog && !board.reveal && !current.ps.isEmpty()) {
      board.cancelInteraction();
      current.ps.clear();
      onChange();
    }
    return;
  }
  if (!isEditable && !hasDialog && walkthrough.isActive() && walkthrough.handleKeyDown(e)) return;
  if (isEditable || hasDialog || board.reveal) return;
  if ((e.metaKey || e.ctrlKey) && !e.altKey && (key === 'z' || code === 'KeyZ')) {
    e.preventDefault();
    board.cancelInteraction();
    if (e.shiftKey) {
      if (current.ps.redo()) onChange();
    } else if (current.ps.undo()) onChange();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (key === 'y' || code === 'KeyY')) {
    e.preventDefault();
    board.cancelInteraction();
    if (current.ps.redo()) onChange();
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if ((e.key >= '1' && e.key <= '9') || (code >= 'Digit1' && code <= 'Digit9')) {
    const digit = e.key >= '1' && e.key <= '9' ? Number(e.key) : Number(code.slice(5));
    const idx = digit - 1;
    if (idx < HUES.length) {
      e.preventDefault();
      selectPaintHue(idx);
    }
  } else if ((e.key === '0' || code === 'Digit0') && HUES.length >= 10) {
    e.preventDefault();
    selectPaintHue(9);
  } else if (e.key === '`' || code === 'Backquote') {
    e.preventDefault();
    selectPaintHue(null);
  }
});

// Safari pinch-zoom gesture events and double-tap zoom anywhere on the page.
for (const t of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(t, (e) => e.preventDefault(), { passive: false });
document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });

// -- Android hardware Back / modal navigation --------------------------------------------

/** Return true when an in-app back action was consumed. */
function navigateBack(): boolean {
  const dialogs = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')];
  // A warning can appear over Settings. The focused modal is the topmost one
  // even when its element occurs earlier in the document than Settings.
  const active = document.activeElement;
  const focusedDialog = dialogs.find((dialog) => active !== null && dialog.contains(active));
  const opened = focusedDialog ?? dialogs.at(-1) ?? null;
  const action = chooseBackAction(opened?.id ?? null, selectedChapter !== null, !coach.hidden);
  if (action === 'chapter') {
    selectedChapter = null;
    renderLevelBrowser();
  } else if (action === 'dialog') {
    opened?.close();
  } else if (action === 'coach') {
    dismissCoach();
  } else {
    return false;
  }
  return true;
}

// No native plugin is loaded in browsers; Capacitor injects its bridge in Android.
installAndroidBack(navigateBack, (window as Window & { Capacitor?: CapacitorBridge }).Capacitor);

// -- boot ---------------------------------------------------------------------------------

// Synchronize all localized chrome before the first async fetch resolves.
refreshPresetUi();

function openLink(opts: GenerateOptions): void {
  cancelGeneration();
  lastGenMode = 'manual';
  writeOptions(opts);
  const encoded = new URLSearchParams(location.hash.slice(1)).get('board');
  if (encoded !== null) {
    try {
      const level = decodeBoard(encoded, opts.width, opts.height);
      loadPuzzle(level.puzzle, Int32Array.from(level.solution), level.stars, level.difficulty);
      lastGenSummary = { seed: opts.seed! };
      genStatus.textContent = M.seed + ' ' + opts.seed;
      saveLast({ ...level, hash: location.hash });
      return;
    } catch {
      warn(presetText('分享的谜题无效。', 'Invalid shared puzzle.', '공유된 퍼즐이 올바르지 않습니다.'));
      return;
    }
  }
  startGenerate(opts);
}

window.addEventListener('hashchange', () => {
  const opts = optionsFromHash();
  if (!opts) return;
  if (levelsDialog.open) levelsDialog.close();
  openLink(opts);
});

const fromHash = optionsFromHash();
const last = loadLast();
let restoredBoot = false;
if (last && (!fromHash || last.hash === location.hash)) {
  try {
    if (!fromHash && typeof last.hash === 'string' && last.hash.startsWith('#')) {
      history.replaceState(null, '', last.hash);
    }
    const opts = fromHash ?? optionsFromHash();
    if (opts) writeOptions(opts);
    loadPuzzle(...restoredPuzzleArgs(last));
    if (opts?.seed !== undefined) {
      lastGenSummary = { seed: opts.seed };
      genStatus.textContent = `${M.seed} ${opts.seed}`;
    }
    restoredBoot = true;
  } catch {
    try { localStorage.removeItem('pbp:last'); } catch { /* ignore */ }
  }
}
if (!restoredBoot && fromHash) {
  openLink(fromHash);
  restoredBoot = true;
}
if (!restoredBoot) {
  // First launch opens the built-in level catalogue rather than generating a random puzzle.
  const intro: GenerateOptions = { width: 7, height: 7, rules: ['shapeBank'], minSize: 2, maxSize: 6, stars: [3, 4], seed: 125, mask: 'symmetric', walls: true, roseSymbols: 2, attempts: 300 };
  writeOptions(intro);
}
updateButtons();
void initPresets(!restoredBoot);
