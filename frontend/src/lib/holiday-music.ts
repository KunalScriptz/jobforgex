/** Christmas music in a bouncy strategy-game style, synthesised with Web Audio (no audio files).
 *  The carols, Jingle Bells and Deck the Halls, are public domain; the march between them is ours. */

type Note = [midi: number, beats: number];
/** One [root, isMinor] pair per half bar. */
type Chord = [root: number, minor?: boolean];
interface Section { melody: Note[]; chords: Chord[]; brass?: boolean }

const BPM = 138;
const BEAT = 60 / BPM;
const LOOKAHEAD_S = 0.6;
const VOLUME = 0.22;

const NAMES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** "B4:1 F#4:.5" -> notes. */
function parse(score: string): Note[] {
  return score.trim().split(/\s+/).map((token) => {
    const m = /^([A-G])(#?)(\d):([\d.]+)$/.exec(token);
    if (!m) throw new Error(`bad note ${token}`);
    return [NAMES[m[1]] + (m[2] ? 1 : 0) + 12 * (Number(m[3]) + 1), Number(m[4])];
  });
}

const G: Chord = [43], C: Chord = [48], D: Chord = [50], A: Chord = [45], Em: Chord = [40, true];

const JINGLE_A = "B4:1 B4:1 B4:2  B4:1 B4:1 B4:2  B4:1 D5:1 G4:1.5 A4:.5  B4:4  C5:1 C5:1 C5:1.5 C5:.5  C5:1 B4:1 B4:1 B4:.5 B4:.5 ";
const JINGLE: Section = {
  melody: parse(JINGLE_A + "B4:1 A4:1 A4:1 B4:1  A4:2 D5:2 " + JINGLE_A + "D5:1 D5:1 C5:1 A4:1  G4:4"),
  chords: [G, G, G, G, G, G, G, G, C, C, G, G, A, A, D, D, G, G, G, G, G, G, G, G, C, C, G, G, D, D, G, G],
};

const DECK_A = "D5:1.5 C5:.5 B4:1 A4:1  G4:1 A4:1 B4:1 G4:1  A4:.5 B4:.5 C5:.5 A4:.5 B4:1.5 A4:.5  G4:1 F#4:1 G4:2 ";
const DECK: Section = {
  melody: parse(
    DECK_A + DECK_A +
    "A4:1.5 B4:.5 C5:1 A4:1  B4:1.5 C5:.5 D5:1 A4:1  B4:.5 C#5:.5 D5:1 E5:.5 F#5:.5 G5:1  F#5:1 E5:1 D5:2 " +
    "D5:1.5 C5:.5 B4:1 A4:1  G4:1 A4:1 B4:1 G4:1  E5:.5 E5:.5 E5:.5 E5:.5 D5:1.5 C5:.5  B4:1 A4:1 G4:2",
  ),
  chords: [G, G, G, G, D, G, D, G, G, G, G, G, D, G, D, G, D, D, G, D, G, Em, A, D, G, G, G, G, C, G, D, G],
};

const MARCH: Section = {
  brass: true,
  melody: parse(
    "E4:1 G4:.5 A4:.5 B4:2  D5:1 B4:.5 A4:.5 B4:2  C5:1 B4:.5 A4:.5 G4:1 A4:1  F#4:1.5 E4:.5 D4:2 " +
    "E4:1 G4:.5 A4:.5 B4:2  D5:1 E5:.5 D5:.5 B4:2  C5:1 B4:.5 G4:.5 A4:1 F#4:1  G4:3 D4:1",
  ),
  chords: [Em, Em, G, G, C, C, D, D, Em, Em, G, G, C, D, G, G],
};

const PLAYLIST = [JINGLE, DECK, MARCH];

export class HolidayPlayer {
  private ctx: AudioContext;
  private out: GainNode;
  private noise: AudioBuffer;
  private timer: ReturnType<typeof setInterval>;
  private section = 0;
  private half = 0; // eighth-note position inside the section
  private nextTime: number;
  private starts: Map<number, Note> = new Map();

  constructor() {
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.out = ctx.createGain();
    this.out.gain.setValueAtTime(0, ctx.currentTime);
    this.out.gain.linearRampToValueAtTime(VOLUME, ctx.currentTime + 0.4);
    const limiter = ctx.createDynamicsCompressor();
    this.out.connect(limiter).connect(ctx.destination);
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 0.2, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    this.nextTime = ctx.currentTime + 0.1;
    this.load();
    this.schedule();
    this.timer = setInterval(() => this.schedule(), 120);
  }

  /** Browsers keep audio suspended until the user has interacted with the page. */
  resume() { if (this.ctx.state === "suspended") void this.ctx.resume(); }
  pause() { if (this.ctx.state === "running") void this.ctx.suspend(); }

  stop() {
    clearInterval(this.timer);
    const t = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setTargetAtTime(0, t, 0.08);
    const ctx = this.ctx;
    setTimeout(() => void ctx.close(), 400);
  }

  private load() {
    this.starts.clear();
    let at = 0;
    for (const note of PLAYLIST[this.section].melody) {
      this.starts.set(at, note);
      at += note[1] * 2;
    }
  }

  private schedule() {
    // currentTime stands still while suspended, so nothing piles up in a paused tab.
    while (this.nextTime < this.ctx.currentTime + LOOKAHEAD_S) {
      this.step(this.nextTime);
      this.nextTime += BEAT / 2;
      if (++this.half >= PLAYLIST[this.section].chords.length * 4) {
        this.half = 0;
        this.section = (this.section + 1) % PLAYLIST.length;
        this.load();
      }
    }
  }

  private step(t: number) {
    const s = PLAYLIST[this.section];
    const note = this.starts.get(this.half);
    if (note) {
      const [midi, beats] = note;
      if (s.brass) {
        this.brass(midi, t, beats * BEAT * 0.9);
        this.brass(midi - 12, t, beats * BEAT * 0.9);
      } else {
        this.tone("triangle", midi, t, 0.45, 0.5);
        this.tone("sine", midi + 24, t, 0.18, 0.12);
        this.tone("sine", midi + 12, t, 0.7, 0.2);
      }
    }
    const [root, minor] = s.chords[Math.floor(this.half / 4)];
    const pos = this.half % 4; // eighths inside the half bar: bass, -, chord, chord
    if (pos === 0) {
      this.tone("triangle", root, t, 0.3, 0.6);
      this.drum(t, this.half % 8 === 0 ? 0.8 : 0.5);
    } else if (pos >= 2) {
      for (const step of [12, minor ? 15 : 16, 19]) this.tone("triangle", root + step, t, 0.12, pos === 2 ? 0.13 : 0.08);
    }
    this.jingle(t, this.half % 2 === 0 ? 0.16 : 0.08);
  }

  private envelope(t: number, length: number, level: number): GainNode {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(level, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + length);
    g.connect(this.out);
    return g;
  }

  /** Plucked note: marimba, music box or pizzicato, depending on shape and octave. */
  private tone(type: OscillatorType, midi: number, t: number, length: number, level: number) {
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.value = 440 * 2 ** ((midi - 69) / 12);
    o.connect(this.envelope(t, length, level));
    o.start(t);
    o.stop(t + length + 0.02);
  }

  private brass(midi: number, t: number, length: number) {
    const o = this.ctx.createOscillator(), f = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    o.type = "sawtooth";
    o.frequency.value = 440 * 2 ** ((midi - 69) / 12);
    f.type = "lowpass";
    f.frequency.setValueAtTime(500, t);
    f.frequency.linearRampToValueAtTime(1700, t + 0.06);
    f.frequency.linearRampToValueAtTime(900, t + length);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.2, t + 0.04);
    g.gain.setValueAtTime(0.2, t + Math.max(0.05, length - 0.08));
    g.gain.linearRampToValueAtTime(0, t + length);
    o.connect(f).connect(g).connect(this.out);
    o.start(t);
    o.stop(t + length + 0.02);
  }

  private drum(t: number, level: number) {
    const o = this.ctx.createOscillator();
    o.frequency.setValueAtTime(130, t);
    o.frequency.exponentialRampToValueAtTime(48, t + 0.12);
    o.connect(this.envelope(t, 0.28, level));
    o.start(t);
    o.stop(t + 0.3);
  }

  private jingle(t: number, level: number) {
    const n = this.ctx.createBufferSource(), f = this.ctx.createBiquadFilter();
    n.buffer = this.noise;
    f.type = "highpass";
    f.frequency.value = 7500;
    n.connect(f).connect(this.envelope(t, 0.09, level));
    n.start(t);
    n.stop(t + 0.1);
  }
}
