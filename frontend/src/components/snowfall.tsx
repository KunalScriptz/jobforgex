import { useEffect, useRef, useState } from "react";
import { Snowflake } from "lucide-react";

const STORAGE_KEY = "jobforge_snow_off";

/** Dec 1 – Jan 6, in the visitor's own calendar. */
export function isSnowSeason(d = new Date()): boolean {
  const m = d.getMonth();
  return m === 11 || (m === 0 && d.getDate() <= 6);
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** Whether the snow is on, and a setter that remembers the choice in this browser. */
export function useSnow(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    if (!isSnowSeason() || prefersReducedMotion()) return false;
    try { return localStorage.getItem(STORAGE_KEY) !== "1"; } catch { return true; }
  });
  const set = (v: boolean) => {
    setOn(v);
    try { v ? localStorage.removeItem(STORAGE_KEY) : localStorage.setItem(STORAGE_KEY, "1"); } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent("jobforge-snow", { detail: v }));
  };
  useEffect(() => {
    const h = (e: Event) => setOn((e as CustomEvent<boolean>).detail);
    window.addEventListener("jobforge-snow", h);
    return () => window.removeEventListener("jobforge-snow", h);
  }, []);
  return [on, set];
}

// The snowbank along the bottom edge: one height per CELL pixels of width.
const CELL = 4;
const BANK_MAX = 56;
const GROWTH = 2; // px a second everywhere, on top of what each flake adds
const LANDING_WIDTH = 6; // cells either side of where a flake lands
const LANDING_HEIGHT = 2.5;
const MELT_RADIUS = 90;

/** Uneven ceiling, so a full bank looks like drifts instead of a flat bar. */
function bankLimit(i: number): number {
  return BANK_MAX * (0.72 + 0.18 * Math.sin(i * 0.045) + 0.1 * Math.sin(i * 0.013 + 2));
}

type Flake = { x: number; y: number; r: number; vy: number; drift: number; phase: number; alpha: number };

/** Gentle seasonal snowfall over the whole page. A canvas behind nothing (pointer-events: none),
 *  paused when the tab is hidden, fewer flakes on small screens. Flakes pile up along the bottom;
 *  moving the pointer through the pile melts it, so it never hides a button for good. */
export function Snowfall() {
  const [on] = useSnow();
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!on || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    let w = 0, h = 0, raf = 0, last = performance.now();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let flakes: Flake[] = [];
    let bank = new Float32Array(0);
    const land = (x: number, r: number) => {
      const c = Math.round(x / CELL);
      for (let i = Math.max(0, c - LANDING_WIDTH); i <= Math.min(bank.length - 1, c + LANDING_WIDTH); i++) {
        const falloff = Math.cos(((i - c) / (LANDING_WIDTH + 1)) * (Math.PI / 2));
        bank[i] += LANDING_HEIGHT * r * falloff * Math.max(0, 1 - bank[i] / bankLimit(i));
      }
    };
    const settle = (dt: number) => {
      for (let i = 0; i < bank.length; i++) bank[i] += GROWTH * dt * Math.max(0, 1 - bank[i] / bankLimit(i));
      for (let i = 1; i < bank.length - 1; i++) bank[i] += (bank[i - 1] + bank[i + 1] - 2 * bank[i]) * 0.04;
    };
    const drawBank = (isDark: boolean) => {
      if (bank.length < 2) return;
      ctx.beginPath();
      ctx.moveTo(0, h - bank[0]);
      for (let i = 1; i < bank.length; i++) ctx.lineTo(i * CELL, h - bank[i]);
      ctx.strokeStyle = isDark ? "#ffffff" : "#a9bbd1";
      ctx.lineWidth = 1.5;
      ctx.globalAlpha = 0.9;
      ctx.stroke();
      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      ctx.fillStyle = isDark ? "#dbe6f3" : "#eaf1f9";
      ctx.fill();
    };
    const melt = (e: PointerEvent) => {
      if (e.clientY < h - BANK_MAX - 30) return;
      const c = e.clientX / CELL, reach = MELT_RADIUS / CELL;
      for (let i = Math.max(0, Math.ceil(c - reach)); i <= Math.min(bank.length - 1, c + reach); i++) {
        bank[i] *= Math.min(1, 1.3 * (Math.abs(i - c) / reach) ** 2); // wiped clean under the pointer
      }
    };
    const make = (top = false): Flake => ({
      x: Math.random() * w,
      y: top ? -10 : Math.random() * h,
      r: 1 + Math.random() * 2.4,
      vy: 18 + Math.random() * 32,
      drift: 8 + Math.random() * 16,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.35 + Math.random() * 0.5,
    });
    const resize = () => {
      w = window.innerWidth; h = window.innerHeight;
      canvas.width = w * dpr; canvas.height = h * dpr;
      canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const grown = new Float32Array(Math.ceil(w / CELL) + 1);
      grown.set(bank.subarray(0, grown.length));
      bank = grown;
      const target = Math.round(Math.min(110, (w * h) / 14000));
      while (flakes.length < target) flakes.push(make());
      flakes = flakes.slice(0, target);
    };
    const dark = () => document.documentElement.classList.contains("dark");
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (now - last < 30) return; // ~30 fps is plenty for snow and leaves room for the page itself
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      ctx.clearRect(0, 0, w, h);
      const isDark = dark();
      settle(dt);
      ctx.fillStyle = isDark ? "#ffffff" : "#94a3b8";
      for (const f of flakes) {
        f.phase += dt;
        f.y += f.vy * dt;
        f.x += Math.sin(f.phase) * f.drift * dt;
        if (f.x < -5) f.x = w + 5;
        else if (f.x > w + 5) f.x = -5;
        const cell = Math.min(bank.length - 1, Math.max(0, Math.round(f.x / CELL)));
        if (f.y > h - bank[cell]) {
          land(f.x, f.r);
          Object.assign(f, make(true));
        }
        ctx.globalAlpha = f.alpha;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      drawBank(isDark);
      ctx.globalAlpha = 1;
    };
    const onVisibility = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden) { last = performance.now(); raf = requestAnimationFrame(frame); }
    };
    resize();
    raf = requestAnimationFrame(frame);
    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", melt, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", melt);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [on]);

  if (!on) return null;
  return <canvas ref={ref} aria-hidden="true" className="pointer-events-none fixed inset-0 z-[60]" />;
}

/** Sidebar switch, shown only in season. */
export function SnowToggle() {
  const [on, set] = useSnow();
  if (!isSnowSeason()) return null;
  return (
    <button onClick={() => set(!on)} className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
      <Snowflake className="h-3.5 w-3.5" /> {on ? "Stop the snow" : "Let it snow"}
    </button>
  );
}
