import { useEffect, useId, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";

interface SignatureStroke {
  id: string;
  d: string;
  delay: number;
  duration: number;
}

/**
 * Pen trajectory in true cursive order. Each white stroke reveals the raster
 * ink beneath it; delays overlap slightly so the writing reads continuously.
 */
const SIGNATURE_STROKES: SignatureStroke[] = [
  {
    id: "p-stem",
    d: "M 90 192 C 84 285 72 380 54 478",
    delay: 0.2,
    duration: 0.28,
  },
  {
    id: "p-loop",
    d: "M 20 268 C 6 212 40 184 108 186 C 180 188 214 212 198 254 C 178 296 146 326 106 350",
    delay: 0.45,
    duration: 0.42,
  },
  {
    id: "p-dot",
    d: "M 186 336 L 210 330",
    delay: 0.85,
    duration: 0.1,
  },
  {
    id: "sanjeevi-flow",
    d: "M 442 180 C 462 125 436 108 408 132 C 378 162 384 246 414 316 C 424 342 394 366 372 358 C 362 350 388 326 432 312 C 492 294 552 292 590 268 C 618 228 632 150 622 120 C 606 142 562 280 534 374 C 528 390 548 368 566 340 C 618 296 688 274 726 244 C 718 286 708 326 700 364",
    delay: 0.96,
    duration: 0.98,
  },
  {
    id: "i-dot",
    d: "M 718 196 L 746 194",
    delay: 1.92,
    duration: 0.1,
  },
  {
    id: "surname-loop",
    d: "M 838 302 C 864 218 914 96 884 6 C 874 62 896 170 890 250 C 930 218 972 204 1014 196 C 1032 154 1042 110 1041 80 C 1034 176 1022 262 1012 346",
    delay: 2.02,
    duration: 0.62,
  },
  {
    id: "final-cross",
    d: "M 980 288 C 1014 272 1054 248 1098 224",
    delay: 2.6,
    duration: 0.24,
  },
];

const PEN_EASE: [number, number, number, number] = [0.35, 0, 0.2, 1];

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * The pen tip samples the same cubic-bezier the mask uses, so the nib stays
 * locked to the leading edge of the revealed ink.
 */
function cubicBezierEase(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): (x: number) => number {
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i += 1) {
      const curve =
        3 * x1 * t * (1 - t) * (1 - t) +
        3 * x2 * t * t * (1 - t) +
        t * t * t;
      const slope =
        3 * x1 * (1 - t) * (1 - t) +
        6 * (x2 - x1) * t * (1 - t) +
        3 * (1 - x2) * t * t;
      if (Math.abs(curve - x) < 0.0001) break;
      if (Math.abs(slope) < 0.000001) break;
      t = clamp01(t - (curve - x) / slope);
    }
    return (
      3 * y1 * t * (1 - t) * (1 - t) +
      3 * y2 * t * t * (1 - t) +
      t * t * t
    );
  };
}

const PEN_EASE_FN = cubicBezierEase(...PEN_EASE);
const FIRST_DELAY = SIGNATURE_STROKES[0].delay;
const LAST_STROKE = SIGNATURE_STROKES[SIGNATURE_STROKES.length - 1];
const END_TIME = LAST_STROKE.delay + LAST_STROKE.duration;

interface HandwrittenSignatureProps {
  className?: string;
}

