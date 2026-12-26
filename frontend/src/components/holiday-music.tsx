import { useEffect, useState } from "react";
import { Music, VolumeX } from "lucide-react";

import { useAuth } from "@/context/auth-context";
import { HolidayPlayer } from "@/lib/holiday-music";
import { isSnowSeason } from "@/components/snowfall";

const STORAGE_KEY = "jobforge_music_on";
const EVENT = "jobforge-music";

/** Whether the music is on (off until asked for), and a setter that remembers the choice. */
function useMusic(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    if (!isSnowSeason()) return false;
    try { return localStorage.getItem(STORAGE_KEY) === "1"; } catch { return false; }
  });
  const set = (v: boolean) => {
    try { v ? localStorage.setItem(STORAGE_KEY, "1") : localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent(EVENT, { detail: v }));
  };
  useEffect(() => {
    const h = (e: Event) => setOn((e as CustomEvent<boolean>).detail);
    window.addEventListener(EVENT, h);
    return () => window.removeEventListener(EVENT, h);
  }, []);
  return [on, set];
}

/** Plays the music. Lives at the app root so it carries on across pages; only for signed-in users,
 *  because the off switch is in their sidebar. Pauses while the tab is hidden. */
export function HolidayMusic() {
  const [on] = useMusic();
  const { isAuthenticated } = useAuth();
  const play = on && isAuthenticated;

  useEffect(() => {
    if (!play || typeof AudioContext === "undefined") return;
    const player = new HolidayPlayer();
    const wake = () => { if (!document.hidden) player.resume(); };
    const onVisibility = () => (document.hidden ? player.pause() : player.resume());
    wake();
    window.addEventListener("pointerdown", wake);
    window.addEventListener("keydown", wake);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pointerdown", wake);
      window.removeEventListener("keydown", wake);
      document.removeEventListener("visibilitychange", onVisibility);
      player.stop();
    };
  }, [play]);

  return null;
}

/** Sidebar switch, shown only in season. */
export function HolidayMusicToggle() {
  const [on, set] = useMusic();
  if (!isSnowSeason()) return null;
  const Icon = on ? VolumeX : Music;
  return (
    <button onClick={() => set(!on)} aria-pressed={on} className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
      <Icon className="h-3.5 w-3.5" /> {on ? "Stop the music" : "Christmas music"}
    </button>
  );
}
