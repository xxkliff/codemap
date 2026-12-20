import { useEffect, useRef } from 'react';

// Exact organic snow ridge sampled from the reference silhouette (x: 28..648, base y: 25)
// mapped to viewBox="0 0 620 13" where y=13 is the flat bottom resting on the bezel.
const SNOW_POINTS = [
  [0, 13.0],
  [2, 11.4],
  [5, 9.6],
  [10, 7.2],
  [16, 5.2],
  [22, 3.2],
  [28, 3.1],
  [34, 4.9],
  [40, 5.9],
  [46, 5.1],
  [52, 5.0],
  [58, 5.2],
  [64, 5.0],
  [70, 5.2],
  [76, 5.9],
  [82, 5.8],
  [88, 5.0],
  [94, 4.9],
  [100, 4.0],
  [106, 2.2],
  [112, 2.1],
  [118, 3.0],
  [124, 3.1],
  [130, 3.0],
  [136, 3.2],
  [142, 3.0],
  [148, 2.2],
  [154, 2.1],
  [160, 3.0],
  [166, 3.1],
  [172, 4.1],
  [178, 5.9],
  [184, 5.8],
  [190, 5.0],
  [196, 5.0],
  [202, 5.1],
  [208, 4.1],
  [214, 5.0],
  [220, 5.9],
  [226, 5.8],
  [232, 5.0],
  [238, 5.0],
  [244, 4.0],
  [250, 2.2],
  [256, 2.1],
  [262, 2.2],
  [268, 2.1],
  [274, 3.0],
  [280, 3.1],
  [286, 3.0],
  [292, 2.2],
  [298, 2.1],
  [304, 3.0],
  [310, 3.1],
  [316, 4.1],
  [322, 5.9],
  [328, 6.0],
  [334, 5.9],
  [340, 5.9],
  [346, 5.0],
  [352, 4.1],
  [358, 4.2],
  [364, 5.9],
  [370, 5.1],
  [376, 5.0],
  [382, 4.1],
  [388, 3.1],
  [394, 2.2],
  [400, 1.3],
  [406, 2.2],
  [412, 2.3],
  [418, 3.1],
  [424, 4.1],
  [430, 3.1],
  [436, 2.2],
  [442, 3.0],
  [448, 3.1],
  [454, 3.2],
  [460, 5.0],
  [466, 5.9],
  [472, 6.0],
  [478, 5.9],
  [484, 5.9],
  [490, 5.0],
  [496, 4.1],
  [502, 5.0],
  [508, 5.1],
  [514, 5.0],
  [520, 5.0],
  [526, 4.1],
  [532, 2.2],
  [538, 1.3],
  [544, 2.2],
  [550, 2.1],
  [556, 2.2],
  [562, 3.1],
  [568, 4.0],
  [574, 3.1],
  [580, 3.0],
  [586, 3.1],
  [592, 3.2],
  [598, 4.2],
  [604, 6.1],
  [610, 9.0],
  [615, 11.2],
  [620, 13.0],
];

