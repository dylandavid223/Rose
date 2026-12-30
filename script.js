'use strict';

/* ============================================================
   Black Rose
   A procedural rose drawn on a 2D canvas: every petal, leaflet
   and sepal is a small 3D mesh, projected and painter-sorted
   each frame, then finished with a downscaled bloom pass.
   ============================================================ */

const THEMES = {
  violet:   { primary: '#b026ff', hot: '#ff2fd6', inner: '#f3c2ff', outer: '#8b3dff', accent: '#00e5ff', deep: '#1b0a30' },
  magenta:  { primary: '#ff2e88', hot: '#ff8a1e', inner: '#ffd7ea', outer: '#d6006d', accent: '#b026ff', deep: '#2b0718' },
  cyan:     { primary: '#00cfff', hot: '#7c4dff', inner: '#dcfbff', outer: '#0087e8', accent: '#ff2fd6', deep: '#06202e' },
  crimson:  { primary: '#ff1e3c', hot: '#ff7a00', inner: '#ffd9de', outer: '#c4002e', accent: '#ff2fd6', deep: '#2b0410' },
  amber:    { primary: '#ffb300', hot: '#ff5e00', inner: '#fff3c4', outer: '#e07b00', accent: '#ff2e88', deep: '#2e1a02' },
  emerald:  { primary: '#00e676', hot: '#00cfff', inner: '#d8ffe9', outer: '#00a86b', accent: '#b6ff00', deep: '#02281a' },
  sapphire: { primary: '#2979ff', hot: '#00e5ff', inner: '#dbe9ff', outer: '#1a3fd6', accent: '#b026ff', deep: '#04122e' },
  pearl:    { primary: '#d9c8ff', hot: '#ff9de2', inner: '#ffffff', outer: '#a78fe0', accent: '#00e5ff', deep: '#1a1626' },
};

/* Mesh resolution. The compiled version used 13 x 13; 19 x 15
   gives the tip notch, serration and ruffles room to read. */
const ROWS = 19;              // base to tip
const COLS = 15;              // edge to edge
const MID_ROW = (ROWS - 1) / 2;
const MID_COL = (COLS - 1) / 2;
const GOLDEN_ANGLE = 137.508 * (Math.PI / 180);

const stage = document.getElementById('stage');
const canvas = document.getElementById('rose');
const ctx = canvas.getContext('2d');
const orbButtons = [...document.querySelectorAll('.neon-orb')];
const bloomCanvas = document.createElement('canvas');

let theme = { ...THEMES.violet };
let themeFrom = { ...THEMES.violet };
let themeTo = { ...THEMES.violet };
let themeStart = 0;           // performance.now() when a crossfade began, 0 = settled
const THEME_FADE_MS = 700;
let W = 1;
let H = 1;
let frameCount = 0;
let frameCost = 16;           // smoothed draw time, drives adaptive bloom

const HOME_VIEW = { azimuth: 0.6, elevation: 0.34, zoom: 1 };
const view = { ...HOME_VIEW };
let spinVelocity = 0;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const autoSpin = !reducedMotion;

/* ---------- colour helpers ---------- */

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16 & 255, n >> 8 & 255, n & 255];
}

function rgba(hex, alpha) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, alpha))})`;
}

function mix(a, b, t) {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  const channel = (i) => Math.round(ca[i] + (cb[i] - ca[i]) * t)
    .toString(16).padStart(2, '0');
  return `#${channel(0)}${channel(1)}${channel(2)}`;
}

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/* ---------- seeded random, so the rose is the same every load ---------- */

function mulberry32(seed) {
  let state = seed | 0;
  return () => {
    state = state + 1831565813 | 0;
    let n = Math.imul(state ^ state >>> 15, 1 | state);
    n = n + Math.imul(n ^ n >>> 7, 61 | n) ^ n;
    return ((n ^ n >>> 14) >>> 0) / 4294967296;
  };
}

/* ============================================================
   Geometry: one blade (petal, leaflet or sepal) as a 3D grid
   ============================================================ */

function buildBlade(options) {
  const rand = options.rand;
  const twist = (rand() - 0.5) * 0.45;
  const phase = rand() * Math.PI * 2;
  const seed = rand();
  const asymmetry = (rand() - 0.5) * 0.3;
  const notchDepth = options.kind === 'petal'
    ? (0.012 + rand() * 0.022) * options.length
    : 0;

  const cosTheta = Math.cos(options.theta);
  const sinTheta = Math.sin(options.theta);

  // Spine: walk outward, bending by `open` at the base and
  // curling further toward the tip.
  const spine = [];
  let radius = 0;
  let height = 0;
  const step = options.length / (ROWS - 1);
  for (let i = 0; i < ROWS; i++) {
    const d = i / (ROWS - 1);
    const angle = options.open + Math.pow(d, 1.7) * options.curl;
    spine.push({ radius, height, angle });
    radius += Math.sin(angle) * step;
    height += Math.cos(angle) * step;
  }

  const grid = [];
  for (let i = 0; i < ROWS; i++) {
    const d = i / (ROWS - 1);
    const point = spine[i];

    // Width profile: narrow base, broad shoulder, shaped tip.
    let profile;
    if (options.kind === 'leaf') {
      profile = Math.sin(Math.PI * (0.03 + 0.95 * Math.pow(d, 0.92)));
    } else if (options.kind === 'sepal') {
      profile = Math.sin(Math.PI * (0.05 + 0.90 * Math.pow(d, 0.9)));
    } else {
      profile = Math.sin(Math.PI * (0.07 + 0.86 * Math.pow(d, 0.85)));
    }
    let halfWidth = options.width / 2 * Math.max(0.04, profile);

    // Edge character: serrated leaflets, wavy sepals, soft petal wave.
    if (options.kind === 'leaf') {
      halfWidth *= 1 - (i % 2) * 0.08 * d + Math.sin(d * 36 + phase) * 0.025 * d;
    } else if (options.kind === 'sepal') {
      halfWidth *= 1 + Math.sin(d * 28 + phase) * 0.04 * d;
    } else {
      halfWidth *= 1 + Math.sin(d * 11 + phase) * 0.035 * d;
    }

    const keel = options.kind === 'leaf' ? 0.055 : 0.038;
    const row = [];

    for (let j = 0; j < COLS; j++) {
      const w = j / (COLS - 1) * 2 - 1;   // -1 edge, 0 midrib, 1 edge

      // Cross-section: cupped edges, two ruffle frequencies,
      // a raised midrib keel and edges rolling back at the tip.
      const lift =
        w * w * options.cup * (0.35 + 0.65 * d) +
        Math.sin(w * 4.2 + phase) * options.ruffle * Math.pow(d, 3) +
        Math.sin(w * 5.5 + phase * 1.7) * options.ruffle * 0.16 * Math.pow(d, 4) +
        Math.sin(d * 9 + phase + w * 2.2) * options.ruffle * 0.4 * d -
        Math.pow(1 - Math.abs(w), 2) * keel * (1 - d * 0.7) -
        Math.pow(Math.abs(w), 3) * 0.06 * d * d;

      let forward = point.radius + Math.cos(point.angle) * lift;
      let up = point.height - Math.sin(point.angle) * lift;

      // The little heart-shaped notch at a real rose petal tip.
      if (notchDepth > 0 && d > 0.8) {
        const pull = notchDepth *
          Math.exp(-Math.pow(w / 0.28, 2)) *
          Math.pow((d - 0.8) / 0.2, 2);
        forward -= Math.sin(point.angle) * pull;
        up -= Math.cos(point.angle) * pull;
      }

      const lateral = w * halfWidth * (1 + asymmetry * w);

      // Gentle twist along the blade so no two catch light alike.
      const twistAngle = twist * d * 0.25;
      const cosTwist = Math.cos(twistAngle);
      const sinTwist = Math.sin(twistAngle);
      const localForward = forward * cosTwist - lateral * sinTwist;
      const localLateral = lateral * cosTwist + forward * sinTwist;

      row.push({
        x: options.base.x + cosTheta * localForward - sinTheta * localLateral,
        y: options.base.y + up,
        z: options.base.z + sinTheta * localForward + cosTheta * localLateral,
      });
    }
    grid.push(row);
  }

  // Velvet speckle positions, fixed to the surface.
  const speckles = [];
  if (options.kind === 'petal') {
    for (let i = 0; i < 7; i++) {
      speckles.push({
        row: 3 + Math.floor(rand() * (ROWS - 6)),
        col: 2 + Math.floor(rand() * (COLS - 4)),
      });
    }
  }

  // Dew drops that sit on this blade and move with it.
  const dew = [];
  if (rand() < (options.dewChance || 0)) {
    const drops = 1 + Math.floor(rand() * 2);
    for (let i = 0; i < drops; i++) {
      dew.push({
        row: 6 + Math.floor(rand() * (ROWS - 10)),
        col: 3 + Math.floor(rand() * (COLS - 6)),
        size: 0.7 + rand() * 0.9,
        phase: rand() * Math.PI * 2,
      });
    }
  }

  return {
    grid,
    speckles,
    dew,
    kind: options.kind,
    fraction: options.fraction,
    seed,
  };
}

