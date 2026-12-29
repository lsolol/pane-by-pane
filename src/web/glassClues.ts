import { parseKey, type ShapeKey } from '../engine/shape.ts';
import type { Clue } from '../engine/types.ts';

export type GlassClue = Extract<
  Clue,
  { type: 'replicas' | 'calipers' | 'anchor' | 'balloon' | 'balance' | 'areaAffinity' | 'polyominoAffinity' }
>;
type Canvas = CanvasRenderingContext2D;

/** Shared by the playing surface, the guide and rule previews. */
export function paintEtching(ctx: Canvas, x: number, y: number, s: number, dark: boolean): void {
  ctx.fillStyle = dark ? 'rgba(8,10,18,0.28)' : 'rgba(22,18,32,0.16)';
  ctx.fillRect(x, y, s, s);
  ctx.strokeStyle = dark ? 'rgba(225,220,255,0.20)' : 'rgba(20,16,28,0.20)';
  ctx.lineWidth = Math.max(0.85, s * 0.025);
  const swirls: [number, number, number][] = [
    [0.26, 0.3, 0.14],
    [0.74, 0.28, 0.12],
    [0.3, 0.74, 0.12],
    [0.72, 0.7, 0.15],
  ];
  for (const [fx, fy, fr] of swirls) {
    const sx = x + fx * s,
      sy = y + fy * s,
      sr = fr * s;
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 1.55);
    ctx.arc(sx, sy, sr * 0.52, Math.PI * 1.55, Math.PI * 0.25, true);
    ctx.stroke();
  }
}

export function paintGlassClue(
  ctx: Canvas,
  cx: number,
  cy: number,
  size: number,
  clue: GlassClue,
  rotation = 0
) {
  // Anchors and balloons rotate with the glass. Other marks stay upright.
  if (clue.type === 'anchor') return anchorTile(ctx, cx, cy, size, clue.side);
  if (clue.type === 'balloon') return balloonTile(ctx, cx, cy, size, clue.side);
  if (rotation) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((-rotation * Math.PI) / 180);
    ctx.translate(-cx, -cy);
  }
  switch (clue.type) {
    case 'replicas':
      replicaTile(ctx, cx, cy, size, clue.symbol);
      break;
    case 'calipers':
      caliperTile(ctx, cx, cy, size, clue.aspect, rotation);
      break;
    case 'balance':
      balanceTile(ctx, cx, cy, size, clue.lean);
      break;
    case 'areaAffinity':
      areaAffinityTile(ctx, cx, cy, size, clue.material, clue.value);
      break;
    case 'polyominoAffinity':
      polyAffinityTile(ctx, cx, cy, size, clue.material, clue.shape);
      break;
  }
  if (rotation) ctx.restore();
}

export function crossbridgeVertex(
  ctx: Canvas,
  px: number,
  py: number,
  size: number,
  pair: 'main' | 'anti'
): void {
  const r = size * 0.28;
  ctx.save();
  ctx.translate(px, py);
  if (pair === 'anti') ctx.rotate(Math.PI / 2);
  // Smooth curved diagonal lead-came corner bridge matching official ss_4.jpg & thumb_crossbridges.png
  const drawArc = (stroke: string, lw: number) => {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.quadraticCurveTo(0, 0, r, 0);
    ctx.moveTo(0, r);
    ctx.quadraticCurveTo(0, 0, -r, 0);
    ctx.stroke();
  };
  drawArc('#f5f0e6', Math.max(4, size * 0.1));
  drawArc('#1e2228', Math.max(2, size * 0.055));
  ctx.restore();
}

