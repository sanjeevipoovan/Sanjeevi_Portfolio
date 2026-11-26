#!/usr/bin/env node
/**
 * Headless QA for the hero signature lockup.
 *
 * Uses the system Chrome through playwright-core against the built app.
 *
 * Usage: node scripts/qa-hero-signature.mjs [baseUrl]
 */

import { existsSync, mkdirSync } from "node:fs";
import { chromium } from "playwright-core";

const BASE_URL = process.argv[2] ?? "http://localhost:4173";
const OUT_DIR = "qa-output";

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean);

const executablePath = CHROME_CANDIDATES.find((path) => existsSync(path));
if (!executablePath) {
  console.error("[qa] Chrome not found. Set CHROME_PATH.");
  process.exit(1);
}

const results = {};

const browser = await chromium.launch({ executablePath, headless: true });
mkdirSync(OUT_DIR, { recursive: true });

for (const [width, height] of [
  [1440, 900],
  [390, 844],
]) {
  const page = await browser.newPage({ viewport: { width, height } });
  const consoleMessages = [];
  const pageErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      consoleMessages.push(`${message.type()}: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => pageErrors.push(String(error)));

  await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(700);
  const early = await page.evaluate(() => {
    const strokes = [...document.querySelectorAll("[data-testid=hero-signature] mask path")];
    const pen = document.querySelector("[data-testid=hero-signature] [data-pen]");
    return {
      strokes: strokes.map((stroke) => ({
        opacity: getComputedStyle(stroke).opacity,
        dash: stroke.style.strokeDasharray || getComputedStyle(stroke).strokeDasharray,
      })),
      pen: pen
        ? {
            opacity: getComputedStyle(pen).opacity,
            transform: pen.getAttribute("transform"),
          }
        : null,
    };
  });

  await page.waitForTimeout(2700);
  const settled = await page.evaluate(() => {
    const strokes = [...document.querySelectorAll("[data-testid=hero-signature] mask path")];
    const row = document.querySelector("[data-testid=hero-signature]");
    const metrics = document.querySelector("dl");
    const pen = document.querySelector("[data-testid=hero-signature] [data-pen]");
    return {
      strokes: strokes.map((stroke) => ({
        opacity: getComputedStyle(stroke).opacity,
        dash: stroke.style.strokeDasharray || getComputedStyle(stroke).strokeDasharray,
      })),
      penOpacity: pen ? getComputedStyle(pen).opacity : null,
      row: row ? row.getBoundingClientRect().toJSON() : null,
      rowBorders: row
        ? {
            border: getComputedStyle(row).borderTopWidth,
            background: getComputedStyle(row).backgroundColor,
          }
        : null,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      metricsBottom: metrics ? metrics.getBoundingClientRect().bottom : null,
    };
  });

  await page.screenshot({ path: `${OUT_DIR}/hero-signature-${width}.png`, fullPage: false });

  // Replay: clicking the signature must restart every stroke from zero.
  await page.locator("[data-testid=hero-signature] button").click();
  await page.waitForTimeout(120);
  const replayed = await page.evaluate(() => {
    const strokes = [...document.querySelectorAll("[data-testid=hero-signature] mask path")];
    return strokes.map((stroke) => Number(getComputedStyle(stroke).opacity));
  });
  await page.waitForTimeout(2800);

  results[width] = { early, settled, replayed, consoleMessages, pageErrors };
  await page.close();
}

// Reduced motion: no mask, completed signature immediately.
{
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(400);
  results.reducedMotion = await page.evaluate(() => {
    const image = document.querySelector("[data-testid=hero-signature] image");
    return {
      mask: image ? image.getAttribute("mask") : null,
      maskPaths: document.querySelectorAll("[data-testid=hero-signature] mask path").length,
      pen: document.querySelector("[data-testid=hero-signature] [data-pen]") !== null,
    };
  });
  results.reducedMotion.pageErrors = errors;
  await page.close();
}

// Fallback: simulate the asset failing to load.
{
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  await page.route("**/assets/sanjeevi-signature.png", (route) => route.abort());
  await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(600);
  results.fallback = await page.evaluate(() => {
    const row = document.querySelector("[data-testid=hero-signature]");
    return {
      text: row ? row.textContent.trim() : null,
      image: document.querySelector("[data-testid=hero-signature] image") !== null,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  results.fallback.pageErrors = pageErrors;
  await page.close();
}

await browser.close();
console.log(JSON.stringify(results, null, 2));

const failed =
  Object.values(results).some(
    (entry) =>
      (entry.consoleMessages && entry.consoleMessages.length) ||
      (entry.pageErrors && entry.pageErrors.length)
  ) ||
  [1440, 390].some(
    (width) =>
      results[width].settled.overflowX > 0 ||
      results[width].early.strokes.length !== 7 ||
      !results[width].early.pen ||
      Number(results[width].early.pen.opacity) <= 0 ||
      !results[width].early.pen.transform
  ) ||
  Number(results[1440].settled.penOpacity) !== 0 ||
  results.reducedMotion.pen;

if (failed) {
  console.error("[qa] FAIL — see output above.");
  process.exit(1);
}
console.log("[qa] PASS — no overflow, no console/page errors, 7 strokes wired.");
