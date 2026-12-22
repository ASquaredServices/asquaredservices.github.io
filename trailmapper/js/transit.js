// Estimates door-to-door trips on the T, buses and commuter rail.
//
// data/transit.json holds the MBTA's usual schedule boiled down to "this line
// serves these stops, takes this long between them, and comes this often".
// That makes trips quick to work out for any home, but it doesn't know about
// today's delays, so the page also links to live directions.

import { meters } from "./osm.js";

const WALK = 80 / 1.25; // meters a minute, allowing for corners
const FURTHEST_WALK = 1900;
const TRANSFER_WALK = 450;

export const DAYS = ["weekday", "saturday", "sunday"];

export class Transit {
  constructor(data) {
    this.stops = data.stops; // [name, lat, lon]
    this.lines = data.lines; // { name, color, every: [weekday, sat, sun], stops, at }
    this.made = data.made;
    this.serving = this.stops.map(() => []);
    this.lines.forEach((line, l) => line.stops.forEach((s, i) => this.serving[s].push([l, i])));
    this.walks = this.stops.map(() => []);
    const cells = new Map(), key = (p) => Math.floor(p[1] / 0.0045) + "," + Math.floor(p[2] / 0.006);
    this.stops.forEach((s, i) => { const k = key(s); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(i); });
    this.stops.forEach((s, i) => {
      const [y, x] = key(s).split(",").map(Number);
      for (let a = y - 1; a <= y + 1; a++) for (let b = x - 1; b <= x + 1; b++) for (const j of cells.get(a + "," + b) || []) {
        const d = i === j ? Infinity : meters([s[1], s[2]], [this.stops[j][1], this.stops[j][2]]);
        if (d <= TRANSFER_WALK) this.walks[i].push([j, d / WALK]);
      }
    });
  }

  // Quickest time from `place` to every stop. `planned` means you can time the
  // first wait to the schedule, which is true leaving home but not after a run.
  reach(place, day, planned) {
    const best = this.stops.map(() => Infinity), how = [], rode = [], done = [];
    const open = this.stops.map((s, i) => [meters(place, [s[1], s[2]]) / WALK, i]).filter((o) => o[0] <= FURTHEST_WALK / WALK);
    for (const [t, i] of open) { best[i] = t; how[i] = null; }
    while (open.length) {
      let k = 0;
      for (let i = 1; i < open.length; i++) if (open[i][0] < open[k][0]) k = i;
      const [now, u] = open[k];
      open[k] = open[open.length - 1]; open.pop();
      if (done[u]) continue;
      done[u] = true;
      const offer = (v, t, step, riding) => { if (t < best[v] - 1e-6) { best[v] = t; how[v] = step; rode[v] = riding; open.push([t, v]); } };
      for (const [v, t] of this.walks[u]) offer(v, now + t, { from: u, walk: t }, rode[u]);
      for (const [l, i] of this.serving[u]) {
        const line = this.lines[l], gap = line.every[day];
        if (!gap) continue;
        const wait = 1 + Math.min(gap / 2, planned && !rode[u] ? 5 : 12);
        for (let j = 0; j < line.stops.length; j++) {
          if (j !== i) offer(line.stops[j], now + wait + Math.abs(line.at[j] - line.at[i]), { from: u, line: l, wait, ride: Math.abs(line.at[j] - line.at[i]) }, true);
        }
      }
    }
    return { place, best, how };
  }

  // The trip from the place given to reach() to `to`.
  trip(reached, to) {
    const direct = meters(reached.place, to) / WALK;
    let minutes = direct <= 35 ? direct : Infinity, last = -1;
    this.stops.forEach((s, i) => {
      const walk = meters(to, [s[1], s[2]]) / WALK;
      if (walk <= FURTHEST_WALK / WALK && reached.best[i] + walk < minutes - 0.5) { minutes = reached.best[i] + walk; last = i; }
    });
    if (last < 0) return isFinite(minutes) ? { minutes, legs: minutes > 1.5 ? [{ walk: minutes, to: null }] : [] } : null;
    const legs = [{ walk: meters(to, [this.stops[last][1], this.stops[last][2]]) / WALK, to: null }];
    let at = last;
    for (; reached.how[at]; at = reached.how[at].from) {
      const step = reached.how[at];
      if (step.line === undefined) legs.push({ walk: step.walk, to: this.stops[at][0] });
      else {
        const line = this.lines[step.line];
        legs.push({ line: line.name, color: line.color, every: line.every, ride: step.ride, wait: step.wait, from: this.stops[step.from][0], to: this.stops[at][0] });
      }
    }
    legs.push({ walk: reached.best[at], to: this.stops[at][0] });
    return { minutes, legs: legs.reverse().filter((l) => l.line || l.walk > 1.5) };
  }
}

// A trip home is the trip there, turned around.
export const turnedAround = (trip) => trip && {
  minutes: trip.minutes,
  legs: trip.legs.map((l) => l.line ? { ...l, from: l.to, to: l.from } : l).reverse()
    .map((l, i, all) => l.line ? l : { ...l, to: all[i + 1]?.from ?? null }),
};