function replicaTile(ctx: Canvas, cx: number, cy: number, size: number, symbol: number): void {
  const r = size * 0.34;
  const letter = String.fromCharCode(65 + (symbol % 26));
  const accents = ['#a8342a', '#2e4a38', '#6b4480', '#38588f', '#9a6220', '#2b7a78'];
  const accent = accents[symbol % accents.length];
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.85, cy - r);
  ctx.lineTo(cx + r * 0.42, cy - r);
  ctx.lineTo(cx + r * 0.85, cy - r * 0.57);
  ctx.lineTo(cx + r * 0.85, cy + r);
  ctx.lineTo(cx - r * 0.85, cy + r);
  ctx.closePath();
  ctx.fillStyle = '#f7efe0';
  ctx.fill();
  ctx.strokeStyle = '#2e261f';
  ctx.lineWidth = Math.max(1.4, size * 0.042);
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx + r * 0.42, cy - r);
  ctx.lineTo(cx + r * 0.42, cy - r * 0.57);
  ctx.lineTo(cx + r * 0.85, cy - r * 0.57);
  ctx.fillStyle = '#e2d4b8';
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(cx - r * 0.54, cy, Math.max(1.5, r * 0.14), 0, Math.PI * 2);
  ctx.arc(cx + r * 0.54, cy, Math.max(1.5, r * 0.14), 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#2e261f';
  ctx.font = `700 ${Math.round(size * 0.36)}px Georgia, serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(letter, cx, cy + size * 0.02);
  ctx.restore();
}

function caliperTile(
  ctx: Canvas,
  cx: number,
  cy: number,
  size: number,
  aspect: 'tall' | 'wide' | 'equal',
  rotation: number
): void {
  const shift = (rotation / 90) & 3;
  const eff = aspect === 'equal' ? 'equal' : shift % 2 === 1 ? (aspect === 'tall' ? 'wide' : 'tall') : aspect;
  const s = size * 0.34;
  const vw = eff === 'tall' ? s * 0.34 : eff === 'wide' ? s * 0.3 : s * 0.32;
  const vx = eff === 'wide' ? s * 0.98 : eff === 'tall' ? s * 0.55 : s * 0.82;
  const vy = eff === 'tall' ? s * 1.02 : eff === 'wide' ? s * 0.55 : s * 0.82;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.beginPath();
  ctx.moveTo(-vw, -vy);
  ctx.lineTo(vw, -vy);
  ctx.lineTo(vw * 0.62, -vy * 0.72);
  ctx.lineTo(vw * 0.62, -vw * 0.62);
  ctx.lineTo(vx * 0.72, -vw * 0.62);
  ctx.lineTo(vx, -vw);
  ctx.lineTo(vx, vw);
  ctx.lineTo(vx * 0.72, vw * 0.62);
  ctx.lineTo(vw * 0.62, vw * 0.62);
  ctx.lineTo(vw * 0.62, vy * 0.72);
  ctx.lineTo(vw, vy);
  ctx.lineTo(-vw, vy);
  ctx.lineTo(-vw * 0.62, vy * 0.72);
  ctx.lineTo(-vw * 0.62, vw * 0.62);
  ctx.lineTo(-vx * 0.72, vw * 0.62);
  ctx.lineTo(-vx, vw);
  ctx.lineTo(-vx, -vw);
  ctx.lineTo(-vx * 0.72, -vw * 0.62);
  ctx.lineTo(-vw * 0.62, -vw * 0.62);
  ctx.lineTo(-vw * 0.62, -vy * 0.72);
  ctx.closePath();
  ctx.fillStyle = '#1b1c20';
  ctx.strokeStyle = '#f5f0e6';
  ctx.lineWidth = Math.max(1.5, size * 0.045);
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.fill();
  ctx.restore();
}

function anchorTile(
  ctx: Canvas,
  cx: number,
  cy: number,
  size: number,
  side: 'up' | 'right' | 'down' | 'left'
): void {
  const angle = side === 'down' ? 0 : side === 'left' ? Math.PI / 2 : side === 'up' ? Math.PI : -Math.PI / 2;
  const u = size * 0.022;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const draw = (stroke: string, lw: number) => {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.arc(0, -10.5 * u, 3.2 * u, 0, Math.PI * 2);
    ctx.moveTo(0, -7 * u);
    ctx.lineTo(0, 10 * u);
    ctx.moveTo(-6 * u, -4 * u);
    ctx.lineTo(6 * u, -4 * u);
    ctx.moveTo(-10 * u, 4 * u);
    ctx.bezierCurveTo(-10 * u, 11 * u, -4 * u, 13 * u, 0, 13 * u);
    ctx.bezierCurveTo(4 * u, 13 * u, 10 * u, 11 * u, 10 * u, 4 * u);
    ctx.moveTo(-12.5 * u, 5.5 * u);
    ctx.lineTo(-10 * u, 1.5 * u);
    ctx.lineTo(-6.5 * u, 4.5 * u);
    ctx.moveTo(12.5 * u, 5.5 * u);
    ctx.lineTo(10 * u, 1.5 * u);
    ctx.lineTo(6.5 * u, 4.5 * u);
    ctx.stroke();
  };
  draw('#f5f0e6', Math.max(3.6, 4.4 * u));
  draw('#1e2228', Math.max(1.8, 2.3 * u));
  ctx.restore();
}

function balloonTile(
  ctx: Canvas,
  cx: number,
  cy: number,
  size: number,
  side: 'up' | 'right' | 'down' | 'left'
): void {
  const angle = side === 'up' ? 0 : side === 'right' ? Math.PI / 2 : side === 'down' ? Math.PI : -Math.PI / 2;
  const u = size * 0.022;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(0, -14 * u);
  ctx.bezierCurveTo(-7.5 * u, -14 * u, -11 * u, -8.5 * u, -11 * u, -3 * u);
  ctx.bezierCurveTo(-11 * u, 3 * u, -5.5 * u, 7 * u, -3 * u, 8.5 * u);
  ctx.lineTo(3 * u, 8.5 * u);
  ctx.bezierCurveTo(5.5 * u, 7 * u, 11 * u, 3 * u, 11 * u, -3 * u);
  ctx.bezierCurveTo(11 * u, -8.5 * u, 7.5 * u, -14 * u, 0, -14 * u);
  ctx.closePath();
  ctx.fillStyle = '#f7f4ec';
  ctx.fill();
  ctx.strokeStyle = '#1e2228';
  ctx.lineWidth = Math.max(1.5, 2.1 * u);
  ctx.stroke();
  ctx.lineWidth = Math.max(0.9, 1.3 * u);
  ctx.beginPath();
  ctx.moveTo(0, -14 * u);
  ctx.bezierCurveTo(-3.8 * u, -8 * u, -3.8 * u, 3 * u, -2 * u, 8.5 * u);
  ctx.moveTo(0, -14 * u);
  ctx.bezierCurveTo(3.8 * u, -8 * u, 3.8 * u, 3 * u, 2 * u, 8.5 * u);
  ctx.moveTo(-2.5 * u, 8.5 * u);
  ctx.lineTo(-2 * u, 12 * u);
  ctx.lineTo(2 * u, 12 * u);
  ctx.lineTo(2.5 * u, 8.5 * u);
  ctx.stroke();
  ctx.fillStyle = '#1e2228';
  ctx.fillRect(-3 * u, 11.8 * u, 6 * u, 4 * u);
  ctx.restore();
}

function balanceTile(
  ctx: Canvas,
  cx: number,
  cy: number,
  size: number,
  lean: 'equal' | 'etched' | 'pristine'
): void {
  const r = size * 0.29;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = lean === 'etched' ? '#3a3d45' : '#f7f4ec';
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  if (lean === 'equal') {
    ctx.fillStyle = '#3a3d45';
    ctx.fillRect(cx, cy - r, r, r * 2);
  } else if (lean === 'pristine') {
    ctx.fillStyle = '#3a3d45';
    ctx.fillRect(cx + r * 0.42, cy - r, r, r * 2);
  } else {
    ctx.fillStyle = '#f7f4ec';
    ctx.fillRect(cx - r, cy - r, r * 0.58, r * 2);
  }
  if (lean !== 'pristine') {
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = Math.max(0.9, r * 0.09);
    ctx.beginPath();
    ctx.arc(cx + r * 0.42, cy - r * 0.22, r * 0.2, 0, Math.PI * 1.5);
    ctx.moveTo(cx + r * 0.55, cy + r * 0.3);
    ctx.arc(cx + r * 0.38, cy + r * 0.3, r * 0.17, 0, Math.PI * 1.5);
    ctx.stroke();
  }
  ctx.restore();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.strokeStyle = '#1e2228';
  ctx.lineWidth = Math.max(1.6, size * 0.045);
  ctx.stroke();
}

function areaAffinityTile(
  ctx: Canvas,
  cx: number,
  cy: number,
  size: number,
  material: 'etched' | 'pristine',
  value: number
): void {
  const r = size * 0.3;
  const dark = material === 'etched';
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = dark ? '#2e3138' : '#f7f4ec';
  ctx.fill();
  ctx.strokeStyle = dark ? '#f5f0e6' : '#1e2228';
  ctx.lineWidth = Math.max(1.6, size * 0.045);
  ctx.stroke();
  ctx.fillStyle = dark ? '#f7f4ec' : '#1e2228';
  ctx.font = `700 ${Math.round(size * 0.34)}px Georgia, serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(value), cx, cy + size * 0.015);
  ctx.restore();
}

