import { parseKey, type ShapeKey } from '../engine/shape.ts';
import type { Clue } from '../engine/types.ts';

export type GlassClue = Extract<
  Clue,
  { type: 'replicas' | 'calipers' | 'anchor' | 'balloon' | 'balance' | 'areaAffinity' | 'polyominoAffinity' }
>;
type Canvas = CanvasRenderingContext2D;

// Bound the backing-store memory while zooming through different cell sizes.
const etchedTiles = new Map<string, HTMLCanvasElement>();
export function paintEtching(ctx: Canvas, x: number, y: number, s: number, dark: boolean): void {
  if (typeof document === 'undefined') return drawEtching(ctx, x, y, s, dark);
  const m = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
  const transformScale = m ? Math.hypot(m.a, m.b) : 1;
  const scale = Math.min(4, Math.max(globalThis.devicePixelRatio || 1, transformScale));
  const size = Math.max(1, Math.round(s));
  const px = Math.max(1, Math.round(size * scale));
  const key = `${dark ? 'dark' : 'light'}:${px}`;
  let tile = etchedTiles.get(key);
  if (!tile) {
    tile = document.createElement('canvas');
    tile.width = tile.height = px;
    const surface = tile.getContext('2d');
    if (!surface) return drawEtching(ctx, x, y, s, dark);
    surface.scale(px / size, px / size);
    drawEtching(surface, 0, 0, size, dark);
    if (etchedTiles.size >= 8) etchedTiles.delete(etchedTiles.keys().next().value!);
    etchedTiles.set(key, tile);
  }
  ctx.drawImage(tile, x, y, s, s);
}

export function paintGlassClue(
  ctx: Canvas,
  cx: number,
  cy: number,
  size: number,
  clue: GlassClue,
  rotation = 0,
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
      polyAffinityTile(ctx, cx, cy, size, clue.material, clue.shape, clue.separate);
      break;
  }
  if (rotation) ctx.restore();
}

function drawSpiral(
  ctx: Canvas,
  x: number,
  y: number,
  r: number,
  turns: number,
  startAng: number,
  ccw: boolean,
): void {
  const steps = 26;
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const ang = startAng + (ccw ? -1 : 1) * t * turns * Math.PI * 2;
    const rad = r * (1 - 0.84 * t);
    const px = x + Math.cos(ang) * rad;
    const py = y + Math.sin(ang) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
}

function drawEtching(ctx: Canvas, x: number, y: number, s: number, dark: boolean): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, s, s);
  ctx.clip();
  // Soft frosted wash (distinct from clear glass without muddying clues)
  ctx.fillStyle = dark ? 'rgba(180,205,245,0.09)' : 'rgba(65,52,78,0.095)';
  ctx.fillRect(x, y, s, s);
  // Flowing baroque interlocking filigree curls
  ctx.strokeStyle = dark ? 'rgba(205,222,250,0.28)' : 'rgba(72,58,82,0.26)';
  ctx.lineWidth = Math.max(0.95, s * 0.024);
  ctx.lineCap = 'round';
  const swirls = [
    [0.24, 0.25, 0.2, 1.35, 0.3, false],
    [0.74, 0.23, 0.17, 1.3, 2.2, true],
    [0.52, 0.52, 0.22, 1.4, 1.1, false],
    [0.22, 0.77, 0.17, 1.25, 3.6, true],
    [0.78, 0.76, 0.2, 1.35, 4.9, false],
    [0.5, 0.1, 0.13, 1.05, 0.8, true],
    [0.1, 0.5, 0.13, 1.05, 2.1, false],
    [0.92, 0.48, 0.13, 1.05, 4.2, true],
    [0.48, 0.92, 0.13, 1.05, 5.1, false],
  ] as const;
  for (const [fx, fy, fr, turns, ang, ccw] of swirls) {
    drawSpiral(ctx, x + fx * s, y + fy * s, fr * s, turns, ang, ccw);
  }
  ctx.restore();
}

