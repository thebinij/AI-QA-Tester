import { readFileSync, writeFileSync } from "node:fs";

/** Frames per second. High enough to follow a click, low enough for small files. */
export const FPS = 10;
/** While nothing is done, a frame lasts 1 ms instead of 1000 / FPS, so a minute of waiting takes 0.6 seconds. */
const WAITING = FPS / 1000;

export type Span = { from: number; to: number };

/** Where each moment of the old video is in the short one. A long step keeps its start and its end. All in milliseconds. */
export function shortTime(steps: Span[]): (time: number) => number {
  const shown: Span[] = [];
  for (const { from, to } of steps.flatMap(s => [{ from: s.from - 400, to: Math.min(s.from + 1200, s.to + 800) }, { from: Math.max(s.from, s.to - 600), to: s.to + 800 }]).toSorted((a, b) => a.from - b.from)) {
    const last = shown.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else shown.push({ from: Math.max(0, from), to });
  }
  return time => {
    const kept = shown.reduce((sum, s) => sum + Math.max(0, Math.min(time, s.to) - s.from), 0);
    return Math.round(kept + (time - kept) * WAITING);
  };
}

// WebM is a tree of elements: id, size, content. Only the ones that hold a time, or hold others, matter here.
const PARENTS = new Set([0x18538067 /* Segment */, 0x1549a966 /* Info */, 0x1f43b675 /* Cluster */, 0x1c53bb6b /* Cues */, 0xbb /* CuePoint */, 0xa0 /* BlockGroup */]);
const CLUSTER_TIME = 0xe7, BLOCK = 0xa1, SIMPLE_BLOCK = 0xa3, DURATION = 0x4489, CUE_TIME = 0xb3, SCALE = 0x2ad7b1;

/** Gives every frame of a WebM file a new time. No frame is dropped and no size changes, so nothing is encoded again. False if the file is not as expected: it is then left as it was. */
export function retime(file: string, time: (old: number) => number): boolean {
  const data = readFileSync(file);
  /** A number whose first byte tells its length. An id keeps the length bit. */
  const number = (at: number, id: boolean) => {
    const length = Math.clz32(data[at]!) - 23;
    if (length > 8 || at + length > data.length) throw new RangeError("not WebM");
    let value = id ? data[at]! : data[at]! & (0xff >> length);
    for (let i = 1; i < length; i++) value = value * 256 + data[at + i]!;
    return { value, next: at + length, open: !id && value === 2 ** (7 * length) - 1 };
  };
  let cluster = 0, frames = 0;
  const walk = (at: number, end: number) => {
    while (at < end) {
      const id = number(at, true), size = number(id.next, false);
      const start = size.next, stop = size.open ? end : start + size.value;
      if (stop > end) throw new RangeError("cut off");
      if (PARENTS.has(id.value)) walk(start, stop);
      else if (id.value === SCALE) { if (data.readUIntBE(start, size.value) !== 1_000_000) throw new RangeError("not in milliseconds"); }
      else if (id.value === CLUSTER_TIME || id.value === CUE_TIME) {
        const old = data.readUIntBE(start, size.value);
        if (id.value === CLUSTER_TIME) cluster = old;
        data.writeUIntBE(time(old), start, size.value);
      } else if (id.value === SIMPLE_BLOCK || id.value === BLOCK) {
        const { next } = number(start, false); // the track, then the time since the cluster began
        data.writeInt16BE(time(cluster + data.readInt16BE(next)) - time(cluster), next);
        frames++;
      } else if (id.value === DURATION) {
        if (size.value === 8) data.writeDoubleBE(time(data.readDoubleBE(start)), start);
        else data.writeFloatBE(time(data.readFloatBE(start)), start);
      }
      at = stop;
    }
  };
  try { walk(0, data.length); } catch (err) {
    if (err instanceof RangeError) return false;
    throw err;
  }
  if (frames) writeFileSync(file, data);
  return frames > 0;
}
