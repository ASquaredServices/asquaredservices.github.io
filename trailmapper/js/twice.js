// Finds where a route covers the same path more than once, so that the map can
// draw the passes side by side, and where it turns back on itself.

import { meters } from "./osm.js";

const STEP = 10; // how often to look along the route, in meters
const SAME = 6; // passes closer than this are on the same path
const SHORT = 40; // a shorter stretch isn't worth showing
const EXACT = 2.5; // and closer than this, it's exactly the same one
const BESIDE = 18; // it can also go out on a sidewalk and come back on the road
const ARM = 50; // going back for less than this isn't a double back

// Points along some paths that follow each other, with the way they're heading.
function walk(paths) {
  const out = [];
  let s = 0, next = STEP / 2;
  for (const path of paths) {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i], d = meters(a, b);
      const k = 111195, w = k * Math.cos((a[0] * Math.PI) / 180), x = ((b[1] - a[1]) * w) / (d || 1), y = ((b[0] - a[0]) * k) / (d || 1);
      for (; next <= s + d; next += STEP) { const t = (next - s) / d; out.push({ s: next, at: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], x, y }); }
      s += d;
    }
  }
  return { spots: out, length: s };
}

// The lane of each spot. 0 is a path that's run once. Where there's more than
// one pass, each keeps to its right, and the later of two that go the same way
// is one lane further out.
function lanes({ spots, length }, closed) {
  const cells = new Map(), key = (p, dy = 0, dx = 0) => Math.floor(p[0] * 5000) + dy + "," + (Math.floor(p[1] * 4000) + dx);
  for (const p of spots) { const k = key(p.at); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(p); }
  const found = spots.map((p) => {
    const k = 111195, w = k * Math.cos((p.at[0] * Math.PI) / 180), ahead = [], against = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const q of cells.get(key(p.at, dy, dx)) || []) {
      if (q === p) continue;
      const east = (q.at[1] - p.at[1]) * w, north = (q.at[0] - p.at[0]) * k, same = p.x * q.x + p.y * q.y;
      if (Math.abs(east * p.y - north * p.x) > SAME || Math.abs(east * p.x + north * p.y) > STEP * 0.8 || Math.abs(same) < 0.8) continue;
      const apart = Math.abs(q.s - p.s);
      if (same < 0) against.push(q.s);
      else if (Math.min(apart, closed ? length - apart : Infinity) > SHORT) ahead.push(q.s);
    }
    if (!ahead.length && !against.length) return 0;
    const before = ahead.filter((s) => s < p.s).sort((a, b) => a - b);
    return 1 + before.filter((s, i) => !i || s - before[i - 1] > 3 * STEP).length;
  });
  // Leave out short gaps first, and then short stretches.
  const tidy = (better) => {
    for (let i = 0, j; i < found.length; i = j) {
      for (j = i; j < found.length && found[j] === found[i];) j++;
      if ((j - i) * STEP < SHORT) found.fill(better(found[i], found[i - 1] ?? 0, found[j] ?? 0), i, j);
    }
  };
  tidy((lane, before, after) => (lane ? before || after || lane : before && after && before));
  tidy(() => 0);
  return found;
}

// Cuts the parts of a route wherever the lane changes, and gives each stretch
// its `lane`. Parts without `kinds` aren't on a path, so they stay as they are.
export function sideBySide(parts) {
  const first = parts[0]?.path[0], last = parts.at(-1)?.path.at(-1);
  if (!first) return [];
  const track = walk(parts.map((p) => p.path)), lane = lanes(track, meters(first, last) < 20), out = [];
  if (!lane.some(Boolean)) return parts.map((p) => ({ ...p, lane: 0 }));
  const cuts = lane.flatMap((l, i) => (i && l !== lane[i - 1] ? [track.spots[i].s - STEP / 2] : [])), at = (s) => lane[Math.max(0, Math.min(lane.length - 1, Math.floor(s / STEP)))];
  let s = 0, c = 0;
  for (const part of parts) {
    if (!part.kinds?.length) { s += part.path.slice(1).reduce((sum, p, i) => sum + meters(part.path[i], p), 0); out.push({ ...part, lane: 0 }); continue; }
    const begin = (p, i) => ({ ...part, path: [p], kinds: [], levels: part.levels && [], from: i });
    let now = begin(part.path[0]), here = s;
    const end = () => { if (now.path.length > 1) out.push({ ...now, lane: at((here + s) / 2) }); here = s; };
    for (let i = 1; i < part.path.length; i++) {
      const a = part.path[i - 1], b = part.path[i], d = meters(a, b), from = s;
      const step = (p) => { now.path.push(p); now.kinds.push(part.kinds[i - 1]); now.levels?.push(part.levels[i - 1]); };
      while (c < cuts.length && cuts[c] <= from) c++;
      for (; c < cuts.length && cuts[c] < from + d; c++) {
        const t = (cuts[c] - from) / d, p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        step(p); s = cuts[c]; end(); now = begin(p);
      }
      step(b); s = from + d;
    }
    end();
  }
  return out;
}