/* Catmull-Rom through control points, for stem and branch. */
function smoothCurve(points, samples) {
  const padded = [points[0], ...points, points[points.length - 1]];
  const curve = [];
  for (let i = 0; i < samples; i++) {
    const t = i / (samples - 1) * (padded.length - 3);
    const index = Math.min(Math.floor(t), padded.length - 4);
    const f = t - index;
    const [p0, p1, p2, p3] = padded.slice(index, index + 4);
    const axis = (key) => 0.5 * (
      2 * p1[key] +
      (-p0[key] + p2[key]) * f +
      (2 * p0[key] - 5 * p1[key] + 4 * p2[key] - p3[key]) * f * f +
      (-p0[key] + 3 * p1[key] - 3 * p2[key] + p3[key]) * f * f * f
    );
    curve.push({ x: axis('x'), y: axis('y'), z: axis('z') });
  }
  return curve;
}

/* ============================================================
   Build the whole plant once
   ============================================================ */

function buildRose() {
  const rand = mulberry32(2980847710);
  const jitter = (amount) => 1 + (rand() - 0.5) * 2 * amount;

  /* Main bloom: 96 broad petals on a golden-angle spiral, tight and
     upright at the heart, broad and falling open at the rim. */
  const petals = [];
  for (let i = 0; i < 96; i++) {
    const g = i / 95;
    const theta = i * GOLDEN_ANGLE + (rand() - 0.5) * 0.06;
    const baseRadius = 0.08 + g * 0.47;
    petals.push(buildBlade({
      base: {
        x: Math.cos(theta) * baseRadius,
        y: 2.04 - g * 0.80,
        z: Math.sin(theta) * baseRadius,
      },
      theta,
      length: (0.55 + g * 1.55) * jitter(0.07),
      width: (0.42 + g * 1.06) * jitter(0.09),
      open: (0.12 + Math.pow(g, 1.35) * 1.52) * jitter(0.05),
      curl: (0.32 + g * 0.95) * jitter(0.12),
      cup: (0.22 + g * 0.08) * jitter(0.15),
      ruffle: 0.010 + g * 0.042,
      fraction: g,
      kind: 'petal',
      dewChance: 0.35,
      rand,
    }));
  }

  /* Inner core: 18 small, tightly spiralled petals so the heart
     reads as folded layers instead of a hole with glow in it. */
  for (let i = 0; i < 18; i++) {
    const g = i / 17;
    const theta = i * GOLDEN_ANGLE + 0.9;
    const baseRadius = 0.02 + g * 0.10;
    petals.push(buildBlade({
      base: {
        x: Math.cos(theta) * baseRadius,
        y: 2.16 - g * 0.18,
        z: Math.sin(theta) * baseRadius,
      },
      theta,
      length: (0.36 + g * 0.34) * jitter(0.06),
      width: (0.26 + g * 0.26) * jitter(0.08),
      open: 0.05 + g * 0.35,
      curl: 0.55 + g * 0.5,
      cup: 0.22,
      ruffle: 0.01,
      fraction: g * 0.25,
      kind: 'petal',
      dewChance: 0.15,
      rand,
    }));
  }

  const stem = smoothCurve([
    { x: 0, y: 1.12, z: 0 },
    { x: 0.14, y: 0.25, z: 0.06 },
    { x: -0.30, y: -1.05, z: -0.10 },
    { x: 0.34, y: -2.35, z: 0.14 },
    { x: 0.04, y: -3.68, z: 0 },
  ], 48);
  const stemAt = (t) => stem[Math.round(t * (stem.length - 1))];

  /* Compound leaves: a terminal leaflet with two side leaflets
     at five nodes down the stem. */
  const leaves = [];
  [0.24, 0.40, 0.56, 0.72, 0.87].forEach((t, node) => {
    const clusterAngle = node * 2.35 + 0.7;
    const anchor = stemAt(t);
    [-0.58, 0, 0.58].forEach((offset, leaflet) => {
      const theta = clusterAngle + offset;
      const terminal = leaflet === 1;
      const reach = terminal ? 0.10 : 0.34;
      leaves.push(buildBlade({
        base: {
          x: anchor.x + Math.cos(theta) * reach,
          y: anchor.y + (terminal ? 0.04 : 0),
          z: anchor.z + Math.sin(theta) * reach,
        },
        theta,
        length: (terminal ? 1.25 : 0.88) * jitter(0.08) - node * 0.05,
        width: terminal ? 0.56 : 0.44,
        open: (terminal ? 1.30 : 1.48) + (node % 2) * 0.18,
        curl: 0.72,
        cup: 0.16,
        ruffle: 0.035,
        fraction: node / 4,
        kind: 'leaf',
        dewChance: 0.5,
        rand,
      }));
    });
  });

  /* Sepals: five long points sweeping back, five short ones between. */
  const sepals = [];
  for (let i = 0; i < 5; i++) {
    const theta = i / 5 * Math.PI * 2 + 0.35;
    sepals.push(buildBlade({
      base: { x: Math.cos(theta) * 0.34, y: 1.08, z: Math.sin(theta) * 0.34 },
      theta,
      length: 1.18 * jitter(0.08),
      width: 0.30,
      open: 2.25,
      curl: 0.55,
      cup: 0.10,
      ruffle: 0.015,
      fraction: i / 4,
      kind: 'sepal',
      rand,
    }));
    const between = theta + Math.PI / 5;
    sepals.push(buildBlade({
      base: { x: Math.cos(between) * 0.36, y: 1.12, z: Math.sin(between) * 0.36 },
      theta: between,
      length: 0.58,
      width: 0.15,
      open: 1.95,
      curl: 0.5,
      cup: 0.08,
      ruffle: 0.01,
      fraction: i / 4,
      kind: 'sepal',
      rand,
    }));
  }

  /* Side bud on its own branch. */
  const budCenter = { x: -1.52, y: -0.66, z: 0.38 };
  const branchStart = stemAt(0.55);
  const branch = smoothCurve([
    branchStart,
    { x: -0.72, y: branchStart.y + 0.22, z: 0.24 },
    { x: -1.26, y: -0.98, z: 0.34 },
    { x: budCenter.x, y: budCenter.y - 0.14, z: budCenter.z },
  ], 22);

  const budPetals = [];
  for (let i = 0; i < 22; i++) {
    const g = i / 21;
    const theta = i * GOLDEN_ANGLE;
    const baseRadius = 0.03 + g * 0.10;
    budPetals.push(buildBlade({
      base: {
        x: budCenter.x + Math.cos(theta) * baseRadius,
        y: budCenter.y + 0.10 - g * 0.20,
        z: budCenter.z + Math.sin(theta) * baseRadius,
      },
      theta,
      length: (0.40 + g * 0.36) * jitter(0.07),
      width: 0.20 + g * 0.28,
      open: 0.16 + Math.pow(g, 1.3) * 0.85,
      curl: 0.30 + g * 0.55,
      cup: 0.10 + g * 0.08,
      ruffle: 0.008 + g * 0.018,
      fraction: g * 0.7,
      kind: 'petal',
      dewChance: 0.25,
      rand,
    }));
  }

  const budSepals = [];
  for (let i = 0; i < 5; i++) {
    const theta = i / 5 * Math.PI * 2 + 0.8;
    budSepals.push(buildBlade({
      base: {
        x: budCenter.x + Math.cos(theta) * 0.13,
        y: budCenter.y - 0.10,
        z: budCenter.z + Math.sin(theta) * 0.13,
      },
      theta,
      length: 0.46,
      width: 0.13,
      open: 1.85,
      curl: 0.5,
      cup: 0.08,
      ruffle: 0.008,
      fraction: i / 4,
      kind: 'sepal',
      rand,
    }));
  }

  /* Fallen petals resting on the barrier floor. */
  const fallen = [];
  for (let i = 0; i < 7; i++) {
    const theta = i * 2.4 + rand() * 0.8;
    const distance = 0.75 + rand() * 1.45;
    fallen.push(buildBlade({
      base: {
        x: Math.cos(theta) * distance,
        y: -3.66,
        z: Math.sin(theta) * distance,
      },
      theta: theta + (rand() - 0.5) * 1.2,
      length: 0.78 + rand() * 0.42,
      width: 0.46 + rand() * 0.22,
      open: 1.22 + rand() * 0.22,
      curl: 0.34,
      cup: 0.20,
      ruffle: 0.025,
      fraction: 0.72 + rand() * 0.28,
      kind: 'petal',
      dewChance: 0.2,
      rand,
    }));
  }

  /* Curved thorns: base, bowed middle and a downward-hooked tip. */
  const thorns = [];
  for (let i = 0; i < 22; i++) {
    const base = stemAt(0.08 + i * 0.04);
    const theta = i * 2.4 + 0.4;
    const size = 0.65 + rand() * 0.6;
    const dir = { x: Math.cos(theta), z: Math.sin(theta) };
    thorns.push({
      base,
      mid: {
        x: base.x + dir.x * 0.18 * size,
        y: base.y - 0.015 * size,
        z: base.z + dir.z * 0.18 * size,
      },
      tip: {
        x: base.x + dir.x * 0.36 * size,
        y: base.y - 0.19 * size,
        z: base.z + dir.z * 0.36 * size,
      },
      sidePoint: {
        x: base.x - Math.sin(theta) * 0.06,
        y: base.y,
        z: base.z + Math.cos(theta) * 0.06,
      },
      size,
    });
  }

  /* Two tendrils helixing up the stem, two curling away from it. */
  const tendrils = [];
  for (let strand = 0; strand < 2; strand++) {
    const points = [];
    for (let i = 0; i <= 64; i++) {
      const t = 0.04 + i / 64 * 0.90;
      const anchor = stemAt(t);
      const angle = strand * Math.PI + t * Math.PI * 7;
      const radius = 0.20 + Math.sin(t * Math.PI) * 0.07;
      points.push({
        x: anchor.x + Math.cos(angle) * radius,
        y: anchor.y,
        z: anchor.z + Math.sin(angle) * radius,
      });
    }
    tendrils.push(points);
  }
  [[0.38, 1], [0.64, -1]].forEach(([t, sign]) => {
    const anchor = stemAt(t);
    const points = [];
    for (let i = 0; i <= 40; i++) {
      const f = i / 40;
      const angle = f * Math.PI * 4.2;
      const radius = 0.34 * (1 - f * 0.72);
      points.push({
        x: anchor.x + sign * 0.55 * f + Math.cos(angle) * radius * 0.55,
        y: anchor.y + 0.5 * f + Math.sin(angle) * radius,
        z: anchor.z + 0.28 * f + Math.sin(angle) * radius * 0.4,
      });
    }
    tendrils.push(points);
  });

  const particles = Array.from({ length: 280 }, () => {
    const angle = rand() * Math.PI * 2;
    const distance = 0.6 + rand() * 3.4;
    return {
      pos: {
        x: Math.cos(angle) * distance,
        y: -3.6 + rand() * 6.8,
        z: Math.sin(angle) * distance,
      },
      phase: rand() * Math.PI * 2,
      size: 0.5 + rand() * 1.6,
      speed: 0.12 + rand() * 0.3,
    };
  });

  const stars = Array.from({ length: 110 }, () => ({
    x: rand(),
    y: rand(),
    radius: rand() < 0.12 ? 1.6 : 0.9,
    phase: rand() * Math.PI * 2,
    accent: rand() < 0.25,
  }));

  const sparkles = Array.from({ length: 36 }, () => {
    const angle = rand() * Math.PI * 2;
    const distance = 0.55 + rand() * 1.9;
    return {
      pos: {
        x: Math.cos(angle) * distance,
        y: 1.05 + rand() * 1.35,
        z: Math.sin(angle) * distance,
      },
      phase: rand() * Math.PI * 2,
    };
  });

  return {
    petals,
    leaves,
    sepals,
    fallen,
    budPetals,
    budSepals,
    branch,
    stem,
    tendrils,
    thorns,
    particles,
    stars,
    sparkles,
    heart: { x: 0, y: 2.18, z: 0 },
    barrier: { half: 2.95, bottom: -3.72, top: 3.18 },
  };
}