export default function HandwrittenSignature({
  className = "",
}: HandwrittenSignatureProps) {
  const prefersReducedMotion = useReducedMotion();
  const [playCount, setPlayCount] = useState(0);
  const [hasError, setHasError] = useState(false);
  const rawId = useId();
  const maskId = `signature-mask-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const strokeRefs = useRef<Array<SVGPathElement | null>>([]);
  const penRef = useRef<SVGGElement | null>(null);

  useEffect(() => {
    if (prefersReducedMotion || hasError) return;
    const pen = penRef.current;
    if (!pen) return;

    let frame = 0;
    const startedAt = performance.now();

    const tick = (now: number) => {
      const time = (now - startedAt) / 1000;
      if (time > END_TIME + 0.4) {
        pen.style.opacity = "0";
        return;
      }

      let activeIndex = -1;
      for (let i = 0; i < SIGNATURE_STROKES.length; i += 1) {
        if (time >= SIGNATURE_STROKES[i].delay) activeIndex = i;
      }

      const path = activeIndex >= 0 ? strokeRefs.current[activeIndex] : null;
      if (!path || time < FIRST_DELAY) {
        pen.style.opacity = "0";
        frame = requestAnimationFrame(tick);
        return;
      }

      const stroke = SIGNATURE_STROKES[activeIndex];
      const progress = clamp01((time - stroke.delay) / stroke.duration);
      const eased = PEN_EASE_FN(progress);
      const length = path.getTotalLength();
      const point = path.getPointAtLength(length * eased);
      const ahead = path.getPointAtLength(
        Math.min(length, length * eased + 1.5)
      );
      const angle =
        Math.atan2(ahead.y - point.y, ahead.x - point.x) * (180 / Math.PI);

      pen.setAttribute(
        "transform",
        `translate(${point.x.toFixed(2)} ${point.y.toFixed(2)}) rotate(${angle.toFixed(2)})`
      );
      const fadeIn = clamp01((time - FIRST_DELAY) / 0.12);
      const fadeOut = clamp01((END_TIME + 0.12 - time) / 0.12);
      pen.style.opacity = String(Math.min(fadeIn, fadeOut));

      frame = requestAnimationFrame(tick);
    };

    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playCount, prefersReducedMotion, hasError]);

  return (
    <button
      type="button"
      onClick={() => setPlayCount((count) => count + 1)}
      aria-label="Replay handwritten signature of Sanjeevi Kumar P"
      className={`inline-flex select-none items-center justify-end bg-transparent p-0 leading-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-4 focus-visible:outline-[#E11D48]/70 ${className}`}
    >
      {hasError ? (
        <span className="whitespace-nowrap font-serif text-[17px] italic leading-none text-[#F4F4F5]/90 sm:text-[18.5px] lg:text-[20px]">
          P. Sanjeevi Kumar
        </span>
      ) : (
        <svg
          viewBox="0 0 1103 478"
          role="img"
          aria-label="Handwritten signature of Sanjeevi Kumar P"
          className="block h-full w-auto overflow-visible"
        >
          {!prefersReducedMotion ? (
            <defs>
              <mask
                id={maskId}
                maskUnits="userSpaceOnUse"
                maskContentUnits="userSpaceOnUse"
                x="0"
                y="0"
                width="1103"
                height="478"
              >
                <rect x="0" y="0" width="1103" height="478" fill="black" />
                <g key={playCount}>
                  {SIGNATURE_STROKES.map((stroke, index) => (
                    <motion.path
                      key={stroke.id}
                      ref={(node) => {
                        strokeRefs.current[index] = node;
                      }}
                      d={stroke.d}
                      stroke="white"
                      strokeWidth={58}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      fill="none"
                      initial={{ pathLength: 0, opacity: 0 }}
                      animate={{ pathLength: 1, opacity: 1 }}
                      transition={{
                        pathLength: {
                          delay: stroke.delay,
                          duration: stroke.duration,
                          ease: PEN_EASE,
                        },
                        opacity: {
                          delay: stroke.delay,
                          duration: 0.02,
                        },
                      }}
                    />
                  ))}
                </g>
              </mask>
            </defs>
          ) : null}

          <image
            href="/assets/sanjeevi-signature.png"
            width="1103"
            height="478"
            preserveAspectRatio="xMidYMid meet"
            mask={prefersReducedMotion ? undefined : `url(#${maskId})`}
            onError={() => setHasError(true)}
          />

          {!prefersReducedMotion ? (
            <g
              ref={penRef}
              data-pen="true"
              aria-hidden="true"
              pointerEvents="none"
              style={{ opacity: 0, willChange: "transform, opacity" }}
            >
              <circle r="18" fill="rgba(225,29,72,0.16)" />
              <circle r="8" fill="rgba(244,244,245,0.08)" />
              <path
                d="M -78 -6 L -26 -4 L -10 -1.5 L 0 0 L -10 1.5 L -26 4 L -78 6 Z"
                fill="#A1A1AA"
                stroke="#08080A"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
              <path
                d="M -24 -3.6 L -9 -1.4 L 0 0 L -9 1.4 L -24 3.6 Z"
                fill="#F4F4F5"
              />
              <path d="M -78 -6 L -78 6 L -87 4 L -87 -4 Z" fill="#E11D48" />
              <path
                d="M -19 0 L -2 0"
                stroke="#E11D48"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
              <circle r="2.8" fill="#FFFFFF" />
            </g>
          ) : null}
        </svg>
      )}
    </button>
  );
}