// The places where a route turns around and goes back the way it came: where
// that is, which way it was going (`x` east and `y` north), how far back it
// goes, whether it's on the very `same` path, and which stretch, in meters from
// the start, can be left out without breaking the route.
export function turnsBack(path) {
  const { spots, length } = walk([path]), out = [], gap = (a, b) => meters(spots[a].at, spots[b].at);
  const sideways = ({ at: p, x, y }, { at: q }) => Math.abs((q[1] - p[1]) * Math.cos((p[0] * Math.PI) / 180) * y - (q[0] - p[0]) * x) * 111195;
  for (let i = 2; i < spots.length - 2; i++) {
    const tight = (k) => gap(Math.max(0, k - 2), Math.min(spots.length - 1, k + 2));
    if (tight(i) > BESIDE || (i > 2 && tight(i - 1) < tight(i)) || (i < spots.length - 3 && tight(i + 1) <= tight(i))) continue;
    // Walk away from the turn both ways, for as long as the two stay together.
    let a = i, b = i, exact = 0, off = 0;
    const pairs = [[i, i, 0]];
    while (a > 0 && b < spots.length - 1) {
      const [next] = [[a - 1, b + 1, 0], [a - 1, b, 3], [a, b + 1, 3]].map(([x, y, more]) => [x, y, gap(x, y), more]).sort((p, q) => p[2] + p[3] - q[2] - q[3]);
      if (next[2] > BESIDE) break;
      [a, b] = next;
      pairs.push(next);
      if (sideways(spots[a], spots[b]) > EXACT) off++;
      else if (off < 3) { off = 0; exact = pairs.length; }
    }
    // Stop where they leave the same path, or else a little before they part,
    // where they were closest. Another path can start out very close too, so most
    // of the way has to be the same one.
    const same = exact * STEP >= ARM && exact > pairs.length * 0.6;
    [a, b] = same ? pairs[exact - 1] : pairs.slice(-5).reduce((best, p) => (p[2] <= best[2] + 0.5 ? p : best));
    const back = (spots[b].s - spots[a].s) / 2;
    if (back >= ARM) out.push({ at: spots[i].at, x: spots[i - 2].x, y: spots[i - 2].y, back, same, from: a === 0 ? 0 : spots[a].s, to: b === spots.length - 1 ? length : spots[b].s });
  }
  return out;
}

// The turns to offer to take out. Two that share a stretch are fixed together. A
// run that goes out and back on purpose is left alone, and so is one that comes
// back on another path, such as up a street to get to the start of a bridge.
export function mistakes(path) {
  const length = path.slice(1).reduce((sum, p, i) => sum + meters(path[i], p), 0), out = [];
  for (const turn of turnsBack(path)) if (turn.same && turn.to - turn.from < length * 0.5 && !out.some((t) => turn.from < t.to && t.from < turn.to)) out.push(turn);
  return out;
}

const SPUR = 250; // a shorter one, in meters, is only a detour

// The corners of a loop where a long spur has its tip. An out-and-back has two,
// one at each end. The tip can also be where the line starts.
export function spurs(path) {
  const half = path.length >> 1, round = [...path.slice(half, -1), ...path.slice(0, half + 1)], out = new Set();
  for (const tip of [...turnsBack(path), ...turnsBack(round)]) {
    if (tip.back < SPUR) continue;
    const away = path.slice(0, -1).map((p) => meters(p, tip.at)), i = away.indexOf(Math.min(...away));
    if (![...out].some((k) => meters(path[k], path[i]) < SPUR)) out.add(i);
  }
  return [...out];
}