const rose = buildRose();

/* ============================================================
   Projection
   ============================================================ */

function makeFrame(time) {
  const scale = Math.min(H / 8.9, W / 5.05) * view.zoom;
  const cx = W / 2;
  const cy = H * (H > W ? 0.455 : 0.5);
  const cosAz = Math.cos(view.azimuth);
  const sinAz = Math.sin(view.azimuth);
  const cosEl = Math.cos(view.elevation);
  const sinEl = Math.sin(view.elevation);
  const bob = Math.sin(time * 0.55) * 0.07;

  function project(p) {
    // A slow lean that grows toward the bloom, like a held breath.
    const lean = Math.sin(time * 0.4) * Math.max(0, p.y + 3.7) * 0.006;
    const x = p.x + lean;
    const y = p.y + bob + 0.25;
    const side = x * cosAz + p.z * sinAz;
    const depth = -x * sinAz + p.z * cosAz;
    const up = y * cosEl - depth * sinEl;
    const z = y * sinEl + depth * cosEl;
    const s = 13 / (13 - z);
    return { x: cx + side * scale * s, y: cy - up * scale * s, z, s };
  }

  return { time, scale, cx, cy, project, glow: 0.8 };
}

/* ---------- drawing primitives ---------- */

function tracePath(points, close = false) {
  ctx.beginPath();
  points.forEach((point, i) => {
    if (i === 0) ctx.moveTo(point.x, point.y);
    else ctx.lineTo(point.x, point.y);
  });
  if (close) ctx.closePath();
}

