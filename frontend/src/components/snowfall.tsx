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

type Flake = { x: number; y: number; r: number; vy: number; drift: number; phase: number; alpha: number };

/** Gentle seasonal snowfall over the whole page. A canvas behind nothing (pointer-events: none),
 *  paused when the tab is hidden, fewer flakes on small screens. */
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
      const target = Math.round(Math.min(110, (w * h) / 14000));
      while (flakes.length < target) flakes.push(make());
      flakes = flakes.slice(0, target);
    };
    const dark = () => document.documentElement.classList.contains("dark");
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = dark() ? "#ffffff" : "#94a3b8";
      for (const f of flakes) {
        f.phase += dt;
        f.y += f.vy * dt;
        f.x += Math.sin(f.phase) * f.drift * dt;
        if (f.y > h + 5) Object.assign(f, make(true));
        if (f.x < -5) f.x = w + 5;
        else if (f.x > w + 5) f.x = -5;
        ctx.globalAlpha = f.alpha;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      raf = requestAnimationFrame(frame);
    };
    const onVisibility = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden) { last = performance.now(); raf = requestAnimationFrame(frame); }
    };
    resize();
    raf = requestAnimationFrame(frame);
    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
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
