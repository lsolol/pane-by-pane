import { parsePresetPack, type PresetLevel } from '../presets.ts';

// A timed generator can pick a different winner for the same seed.
// Keep the selected puzzle in the fragment alongside the legacy options.
export function encodeBoard(level: Pick<PresetLevel, 'puzzle' | 'solution' | 'stars' | 'difficulty'>): string {
  const bytes = new TextEncoder().encode(JSON.stringify(level));
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function decodeBoard(encoded: string, width: number, height: number): PresetLevel {
  if (encoded.length > 200_000) throw new Error('Shared puzzle too large');
  const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  const data = JSON.parse(new TextDecoder().decode(bytes));
  const level = parsePresetPack([data]).levels[0];
  if (level.puzzle.width !== width || level.puzzle.height !== height) throw new Error('Board size mismatch');
  return level;
}
