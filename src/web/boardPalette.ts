import type { Theme } from './theme.ts';

/** Canvas does not inherit CSS text/line colours: provide a complete drawing palette.
 * Keep these values in one place so themes can be checked without a browser/canvas. */
export interface BoardPalette {
  clearGlass: string;
  lead: string;
  leadHighlight: string;
  initialWall: string;
  playerWall: string;
  ink: string;
  inkHalo: string;
  undecided: string;
  emptySheen: string;
  areaHighlight: string;
  markerFill: string;
  markerOutline: string;
  markerInk: string;
  towerFill: string;
  towerOutline: string;
  towerInk: string;
  counterFill: string;
  counterInk: string;
  palisadeGuide: string;
  polyFill: string;
  polyBorder: string;
  paintTint: string;
  paintTintAmount: number;
  paintHighlightCenter: number;
  paintHighlightMid: number;
}

const classic: BoardPalette = {
  clearGlass: '#e6dfd0',
  lead: '#30262a',
  leadHighlight: 'rgba(246,209,145,0.22)',
  initialWall: '#111111',
  playerWall: '#1a1a1a',
  ink: '#201b1a',
  inkHalo: 'rgba(255,255,255,0.55)',
  undecided: 'rgba(30,25,40,0.28)',
  emptySheen: 'rgba(255,245,217,0.52)',
  areaHighlight: 'rgba(255,255,255,0.35)',
  markerFill: '#fbf7ef',
  markerOutline: '#1d1c21',
  markerInk: '#17161a',
  towerFill: '#2b2733',
  towerOutline: '#fbf7ef',
  towerInk: '#fbf7ef',
  counterFill: 'rgba(28,28,33,0.88)',
  counterInk: '#fbf7ef',
  palisadeGuide: 'rgba(23,22,26,0.28)',
  polyFill: '#9b7b4c',
  polyBorder: '#2a1e12',
  paintTint: '#17263d',
  paintTintAmount: 0,
  paintHighlightCenter: 0.3,
  paintHighlightMid: 0.08,
};

const modern: BoardPalette = {
  ...classic,
  clearGlass: '#dfe9f8',
  lead: '#202e46',
  initialWall: '#111111',
  playerWall: '#1a1a1a',
  ink: '#172b44',
  leadHighlight: 'rgba(255,255,255,0.35)',
  emptySheen: 'rgba(255,255,255,0.64)',
  markerOutline: '#202e46',
  markerInk: '#172b44',
  polyFill: '#8d7350',
  polyBorder: '#1f2937',
  undecided: 'rgba(33,49,76,0.3)',
};

const dark: BoardPalette = {
  ...classic,
  // Empty cells are dark glass, not blue-grey paper with a white sheen.
  clearGlass: '#203047',
  lead: '#b6c7df',
  leadHighlight: 'rgba(255,255,255,0.45)',
  initialWall: '#b8cae3',
  playerWall: '#dce8f8',
  ink: '#f0f5ff',
  inkHalo: 'rgba(10,20,35,0.8)',
  undecided: 'rgba(198,218,247,0.34)',
  emptySheen: 'rgba(166,202,248,0.1)',
  areaHighlight: 'rgba(184,214,255,0.2)',
  markerFill: '#1c3049',
  markerOutline: '#b6c7df',
  markerInk: '#f0f5ff',
  towerFill: '#1c3049',
  towerOutline: '#b6c7df',
  towerInk: '#f0f5ff',
  counterFill: 'rgba(11,22,37,0.94)',
  counterInk: '#f0f5ff',
  palisadeGuide: 'rgba(222,236,255,0.38)',
  polyFill: '#dfd1b3',
  polyBorder: '#162032',
  // Keep coloured regions jewel-toned while making all clue ink readable.
  paintTint: '#15243a',
  paintTintAmount: 0.60,
  paintHighlightCenter: 0.09,
  paintHighlightMid: 0.03,
};

export function boardPalette(theme: Theme): BoardPalette {
  return theme === 'dark' ? dark : theme === 'modern' ? modern : classic;
}

/** Blend a six-digit hex glass colour without losing the hex format that
 * completion lighting and colour enrichment use elsewhere in the renderer. */
export function tintedPane(hue: string, palette: BoardPalette): string {
  if (palette.paintTintAmount <= 0) return hue;
  const amount = palette === dark && hue === '#5d8fe6' ? 0.31 : palette.paintTintAmount;
  const hex = (index: number): string => {
    const from = parseInt(hue.slice(index, index + 2), 16);
    const toward = parseInt(palette.paintTint.slice(index, index + 2), 16);
    return Math.round(from + (toward - from) * amount).toString(16).padStart(2, '0');
  };
  return `#${hex(1)}${hex(3)}${hex(5)}`;
}
