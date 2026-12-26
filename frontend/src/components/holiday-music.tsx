import { useEffect, useState } from "react";
import { Music, VolumeX } from "lucide-react";

import { useAuth } from "@/context/auth-context";
import { isChristmas, msUntilChristmasEnds } from "@/lib/christmas";

const TRACK = "/audio/leberch-christmas-440431.mp3";
const VOLUME = 0.35;
const STORAGE_KEY = "jobforge_music_off";
const EVENT = "jobforge-music";

/** Whether the music is on (it is, until turned off or Christmas ends), and a setter that remembers
 *  the choice in this browser. */
function useMusic(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    if (!isChristmas()) return false;
    try { return localStorage.getItem(STORAGE_KEY) !== "1"; } catch { return true; }
  });
  const set = (v: boolean) => {
    try { v ? localStorage.removeItem(STORAGE_KEY) : localStorage.setItem(STORAGE_KEY, "1"); } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent(EVENT, { detail: v }));
  };
  useEffect(() => {
    const h = (e: Event) => setOn((e as CustomEvent<boolean>).detail);
    window.addEventListener(EVENT, h);
    return () => window.removeEventListener(EVENT, h);
  }, []);
  return [on, set];
}

/** Plays the track on a loop. Lives at the app root so it carries on across pages; only for signed-in
 *  users, because the off switch is in their sidebar. Pauses while the tab is hidden. */
export function HolidayMusic() {
  const [on] = useMusic();
  const { isAuthenticated } = useAuth();
  const play = on && isAuthenticated;

  useEffect(() => {
    if (!play) return;
    const audio = new Audio(TRACK);
    audio.loop = true;
    audio.volume = VOLUME;
    // Browsers refuse to play sound until the user has clicked or typed, so try again on each until it takes.
    const start = () => {
      if (!document.hidden && audio.paused && isChristmas()) audio.play().catch(() => { /* not allowed yet */ });
    };
    const onVisibility = () => (document.hidden ? audio.pause() : start());
    const end = setTimeout(() => audio.pause(), Math.min(msUntilChristmasEnds(), 2 ** 31 - 1));
    start();
    window.addEventListener("pointerup", start);
    window.addEventListener("keydown", start);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(end);
      window.removeEventListener("pointerup", start);
      window.removeEventListener("keydown", start);
      document.removeEventListener("visibilitychange", onVisibility);
      audio.pause();
      audio.removeAttribute("src"); // stop any download still running
      audio.load();
    };
  }, [play]);

  return null;
}

/** Sidebar switch, shown only while the music is in season. */
export function HolidayMusicToggle() {
  const [on, set] = useMusic();
  if (!isChristmas()) return null;
  const Icon = on ? VolumeX : Music;
  return (
    <button onClick={() => set(!on)} className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
      <Icon className="h-3.5 w-3.5" /> {on ? "Stop the music" : "Play Christmas music"}
    </button>
  );
}
