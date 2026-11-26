#!/usr/bin/env node
/**
 * Verifies that the seven SVG reveal strokes cover every visible pixel of the
 * extracted signature. A pixel counts as covered when its centre lies within
 * the stroke radius (strokeWidth 58 -> 29px) of a stroke centreline.
 *
 * Usage: node scripts/verify-signature-coverage.mjs [asset]
 */

import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { PNG } from "pngjs";

const ASSET = resolve(
  process.argv[2] ?? "public/assets/sanjeevi-signature.png"
);

const STROKES = [
  ["p-stem", "M 90 192 C 84 285 72 380 54 478"],
  ["p-loop", "M 20 268 C 6 212 40 184 108 186 C 180 188 214 212 198 254 C 178 296 146 326 106 350"],
  ["p-dot", "M 186 336 L 210 330"],
  ["sanjeevi-flow", "M 442 180 C 462 125 436 108 408 132 C 378 162 384 246 414 316 C 424 342 394 366 372 358 C 362 350 388 326 432 312 C 492 294 552 292 590 268 C 618 228 632 150 622 120 C 606 142 562 280 534 374 C 528 390 548 368 566 340 C 618 296 688 274 726 244 C 718 286 708 326 700 364"],
  ["i-dot", "M 718 196 L 746 194"],
  ["surname-loop", "M 838 302 C 864 218 914 96 884 6 C 874 62 896 170 890 250 C 930 218 972 204 1014 196 C 1032 154 1042 110 1041 80 C 1034 176 1022 262 1012 346"],
  ["final-cross", "M 980 288 C 1014 272 1054 248 1098 224"],
];

const STROKE_RADIUS = 29;
/** Anti-aliased edge pixels may centre up to a pixel past the nominal radius. */
const AA_TOLERANCE = 1;

if (!existsSync(ASSET)) {
  console.error(
    `[verify-coverage] Missing ${ASSET}\n` +
      "Run scripts/extract-signature.mjs once the source photo is available."
  );
  process.exit(1);
}

/** Flatten absolute M/L/C/Z commands to a polyline. */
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
      if (!tokens[index] || /^[A-Za-z]$/.test(tokens[index])) {
        if (command.toUpperCase() === "Z" && points.length) {
          points.push({ ...points[0] });
        }
        continue;
      }
    }

    switch (command) {
      case "M":
      case "L": {
        cursor = { x: read(), y: read() };
        points.push({ ...cursor });
        break;
      }
      case "C": {
        const c1 = { x: read(), y: read() };
        const c2 = { x: read(), y: read() };
        const end = { x: read(), y: read() };
        for (let step = 1; step <= 24; step += 1) {
          const t = step / 24;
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
        break;
      }
      default:
        index += 1;
    }
  }

  return points;
}

function pointToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  let t = lengthSq === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / lengthSq;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

const geometry = STROKES.map(([id, d]) => {
  const points = flattenPath(d);
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const pad = STROKE_RADIUS + AA_TOLERANCE + 2;
  return {
    id,
    points,
    bounds: {
      minX: Math.min(...xs) - pad,
      maxX: Math.max(...xs) + pad,
      minY: Math.min(...ys) - pad,
      maxY: Math.max(...ys) + pad,
    },
  };
});

const png = PNG.sync.read(readFileSync(ASSET));
const { width, height, data } = png;

let inkPixels = 0;
let missed = 0;
let maxDistance = 0;

for (let y = 0; y < height; y += 1) {
  for (let x = 0; x < width; x += 1) {
    const alpha = data[(y * width + x) * 4 + 3];
    if (alpha < 8) continue;
    inkPixels += 1;

    const limit = STROKE_RADIUS + AA_TOLERANCE;
    let nearest = Infinity;
    for (const stroke of geometry) {
      const b = stroke.bounds;
      if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) continue;
      for (let i = 1; i < stroke.points.length; i += 1) {
        const a = stroke.points[i - 1];
        const c = stroke.points[i];
        const distance = pointToSegment(x, y, a.x, a.y, c.x, c.y);
        if (distance < nearest) nearest = distance;
        if (nearest <= limit) break;
      }
      if (nearest <= limit) break;
    }

    if (nearest > maxDistance) maxDistance = nearest;
    if (nearest > limit) missed += 1;
  }
}

const covered = inkPixels - missed;
console.log(
  [
    `[verify-coverage] ${ASSET}`,
    `  strokes:  ${geometry.length}`,
    `  ink px:   ${inkPixels}`,
    `  covered:  ${covered} (${inkPixels ? ((covered / inkPixels) * 100).toFixed(2) : "0.00"}%)`,
    `  missed:   ${missed}`,
    `  max dist: ${maxDistance === Infinity ? "n/a" : maxDistance.toFixed(2)}px (limit ${STROKE_RADIUS + AA_TOLERANCE}px)`,
    "  note:     limit = 29px stroke radius + 1px anti-aliased fringe",
  ].join("\n")
);

if (missed !== 0) {
  console.error("[verify-coverage] FAIL — some ink lies outside the stroke envelope.");
  process.exit(1);
}

if (covered !== inkPixels) {
  console.error("[verify-coverage] FAIL — coverage is incomplete.");
  process.exit(1);
}

console.log("[verify-coverage] PASS — missed === 0 at strokeWidth 58.");