/* Layered neon stroke: wide soft halo, mid glow, bright core,
   and a near-white centre line on the strongest edges. */
function neonStroke(points, color, strength, frame, coreColor = '#fff5ff') {
  if (points.length < 2 || strength <= 0.01) return;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const passes = strength > 0.5
    ? [
        [4.0, rgba(color, 0.13 * strength * frame.glow)],
        [1.9, rgba(color, 0.34 * strength * frame.glow)],
        [1.0, rgba(color, 0.80 * Math.min(1, strength + 0.15))],
      ]
    : [
        [1.7, rgba(color, 0.24 * strength * frame.glow)],
        [0.85, rgba(color, 0.78 * Math.min(1, strength + 0.15))],
      ];
  for (const [width, style] of passes) {
    ctx.lineWidth = width;
    ctx.strokeStyle = style;
    tracePath(points);
    ctx.stroke();
  }
  if (strength > 0.55) {
    ctx.lineWidth = 0.5;
    ctx.strokeStyle = rgba(coreColor, 0.34 * strength);
    tracePath(points);
    ctx.stroke();
  }
}

function sortedByDepth(blades, frame) {
  return blades
    .map((blade) => ({
      blade,
      z: frame.project(blade.grid[MID_ROW][MID_COL]).z,
    }))
    .sort((a, b) => a.z - b.z);
}

function drawSorted(blades, frame) {
  for (const { blade } of sortedByDepth(blades, frame)) {
    drawBlade(blade, frame);
  }
}

/* ============================================================
   One blade, shaded
   ============================================================ */

function drawBlade(blade, frame) {
  const pts = blade.grid.map((row) => row.map(frame.project));
  const center = pts[MID_ROW][MID_COL];
  const facing = clamp(center.z / 2.4 + 0.55, 0, 1);
  const g = blade.fraction;

  const outline = [
    ...pts.map((row) => row[0]),
    ...pts[ROWS - 1].slice(1),
    ...pts.slice(0, -1).reverse().map((row) => row[COLS - 1]),
  ];

  // Body fill, graded from shadowed base to lit tip.
  const basePoint = pts[0][MID_COL];
  const tipPoint = pts[ROWS - 1][MID_COL];
  tracePath(outline, true);
  if (facing > 0.55) {
    const gradient = ctx.createLinearGradient(
      basePoint.x, basePoint.y, tipPoint.x, tipPoint.y,
    );
    if (blade.kind === 'petal') {
      gradient.addColorStop(0, rgba(mix(theme.deep, theme.primary, 0.02 + g * 0.05), 0.98));
      gradient.addColorStop(0.55, rgba(mix(theme.deep, theme.primary, 0.07 + g * 0.15), 0.97));
      gradient.addColorStop(1, rgba(mix(theme.deep, theme.hot, 0.13 + g * 0.17), 0.94));
    } else {
      gradient.addColorStop(0, 'rgba(6,26,14,0.96)');
      gradient.addColorStop(0.6, rgba(mix('#06281a', theme.deep, 0.35), 0.95));
      gradient.addColorStop(1, rgba(mix(theme.deep, theme.primary, 0.30), 0.94));
    }
    ctx.fillStyle = gradient;
  } else {
    ctx.fillStyle = blade.kind === 'petal'
      ? rgba(mix(theme.deep, theme.primary, 0.04 + g * 0.13), 0.97)
      : rgba(mix('#051a0e', theme.deep, 0.45), 0.95);
  }
  ctx.fill();

  // Inner shadow just inside the rim, giving the blade thickness.
  if (facing > 0.45) {
    const centroid = outline.reduce(
      (sum, point) => ({
        x: sum.x + point.x / outline.length,
        y: sum.y + point.y / outline.length,
      }),
      { x: 0, y: 0 },
    );
    const inset = outline.map((point) => ({
      x: point.x + (centroid.x - point.x) * 0.14,
      y: point.y + (centroid.y - point.y) * 0.14,
    }));
    ctx.lineWidth = 0.7;
    ctx.strokeStyle = rgba(theme.primary, 0.16 * facing * frame.glow);
    tracePath([...inset, inset[0]]);
    ctx.stroke();
  }

  // Veins: side lines, a strong midrib and branching veins.
  const veinColor = blade.kind === 'petal'
    ? mix(theme.primary, theme.inner, 0.25)
    : mix(theme.primary, '#19e07a', 0.45);
  const veinBoost = blade.kind === 'petal' ? 1 : 1.6;
  const pulse = 0.85 + 0.35 * Math.sin(frame.time * 1.8 + blade.seed * Math.PI * 2);

  ctx.lineWidth = 0.65;
  ctx.strokeStyle = rgba(veinColor, (0.03 + 0.15 * facing) * frame.glow * pulse * veinBoost);
  ctx.beginPath();
  for (const col of [2, 4, COLS - 5, COLS - 3]) {
    pts.forEach((row, i) => {
      if (i === 0) ctx.moveTo(row[col].x, row[col].y);
      else ctx.lineTo(row[col].x, row[col].y);
    });
  }
  ctx.stroke();

  ctx.lineWidth = 1.15;
  ctx.strokeStyle = rgba(veinColor, (0.05 + 0.27 * facing) * frame.glow * pulse * veinBoost);
  tracePath(pts.map((row) => row[MID_COL]));
  ctx.stroke();

  if (facing > 0.45) {
    ctx.lineWidth = 0.5;
    ctx.strokeStyle = rgba(veinColor, 0.12 * facing * frame.glow * veinBoost);
    ctx.beginPath();
    for (let row = 3; row < ROWS - 4; row += 3) {
      for (const side of [-1, 1]) {
        const from = pts[row][MID_COL];
        const to = pts[row + 2][MID_COL + side * 4];
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
      }
    }
    ctx.stroke();
  }

  // Velvet speckle on open petals.
  if (blade.kind === 'petal' && g > 0.3 && facing > 0.35) {
    ctx.fillStyle = rgba(theme.inner, 0.18 * facing * frame.glow);
    ctx.beginPath();
    for (const spot of blade.speckles) {
      const point = pts[spot.row][spot.col];
      ctx.moveTo(point.x + 0.8, point.y);
      ctx.arc(point.x, point.y, 0.8, 0, Math.PI * 2);
    }
    ctx.fill();
  }

  // Dew drops riding on the surface, with a sparkle cross.
  if (facing > 0.4) {
    for (const drop of blade.dew) {
      const point = pts[drop.row][drop.col];
      const sparkle = Math.max(0, Math.sin(frame.time * 2.6 + drop.phase));
      const radius = drop.size * 1.6 * point.s;
      const droplet = ctx.createRadialGradient(
        point.x - radius * 0.3, point.y - radius * 0.3, 0,
        point.x, point.y, radius,
      );
      droplet.addColorStop(0, 'rgba(255,255,255,0.95)');
      droplet.addColorStop(0.45, rgba(theme.inner, 0.55));
      droplet.addColorStop(1, rgba(theme.primary, 0.08));
      ctx.fillStyle = droplet;
      ctx.beginPath();
      ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
      ctx.fill();
      if (sparkle > 0.55) {
        const arm = radius * 2.2 * sparkle;
        ctx.lineWidth = 0.8;
        ctx.strokeStyle = rgba(theme.inner, 0.7 * sparkle * frame.glow);
        ctx.beginPath();
        ctx.moveTo(point.x - arm, point.y);
        ctx.lineTo(point.x + arm, point.y);
        ctx.moveTo(point.x, point.y - arm);
        ctx.lineTo(point.x, point.y + arm);
        ctx.stroke();
      }
    }
  }

  // Neon rim and a brighter tip edge.
  const rimColor = blade.kind === 'petal'
    ? mix(theme.inner, theme.outer, Math.pow(g, 0.8))
    : mix(theme.outer, theme.primary, 0.4);
  const rimStrength = (0.15 + 0.60 * facing) * (blade.kind === 'petal' ? 1 : 0.7);
  neonStroke([...outline, outline[0]], rimColor, rimStrength, frame);
  if (rimStrength > 0.42) {
    neonStroke(
      pts[ROWS - 1],
      blade.kind === 'petal' ? theme.inner : theme.primary,
      rimStrength * 0.9,
      frame,
    );
  }
}

