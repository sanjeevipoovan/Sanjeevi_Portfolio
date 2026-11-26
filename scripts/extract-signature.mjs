#!/usr/bin/env node
/**
 * Extracts the blue ballpoint signature from a photographed notebook page.
 *
 * Pipeline:
 *   1. Flat-field paper normalisation — 40x40 tiles, 85th-percentile luminance,
 *      bilinearly interpolated so the left-to-right lighting falloff is removed.
 *   2. Blue-ink / bleed-through separation — 0.38 * darkness + 1.45 * blue bias,
 *      measured against the local paper chroma.
 *   3. 8-connected component filtering — keeps continuous letter strokes and the
 *      two intentional dots, drops paper dust, preserves a 1px anti-aliased fringe.
 *      Marks from other writing on the page are removed once the ink is fitted,
 *      using the reveal-stroke envelope as the signature boundary.
 *   4. Trim, fit to the 1103x478 frame, tint #F4F4F5, write RGBA PNG.
 *
 * The crop is centred on the signature's blue components; SIGNATURE_CROP=x,y,w,h
 * overrides it for a photo with unusual framing.
 *
 * Usage:
 *   node scripts/extract-signature.mjs [source] [output]
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { PNG } from "pngjs";

const SOURCE = resolve(
  process.argv[2] ?? "public/assets/aistudio/image_1613a9e8.png"
);
const OUTPUT = resolve(
  process.argv[3] ?? "public/assets/sanjeevi-signature.png"
);

const CROP_WIDTH = 1220;
const CROP_HEIGHT = 520;
const TARGET_WIDTH = 1103;
const TARGET_HEIGHT = 478;
const TILE = 40;
const TINT = { r: 0xf4, g: 0xf4, b: 0xf5 };

const clamp01 = (value) => (value < 0 ? 0 : value > 1 ? 1 : value);

if (!existsSync(SOURCE)) {
  console.error(
    `[extract-signature] Source photo not found: ${SOURCE}\n` +
      "Place the original photo there (or pass a path) and re-run."
  );
  process.exit(1);
}

const photo = PNG.sync.read(readFileSync(SOURCE));
const { width: photoW, height: photoH, data: photoData } = photo;

/**
 * Centre the 1220x520 crop on the signature's blue components. Components that
 * touch the photo's top edge are cut-off writing from the page above, not the
 * signature, so they must not drag the crop upward.
 */
const crop = parseCropOverride() ?? locateCrop();
const cropW = crop.width;
const cropH = crop.height;

function parseCropOverride() {
  const raw = process.env.SIGNATURE_CROP;
  if (!raw) return null;
  const [x, y, width, height] = raw.split(",").map(Number);
  if ([x, y, width, height].some((value) => !Number.isFinite(value))) {
    throw new Error("SIGNATURE_CROP must be 'x,y,width,height'");
  }
  return { x, y, width, height };
}

function locateCrop() {
  const width = Math.min(CROP_WIDTH, photoW);
  const height = Math.min(CROP_HEIGHT, photoH);
  const blue = new Uint8Array(photoW * photoH);

  for (let i = 0; i < photoW * photoH; i += 1) {
    const o = i * 4;
    const r = photoData[o];
    const g = photoData[o + 1];
    const b = photoData[o + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    blue[i] = b - r > 18 && lum < 185 ? 1 : 0;
  }

  const seen = new Uint8Array(photoW * photoH);
  let minX = photoW;
  let minY = photoH;
  let maxX = -1;
  let maxY = -1;

  for (let start = 0; start < photoW * photoH; start += 1) {
    if (!blue[start] || seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    let size = 0;
    let touchesTop = false;
    const bounds = { minX: photoW, minY: photoH, maxX: 0, maxY: 0 };

    while (stack.length) {
      const p = stack.pop();
      const x = p % photoW;
      const y = (p - x) / photoW;
      size += 1;
      if (y === 0) touchesTop = true;
      if (x < bounds.minX) bounds.minX = x;
      if (x > bounds.maxX) bounds.maxX = x;
      if (y < bounds.minY) bounds.minY = y;
      if (y > bounds.maxY) bounds.maxY = y;

      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (!dx && !dy) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= photoW || ny >= photoH) continue;
          const np = ny * photoW + nx;
          if (blue[np] && !seen[np]) {
            seen[np] = 1;
            stack.push(np);
          }
        }
      }
    }

    // Skip cut-off writing along the top edge and notes in the top quarter.
    if (size < 60 || touchesTop || bounds.maxY < photoH * 0.25) continue;
    minX = Math.min(minX, bounds.minX);
    minY = Math.min(minY, bounds.minY);
    maxX = Math.max(maxX, bounds.maxX);
    maxY = Math.max(maxY, bounds.maxY);
  }

  const hasBounds = maxX >= minX && maxY >= minY;
  const inkX = hasBounds ? (minX + maxX) / 2 : photoW / 2;
  const inkY = hasBounds ? (minY + maxY) / 2 : photoH / 2;
  const x = Math.round(Math.min(Math.max(inkX - width / 2, 0), photoW - width));
  const y = Math.round(Math.min(Math.max(inkY - height / 2, 0), photoH - height));

  return { x, y, width, height };
}