function polyAffinityTile(
  ctx: Canvas,
  cx: number,
  cy: number,
  size: number,
  material: 'etched' | 'pristine',
  shapeKey: ShapeKey
): void {
  const dark = material === 'etched';
  const cells = parseKey(shapeKey);
  const maxX = Math.max(...cells.map((c) => c[0]));
  const maxY = Math.max(...cells.map((c) => c[1]));
  const step = Math.min(size * 0.16, (size * 0.56) / Math.max(maxX + 1, maxY + 1));
  const pw = (maxX + 1) * step,
    ph = (maxY + 1) * step;
  const padX = Math.max(4, step * 0.65),
    padY = Math.max(4, step * 0.65);
  ctx.save();
  const bx = cx - pw / 2 - padX,
    by = cy - ph / 2 - padY;
  const bw = pw + padX * 2,
    bh = ph + padY * 2;
  const rad = Math.min(bw, bh) * 0.45;
  ctx.beginPath();
  ctx.roundRect(bx, by, bw, bh, rad);
  ctx.fillStyle = dark ? '#2e3138' : '#f7f4ec';
  ctx.fill();
  ctx.strokeStyle = dark ? '#f5f0e6' : '#1e2228';
  ctx.lineWidth = Math.max(1.4, size * 0.04);
  ctx.stroke();
  ctx.strokeStyle = dark ? '#f5f0e6' : '#2e3138';
  ctx.lineWidth = Math.max(1, step * 0.15);
  for (const [qx, qy] of cells) {
    const sx = cx - pw / 2 + qx * step + step * 0.08;
    const sy = cy - ph / 2 + qy * step + step * 0.08;
    ctx.strokeRect(sx, sy, step * 0.84, step * 0.84);
  }
  ctx.restore();
}

export function glassIcon(clue: GlassClue | 'bridge' | 'etched' | 'plain'): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 96;
  canvas.className = 'rule-glass-icon';
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d')!;
  ctx.scale(3, 3);
  if (clue === 'bridge') crossbridgeVertex(ctx, 16, 16, 42, 'main');
  else if (clue === 'etched') paintEtching(ctx, 0, 0, 32, false);
  else if (clue !== 'plain') paintGlassClue(ctx, 16, 16, 35, clue);
  return canvas;
}