function balanceTile(
  ctx: Canvas,
  cx: number,
  cy: number,
  size: number,
  lean: 'equal' | 'etched' | 'pristine',
): void {
  const r = size * 0.31;
  ctx.save();
  // Outer lead halo for dark & painted glass legibility
  ctx.beginPath();
  ctx.arc(cx, cy, r + Math.max(1.2, size * 0.024), 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(247,243,234,0.85)';
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.clip();
  // Base pristine ivory
  ctx.fillStyle = '#faf6ee';
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

  // Dark etched lunar phase path (crescent, half or gibbous)
  ctx.beginPath();
  if (lean === 'equal') {
    ctx.arc(cx, cy, r, -Math.PI / 2, Math.PI / 2, false);
    ctx.lineTo(cx, cy - r);
  } else if (lean === 'pristine') {
    // Thin dark etched crescent on the right
    ctx.arc(cx, cy, r, -Math.PI / 2, Math.PI / 2, false);
    ctx.bezierCurveTo(cx + r * 0.58, cy + r * 0.58, cx + r * 0.58, cy - r * 0.58, cx, cy - r);
  } else {
    // Mostly dark etched gibbous with thin bright pristine crescent on the left
    ctx.arc(cx, cy, r, -Math.PI / 2, Math.PI / 2, false);
    ctx.bezierCurveTo(cx - r * 0.58, cy + r * 0.58, cx - r * 0.58, cy - r * 0.58, cx, cy - r);
  }
  ctx.closePath();
  ctx.fillStyle = '#2b2d34';
  ctx.fill();

  // Subtle etched filigree spirals clipped INSIDE the dark lunar phase
  ctx.save();
  ctx.clip();
  ctx.strokeStyle = 'rgba(245,240,230,0.42)';
  ctx.lineWidth = Math.max(0.85, r * 0.085);
  ctx.lineCap = 'round';
  const sp =
    lean === 'etched'
      ? [
          [cx + r * 0.18, cy - r * 0.3, r * 0.3],
          [cx + r * 0.42, cy + r * 0.26, r * 0.28],
          [cx - r * 0.12, cy + r * 0.12, r * 0.22],
        ]
      : lean === 'equal'
        ? [
            [cx + r * 0.44, cy - r * 0.28, r * 0.26],
            [cx + r * 0.42, cy + r * 0.3, r * 0.24],
          ]
        : [
            [cx + r * 0.66, cy - r * 0.14, r * 0.17],
            [cx + r * 0.66, cy + r * 0.24, r * 0.15],
          ];
  for (const [sx, sy, sr] of sp) drawSpiral(ctx, sx, sy, sr, 1.3, 0.4, false);
  ctx.restore();

  // Crisp curved terminator line separating light & dark phases
  ctx.beginPath();
  if (lean === 'equal') {
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx, cy + r);
  } else if (lean === 'pristine') {
    ctx.moveTo(cx, cy - r);
    ctx.bezierCurveTo(cx + r * 0.58, cy - r * 0.58, cx + r * 0.58, cy + r * 0.58, cx, cy + r);
  } else {
    ctx.moveTo(cx, cy - r);
    ctx.bezierCurveTo(cx - r * 0.58, cy - r * 0.58, cx - r * 0.58, cy + r * 0.58, cx, cy + r);
  }
  ctx.strokeStyle = '#1b1d22';
  ctx.lineWidth = Math.max(1.2, size * 0.03);
  ctx.stroke();
  ctx.restore();

  // Double-rim frame
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.strokeStyle = '#1b1d22';
  ctx.lineWidth = Math.max(1.7, size * 0.046);
  ctx.stroke();
  ctx.restore();
}

