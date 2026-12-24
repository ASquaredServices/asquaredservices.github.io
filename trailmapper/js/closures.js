// Warnings about closed paths.
//
// data/closures.json lists the closed paths. A run gets a warning when it uses
// one, so nobody has to add it to the run, and new runs get it too. After its
// `until` date a closure is over, and its warning is gone.

import { decodeLine, lineIndex, meters } from "./osm.js";

const LEAST = 60; // meters along a closed path that count as using it, so that crossing one doesn't

let closures = [];
const known = new WeakMap(); // by path

export function setClosures({ closures: all }, today = new Date()) {
  closures = all.filter((c) => new Date(c.until + "T23:59") >= today).map((c) => ({ ...c, off: lineIndex([decodeLine(c.line)]) }));
}

// The closed paths a line uses: what to say, and the part of the line on each.
export function closedOn(path) {
  if (!known.has(path)) known.set(path, closures.flatMap((c) => check(path, c)));
  return known.get(path);
}

function check(path, c) {
  let at = 0, on = 0, from = 0, to = 0;
  const part = [];
  path.forEach((p, i) => {
    if (!i) return;
    const last = path[i - 1], length = meters(last, p), steps = Math.ceil(length / 15);
    for (let s = 0; s < steps; s++) {
      const t = (s + 0.5) / steps, spot = [last[0] + (p[0] - last[0]) * t, last[1] + (p[1] - last[1]) * t], here = at + length * t;
      if (c.off(spot) > c.near) continue;
      if (!on) from = here;
      on += length / steps; to = here;
      part.push(spot);
    }
    at += length;
  });
  const mile = (m) => (m / 1609.344).toFixed(1);
  return on < LEAST ? [] : [{ text: `${c.name} is closed, likely until ${c.back}. That's mile ${mile(from)}${mile(to) === mile(from) ? "" : " to " + mile(to)}.`, source: c.source, part, middle: part[part.length >> 1] }];
}