/* ============================================================
   Scene pieces
   ============================================================ */

function drawBackground(frame) {
  const { cx, cy, scale, time } = frame;

  const base = ctx.createRadialGradient(
    cx, cy - scale * 1.2, 0, cx, cy, Math.max(W, H) * 0.75,
  );
  base.addColorStop(0, rgba(theme.deep, 0.95));
  base.addColorStop(0.45, '#07030f');
  base.addColorStop(1, '#020204');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, W, H);

  const halo = ctx.createRadialGradient(
    cx, cy - scale * 1.7, 0, cx, cy - scale * 1.7, scale * 3.4,
  );
  const haloAlpha = 0.24 + Math.sin(time * 1.4) * 0.06;
  halo.addColorStop(0, rgba(theme.primary, haloAlpha * frame.glow));
  halo.addColorStop(0.55, rgba(theme.hot, haloAlpha * 0.35 * frame.glow));
  halo.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, W, H);

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  // Aurora ribbons drifting behind the barrier.
  const ribbons = [
    { color: theme.accent, y: 0.10, amp: 20, alpha: 0.035, phase: 0 },
    { color: theme.primary, y: 0.17, amp: 30, alpha: 0.060, phase: 2.1 },
    { color: theme.hot, y: 0.25, amp: 38, alpha: 0.040, phase: 4.2 },
  ];
  for (const ribbon of ribbons) {
    ctx.beginPath();
    for (let i = 0; i <= 28; i++) {
      const x = i / 28 * W;
      const y = H * ribbon.y +
        Math.sin(i / 28 * 5.2 + time * 0.35 + ribbon.phase) * ribbon.amp;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    for (let i = 28; i >= 0; i--) {
      const x = i / 28 * W;
      const y = H * ribbon.y + 64 +
        Math.sin(i / 28 * 5.2 + time * 0.35 + ribbon.phase + 0.7) * ribbon.amp;
      ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = rgba(ribbon.color, ribbon.alpha * frame.glow);
    ctx.fill();
  }

  // Twinkling stars.
  for (const star of rose.stars) {
    const twinkle = Math.abs(Math.sin(time * 1.4 + star.phase));
    ctx.fillStyle = rgba(
      star.accent ? theme.accent : theme.inner,
      (0.08 + twinkle * 0.30) * frame.glow,
    );
    ctx.beginPath();
    ctx.arc(star.x * W, star.y * H, star.radius, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Instrument ring around the bloom: ticks and two dashed orbits.
  const center = frame.project({ x: 0, y: 1.62, z: 0 });
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = rgba(theme.primary, 0.17 * frame.glow);
  ctx.beginPath();
  for (let i = 0; i < 40; i++) {
    const angle = i / 40 * Math.PI * 2 + time * 0.05;
    const inner = scale * 1.96;
    const outer = scale * (2.09 + 0.13 * Math.sin(i * 2.7 + time * 1.3));
    ctx.moveTo(center.x + Math.cos(angle) * inner, center.y + Math.sin(angle) * inner);
    ctx.lineTo(center.x + Math.cos(angle) * outer, center.y + Math.sin(angle) * outer);
  }
  ctx.stroke();

  ctx.setLineDash([2, 7]);
  ctx.lineDashOffset = -time * 14;
  ctx.strokeStyle = rgba(theme.accent, 0.38 * frame.glow);
  ctx.beginPath();
  ctx.arc(center.x, center.y, scale * 1.88, 0, Math.PI * 2);
  ctx.stroke();

  ctx.setLineDash([16, 11]);
  ctx.lineDashOffset = time * 9;
  ctx.strokeStyle = rgba(theme.primary, 0.24 * frame.glow);
  ctx.beginPath();
  ctx.arc(center.x, center.y, scale * 2.24, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

function barrierCorners(frame) {
  const { half, bottom, top } = rose.barrier;
  return [
    { x: -half, y: bottom, z: -half },
    { x: half, y: bottom, z: -half },
    { x: half, y: bottom, z: half },
    { x: -half, y: bottom, z: half },
    { x: -half, y: top, z: -half },
    { x: half, y: top, z: -half },
    { x: half, y: top, z: half },
    { x: -half, y: top, z: half },
  ].map(frame.project);
}

const BARRIER_EDGES = [
  [0, 1], [1, 2], [2, 3], [3, 0],
  [4, 5], [5, 6], [6, 7], [7, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

function drawBarrier(frame, front) {
  const { half, bottom, top } = rose.barrier;
  const corners = barrierCorners(frame);

  if (!front) {
    // Floor grid.
    ctx.lineWidth = 1;
    ctx.strokeStyle = rgba(theme.primary, 0.13 * frame.glow);
    ctx.beginPath();
    for (let i = -3; i <= 3; i++) {
      const offset = i / 3 * half;
      const lines = [
        [{ x: offset, y: bottom, z: -half }, { x: offset, y: bottom, z: half }],
        [{ x: -half, y: bottom, z: offset }, { x: half, y: bottom, z: offset }],
      ];
      for (const [a, b] of lines) {
        const pa = frame.project(a);
        const pb = frame.project(b);
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
      }
    }
    ctx.stroke();
  }

  for (const [a, b] of BARRIER_EDGES) {
    const midZ = (corners[a].z + corners[b].z) / 2;
    if ((midZ > 0) !== front) continue;
    neonStroke([corners[a], corners[b]], theme.primary, front ? 0.5 : 0.22, frame);
    // Chromatic offset echo.
    ctx.lineWidth = 1;
    ctx.strokeStyle = rgba(theme.hot, (front ? 0.22 : 0.10) * frame.glow);
    tracePath([
      { x: corners[a].x + 1.6, y: corners[a].y + 1.6 },
      { x: corners[b].x + 1.6, y: corners[b].y + 1.6 },
    ]);
    ctx.stroke();
  }

  if (front) {
    // Scanning plane rising through the cube.
    const scanY = bottom + (frame.time * 0.14 % 1) * (top - bottom);
    const plane = [
      { x: -half, y: scanY, z: -half },
      { x: half, y: scanY, z: -half },
      { x: half, y: scanY, z: half },
      { x: -half, y: scanY, z: half },
    ].map(frame.project);
    tracePath(plane, true);
    ctx.fillStyle = rgba(theme.primary, 0.045 * frame.glow);
    ctx.fill();
    neonStroke([...plane, plane[0]], theme.accent, 0.28, frame);

    // Corner nodes.
    corners.forEach((corner, i) => {
      const size = (0.09 + Math.sin(frame.time * 3.2 + i * 1.7) * 0.02) *
        frame.scale * corner.s;
      ctx.save();
      ctx.translate(corner.x, corner.y);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = rgba(theme.inner, 0.95);
      ctx.fillRect(-size / 2, -size / 2, size, size);
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = rgba(theme.hot, 0.8 * frame.glow);
      ctx.strokeRect(-size, -size, size * 2, size * 2);
      ctx.restore();
    });
  }
}

function drawFloorSheen(frame) {
  const center = frame.project({ x: 0, y: rose.barrier.bottom, z: 0 });
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.translate(center.x, center.y);
  ctx.scale(1, 0.28);
  const radius = frame.scale * 2.5;
  const sheen = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
  sheen.addColorStop(0, rgba(theme.primary, 0.20 * frame.glow));
  sheen.addColorStop(0.55, rgba(theme.hot, 0.07 * frame.glow));
  sheen.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = sheen;
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawParticles(frame, front) {
  const limit = W < 640 ? 130 : 220;
  const dots = [];
  rose.particles.slice(0, limit).forEach((particle, i) => {
    const y = (particle.pos.y + 3.6 + frame.time * particle.speed) % 6.8 - 3.6;
    const point = frame.project({
      x: particle.pos.x + Math.cos(frame.time * 0.28 + particle.phase) * 0.22,
      y,
      z: particle.pos.z + Math.sin(frame.time * 0.33 + particle.phase * 1.3) * 0.18,
    });
    if ((point.z > 0.4) !== front) return;
    const twinkle = 0.5 + 0.5 * Math.sin(frame.time * 2.2 + particle.phase);
    dots.push({
      x: point.x,
      y: point.y,
      radius: particle.size * point.s * (0.7 + twinkle * 0.7),
      hot: i % 3 === 0,
      twinkle,
    });
  });

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const hot of [false, true]) {
    const color = hot ? theme.hot : theme.primary;
    for (const [scaleRadius, alpha] of [[2.6, 0.13], [0.55, 0.65]]) {
      ctx.fillStyle = rgba(color, alpha * frame.glow);
      ctx.beginPath();
      for (const dot of dots) {
        if (dot.hot !== hot) continue;
        const radius = dot.radius * scaleRadius * (0.6 + dot.twinkle * 0.5);
        ctx.moveTo(dot.x + radius, dot.y);
        ctx.arc(dot.x, dot.y, radius, 0, Math.PI * 2);
      }
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawStemAndThorns(frame) {
  const pts = rose.stem.map(frame.project);
  const left = [];
  const right = [];
  pts.forEach((point, i) => {
    const next = pts[Math.min(i + 1, pts.length - 1)];
    const prev = pts[Math.max(i - 1, 0)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const length = Math.hypot(dx, dy) || 1;
    const halfWidth = (0.055 + (1 - i / (pts.length - 1)) * 0.035) *
      frame.scale * point.s;
    left.push({
      x: point.x - dy / length * halfWidth,
      y: point.y + dx / length * halfWidth,
    });
    right.push({
      x: point.x + dy / length * halfWidth,
      y: point.y - dx / length * halfWidth,
    });
  });

  tracePath([...left, ...[...right].reverse()], true);
  ctx.fillStyle = 'rgba(5,16,10,0.98)';
  ctx.fill();
  neonStroke(left, theme.outer, 0.5, frame);
  neonStroke(right, theme.primary, 0.35, frame);

  // Longitudinal stripes.
  for (const edge of [left, right]) {
    const stripe = pts.map((point, i) => ({
      x: point.x + (edge[i].x - point.x) * 0.45,
      y: point.y + (edge[i].y - point.y) * 0.45,
    }));
    ctx.lineWidth = 0.6;
    ctx.strokeStyle = rgba(theme.outer, 0.3 * frame.glow);
    tracePath(stripe);
    ctx.stroke();
  }

  // Node rings where the leaves attach.
  for (const t of [0.24, 0.40, 0.56, 0.72, 0.87]) {
    const point = pts[Math.round(t * (pts.length - 1))];
    ctx.lineWidth = 1;
    ctx.strokeStyle = rgba(theme.primary, 0.45 * frame.glow);
    ctx.beginPath();
    ctx.ellipse(
      point.x, point.y,
      0.11 * frame.scale * point.s,
      0.05 * frame.scale * point.s,
      0, 0, Math.PI * 2,
    );
    ctx.stroke();
  }

  // A pulse of light travelling up the stem.
  const pulsePoint = pts[Math.floor((frame.time * 0.14 % 1) * (pts.length - 1))];
  const pulseRadius = frame.scale * 0.55;
  const pulse = ctx.createRadialGradient(
    pulsePoint.x, pulsePoint.y, 0,
    pulsePoint.x, pulsePoint.y, pulseRadius,
  );
  pulse.addColorStop(0, rgba(theme.primary, 0.35 * frame.glow));
  pulse.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = pulse;
  ctx.fillRect(
    pulsePoint.x - pulseRadius, pulsePoint.y - pulseRadius,
    pulseRadius * 2, pulseRadius * 2,
  );

  // Thorns.
  for (const thorn of rose.thorns) {
    const base = frame.project(thorn.base);
    const mid = frame.project(thorn.mid);
    const tip = frame.project(thorn.tip);
    const side = frame.project(thorn.sidePoint);
    const width = 0.055 * thorn.size * frame.scale * base.s;
    let sx = side.x - base.x;
    let sy = side.y - base.y;
    const sideLength = Math.hypot(sx, sy) || 1;
    sx = sx / sideLength * width;
    sy = sy / sideLength * width;
    const shape = [
      { x: base.x + sx, y: base.y + sy },
      { x: mid.x + sx * 0.45, y: mid.y + sy * 0.45 },
      tip,
      { x: mid.x - sx * 0.45, y: mid.y - sy * 0.45 },
      { x: base.x - sx, y: base.y - sy },
    ];
    tracePath(shape, true);
    ctx.fillStyle = 'rgba(16,4,24,0.97)';
    ctx.fill();
    neonStroke(
      [...shape, shape[0]],
      theme.hot,
      0.55 + 0.3 * Math.max(0, base.z / 2),
      frame,
    );
    ctx.lineWidth = 0.6;
    ctx.strokeStyle = rgba(theme.inner, 0.4 * frame.glow);
    tracePath([base, mid, tip]);
    ctx.stroke();
  }
}

function drawTendrils(frame) {
  rose.tendrils.forEach((tendril, i) => {
    const pts = tendril.map(frame.project);
    neonStroke(pts, i % 2 === 0 ? theme.primary : theme.accent, 0.5, frame);
    const end = pts[pts.length - 1];
    ctx.fillStyle = rgba(theme.inner, 0.85 * frame.glow);
    ctx.beginPath();
    ctx.arc(end.x, end.y, 2, 0, Math.PI * 2);
    ctx.fill();
  });
}

function drawBranch(frame) {
  const pts = rose.branch.map(frame.project);
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(3, frame.scale * 0.045);
  ctx.strokeStyle = 'rgba(7,19,11,0.98)';
  tracePath(pts);
  ctx.stroke();
  neonStroke(pts, theme.outer, 0.55, frame);
}

/* Ribbed calyx cupping the underside of the bloom. */
function drawCalyx(frame) {
  const profile = [
    [0.02, 0.60], [0.30, 0.70], [0.48, 0.94],
    [0.50, 1.18], [0.36, 1.42], [0.16, 1.56],
  ];
  const sidePoints = (sign) => profile.map(([radius, y]) => {
    const center = frame.project({ x: 0, y, z: 0 });
    return { ...center, x: center.x + sign * radius * frame.scale * center.s };
  });
  const left = sidePoints(-1);
  const right = sidePoints(1);

  tracePath([...left, ...[...right].reverse()], true);
  const gradient = ctx.createLinearGradient(left[2].x, 0, right[2].x, 0);
  gradient.addColorStop(0, 'rgba(6,18,11,0.98)');
  gradient.addColorStop(0.5, rgba(theme.deep, 0.97));
  gradient.addColorStop(1, 'rgba(6,18,11,0.98)');
  ctx.fillStyle = gradient;
  ctx.fill();
  neonStroke(left, theme.primary, 0.65, frame);
  neonStroke(right, theme.primary, 0.65, frame);

  for (const offset of [-0.62, -0.31, 0, 0.31, 0.62]) {
    const rib = profile.map(([radius, y]) => {
      const center = frame.project({ x: 0, y, z: 0 });
      return {
        ...center,
        x: center.x + offset * radius * frame.scale * center.s,
      };
    });
    ctx.lineWidth = 0.6;
    ctx.strokeStyle = rgba(
      theme.primary,
      (offset === 0 ? 0.40 : 0.24) * frame.glow,
    );
    tracePath(rib);
    ctx.stroke();
  }
}

const RINGS = [
  { radius: 2.55, tilt: 0.46, roll: -0.16, y: 1.45, colorKey: 'primary', speed: 0.50, phase: 0, orbs: 3, strength: 1 },
  { radius: 2.92, tilt: -0.32, roll: 0.22, y: 1.20, colorKey: 'accent', speed: -0.34, phase: 2.2, orbs: 2, strength: 0.75 },
];

function ringPoint(ring, angle) {
  const px = Math.cos(angle) * ring.radius;
  const pz = Math.sin(angle) * ring.radius;
  const py = -pz * Math.sin(ring.tilt);
  return {
    x: px * Math.cos(ring.roll) - py * Math.sin(ring.roll),
    y: ring.y + px * Math.sin(ring.roll) + py * Math.cos(ring.roll),
    z: pz * Math.cos(ring.tilt),
  };
}

function drawRings(frame, front) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';

  for (const ring of RINGS) {
    const color = theme[ring.colorKey];
    const points = [];
    for (let i = 0; i < 96; i++) {
      points.push(frame.project(ringPoint(ring, i / 96 * Math.PI * 2)));
    }
    for (const [width, alpha] of [[5, 0.07], [2, 0.18], [0.9, 0.55]]) {
      ctx.lineWidth = width;
      ctx.strokeStyle = rgba(color, alpha * ring.strength * frame.glow);
      ctx.beginPath();
      for (let i = 0; i < 96; i++) {
        const a = points[i];
        const b = points[(i + 1) % 96];
        if (((a.z + b.z) / 2 > 0) !== front) continue;
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
    }

    for (let i = 0; i < ring.orbs; i++) {
      const angle = frame.time * ring.speed + ring.phase +
        i / ring.orbs * Math.PI * 2;
      const orb = frame.project(ringPoint(ring, angle));
      if ((orb.z > 0) !== front) continue;

      // Trail behind the orb.
      ctx.lineWidth = 2;
      ctx.strokeStyle = rgba(color, 0.45 * frame.glow);
      ctx.beginPath();
      for (let step = 0; step <= 10; step++) {
        const trailAngle = angle -
          Math.sign(ring.speed) * 0.55 * (1 - step / 10);
        const point = frame.project(ringPoint(ring, trailAngle));
        if (step === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      }
      ctx.stroke();

      const radius = frame.scale * 0.085 * orb.s;
      const glow = ctx.createRadialGradient(
        orb.x, orb.y, 0, orb.x, orb.y, radius * 2.4,
      );
      glow.addColorStop(0, 'rgba(255,250,255,0.95)');
      glow.addColorStop(0.3, rgba(color, 0.85 * frame.glow));
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(orb.x, orb.y, radius * 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawHeart(frame) {
  const center = frame.project(rose.heart);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  const pulse = 0.85 + Math.sin(frame.time * 2.4) * 0.22;
  const radius = frame.scale * 0.40 * pulse;
  const glow = ctx.createRadialGradient(
    center.x, center.y, 0, center.x, center.y, radius,
  );
  glow.addColorStop(0, `rgba(255,240,255,${0.55 * Math.min(1.2, frame.glow)})`);
  glow.addColorStop(0.25, rgba(theme.inner, 0.38 * frame.glow));
  glow.addColorStop(0.6, rgba(theme.hot, 0.16 * frame.glow));
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(center.x, center.y, radius, 0, Math.PI * 2);
  ctx.fill();

  // Spiral of light in the very centre.
  const spiral = [];
  for (let i = 0; i <= 60; i++) {
    const f = i / 60;
    const angle = frame.time * 0.18 + f * Math.PI * 4.4;
    const distance = frame.scale * 0.19 * Math.pow(f, 0.8) * center.s;
    spiral.push({
      x: center.x + Math.cos(angle) * distance,
      y: center.y + Math.sin(angle) * distance * 0.62,
    });
  }
  neonStroke(spiral, theme.inner, 0.45, frame);

  // Floating sparkles around the bloom.
  for (const sparkle of rose.sparkles) {
    const point = frame.project(sparkle.pos);
    if (point.z < -0.5) continue;
    const strength = Math.max(0, Math.sin(frame.time * 2.6 + sparkle.phase));
    if (strength < 0.25) continue;
    const arm = 2.2 * strength * point.s;
    ctx.lineWidth = 1;
    ctx.strokeStyle = rgba(theme.inner, 0.8 * strength * frame.glow);
    ctx.beginPath();
    ctx.moveTo(point.x - arm * 2.4, point.y);
    ctx.lineTo(point.x + arm * 2.4, point.y);
    ctx.moveTo(point.x, point.y - arm * 2.4);
    ctx.lineTo(point.x, point.y + arm * 2.4);
    ctx.stroke();
    ctx.fillStyle = `rgba(255,245,255,${0.9 * strength})`;
    ctx.beginPath();
    ctx.arc(point.x, point.y, arm * 0.55, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawFallingPetals(frame) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 16; i++) {
    const seed = i * 0.618 % 1;
    const cycle = (frame.time * (0.045 + (i % 5) * 0.008) + seed) % 1;
    const fade = Math.sin(cycle * Math.PI);
    if (fade < 0.05) continue;

    const angle = seed * Math.PI * 2 +
      frame.time * 0.22 * (i % 2 ? 1 : -1) + cycle * 1.6;
    const distance = 1.35 + (i * 29 % 10) / 10 * 1.5;
    const point = frame.project({
      x: Math.cos(angle) * distance,
      y: 3.1 - cycle * 6.6,
      z: Math.sin(angle) * distance,
    });
    const size = frame.scale * (0.07 + (i * 13 % 7) * 0.012) * point.s;
    const rotation = frame.time * (0.6 + (i % 4) * 0.23) * (i % 2 ? 1 : -1) +
      seed * Math.PI * 2;

    ctx.save();
    ctx.translate(point.x, point.y);
    ctx.rotate(rotation);
    ctx.beginPath();
    ctx.moveTo(0, -size);
    ctx.quadraticCurveTo(size * 0.75, -size * 0.25, 0, size);
    ctx.quadraticCurveTo(-size * 0.75, -size * 0.25, 0, -size);
    ctx.fillStyle = rgba(mix(theme.primary, theme.inner, 0.35), 0.28 * fade * frame.glow);
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = rgba(theme.inner, 0.65 * fade * frame.glow);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, -size * 0.8);
    ctx.lineTo(0, size * 0.8);
    ctx.strokeStyle = rgba(theme.inner, 0.4 * fade * frame.glow);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

/* Bloom: shrink the frame, then lay it back over itself slightly
   enlarged. Skipped on alternate frames if drawing runs slow. */
function applyBloom(frame) {
  if (frameCost > 34 && frameCount % 2 === 0) return;
  const smallWidth = Math.max(2, Math.floor(W / 4));
  const smallHeight = Math.max(2, Math.floor(H / 4));
  if (bloomCanvas.width !== smallWidth || bloomCanvas.height !== smallHeight) {
    bloomCanvas.width = smallWidth;
    bloomCanvas.height = smallHeight;
  }
  const bloomCtx = bloomCanvas.getContext('2d');
  bloomCtx.globalCompositeOperation = 'source-over';
  bloomCtx.clearRect(0, 0, smallWidth, smallHeight);
  bloomCtx.drawImage(canvas, 0, 0, smallWidth, smallHeight);

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.imageSmoothingEnabled = true;
  ctx.globalAlpha = 0.26 * frame.glow;
  const grow = 1.02;
  ctx.drawImage(
    bloomCanvas,
    -W * (grow - 1) / 2, -H * (grow - 1) / 2,
    W * grow, H * grow,
  );
  ctx.restore();
}

function draw(time) {
  const frame = makeFrame(time);
  drawBackground(frame);
  drawBarrier(frame, false);
  drawFloorSheen(frame);
  drawParticles(frame, false);
  drawSorted(rose.fallen, frame);

  const leaves = sortedByDepth(rose.leaves, frame);
  for (const { blade, z } of leaves) {
    if (z <= 0) drawBlade(blade, frame);
  }
  drawStemAndThorns(frame);
  drawTendrils(frame);
  for (const { blade, z } of leaves) {
    if (z > 0) drawBlade(blade, frame);
  }

  drawBranch(frame);
  drawSorted(rose.budSepals, frame);
  drawSorted(rose.budPetals, frame);
  drawCalyx(frame);
  drawSorted(rose.sepals, frame);
  drawRings(frame, false);
  drawSorted(rose.petals, frame);
  drawHeart(frame);
  drawRings(frame, true);
  drawFallingPetals(frame);
  drawParticles(frame, true);
  drawBarrier(frame, true);
  applyBloom(frame);
}

/* ============================================================
   Interaction: drag to orbit, pinch or scroll to zoom
   ============================================================ */

const pointers = new Map();
let pinchDistance = 0;
let lastMoveTime = 0;

canvas.addEventListener('pointerdown', (event) => {
  canvas.setPointerCapture(event.pointerId);
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  spinVelocity = 0;
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
  }
});

canvas.addEventListener('pointermove', (event) => {
  const previous = pointers.get(event.pointerId);
  if (!previous) return;
  const dx = event.clientX - previous.x;
  const dy = event.clientY - previous.y;
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchDistance > 0) {
      view.zoom = clamp(view.zoom * distance / pinchDistance, 0.55, 2.4);
    }
    pinchDistance = distance;
    return;
  }

  view.azimuth -= dx * 0.008;
  view.elevation = clamp(view.elevation + dy * 0.005, -0.45, 1.15);
  const now = performance.now();
  const dt = Math.max(1, now - lastMoveTime) / 1000;
  lastMoveTime = now;
  spinVelocity = -dx * 0.008 / dt;
});

function endPointer(event) {
  pointers.delete(event.pointerId);
  pinchDistance = 0;
  spinVelocity = clamp(spinVelocity, -2.4, 2.4);
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  view.zoom = clamp(view.zoom * Math.exp(-event.deltaY * 0.0012), 0.55, 2.4);
}, { passive: false });

canvas.addEventListener('dblclick', () => {
  Object.assign(view, HOME_VIEW);
  spinVelocity = 0;
});

canvas.addEventListener('keydown', (event) => {
  const step = 0.12;
  if (event.key === 'ArrowLeft') view.azimuth += step;
  else if (event.key === 'ArrowRight') view.azimuth -= step;
  else if (event.key === 'ArrowUp') {
    view.elevation = clamp(view.elevation - step * 0.6, -0.45, 1.15);
  } else if (event.key === 'ArrowDown') {
    view.elevation = clamp(view.elevation + step * 0.6, -0.45, 1.15);
  } else if (event.key === '+' || event.key === '=') {
    view.zoom = clamp(view.zoom * 1.1, 0.55, 2.4);
  } else if (event.key === '-') {
    view.zoom = clamp(view.zoom / 1.1, 0.55, 2.4);
  } else if (event.key.toLowerCase() === 'r') {
    Object.assign(view, HOME_VIEW);
    spinVelocity = 0;
  } else {
    return;
  }
  event.preventDefault();
});

/* ---------- colour bar ---------- */

function setThemeVars(t) {
  const root = document.documentElement.style;
  root.setProperty('--primary', t.primary);
  root.setProperty('--hot', t.hot);
  root.setProperty('--inner', t.inner);
  root.setProperty('--accent', t.accent);
}

/* Ease the live theme toward its target so the rose, the barrier
   and the colour bar all crossfade together instead of snapping. */
function updateTheme(now) {
  if (!themeStart) return;
  const t = Math.min(1, (now - themeStart) / THEME_FADE_MS);
  const eased = t * t * (3 - 2 * t);   // smoothstep
  theme = {
    primary: mix(themeFrom.primary, themeTo.primary, eased),
    hot: mix(themeFrom.hot, themeTo.hot, eased),
    inner: mix(themeFrom.inner, themeTo.inner, eased),
    outer: mix(themeFrom.outer, themeTo.outer, eased),
    accent: mix(themeFrom.accent, themeTo.accent, eased),
    deep: mix(themeFrom.deep, themeTo.deep, eased),
  };
  setThemeVars(theme);
  if (t >= 1) themeStart = 0;
}

function applyTheme(id, instant = false) {
  themeFrom = { ...theme };
  themeTo = { ...(THEMES[id] || THEMES.violet) };
  if (instant || reducedMotion) {
    theme = { ...themeTo };
    themeStart = 0;
    setThemeVars(theme);
  } else {
    themeStart = performance.now();
  }
  for (const button of orbButtons) {
    const active = button.dataset.theme === id;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  }
}

for (const button of orbButtons) {
  const orbTheme = THEMES[button.dataset.theme];
  if (orbTheme) {
    button.style.setProperty('--orb-primary', orbTheme.primary);
    button.style.setProperty('--orb-hot', orbTheme.hot);
    button.style.setProperty('--orb-inner', orbTheme.inner);
    button.style.setProperty('--orb-outer', orbTheme.outer);
  }
  button.addEventListener('click', () => applyTheme(button.dataset.theme));
}
applyTheme('violet', true);

/* ---------- sizing and main loop ---------- */

function resize() {
  const rect = stage.getBoundingClientRect();
  W = Math.max(1, rect.width);
  H = Math.max(1, rect.height);
  const dprCap = W < 640 ? 1.35 : 1.15;
  const dpr = Math.min(window.devicePixelRatio || 1, dprCap);
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
new ResizeObserver(resize).observe(stage);
resize();

let lastTime = performance.now();
let lastDraw = 0;

function frame(now) {
  requestAnimationFrame(frame);
  if (now - lastDraw < 30) return;   // cap near 30fps, glow hides it
  const dt = Math.min(0.05, (now - lastTime) / 1000 || 0.016);
  lastTime = now;
  lastDraw = now;
  frameCount++;

  view.azimuth += spinVelocity * dt;
  spinVelocity *= Math.pow(0.12, dt);
  if (autoSpin && Math.abs(spinVelocity) < 0.02) {
    view.azimuth += dt * 0.14;
  }

  updateTheme(now);
  const start = performance.now();
  draw(now / 1000);
  frameCost = frameCost * 0.9 + (performance.now() - start) * 0.1;
}
requestAnimationFrame(frame);