function areaAffinityTile(
  ctx: Canvas,
  cx: number,
  cy: number,
  size: number,
  material: 'etched' | 'pristine',
  value: number,
): void {
  const dark = material === 'etched';
  const rx = size * 0.245,
    ry = size * 0.355;
  ctx.save();
  // Vertical lozenge/oval stone plaque matching official AFF-005/AFF-040
  const traceOval = (ox: number, oy: number) => {
    ctx.beginPath();
    ctx.ellipse(cx, cy, ox, oy, 0, 0, Math.PI * 2);
  };
  // Soft outer rim contrast
  traceOval(rx + Math.max(1.2, size * 0.024), ry + Math.max(1.2, size * 0.024));
  ctx.fillStyle = dark ? 'rgba(247,243,234,0.88)' : 'rgba(27,29,34,0.88)';
  ctx.fill();

  traceOval(rx, ry);
  ctx.fillStyle = dark ? '#2a2d35' : '#faf6ee';
  ctx.fill();

  if (dark) {
    ctx.save();
    traceOval(rx, ry);
    ctx.clip();
    ctx.strokeStyle = 'rgba(245,240,230,0.16)';
    ctx.lineWidth = Math.max(0.8, size * 0.02);
    drawSpiral(ctx, cx - rx * 0.3, cy - ry * 0.45, rx * 0.6, 1.2, 0.2, false);
    drawSpiral(ctx, cx + rx * 0.35, cy + ry * 0.45, rx * 0.55, 1.2, 2.0, true);
    ctx.restore();
  }

  traceOval(rx, ry);
  ctx.strokeStyle = dark ? '#ebe6dc' : '#23262e';
  ctx.lineWidth = Math.max(1.5, size * 0.04);
  ctx.stroke();

  // Inner fine hairline bevel
  traceOval(rx - Math.max(2.0, size * 0.042), ry - Math.max(2.0, size * 0.042));
  ctx.strokeStyle = dark ? 'rgba(247,243,234,0.28)' : 'rgba(42,45,53,0.22)';
  ctx.lineWidth = Math.max(0.75, size * 0.016);
  ctx.stroke();

  ctx.fillStyle = dark ? '#faf6ee' : '#1b1d22';
  ctx.font = `700 ${Math.round(size * (String(value).length >= 2 ? 0.3 : 0.37))}px Georgia, serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(value), cx, cy + size * 0.018);
  ctx.restore();
}

function polyAffinityTile(
  ctx: Canvas,
  cx: number,
  cy: number,
  size: number,
  material: 'etched' | 'pristine',
  shapeKey: ShapeKey,
  _separate = false,
): void {
  const cells = parseKey(shapeKey);
  const dark = material === 'etched';
  const maxX = Math.max(...cells.map((c) => c[0])),
    maxY = Math.max(...cells.map((c) => c[1]));
  const span = Math.max(maxX + 1, maxY + 1);
  const step = Math.min(size * 0.22, (size * 0.64) / span);
  const pw = (maxX + 1) * step,
    ph = (maxY + 1) * step;
  const ox = cx - pw / 2,
    oy = cy - ph / 2;
  const keySet = new Set(cells.map(([x, y]) => `${x},${y}`));

  const fillCol = dark ? '#2a2d35' : '#faf6ee';
  const borderCol = dark ? '#faf6ee' : '#23262e';
  const innerStroke = dark ? '#ebe6dc' : '#2a2d35';
  const r = step * 0.56;
  const neck = step * 0.52;

  ctx.save();
  // Separate islands already have gaps. Always join edge neighbors within each island.
  const drawSilhouette = (pad: number, color: string) => {
    ctx.fillStyle = color;
    for (const [qx, qy] of cells) {
      const x = ox + (qx + 0.5) * step,
        y = oy + (qy + 0.5) * step;
      ctx.beginPath();
      ctx.arc(x, y, r + pad, 0, Math.PI * 2);
      ctx.fill();
    }
    for (const [qx, qy] of cells) {
      const x = ox + (qx + 0.5) * step,
        y = oy + (qy + 0.5) * step;
      if (keySet.has(`${qx + 1},${qy}`)) {
        ctx.fillRect(x, y - neck / 2 - pad, step, neck + pad * 2);
      }
      if (keySet.has(`${qx},${qy + 1}`)) {
        ctx.fillRect(x - neck / 2 - pad, y, neck + pad * 2, step);
      }
    }
  };
  const rim = Math.min(Math.max(1.4, size * 0.032), step * 0.28);
  drawSilhouette(rim, borderCol);
  drawSilhouette(0, fillCol);

  // Layer 2: Hatched mini-squares inside each cell
  const box = step * 0.56;
  for (const [qx, qy] of cells) {
    const x = ox + (qx + 0.5) * step - box / 2;
    const y = oy + (qy + 0.5) * step - box / 2;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, box, box);
    ctx.clip();
    ctx.strokeStyle = dark ? 'rgba(250,246,238,0.55)' : 'rgba(42,45,53,0.42)';
    ctx.lineWidth = Math.min(Math.max(0.8, step * 0.075), box * 0.22);
    for (let d = -box; d < box * 2; d += box * 0.36) {
      ctx.beginPath();
      ctx.moveTo(x + d, y + box);
      ctx.lineTo(x + d + box, y);
      ctx.stroke();
    }
    ctx.restore();
    ctx.strokeStyle = innerStroke;
    ctx.lineWidth = Math.min(Math.max(1, step * 0.095), box * 0.32);
    ctx.strokeRect(x, y, box, box);
  }
  ctx.restore();
}

function caliperTile(
  ctx: Canvas,
  cx: number,
  cy: number,
  size: number,
  aspect: 'tall' | 'wide' | 'equal',
  rotation: number,
): void {
  const shift = (rotation / 90) & 3;
  aspect = aspect === 'equal' ? 'equal' : shift % 2 === 1 ? (aspect === 'tall' ? 'wide' : 'tall') : aspect;
  const s = size * 0.37;
  const rx = aspect === 'wide' ? s * 0.96 : aspect === 'tall' ? s * 0.42 : s * 0.78;
  const ry = aspect === 'tall' ? s * 0.96 : aspect === 'wide' ? s * 0.42 : s * 0.78;
  const drawCross = (stroke: string, lw: number) => {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    // Main axes
    ctx.moveTo(0, -ry);
    ctx.lineTo(0, ry);
    ctx.moveTo(-rx, 0);
    ctx.lineTo(rx, 0);
    // Ornate inward-curled gothic caliper end-brackets
    const capY = aspect === 'wide' ? s * 0.16 : s * 0.3;
    const capX = aspect === 'tall' ? s * 0.16 : s * 0.3;
    const curlY = aspect === 'wide' ? s * 0.08 : s * 0.15;
    const curlX = aspect === 'tall' ? s * 0.08 : s * 0.15;
    // Top & bottom ornate caliper T-scroll brackets
    ctx.moveTo(-capY, -ry + curlY);
    ctx.quadraticCurveTo(-capY * 0.45, -ry, 0, -ry);
    ctx.quadraticCurveTo(capY * 0.45, -ry, capY, -ry + curlY);
    ctx.moveTo(-capY, ry - curlY);
    ctx.quadraticCurveTo(-capY * 0.45, ry, 0, ry);
    ctx.quadraticCurveTo(capY * 0.45, ry, capY, ry - curlY);
    // Left & right ornate caliper T-scroll brackets
    ctx.moveTo(-rx + curlX, -capX);
    ctx.quadraticCurveTo(-rx, -capX * 0.45, -rx, 0);
    ctx.quadraticCurveTo(-rx, capX * 0.45, -rx + curlX, capX);
    ctx.moveTo(rx - curlX, -capX);
    ctx.quadraticCurveTo(rx, -capX * 0.45, rx, 0);
    ctx.quadraticCurveTo(rx, capX * 0.45, rx - curlX, capX);
    ctx.stroke();
    // Center diamond boss
    const d = s * 0.14;
    ctx.beginPath();
    ctx.moveTo(0, -d);
    ctx.lineTo(d, 0);
    ctx.lineTo(0, d);
    ctx.lineTo(-d, 0);
    ctx.closePath();
    ctx.fillStyle = stroke;
    ctx.fill();
  };
  ctx.save();
  ctx.translate(cx, cy);
  drawCross('#f7f3ea', Math.max(4.2, size * 0.095));
  drawCross('#1b1d22', Math.max(2.0, size * 0.046));
  ctx.restore();
}

function anchorTile(
  ctx: Canvas,
  cx: number,
  cy: number,
  size: number,
  side: 'up' | 'right' | 'down' | 'left',
): void {
  const angle = side === 'down' ? 0 : side === 'left' ? Math.PI / 2 : side === 'up' ? Math.PI : -Math.PI / 2;
  const u = size * 0.0245;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  // Bold leaded silhouette with crisp ivory halo & inner gothic filigree spine
  const silhouette = (stroke: string, lw: number) => {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    // Tail ring
    ctx.arc(0, -10.5 * u, 3.0 * u, 0, Math.PI * 2);
    // Vertical shank
    ctx.moveTo(0, -7.2 * u);
    ctx.lineTo(0, 12.2 * u);
    // Crossbar stock
    ctx.moveTo(-6.2 * u, -4.5 * u);
    ctx.lineTo(6.2 * u, -4.5 * u);
    // Thick curved crescent arms
    ctx.moveTo(-10.2 * u, 2.8 * u);
    ctx.bezierCurveTo(-9.5 * u, 9.8 * u, -4.2 * u, 12.6 * u, 0, 12.6 * u);
    ctx.bezierCurveTo(4.2 * u, 12.6 * u, 9.5 * u, 9.8 * u, 10.2 * u, 2.8 * u);
    ctx.stroke();
    // Bold arrowhead flukes at both tips & bottom point
    ctx.fillStyle = stroke;
    for (const sx of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(sx * 10.2 * u, -0.5 * u);
      ctx.lineTo(sx * 13.2 * u, 5.2 * u);
      ctx.lineTo(sx * 10.0 * u, 3.8 * u);
      ctx.lineTo(sx * 6.8 * u, 5.2 * u);
      ctx.closePath();
      ctx.fill();
    }
    ctx.beginPath();
    ctx.moveTo(0, 14.5 * u);
    ctx.lineTo(-2.6 * u, 11.2 * u);
    ctx.lineTo(2.6 * u, 11.2 * u);
    ctx.closePath();
    ctx.fill();
  };
  silhouette('#f7f3ea', Math.max(3.8, 5.6 * u));
  silhouette('#1c1f26', Math.max(2.1, 3.3 * u));
  // Fine inner ivory filigree highlight along spine & arms
  ctx.strokeStyle = 'rgba(247,243,234,0.82)';
  ctx.lineWidth = Math.max(0.85, 0.95 * u);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0, -6.5 * u);
  ctx.lineTo(0, 10.8 * u);
  ctx.moveTo(-4.8 * u, -4.5 * u);
  ctx.lineTo(4.8 * u, -4.5 * u);
  ctx.moveTo(-8.4 * u, 4.8 * u);
  ctx.bezierCurveTo(-7.2 * u, 9.5 * u, -3.2 * u, 11.5 * u, 0, 11.5 * u);
  ctx.bezierCurveTo(3.2 * u, 11.5 * u, 7.2 * u, 9.5 * u, 8.4 * u, 4.8 * u);
  ctx.stroke();
  ctx.restore();
}

function balloonTile(
  ctx: Canvas,
  cx: number,
  cy: number,
  size: number,
  side: 'up' | 'right' | 'down' | 'left',
): void {
  const angle = side === 'up' ? 0 : side === 'right' ? Math.PI / 2 : side === 'down' ? Math.PI : -Math.PI / 2;
  const u = size * 0.0245;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  // Subtle outer halo for dark/colored glass
  const traceEnv = () => {
    ctx.beginPath();
    ctx.moveTo(0, -13.5 * u);
    ctx.bezierCurveTo(-8.5 * u, -13.5 * u, -11.5 * u, -7.2 * u, -10.5 * u, -1.5 * u);
    ctx.bezierCurveTo(-9.6 * u, 3.6 * u, -5.2 * u, 6.2 * u, -3.2 * u, 8.0 * u);
    ctx.lineTo(3.2 * u, 8.0 * u);
    ctx.bezierCurveTo(5.2 * u, 6.2 * u, 9.6 * u, 3.6 * u, 10.5 * u, -1.5 * u);
    ctx.bezierCurveTo(11.5 * u, -7.2 * u, 8.5 * u, -13.5 * u, 0, -13.5 * u);
    ctx.closePath();
  };
  // Envelope warm gradient shading
  traceEnv();
  const g = ctx.createRadialGradient(-3 * u, -6 * u, 1.5 * u, 0, -3 * u, 13 * u);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.75, '#efe6d5');
  g.addColorStop(1, '#d5c7ad');
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = '#1b1d22';
  ctx.lineWidth = Math.max(1.7, 2.2 * u);
  ctx.stroke();

  // Meridian ribs + equatorial band
  ctx.save();
  traceEnv();
  ctx.clip();
  ctx.strokeStyle = '#2b2d34';
  ctx.lineWidth = Math.max(0.9, 1.15 * u);
  ctx.beginPath();
  ctx.moveTo(0, -13.5 * u);
  ctx.lineTo(0, 8.0 * u);
  ctx.moveTo(0, -13.5 * u);
  ctx.bezierCurveTo(-5.5 * u, -8 * u, -5.5 * u, 2 * u, -2.0 * u, 8.0 * u);
  ctx.moveTo(0, -13.5 * u);
  ctx.bezierCurveTo(5.5 * u, -8 * u, 5.5 * u, 2 * u, 2.0 * u, 8.0 * u);
  ctx.moveTo(-11 * u, -3.2 * u);
  ctx.quadraticCurveTo(0, -1.2 * u, 11 * u, -3.2 * u);
  ctx.moveTo(-9.5 * u, 2.2 * u);
  ctx.quadraticCurveTo(0, 3.8 * u, 9.5 * u, 2.2 * u);
  ctx.stroke();
  ctx.restore();

  // Shroud lines & tapered woven basket (with crisp V-pennant tail matching BLO-005)
  ctx.strokeStyle = '#f7f3ea';
  ctx.lineWidth = Math.max(2.6, 3.2 * u);
  ctx.beginPath();
  ctx.moveTo(-2.6 * u, 8.0 * u);
  ctx.lineTo(-1.8 * u, 11.4 * u);
  ctx.moveTo(2.6 * u, 8.0 * u);
  ctx.lineTo(1.8 * u, 11.4 * u);
  ctx.stroke();
  ctx.strokeStyle = '#1b1d22';
  ctx.lineWidth = Math.max(1.2, 1.5 * u);
  ctx.beginPath();
  ctx.moveTo(-2.6 * u, 8.0 * u);
  ctx.lineTo(-1.8 * u, 11.4 * u);
  ctx.moveTo(2.6 * u, 8.0 * u);
  ctx.lineTo(1.8 * u, 11.4 * u);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(-3.2 * u, 11.2 * u);
  ctx.lineTo(3.2 * u, 11.2 * u);
  ctx.lineTo(2.2 * u, 14.8 * u);
  ctx.lineTo(0, 15.8 * u);
  ctx.lineTo(-2.2 * u, 14.8 * u);
  ctx.closePath();
  ctx.fillStyle = '#2b2d34';
  ctx.fill();
  ctx.strokeStyle = '#f7f3ea';
  ctx.lineWidth = Math.max(0.85, 1.0 * u);
  ctx.stroke();
  ctx.restore();
}

function replicaTile(ctx: Canvas, cx: number, cy: number, size: number, symbol: number): void {
  const r = size * 0.34,
    letter = String.fromCharCode(65 + (symbol % 26));
  const accents = ['#b83b2e', '#2d6a4f', '#6d458a', '#2c5d9e', '#b06d1a', '#207a78'];
  const accent = accents[symbol % accents.length];
  const x0 = cx - r * 0.84,
    y0 = cy - r * 0.96,
    x1 = cx + r * 0.84,
    y1 = cy + r * 0.96,
    fold = r * 0.46;
  ctx.save();
  // Subtle lift shadow
  ctx.fillStyle = 'rgba(15,12,10,0.22)';
  ctx.beginPath();
  ctx.moveTo(x0 + 1.5, y0 + 2);
  ctx.lineTo(x1 - fold + 1.5, y0 + 2);
  ctx.lineTo(x1 + 1.5, y0 + fold + 2);
  ctx.lineTo(x1 + 1.5, y1 + 2);
  ctx.lineTo(x0 + 1.5, y1 + 2);
  ctx.closePath();
  ctx.fill();

  // Parchment blueprint page
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1 - fold, y0);
  ctx.lineTo(x1, y0 + fold);
  ctx.lineTo(x1, y1);
  ctx.lineTo(x0, y1);
  ctx.closePath();
  ctx.fillStyle = '#faf4e6';
  ctx.fill();
  ctx.strokeStyle = '#25201c';
  ctx.lineWidth = Math.max(1.5, size * 0.038);
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Inner subtle blueprint frame
  ctx.strokeStyle = 'rgba(60,48,38,0.18)';
  ctx.lineWidth = Math.max(0.7, size * 0.015);
  ctx.strokeRect(x0 + r * 0.14, y0 + r * 0.14, x1 - x0 - r * 0.28, y1 - y0 - r * 0.28);

  // Folded dog-ear corner
  ctx.beginPath();
  ctx.moveTo(x1 - fold, y0);
  ctx.lineTo(x1 - fold, y0 + fold);
  ctx.lineTo(x1, y0 + fold);
  ctx.closePath();
  ctx.fillStyle = '#dfd1b6';
  ctx.fill();
  ctx.strokeStyle = '#25201c';
  ctx.lineWidth = Math.max(1.2, size * 0.03);
  ctx.stroke();

  // Crisp serif letter with subtle colored drop-shadow (per symbol, matching REP-005!)
  ctx.font = `700 ${Math.round(size * 0.42)}px Georgia, serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = accent;
  ctx.globalAlpha = 0.55;
  ctx.fillText(letter, cx + size * 0.024, cy + size * 0.055);
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#201c19';
  ctx.fillText(letter, cx - size * 0.01, cy + size * 0.03);
  ctx.restore();
}