// Build a smooth organic SVG path using midpoint quadratic Bezier interpolation.
function buildSmoothRidgePath(points, yOffset = 0, closed = true) {
  if (points.length < 2) return '';
  let d = `M ${points[0][0].toFixed(1)} ${(points[0][1] + yOffset).toFixed(2)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    const mx = (x0 + x1) / 2;
    const my = (y0 + y1) / 2 + yOffset;
    d += ` Q ${x0.toFixed(1)} ${(y0 + yOffset).toFixed(2)} ${mx.toFixed(1)} ${my.toFixed(2)}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last[0].toFixed(1)} ${(last[1] + yOffset).toFixed(2)}`;
  if (closed) {
    d += ' L 620 13 L 0 13 Z';
  }
  return d;
}

const SNOW_FILL_PATH = buildSmoothRidgePath(SNOW_POINTS, 0, true);
const SNOW_CREST_PATH = buildSmoothRidgePath(SNOW_POINTS.slice(1, -1), 0.35, false);

// Soft internal highlight band following upper contour
const SNOW_SUB_POINTS = SNOW_POINTS.map(([x, y]) => [x, Math.min(12.2, y + 1.8)]);
const SNOW_HIGHLIGHT_PATH = buildSmoothRidgePath(SNOW_SUB_POINTS, 0, true);

// Deterministic PRNG (Mulberry32) so texture never flickers or shifts on re-render.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawHairlineScratch(ctx, x0, y0, angle, length, width, alpha, r, g, b) {
  const x1 = x0 + Math.cos(angle) * length;
  const y1 = y0 + Math.sin(angle) * length;
  const grad = ctx.createLinearGradient(x0, y0, x1, y1);
  grad.addColorStop(0, `rgba(${r},${g},${b},0)`);
  grad.addColorStop(0.28, `rgba(${r},${g},${b},${alpha.toFixed(3)})`);
  grad.addColorStop(0.72, `rgba(${r},${g},${b},${(alpha * 0.85).toFixed(3)})`);
  grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
  ctx.strokeStyle = grad;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

function drawIceSpeck(ctx, x, y, size, alpha, rand, r, g, b) {
  const roll = rand();
  ctx.fillStyle = `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
  if (roll < 0.12 && size > 0.7) {
    // Tiny crystalline micro-shard
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rand() * Math.PI);
    const len = size * (1.5 + rand() * 1.1);
    const thk = Math.max(0.4, size * 0.5);
    ctx.fillRect(-len / 2, -thk / 2, len, thk);
    ctx.restore();
  } else if (size <= 0.95) {
    ctx.fillRect(x - size / 2, y - size / 2, size, size);
  } else {
    ctx.beginPath();
    ctx.arc(x, y, size / 2, 0, Math.PI * 2);
    ctx.fill();
  }
}

function resolveFrostTheme(el) {
  const root = document.documentElement.dataset;
  if (root.theme !== 'dark') return 'light';
  if (root.palette === 'graphite') {
    const graphTheme = el?.closest('.workspace')?.dataset.graphTheme;
    return graphTheme === 'zed' ? 'zed' : 'graphite';
  }
  return 'dark';
}