/* ---------- 1. flat-field paper normalisation ---------- */

const tilesX = Math.max(2, Math.ceil(cropW / TILE) + 1);
const tilesY = Math.max(2, Math.ceil(cropH / TILE) + 1);
const fieldLum = new Float32Array(tilesX * tilesY);
const fieldR = new Float32Array(tilesX * tilesY);
const fieldB = new Float32Array(tilesX * tilesY);

for (let ty = 0; ty < tilesY; ty += 1) {
  for (let tx = 0; tx < tilesX; tx += 1) {
    const cx = Math.round((tx / (tilesX - 1)) * (cropW - 1));
    const cy = Math.round((ty / (tilesY - 1)) * (cropH - 1));
    const x0 = Math.max(0, cx - TILE / 2);
    const x1 = Math.min(cropW, cx + TILE / 2);
    const y0 = Math.max(0, cy - TILE / 2);
    const y1 = Math.min(cropH, cy + TILE / 2);

    const lums = [];
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const i = ((crop.y + y) * photoW + (crop.x + x)) * 4;
        lums.push(
          (0.299 * photoData[i] +
            0.587 * photoData[i + 1] +
            0.114 * photoData[i + 2]) /
            255
        );
      }
    }

    lums.sort((a, b) => a - b);
    const p85 = lums.length
      ? lums[Math.min(lums.length - 1, Math.floor(lums.length * 0.85))]
      : 0.9;

    // Paper chroma: mean of the brightest 15% of the tile (the paper, not ink).
    let rSum = 0;
    let bSum = 0;
    let n = 0;
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const i = ((crop.y + y) * photoW + (crop.x + x)) * 4;
        const lum =
          (0.299 * photoData[i] +
            0.587 * photoData[i + 1] +
            0.114 * photoData[i + 2]) /
          255;
        if (lum >= p85 - 0.02) {
          rSum += photoData[i] / 255;
          bSum += photoData[i + 2] / 255;
          n += 1;
        }
      }
    }

    const slot = ty * tilesX + tx;
    fieldLum[slot] = p85;
    fieldR[slot] = n ? rSum / n : 0.9;
    fieldB[slot] = n ? bSum / n : 0.88;
  }
}

function sampleField(field, x, y) {
  const fx = (x / (cropW - 1)) * (tilesX - 1);
  const fy = (y / (cropH - 1)) * (tilesY - 1);
  const x0 = Math.min(tilesX - 1, Math.floor(fx));
  const y0 = Math.min(tilesY - 1, Math.floor(fy));
  const x1 = Math.min(tilesX - 1, x0 + 1);
  const y1 = Math.min(tilesY - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const top = field[y0 * tilesX + x0] * (1 - tx) + field[y0 * tilesX + x1] * tx;
  const bottom =
    field[y1 * tilesX + x0] * (1 - tx) + field[y1 * tilesX + x1] * tx;
  return top * (1 - ty) + bottom * ty;
}

/* ---------- 2. ink strength ---------- */

const pixels = cropW * cropH;
const strength = new Float32Array(pixels);
const blueBias = new Float32Array(pixels);
const alpha = new Uint8Array(pixels);

for (let y = 0; y < cropH; y += 1) {
  for (let x = 0; x < cropW; x += 1) {
    const p = y * cropW + x;
    const i = ((crop.y + y) * photoW + (crop.x + x)) * 4;
    const r = photoData[i] / 255;
    const g = photoData[i + 1] / 255;
    const b = photoData[i + 2] / 255;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;

    const paperLum = sampleField(fieldLum, x, y);
    const paperR = sampleField(fieldR, x, y);
    const paperB = sampleField(fieldB, x, y);

    const darkness = clamp01((paperLum - lum) / Math.max(paperLum, 0.05));
    const bias = (b - r) - (paperB - paperR);

    strength[p] = 0.38 * darkness + 1.45 * bias;
    blueBias[p] = bias;
    alpha[p] = Math.round(clamp01((strength[p] - 0.14) / 0.2) * 255);
  }
}

/* ---------- 3. 8-connected component filtering ---------- */

const BINARY = 0.22;
const KEEP_AREA = 80;
const KEEP_BIAS = 0.035;
const binary = new Uint8Array(pixels);
for (let p = 0; p < pixels; p += 1) {
  binary[p] = strength[p] >= BINARY ? 1 : 0;
}

const visited = new Uint8Array(pixels);
const keep = new Uint8Array(pixels);
const stack = new Int32Array(pixels);
const component = new Int32Array(pixels);
let keptComponents = 0;
let droppedComponents = 0;
let keptDots = 0;

for (let start = 0; start < pixels; start += 1) {
  if (!binary[start] || visited[start]) continue;

  let top = 0;
  stack[top++] = start;
  visited[start] = 1;
  let size = 0;
  let biasSum = 0;
  let minX = cropW;
  let maxX = 0;
  let minY = cropH;
  let maxY = 0;

  while (top > 0) {
    const p = stack[--top];
    component[size++] = p;
    const x = p % cropW;
    const y = (p - x) / cropW;
    biasSum += blueBias[p];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;

    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (!dx && !dy) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= cropW || ny >= cropH) continue;
        const np = ny * cropW + nx;
        if (binary[np] && !visited[np]) {
          visited[np] = 1;
          stack[top++] = np;
        }
      }
    }
  }

  const meanBias = biasSum / size;
  const boxW = maxX - minX + 1;
  const boxH = maxY - minY + 1;
  const fill = size / (boxW * boxH);

  const isStroke = size >= KEEP_AREA && meanBias >= KEEP_BIAS;
  const isDot =
    size >= 6 &&
    size < KEEP_AREA &&
    meanBias >= KEEP_BIAS * 2.2 &&
    boxW <= 34 &&
    boxH <= 34 &&
    fill >= 0.2;

  if (isStroke || isDot) {
    keptComponents += 1;
    if (isDot) keptDots += 1;
    for (let k = 0; k < size; k += 1) keep[component[k]] = 1;
  } else {
    droppedComponents += 1;
  }
}

