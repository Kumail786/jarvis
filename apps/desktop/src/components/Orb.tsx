import { useEffect, useRef } from "react";
import type { JarvisPhase } from "../lib/types.js";

const PHASE_DESCRIPTION: Record<JarvisPhase, string> = {
  waiting: "Jarvis is idle",
  thinking: "Jarvis is thinking",
  acting: "Jarvis is working",
  responding: "Jarvis is replying",
};

const TAU = Math.PI * 2;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/** Constant tilt so the sphere is seen slightly from above, as in the reference. */
const TILT = -0.34;
const TILT_COS = Math.cos(TILT);
const TILT_SIN = Math.sin(TILT);

/** Perspective divisor: how strongly the far side shrinks. */
const PERSPECTIVE = 2.6;

/** Depth is quantised into bands so drawing back-to-front needs no per-frame sort. */
const DEPTH_BANDS = 8;

/** Warm amber/gold — deliberately not the blue/violet default-AI look. */
const PALETTE: [number, number, number][] = [
  [245, 200, 106],
  [255, 214, 138],
  [255, 233, 176],
  [238, 176, 84],
  [255, 224, 160],
];

const BINS = DEPTH_BANDS * PALETTE.length;

/** How much a transcript update lifts the particle energy, and how fast it falls back. */
const ENERGY_PER_UPDATE = 0.55;
const ENERGY_HALF_LIFE = 0.28;

interface PhaseParams {
  /** Radians per second around the Y axis. */
  spin: number;
  /** Multiplier on the sphere radius. */
  radius: number;
  /** Per-point radial wobble. */
  jitter: number;
  /** Overall dot brightness. */
  brightness: number;
}

const PHASE_PARAMS: Record<JarvisPhase, PhaseParams> = {
  waiting: { spin: 0.12, radius: 1, jitter: 0.006, brightness: 0.95 },
  thinking: { spin: 0.46, radius: 0.87, jitter: 0.013, brightness: 1 },
  acting: { spin: 0.9, radius: 1.08, jitter: 0.028, brightness: 1.08 },
  responding: { spin: 0.26, radius: 1.02, jitter: 0.01, brightness: 1.2 },
};

interface Sphere {
  count: number;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  /** Per-point wobble offset, so the jitter is not a single synchronised wave. */
  seed: Float32Array;
  /** Per-point size multiplier — a uniform dot size reads as a printed pattern. */
  scale: Float32Array;
  colour: Uint8Array;
  /** Previous projected position, for the short motion streaks. */
  prevX: Float32Array;
  prevY: Float32Array;
  seeded: boolean;
}

/**
 * Reads a typed array under `noUncheckedIndexedAccess`.
 *
 * Every index below is produced by a loop bounded by the array's own length, so the read
 * is always in range — this keeps the per-point hot path free of `?? 0` branches.
 */
function read(array: Float32Array | Int32Array | Uint8Array, index: number): number {
  return array[index] as number;
}

/**
 * Fibonacci sphere, then knocked slightly off the lattice.
 *
 * The pure spiral distributes points evenly but at these densities the eye picks the
 * spiral back out as a moiré grid, which reads as a wireframe rather than a scatter of
 * dust. A sub-spacing jitter on both angle and latitude keeps the even coverage and
 * loses the pattern.
 */
function buildSphere(count: number): Sphere {
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const z = new Float32Array(count);
  const seed = new Float32Array(count);
  const scale = new Float32Array(count);
  const colour = new Uint8Array(count);
  const divisor = Math.max(1, count - 1);

  for (let i = 0; i < count; i += 1) {
    const yi = Math.max(-1, Math.min(1, 1 - (2 * (i + (Math.random() - 0.5) * 0.85)) / divisor));
    const ring = Math.sqrt(Math.max(0, 1 - yi * yi));
    const theta = i * GOLDEN_ANGLE + (Math.random() - 0.5) * 0.6;
    x[i] = Math.cos(theta) * ring;
    y[i] = yi;
    z[i] = Math.sin(theta) * ring;
    seed[i] = Math.random() * TAU;
    scale[i] = 0.72 + Math.random() * 0.7;
    colour[i] = Math.floor(Math.random() * PALETTE.length);
  }

  return {
    count,
    x,
    y,
    z,
    seed,
    scale,
    colour,
    prevX: new Float32Array(count),
    prevY: new Float32Array(count),
    seeded: false,
  };
}