const FROST_PALETTES = {
  light: {
    trGlow: ['rgba(132, 166, 208, 0.28)', 'rgba(156, 186, 224, 0.16)', 'rgba(182, 206, 236, 0.06)', 'rgba(196, 216, 240, 0)'],
    brGlow: ['rgba(146, 178, 218, 0.20)', 'rgba(170, 196, 228, 0.09)', 'rgba(192, 212, 236, 0.03)', 'rgba(200, 218, 240, 0)'],
    rEdge: ['rgba(160, 190, 226, 0)', 'rgba(154, 184, 220, 0.06)', 'rgba(138, 170, 210, 0.16)'],
    blGlow: ['rgba(138, 170, 210, 0.24)', 'rgba(164, 192, 226, 0.12)', 'rgba(188, 210, 236, 0.04)', 'rgba(200, 218, 240, 0)'],
    topSheen: ['rgba(150, 180, 218, 0.09)', 'rgba(150, 180, 218, 0)'],
    scratchRgb: (rand) => {
      if (rand() < 0.28) return [255, 255, 255];
      const base = 92 + Math.floor(rand() * 40);
      return [base, Math.min(255, base + 34), Math.min(255, base + 74)];
    },
    scratchAlphaScale: 1.18,
    speckRgb: (rand, bright) => {
      if (bright && rand() < 0.45) return [255, 255, 255];
      const base = 88 + Math.floor(rand() * 42);
      return [base, Math.min(255, base + 34), Math.min(255, base + 76)];
    },
    speckAlphaScale: 1.05,
    baseRim: 'rgba(110, 134, 168, 0.24)',
    trRim: ['rgba(88, 130, 184, 0.56)', 'rgba(112, 150, 198, 0.26)', 'rgba(140, 172, 212, 0)'],
    blRim: ['rgba(104, 142, 188, 0.40)', 'rgba(128, 160, 202, 0.16)', 'rgba(150, 178, 214, 0)'],
    brRim: ['rgba(104, 142, 188, 0.32)', 'rgba(150, 178, 214, 0)'],
  },
  dark: {
    trGlow: ['rgba(222, 234, 248, 0.34)', 'rgba(196, 212, 232, 0.19)', 'rgba(154, 174, 198, 0.065)', 'rgba(130, 150, 178, 0)'],
    brGlow: ['rgba(210, 224, 242, 0.22)', 'rgba(176, 194, 218, 0.095)', 'rgba(144, 162, 186, 0.03)', 'rgba(130, 148, 172, 0)'],
    rEdge: ['rgba(180, 198, 222, 0)', 'rgba(188, 206, 228, 0.045)', 'rgba(206, 222, 242, 0.13)'],
    blGlow: ['rgba(216, 228, 244, 0.28)', 'rgba(182, 198, 220, 0.13)', 'rgba(146, 164, 188, 0.035)', 'rgba(128, 148, 174, 0)'],
    topSheen: ['rgba(214, 228, 245, 0.045)', 'rgba(214, 228, 245, 0)'],
    scratchRgb: (rand) => {
      const c = 220 + Math.floor(rand() * 30);
      return [c, Math.min(255, c + 8), Math.min(255, c + 16)];
    },
    scratchAlphaScale: 1,
    speckRgb: (rand) => {
      const c = 216 + Math.floor(rand() * 36);
      return [c, Math.min(255, c + 6), Math.min(255, c + 13)];
    },
    speckAlphaScale: 1,
    baseRim: 'rgba(208, 220, 238, 0.15)',
    trRim: ['rgba(238, 246, 255, 0.65)', 'rgba(220, 234, 252, 0.28)', 'rgba(208, 222, 240, 0)'],
    blRim: ['rgba(226, 238, 252, 0.46)', 'rgba(208, 222, 242, 0.16)', 'rgba(200, 214, 234, 0)'],
    brRim: ['rgba(224, 236, 250, 0.34)', 'rgba(200, 214, 234, 0)'],
  },
  graphite: {
    trGlow: ['rgba(220, 232, 246, 0.32)', 'rgba(192, 208, 228, 0.17)', 'rgba(150, 170, 194, 0.06)', 'rgba(130, 150, 178, 0)'],
    brGlow: ['rgba(206, 220, 238, 0.20)', 'rgba(172, 190, 214, 0.09)', 'rgba(140, 158, 182, 0.025)', 'rgba(130, 148, 172, 0)'],
    rEdge: ['rgba(178, 196, 220, 0)', 'rgba(186, 204, 226, 0.04)', 'rgba(204, 220, 240, 0.12)'],
    blGlow: ['rgba(212, 226, 242, 0.26)', 'rgba(178, 196, 218, 0.12)', 'rgba(144, 162, 186, 0.03)', 'rgba(128, 148, 174, 0)'],
    topSheen: ['rgba(212, 226, 244, 0.04)', 'rgba(212, 226, 244, 0)'],
    scratchRgb: (rand) => {
      const c = 218 + Math.floor(rand() * 32);
      return [c, Math.min(255, c + 8), Math.min(255, c + 16)];
    },
    scratchAlphaScale: 0.96,
    speckRgb: (rand) => {
      const c = 214 + Math.floor(rand() * 38);
      return [c, Math.min(255, c + 6), Math.min(255, c + 13)];
    },
    speckAlphaScale: 0.96,
    baseRim: 'rgba(202, 214, 232, 0.14)',
    trRim: ['rgba(236, 244, 255, 0.62)', 'rgba(216, 230, 248, 0.26)', 'rgba(206, 220, 238, 0)'],
    blRim: ['rgba(222, 234, 250, 0.44)', 'rgba(204, 218, 238, 0.15)', 'rgba(198, 212, 232, 0)'],
    brRim: ['rgba(220, 232, 248, 0.32)', 'rgba(198, 212, 232, 0)'],
  },
  zed: {
    trGlow: ['rgba(228, 238, 252, 0.34)', 'rgba(200, 216, 236, 0.18)', 'rgba(160, 180, 206, 0.065)', 'rgba(136, 156, 184, 0)'],
    brGlow: ['rgba(216, 228, 244, 0.22)', 'rgba(182, 200, 224, 0.095)', 'rgba(148, 166, 192, 0.03)', 'rgba(132, 150, 176, 0)'],
    rEdge: ['rgba(184, 202, 226, 0)', 'rgba(194, 210, 232, 0.048)', 'rgba(212, 226, 246, 0.14)'],
    blGlow: ['rgba(220, 232, 246, 0.27)', 'rgba(186, 202, 224, 0.125)', 'rgba(150, 168, 194, 0.035)', 'rgba(130, 150, 176, 0)'],
    topSheen: ['rgba(220, 232, 248, 0.05)', 'rgba(220, 232, 248, 0)'],
    scratchRgb: (rand) => {
      const c = 222 + Math.floor(rand() * 28);
      return [c, Math.min(255, c + 8), Math.min(255, c + 16)];
    },
    scratchAlphaScale: 1.02,
    speckRgb: (rand) => {
      const c = 218 + Math.floor(rand() * 34);
      return [c, Math.min(255, c + 6), Math.min(255, c + 12)];
    },
    speckAlphaScale: 1.02,
    baseRim: 'rgba(212, 224, 242, 0.17)',
    trRim: ['rgba(240, 248, 255, 0.66)', 'rgba(222, 236, 252, 0.30)', 'rgba(210, 224, 242, 0)'],
    blRim: ['rgba(228, 240, 252, 0.48)', 'rgba(210, 224, 244, 0.17)', 'rgba(202, 216, 236, 0)'],
    brRim: ['rgba(226, 238, 252, 0.35)', 'rgba(202, 216, 236, 0)'],
  },
};