/* ---------- 3b. 1px anti-aliased fringe ---------- */

const fringe = new Uint8Array(pixels);
for (let y = 0; y < cropH; y += 1) {
  for (let x = 0; x < cropW; x += 1) {
    const p = y * cropW + x;
    if (keep[p]) continue;
    let touches = false;
    for (let dy = -1; dy <= 1 && !touches; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= cropW || ny >= cropH) continue;
        if (keep[ny * cropW + nx]) {
          touches = true;
          break;
        }
      }
    }
    if (touches) fringe[p] = 1;
  }
}

/* ---------- 3c. drop page marks outside the signature envelope ---------- */

/** Stroke centre lines from HandwrittenSignature.tsx (keep in sync). */
const STROKE_PATHS = [
  "M 90 192 C 84 285 72 380 54 478",
  "M 20 268 C 6 212 40 184 108 186 C 180 188 214 212 198 254 C 178 296 146 326 106 350",
  "M 186 336 L 210 330",
  "M 442 180 C 462 125 436 108 408 132 C 378 162 384 246 414 316 C 424 342 394 366 372 358 C 362 350 388 326 432 312 C 492 294 552 292 590 268 C 618 228 632 150 622 120 C 606 142 562 280 534 374 C 528 390 548 368 566 340 C 618 296 688 274 726 244 C 718 286 708 326 700 364",
  "M 718 196 L 746 194",
  "M 838 302 C 864 218 914 96 884 6 C 874 62 896 170 890 250 C 930 218 972 204 1014 196 C 1032 154 1042 110 1041 80 C 1034 176 1022 262 1012 346",
  "M 980 288 C 1014 272 1054 248 1098 224",
];

function flattenPath(d) {
  const tokens = d.match(/[MLCZmlcz]|-?\d*\.?\d+/g) ?? [];
  const points = [];
  let index = 0;
  let cursor = { x: 0, y: 0 };
  let command = null;

  const read = () => Number(tokens[index++]);

  while (index < tokens.length) {
    if (/^[MLCZmlcz]$/.test(tokens[index])) {
      command = tokens[index++];
      if (!tokens[index] || /^[A-Za-z]$/.test(tokens[index])) continue;
    }
    if (command === "M" || command === "L") {
      cursor = { x: read(), y: read() };
      points.push(cursor);
    } else if (command === "C") {
      const c1 = { x: read(), y: read() };
      const c2 = { x: read(), y: read() };
      const end = { x: read(), y: read() };
      for (let step = 1; step <= 16; step += 1) {
        const t = step / 16;
        const mt = 1 - t;
        points.push({
          x:
            mt * mt * mt * cursor.x +
            3 * mt * mt * t * c1.x +
            3 * mt * t * t * c2.x +
            t * t * t * end.x,
          y:
            mt * mt * mt * cursor.y +
            3 * mt * mt * t * c1.y +
            3 * mt * t * t * c2.y +
            t * t * t * end.y,
        });
      }
      cursor = end;
    } else {
      index += 1;
    }
  }

  return points;
}