export function crossbridgeVertex(
  ctx: Canvas,
  px: number,
  py: number,
  size: number,
  pair: 'main' | 'anti',
  bgCol = '#e6dfd0',
): void {
  const r = size * 0.34;
  ctx.save();
  ctx.translate(px, py);
  if (pair === 'anti') ctx.rotate(Math.PI / 2);
  // Carve out concave diamond glass channel
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.quadraticCurveTo(0, 0, r, 0);
  ctx.quadraticCurveTo(0, 0, 0, r);
  ctx.quadraticCurveTo(0, 0, -r, 0);
  ctx.quadraticCurveTo(0, 0, 0, -r);
  ctx.closePath();
  ctx.fillStyle = bgCol;
  ctx.fill();

  // Smooth lead-came border curves forming the open diagonal bridge
  const drawBridge = (stroke: string, lw: number) => {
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
  drawBridge('#f5f0e6', Math.max(4.6, size * 0.11));
  drawBridge('#1b1d22', Math.max(2.4, size * 0.056));
  ctx.restore();
}

function plainIcon(ctx: Canvas, x: number, y: number, s: number): void {
  ctx.save();
  ctx.fillStyle = '#efe9dc';
  ctx.fillRect(x, y, s, s);
  // Subtle diagonal specular glass sheen
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = Math.max(1.5, s * 0.07);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x + s * 0.18, y + s * 0.42);
  ctx.lineTo(x + s * 0.42, y + s * 0.18);
  ctx.moveTo(x + s * 0.24, y + s * 0.64);
  ctx.lineTo(x + s * 0.64, y + s * 0.24);
  ctx.stroke();
  ctx.strokeStyle = '#30262a';
  ctx.lineWidth = Math.max(1.4, s * 0.05);
  ctx.strokeRect(x + 1, y + 1, s - 2, s - 2);
  ctx.restore();
}

export function glassIcon(clue: GlassClue | 'bridge' | 'etched' | 'plain'): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 96;
  canvas.className = 'rule-glass-icon';
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d')!;
  ctx.scale(3, 3);
  if (clue === 'bridge') crossbridgeVertex(ctx, 16, 16, 42, 'main', '#f8f6ef');
  else if (clue === 'etched') paintEtching(ctx, 0, 0, 32, false);
  else if (clue === 'plain') plainIcon(ctx, 0, 0, 32);
  else paintGlassClue(ctx, 16, 16, 35, clue);
  return canvas;
}