function drawFrostCanvas(canvas, width, height, themeKey = 'zed') {
  const palette = FROST_PALETTES[themeKey] ?? FROST_PALETTES.zed;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const pixelW = Math.max(1, Math.round(width * dpr));
  const pixelH = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== pixelW || canvas.height !== pixelH) {
    canvas.width = pixelW;
    canvas.height = pixelH;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const innerR = 20;
  ctx.save();
  roundRectPath(ctx, 0, 0, width, height, innerR);
  ctx.clip();

  // Tight, high-contrast asymmetric frost spans (matching reference proportions).
  const trSpanX = Math.min(82, width * 0.235);
  const trSpanY = Math.min(54, height * 0.62);
  const blSpanX = Math.min(58, width * 0.165);
  const blSpanY = Math.min(48, height * 0.56);

  // Layer 3: Directional ambient frost bloom concentrated tightly in the corners.
  const trGlow = ctx.createRadialGradient(
    width - 2, 2, 1,
    width - 10, 12, Math.min(86, width * 0.25),
  );
  trGlow.addColorStop(0, palette.trGlow[0]);
  trGlow.addColorStop(0.24, palette.trGlow[1]);
  trGlow.addColorStop(0.55, palette.trGlow[2]);
  trGlow.addColorStop(1, palette.trGlow[3]);
  ctx.fillStyle = trGlow;
  ctx.fillRect(0, 0, width, height);

  const brGlow = ctx.createRadialGradient(
    width - 4, height - 10, 2,
    width - 12, height - 14, Math.min(72, width * 0.21),
  );
  brGlow.addColorStop(0, palette.brGlow[0]);
  brGlow.addColorStop(0.38, palette.brGlow[1]);
  brGlow.addColorStop(0.75, palette.brGlow[2]);
  brGlow.addColorStop(1, palette.brGlow[3]);
  ctx.fillStyle = brGlow;
  ctx.fillRect(0, 0, width, height);

  const rEdgeGrad = ctx.createLinearGradient(width - 46, 0, width, 0);
  rEdgeGrad.addColorStop(0, palette.rEdge[0]);
  rEdgeGrad.addColorStop(0.65, palette.rEdge[1]);
  rEdgeGrad.addColorStop(1, palette.rEdge[2]);
  ctx.fillStyle = rEdgeGrad;
  ctx.fillRect(width - 46, 0, 46, height);

  const blGlow = ctx.createRadialGradient(
    2, height - 2, 1,
    10, height - 10, Math.min(64, width * 0.185),
  );
  blGlow.addColorStop(0, palette.blGlow[0]);
  blGlow.addColorStop(0.32, palette.blGlow[1]);
  blGlow.addColorStop(0.68, palette.blGlow[2]);
  blGlow.addColorStop(1, palette.blGlow[3]);
  ctx.fillStyle = blGlow;
  ctx.fillRect(0, 0, width, height);

  const topSheen = ctx.createLinearGradient(0, 0, 0, 14);
  topSheen.addColorStop(0, palette.topSheen[0]);
  topSheen.addColorStop(1, palette.topSheen[1]);
  ctx.fillStyle = topSheen;
  ctx.fillRect(0, 0, width, 14);

  const rand = mulberry32(0x7a2c91b3);
  ctx.lineCap = 'round';

  // Layer 4a: Tight, fine crystalline frost scratches & cross-hatches
  for (let i = 0; i < 46; i++) {
    const t = Math.pow(rand(), 1.9);
    const u = Math.pow(rand(), 1.65);
    const x0 = width - t * trSpanX * 0.85 - rand() * 3;
    const y0 = u * trSpanY * 0.82 - 1;
    const angle = (rand() - 0.5) * Math.PI * 1.85;
    const length = 6 + rand() * 22;
    const w = 0.28 + rand() * 0.44;
    const dist = Math.hypot((width - x0) / trSpanX, y0 / trSpanY);
    const falloff = Math.max(0.2, 1 - dist * 0.78);
    const alpha = Math.min(0.85, (0.10 + rand() * 0.28) * falloff * palette.scratchAlphaScale);
    const [cr, cg, cb] = palette.scratchRgb(rand);
    drawHairlineScratch(ctx, x0, y0, angle, length, w, alpha, cr, cg, cb);
    if (i < 20 && rand() < 0.8) {
      const bx = x0 + Math.cos(angle) * length * (0.25 + rand() * 0.5);
      const by = y0 + Math.sin(angle) * length * (0.25 + rand() * 0.5);
      const bAngle = angle + (rand() < 0.5 ? 1 : -1) * (0.65 + rand() * 0.7);
      drawHairlineScratch(ctx, bx, by, bAngle, 3 + rand() * 8, 0.26 + rand() * 0.25, alpha * 0.82, cr, cg, cb);
    }
  }

  for (let i = 0; i < 18; i++) {
    const x0 = width - Math.pow(rand(), 2.1) * 42;
    const y0 = height * (0.34 + rand() * 0.66);
    const angle = (rand() - 0.5) * Math.PI * 1.5;
    const length = 5 + rand() * 16;
    const alpha = Math.min(0.75, (0.08 + rand() * 0.20) * palette.scratchAlphaScale);
    const [cr, cg, cb] = palette.scratchRgb(rand);
    drawHairlineScratch(ctx, x0, y0, angle, length, 0.28 + rand() * 0.32, alpha, cr, cg, cb);
  }

  for (let i = 0; i < 20; i++) {
    const t = Math.pow(rand(), 2.0);
    const u = Math.pow(rand(), 1.7);
    const x0 = t * blSpanX * 0.78 - 1;
    const y0 = height - u * blSpanY * 0.78 + 1;
    const angle = -0.15 - rand() * 1.85;
    const length = 5 + rand() * 17;
    const alpha = Math.min(0.78, (0.09 + rand() * 0.22) * palette.scratchAlphaScale);
    const [cr, cg, cb] = palette.scratchRgb(rand);
    drawHairlineScratch(ctx, x0, y0, angle, length, 0.28 + rand() * 0.38, alpha, cr, cg, cb);
  }

  // Layer 4b: High-density micro ice particles & crystalline dust
  for (let i = 0; i < 900; i++) {
    const core = rand() < 0.68;
    const dx = core
      ? Math.pow(rand(), 2.0) * trSpanX * 0.92
      : Math.pow(rand(), 1.45) * trSpanX * 1.18;
    const dy = core
      ? Math.pow(rand(), 1.85) * trSpanY * 0.92
      : Math.pow(rand(), 1.35) * height * 0.96;
    const x = width - dx;
    const y = dy;
    const distNorm = Math.hypot(dx / (trSpanX * 1.0), dy / (trSpanY * 1.05));
    if (dx > trSpanX * 1.25) continue;
    const keep = Math.exp(-distNorm * distNorm * 1.25);
    if (rand() > keep * 1.35) continue;

    const bright = rand() < 0.08;
    const size = bright ? 1.05 + rand() * 0.75 : 0.35 + Math.pow(rand(), 1.7) * 0.9;
    const alpha = Math.min(0.95, (bright ? 0.58 + rand() * 0.36 : 0.14 + rand() * 0.46) * Math.max(0.3, keep) * palette.speckAlphaScale);
    const [cr, cg, cb] = palette.speckRgb(rand, bright);
    drawIceSpeck(ctx, x, y, size, alpha, rand, cr, cg, cb);
  }

  for (let i = 0; i < 420; i++) {
    const dx = Math.pow(rand(), 2.2) * Math.min(62, width * 0.185);
    const y = height * (0.20 + rand() * 0.80);
    const x = width - dx;
    const edgeFade = Math.pow(Math.max(0, 1 - dx / Math.min(62, width * 0.185)), 1.15);
    if (rand() > edgeFade * 1.3) continue;
    const bright = rand() < 0.065;
    const size = bright ? 1.0 + rand() * 0.7 : 0.35 + Math.pow(rand(), 1.8) * 0.85;
    const alpha = Math.min(0.92, (bright ? 0.50 + rand() * 0.34 : 0.12 + rand() * 0.38) * Math.max(0.24, edgeFade) * palette.speckAlphaScale);
    const [cr, cg, cb] = palette.speckRgb(rand, bright);
    drawIceSpeck(ctx, x, y, size, alpha, rand, cr, cg, cb);
  }

  for (let i = 0; i < 420; i++) {
    const dx = Math.pow(rand(), 2.1) * blSpanX;
    const dy = Math.pow(rand(), 1.8) * blSpanY;
    const x = dx;
    const y = height - dy;
    const distNorm = Math.hypot(dx / blSpanX, dy / blSpanY);
    const keep = Math.exp(-distNorm * distNorm * 1.45);
    if (rand() > keep * 1.35) continue;

    const bright = rand() < 0.07;
    const size = bright ? 1.05 + rand() * 0.65 : 0.35 + Math.pow(rand(), 1.8) * 0.85;
    const alpha = Math.min(0.92, (bright ? 0.52 + rand() * 0.36 : 0.12 + rand() * 0.40) * Math.max(0.28, keep) * palette.speckAlphaScale);
    const [cr, cg, cb] = palette.speckRgb(rand, bright);
    drawIceSpeck(ctx, x, y, size, alpha, rand, cr, cg, cb);
  }

  for (let i = 0; i < 24; i++) {
    const x = Math.pow(rand(), 2.6) * 18;
    const y = height * (0.28 + rand() * 0.45);
    const size = 0.35 + rand() * 0.6;
    const alpha = Math.min(0.6, (0.08 + rand() * 0.20) * palette.speckAlphaScale);
    const [cr, cg, cb] = palette.speckRgb(rand, false);
    drawIceSpeck(ctx, x, y, size, alpha, rand, cr, cg, cb);
  }

  // Layer 5: Crisp 1px directional inner light border (brighter in frosted corners)
  roundRectPath(ctx, 0.5, 0.5, width - 1, height - 1, innerR - 0.5);
  ctx.lineWidth = 1;
  ctx.strokeStyle = palette.baseRim;
  ctx.stroke();

  const trRim = ctx.createRadialGradient(
    width - 4, 4, 1,
    width - 6, 10, Math.min(92, width * 0.28),
  );
  trRim.addColorStop(0, palette.trRim[0]);
  trRim.addColorStop(0.45, palette.trRim[1]);
  trRim.addColorStop(1, palette.trRim[2]);
  ctx.strokeStyle = trRim;
  ctx.lineWidth = 1.2;
  ctx.stroke();

  const blRim = ctx.createRadialGradient(
    4, height - 4, 1,
    10, height - 8, Math.min(68, width * 0.21),
  );
  blRim.addColorStop(0, palette.blRim[0]);
  blRim.addColorStop(0.55, palette.blRim[1]);
  blRim.addColorStop(1, palette.blRim[2]);
  ctx.strokeStyle = blRim;
  ctx.lineWidth = 1.1;
  ctx.stroke();

  const brRim = ctx.createRadialGradient(
    width - 6, height - 4, 1,
    width - 10, height - 8, 54,
  );
  brRim.addColorStop(0, palette.brRim[0]);
  brRim.addColorStop(1, palette.brRim[1]);
  ctx.strokeStyle = brRim;
  ctx.lineWidth = 1.05;
  ctx.stroke();

  ctx.restore();
}

