// Estimates door-to-door trips on the T, buses and commuter rail.
//
// data/transit.json holds the MBTA's usual schedule boiled down to "this line
// serves these stops, takes this long between them, and comes this often".
// That makes trips quick to work out for any home, but it doesn't know about
// today's delays, so the page also links to live directions.
//
// The best trip isn't always the quickest one. A subway every few minutes beats
// an hourly train that saves five, because missing it doesn't matter. So trips
// are ranked by minutes plus a little extra for long gaps, changes and fares.

import { meters } from "./osm.js";

const WALK = 80 / 1.25; // meters a minute, allowing for corners
const FURTHEST_WALK = 1900;
const TRANSFER_WALK = 450;

const PER_GAP = 0.35; // extra minutes for each minute between departures over 10
const PER_RIDE = 2; // extra minutes for each time you board
const PER_DOLLAR = 1.5;
const effort = (walk) => walk + 0.6 * Math.max(0, walk - 12); // long walks feel longer

export const DAYS = ["weekday", "saturday", "sunday"];

export class Transit {
  constructor(data) {
    this.stops = data.stops; // [name, lat, lon]
    this.lines = data.lines; // { name, badge, color, every: [weekday, sat, sun], stops, at }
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

  // The best way from `place` to every stop. `planned` means you can time the
  // first wait to the schedule, which is true leaving home but not after a run.
  reach(place, day, planned) {
    const cost = this.stops.map(() => Infinity), minutes = [], paid = [], how = [], done = [], open = [];
    const offer = (stop, total, time, fare, step) => {
      if (total >= cost[stop] - 1e-6) return;
      cost[stop] = total; minutes[stop] = time; paid[stop] = fare; how[stop] = step;
      open.push([total, stop]);
    };
    this.stops.forEach((s, i) => { const walk = meters(place, [s[1], s[2]]) / WALK; if (walk <= FURTHEST_WALK / WALK) offer(i, effort(walk), walk, 0, null); });
    while (open.length) {
      let k = 0;
      for (let i = 1; i < open.length; i++) if (open[i][0] < open[k][0]) k = i;
      const [total, u] = open[k];
      open[k] = open[open.length - 1]; open.pop();
      if (done[u] || total > cost[u]) continue;
      done[u] = true;
      for (const [v, walk] of this.walks[u]) offer(v, total + walk, minutes[u] + walk, paid[u], { from: u, walk });
      for (const [l, i] of this.serving[u]) {
        const line = this.lines[l], gap = line.every[day];
        if (!gap) continue;
        const wait = 1 + Math.min(gap / 2, planned && !paid[u] ? 5 : 25), extra = PER_RIDE + PER_GAP * Math.max(0, gap - 10);
        for (let j = 0; j < line.stops.length; j++) {
          if (j === i) continue;
          // Within two hours, a trip costs only its dearest ride.
          const ride = Math.abs(line.at[j] - line.at[i]), fare = Math.max(paid[u], line.fare.length ? Math.max(line.fare[i], line.fare[j]) : line.fare);
          offer(line.stops[j], total + wait + ride + extra + PER_DOLLAR * (fare - paid[u]), minutes[u] + wait + ride, fare, { from: u, line: l, wait, ride });
        }
      }
    }
    return { place, cost, minutes, how };
  }

  // The stops within a walk of any part of a path.
  near(path) {
    const lats = path.map((p) => p[0]), lons = path.map((p) => p[1]), y = FURTHEST_WALK / 110574, x = y * 1.4;
    const [south, north, west, east] = [Math.min(...lats) - y, Math.max(...lats) + y, Math.min(...lons) - x, Math.max(...lons) + x];
    return this.stops.flatMap(([, lat, lon], i) => (lat > south && lat < north && lon > west && lon < east ? [i] : []));
  }

  // The trip from the place given to reach() to `to`. `among` is the stops to
  // look at, if it's known that no others are close.
  trip(reached, to, among = this.stops.keys()) {
    const direct = meters(reached.place, to) / WALK;
    let best = direct <= 35 ? effort(direct) : Infinity, last = -1;
    for (const i of among) {
      const walk = meters(to, [this.stops[i][1], this.stops[i][2]]) / WALK;
      if (walk <= FURTHEST_WALK / WALK && reached.cost[i] + effort(walk) < best - 0.5) { best = reached.cost[i] + effort(walk); last = i; }
    }
    if (last < 0) return isFinite(best) ? { minutes: direct, cost: best, legs: direct > 1.5 ? [{ walk: direct, to: null }] : [] } : null;
    const final = meters(to, [this.stops[last][1], this.stops[last][2]]) / WALK, legs = [{ walk: final, to: null }];
    let at = last;
    for (; reached.how[at]; at = reached.how[at].from) {
      const step = reached.how[at];
      if (step.line === undefined) legs.push({ walk: step.walk, to: this.stops[at][0] });
      else {
        const line = this.lines[step.line];
        legs.push({ line: line.name, badge: line.badge, color: line.color, every: line.every, ride: step.ride, wait: step.wait, from: this.stops[step.from][0], to: this.stops[at][0] });
      }
    }
    legs.push({ walk: reached.minutes[at], to: this.stops[at][0] });
    return { minutes: reached.minutes[last] + final, cost: best, legs: legs.reverse().filter((l) => l.line || l.walk > 1.5) };
  }
}

// A trip home is the trip there, turned around.
export const turnedAround = (trip) => trip && {
  minutes: trip.minutes,
  legs: trip.legs.map((l) => l.line ? { ...l, from: l.to, to: l.from } : l).reverse()
    .map((l, i, all) => l.line ? l : { ...l, to: all[i + 1]?.from ?? null }),
};