const ENVELOPE = 34;
const strokeSegments = STROKE_PATHS.flatMap((d) => {
  const points = flattenPath(d);
  const segments = [];
  for (let i = 1; i < points.length; i += 1) {
    segments.push([
      points[i - 1].x,
      points[i - 1].y,
      points[i].x,
      points[i].y,
    ]);
  }
  return segments;
});

function distanceToStrokes(x, y) {
  let nearest = Infinity;
  for (const [ax, ay, bx, by] of strokeSegments) {
    const dx = bx - ax;
    const dy = by - ay;
    const lengthSq = dx * dx + dy * dy;
    let t = lengthSq === 0 ? 0 : ((x - ax) * dx + (y - ay) * dy) / lengthSq;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const distance = Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
    if (distance < nearest) nearest = distance;
    if (nearest <= ENVELOPE) return nearest;
  }
  return nearest;
}

/** Connected components in the finished target frame. */
function dropOffSignatureMarks(png) {
  const { width, height, data } = png;
  const seen = new Uint8Array(width * height);
  let dropped = 0;

  for (let start = 0; start < width * height; start += 1) {
    if (data[start * 4 + 3] < 8 || seen[start]) continue;
    const stack = [start];
    const members = [];
    seen[start] = 1;
    let nearest = Infinity;

    while (stack.length) {
      const p = stack.pop();
      members.push(p);
      const x = p % width;
      const y = (p - x) / width;
      const distance = distanceToStrokes(x, y);
      if (distance < nearest) nearest = distance;

      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (!dx && !dy) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const np = ny * width + nx;
          if (data[np * 4 + 3] >= 8 && !seen[np]) {
            seen[np] = 1;
            stack.push(np);
          }
        }
      }
    }

    if (nearest > ENVELOPE) {
      dropped += 1;
      for (const p of members) data[p * 4 + 3] = 0;
    }
  }

  return dropped;
}

/* ---------- 4. trim, fit 1103x478, tint, encode ---------- */

let minX = cropW;
let maxX = -1;
let minY = cropH;
let maxY = -1;
for (let y = 0; y < cropH; y += 1) {
  for (let x = 0; x < cropW; x += 1) {
    const p = y * cropW + x;
    if (!keep[p] && !fringe[p]) continue;
    if (alpha[p] <= 0 && !keep[p]) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
}

if (maxX < minX || maxY < minY) {
  console.error("[extract-signature] No ink survived filtering.");
  process.exit(1);
}

const trimW = maxX - minX + 1;
const trimH = maxY - minY + 1;
const scaleX = TARGET_WIDTH / trimW;
const scaleY = TARGET_HEIGHT / trimH;
const out = new PNG({ width: TARGET_WIDTH, height: TARGET_HEIGHT });

for (let y = 0; y < TARGET_HEIGHT; y += 1) {
  for (let x = 0; x < TARGET_WIDTH; x += 1) {
    const sx = Math.min(trimW - 1, Math.round((x + 0.5) / scaleX - 0.5));
    const sy = Math.min(trimH - 1, Math.round((y + 0.5) / scaleY - 0.5));
    const p = (minY + sy) * cropW + (minX + sx);

    let a = 0;
    if (keep[p]) {
      a = 255;
    } else if (fringe[p]) {
      a = alpha[p];
    }

    const o = (y * TARGET_WIDTH + x) * 4;
    out.data[o] = TINT.r;
    out.data[o + 1] = TINT.g;
    out.data[o + 2] = TINT.b;
    out.data[o + 3] = a;
  }
}

const droppedMarks = dropOffSignatureMarks(out);

mkdirSync(dirname(OUTPUT), { recursive: true });
writeFileSync(OUTPUT, PNG.sync.write(out));

console.log(
  [
    `[extract-signature] ${SOURCE} -> ${OUTPUT}`,
    `  photo:        ${photoW}x${photoH}`,
    `  crop:         ${cropW}x${cropH} @ ${crop.x},${crop.y}`,
    `  ink bbox:     ${trimW}x${trimH} (${(TARGET_WIDTH / trimW).toFixed(3)}x / ${(TARGET_HEIGHT / trimH).toFixed(3)}y fit)`,
    `  components:   ${keptComponents} kept (${keptDots} dots), ${droppedComponents} dropped`,
    `  page marks:   ${droppedMarks} dropped outside the signature envelope`,
    `  output:       ${TARGET_WIDTH}x${TARGET_HEIGHT} RGBA #F4F4F5`,
  ].join("\n")
);