export function FrostComposer({ children }) {
  const surfaceRef = useRef(null);
  const canvasRef = useRef(null);
  const lastStateRef = useRef({ w: 0, h: 0, theme: '' });

  useEffect(() => {
    const surface = surfaceRef.current;
    const canvas = canvasRef.current;
    if (!surface || !canvas) return undefined;

    const renderIfChanged = () => {
      const rect = surface.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      if (w < 8 || h < 8) return;
      const theme = resolveFrostTheme(surface);
      const prev = lastStateRef.current;
      if (w === prev.w && h === prev.h && theme === prev.theme) return;
      lastStateRef.current = { w, h, theme };
      drawFrostCanvas(canvas, w, h, theme);
    };

    renderIfChanged();

    const resizeObserver = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(renderIfChanged)
      : null;
    resizeObserver?.observe(surface);

    const themeObserver = typeof MutationObserver !== 'undefined'
      ? new MutationObserver(renderIfChanged)
      : null;
    themeObserver?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-palette'],
    });
    const workspaceEl = surface.closest('.workspace');
    if (workspaceEl) {
      themeObserver?.observe(workspaceEl, {
        attributes: true,
        attributeFilter: ['data-graph-theme'],
      });
    }

    const onResize = () => {
      lastStateRef.current = { w: 0, h: 0, theme: '' };
      renderIfChanged();
    };
    window.addEventListener('resize', onResize);

    return () => {
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      window.removeEventListener('resize', onResize);
    };
  }, []);

  return (
    <div className="composer-outer-frame">
      <div className="composer-snow" aria-hidden="true">
        <svg className="composer-snow-svg" viewBox="0 0 620 13" preserveAspectRatio="none">
          <defs>
            <linearGradient id="codemap-snow-grad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" style={{ stopColor: 'var(--snow-stop-0)' }} />
              <stop offset="38%" style={{ stopColor: 'var(--snow-stop-1)' }} />
              <stop offset="76%" style={{ stopColor: 'var(--snow-stop-2)' }} />
              <stop offset="92%" style={{ stopColor: 'var(--snow-stop-3)' }} />
              <stop offset="100%" style={{ stopColor: 'var(--snow-stop-4)' }} />
            </linearGradient>
            <linearGradient id="codemap-snow-sheen" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" style={{ stopColor: 'var(--snow-sheen-b)' }} />
              <stop offset="18%" style={{ stopColor: 'var(--snow-sheen-a)' }} />
              <stop offset="44%" style={{ stopColor: 'var(--snow-sheen-b)' }} />
              <stop offset="68%" style={{ stopColor: 'var(--snow-sheen-a)' }} />
              <stop offset="88%" style={{ stopColor: 'var(--snow-sheen-a)' }} />
              <stop offset="100%" style={{ stopColor: 'var(--snow-sheen-b)' }} />
            </linearGradient>
          </defs>
          <path d={SNOW_FILL_PATH} fill="url(#codemap-snow-grad)" />
          <path d={SNOW_HIGHLIGHT_PATH} fill="url(#codemap-snow-sheen)" />
          <path d={SNOW_CREST_PATH} fill="none" style={{ stroke: 'var(--snow-crest-stroke)' }} strokeWidth="0.6" />
        </svg>
      </div>
      <div className="claude-composer" ref={surfaceRef}>
        <div className="composer-frost-clip" aria-hidden="true">
          <canvas ref={canvasRef} className="composer-frost-canvas" />
        </div>
        <div className="composer-content">{children}</div>
      </div>
    </div>
  );
}