/** Point count scales with the window but stays bounded on small ones. */
function pointCountFor(cssSize: number): number {
  return Math.max(1200, Math.min(2600, Math.round(cssSize * 7)));
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/**
 * The centrepiece: a rotating sphere of amber particles on a near-black canvas.
 *
 * Drawn with canvas 2D and no dependencies. Points are binned by depth band and colour so
 * a frame is ~40 batched paths rather than a few thousand individual fills, and the bands
 * are drawn back-to-front, which removes the need to sort anything per frame. Phase and
 * voice state are read through refs, so changing phase never restarts the loop — the
 * parameters ease toward their new targets instead, and the motion stays continuous.
 */
export function Orb({
  phase,
  voiceActive,
  liveTranscript,
}: {
  phase: JarvisPhase;
  voiceActive: boolean;
  liveTranscript: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const phaseRef = useRef<JarvisPhase>(phase);
  const listeningRef = useRef(voiceActive);
  const energyRef = useRef(0);

  phaseRef.current = phase;
  listeningRef.current = voiceActive;

  // Each new partial transcript is a syllable landing: bump the energy, then let it decay.
  useEffect(() => {
    if (!voiceActive || !liveTranscript) return;
    energyRef.current = Math.min(1, energyRef.current + ENERGY_PER_UPDATE);
  }, [liveTranscript, voiceActive]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    const still = prefersReducedMotion();
    // Bin membership lives in one flat buffer, refilled in place every frame.
    let sphere = buildSphere(pointCountFor(240));
    let bins = new Int32Array(BINS * sphere.count);
    const binCounts = new Int32Array(BINS);
    const screenX = new Float32Array(sphere.count);
    const screenY = new Float32Array(sphere.count);
    const screenR = new Float32Array(sphere.count);
    let buffers = { screenX, screenY, screenR };

    let width = 0;
    let height = 0;
    let dpr = 1;
    let angle = 0;
    let clock = 0;
    let spin = PHASE_PARAMS.waiting.spin;
    let radius = PHASE_PARAMS.waiting.radius;
    let jitter = PHASE_PARAMS.waiting.jitter;
    let brightness = PHASE_PARAMS.waiting.brightness;

    const resize = (): void => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      width = Math.round(rect.width * dpr);
      height = Math.round(rect.height * dpr);
      canvas.width = width;
      canvas.height = height;

      const wanted = pointCountFor(Math.min(rect.width, rect.height));
      if (wanted !== sphere.count) {
        sphere = buildSphere(wanted);
        bins = new Int32Array(BINS * wanted);
        buffers = {
          screenX: new Float32Array(wanted),
          screenY: new Float32Array(wanted),
          screenR: new Float32Array(wanted),
        };
      }
    };

    const draw = (dt: number): void => {
      if (width === 0 || height === 0) return;
      clock += dt;

      const target = PHASE_PARAMS[phaseRef.current];
      const energy = energyRef.current;
      const listening = listeningRef.current;
      // Ease toward the phase's parameters so a phase change reads as the orb
      // changing its mind, not as a cut.
      const ease = still ? 1 : Math.min(1, dt * 2.6);
      const pulse = phaseRef.current === "responding" ? Math.sin(clock * 3.2) * 0.075 : 0;
      const listenRadius = listening ? 0.035 + energy * 0.06 : 0;
      const listenJitter = listening ? 0.004 + energy * 0.03 : 0;

      spin += (target.spin - spin) * ease;
      radius += (target.radius + pulse + listenRadius - radius) * ease;
      jitter += (target.jitter + listenJitter - jitter) * ease;
      brightness += (target.brightness + (listening ? energy * 0.25 : 0) - brightness) * ease;

      angle += spin * dt;

      const cx = width / 2;
      const cy = height / 2;
      const base = Math.min(width, height) * 0.37;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const { screenX: sx, screenY: sy, screenR: sr } = buffers;

      binCounts.fill(0);

      for (let i = 0; i < sphere.count; i += 1) {
        const wobble = 1 + jitter * Math.sin(clock * 2.3 + read(sphere.seed, i));
        const scale = base * radius * wobble;

        const px = read(sphere.x, i);
        const py = read(sphere.y, i);
        const pz = read(sphere.z, i);
        // Spin about Y, then the fixed tilt about X.
        const rx = px * cosA + pz * sinA;
        const rz = pz * cosA - px * sinA;
        const ry = py * TILT_COS - rz * TILT_SIN;
        const rzt = py * TILT_SIN + rz * TILT_COS;

        const k = PERSPECTIVE / (PERSPECTIVE - rzt);
        const depth = (rzt + 1) / 2;

        sx[i] = cx + rx * scale * k;
        sy[i] = cy + ry * scale * k;
        sr[i] = (0.4 + depth * 1.2) * read(sphere.scale, i) * dpr;

        const band = Math.min(DEPTH_BANDS - 1, Math.max(0, Math.floor(depth * DEPTH_BANDS)));
        const bin = band * PALETTE.length + read(sphere.colour, i);
        bins[bin * sphere.count + read(binCounts, bin)] = i;
        binCounts[bin] = read(binCounts, bin) + 1;
      }

      context.clearRect(0, 0, width, height);
      context.globalCompositeOperation = "lighter";
      context.lineCap = "round";
      context.lineWidth = Math.max(1, dpr * 0.9);

      const streakGain = still ? 0 : Math.min(1, spin / 0.9);
      const maxStreak = 3.4 * dpr;

      for (let band = 0; band < DEPTH_BANDS; band += 1) {
        const depth = (band + 0.5) / DEPTH_BANDS;
        const alpha = Math.min(1, (0.07 + Math.pow(depth, 1.45) * 1.05) * brightness);

        // Streaks first, so the dots sit on top of their own wake.
        if (sphere.seeded && streakGain > 0.02) {
          context.strokeStyle = `rgba(255, 214, 150, ${(alpha * 0.3).toFixed(3)})`;
          context.beginPath();
          let drawn = false;
          for (let c = 0; c < PALETTE.length; c += 1) {
            const bin = band * PALETTE.length + c;
            const count = read(binCounts, bin);
            const offset = bin * sphere.count;
            for (let n = 0; n < count; n += 1) {
              const i = read(bins, offset + n);
              const x = read(sx, i);
              const y = read(sy, i);
              let dx = x - read(sphere.prevX, i);
              let dy = y - read(sphere.prevY, i);
              const length = Math.hypot(dx, dy);
              if (length < 0.25 * dpr) continue;
              const trim = (Math.min(length * 5, maxStreak) / length) * streakGain;
              dx *= trim;
              dy *= trim;
              context.moveTo(x - dx, y - dy);
              context.lineTo(x, y);
              drawn = true;
            }
          }
          if (drawn) context.stroke();
        }

        for (let c = 0; c < PALETTE.length; c += 1) {
          const bin = band * PALETTE.length + c;
          const count = read(binCounts, bin);
          if (count === 0) continue;
          const rgb = PALETTE[c];
          if (!rgb) continue;
          context.fillStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha.toFixed(3)})`;
          context.beginPath();
          const offset = bin * sphere.count;
          for (let n = 0; n < count; n += 1) {
            const i = read(bins, offset + n);
            const x = read(sx, i);
            const y = read(sy, i);
            const dotRadius = read(sr, i);
            context.moveTo(x + dotRadius, y);
            context.arc(x, y, dotRadius, 0, TAU);
          }
          context.fill();
        }
      }

      context.globalCompositeOperation = "source-over";
      sphere.prevX.set(sx.subarray(0, sphere.count));
      sphere.prevY.set(sy.subarray(0, sphere.count));
      sphere.seeded = true;
    };

    resize();

    const observer = new ResizeObserver(() => {
      resize();
      if (still) draw(0);
    });
    observer.observe(canvas);

    if (still) {
      // One static frame, then nothing moves.
      draw(0);
      return () => observer.disconnect();
    }

    let previous = performance.now();
    let frame = requestAnimationFrame(function tick(now: number) {
      const dt = Math.min(0.05, (now - previous) / 1000);
      previous = now;
      // Energy decays on a half-life so the reaction to speech is smooth at any frame rate.
      energyRef.current *= Math.pow(0.5, dt / ENERGY_HALF_LIFE);
      draw(dt);
      frame = requestAnimationFrame(tick);
    });

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  return (
    <div
      className="orb"
      data-phase={phase}
      data-listening={voiceActive ? "true" : "false"}
      role="img"
      aria-label={voiceActive ? "Jarvis is listening" : PHASE_DESCRIPTION[phase]}
    >
      <span className="orb-bloom" aria-hidden="true" />
      <canvas className="orb-canvas" ref={canvasRef} aria-hidden="true" />
    </div>
  );
}
