// The route in the editor: a line, and the points someone put on it.
//
// A run that's opened for editing keeps its line, called the base. A point is
// put on it by pulling the line somewhere, and remembers where on the base it
// came from. The route is always worked out from just those two things. It
// follows the base, leaves it for each point, and comes back to it on the map's
// own paths. So pulling the line adds that one point and nothing else, and
// taking a point away puts the line back exactly.
//
// A new run has no base. Its points are joined up by the best way between them.

import { meters, between, project } from "./osm.js";
import { steady, SHORTEST } from "./nature.js";
import { REACH } from "./paths.js";

const RECORDED = { gap: 160, reach: 45, pull: 15 }; // how closely to follow a GPX file
export const NEAR_LOOP = 150; // ends closer than this, in meters, make the run a loop

// How far from a point, along the base, the route may leave it: a bit more than
// the point was moved, within these limits.
const LEAVE = [150, 2500];
// What a meter of the base costs. A meter of path costs 1 or more, so the route
// stays on the base unless leaving it is clearly shorter.
const STAY = 0.9;
const PULL = 3.5; // the smaller, the closer a point stays to where it was put
const STUB = 30; // there and back for less than this, in meters, isn't wanted
const SAME = 5; // a path this close to the base, in meters, is the same path

const gaps = (path) => path.slice(1).map((p, i) => meters(path[i], p));

// ------------------------------------------------------------ The base
//
// A line with its `kinds` and `levels`. Places on it are given in meters from
// its start.

class Base {
  constructor({ path, kinds, levels }) {
    this.path = path; this.kinds = kinds; this.levels = levels;
    this.marks = [0];
    for (const d of gaps(path)) this.marks.push(this.marks[this.marks.length - 1] + d);
    this.length = this.marks[this.marks.length - 1];
    this.loop = path.length > 3 && meters(path[0], path[path.length - 1]) < 1;
  }

  // The stretch that a place is on.
  index(s) {
    let low = 1, high = this.marks.length - 1;
    while (low < high) { const mid = (low + high) >> 1; if (this.marks[mid] < s) low = mid + 1; else high = mid; }
    return low;
  }

  at(s) {
    const i = this.index(s), from = this.marks[i - 1];
    return between(this.path[i - 1], this.path[i], Math.max(0, Math.min(1, (s - from) / (this.marks[i] - from || 1))));
  }

  slice(from, to) {
    const i = this.index(from), j = Math.max(i, this.index(to));
    if (to - from < 0.01) return { path: [this.at(from)], kinds: [], levels: [] };
    return { path: [this.at(from), ...this.path.slice(i, j), this.at(to)], kinds: this.kinds.slice(i - 1, j), levels: this.levels.slice(i - 1, j) };
  }

  // The closest place to `p` between two others, and how far off it is.
  closest(p, from = 0, to = this.length) {
    let best = [Infinity, from];
    for (let i = this.index(from); i < this.path.length && this.marks[i - 1] <= to; i++) {
      const a = this.path[i - 1], b = this.path[i], s = this.marks[i - 1] + (this.marks[i] - this.marks[i - 1]) * project(p, a, b);
      const place = Math.max(from, Math.min(to, s)), away = meters(p, place === s ? between(a, b, project(p, a, b)) : this.at(place));
      if (away < best[0]) best = [away, place];
    }
    return best;
  }

  // The same loop, starting at another place on it.
  turned(s) {
    const parts = [this.slice(s, this.length), this.slice(0, s)];
    return new Base(parts.reduce(attach, null));
  }

  // The map's corners along the base, as [corner, place, how far off].
  corners(net, from, to) {
    const count = net.graph.nodes.length;
    if (this.known?.count !== count) this.known = { count, spots: new Map() };
    const out = [];
    for (let n = Math.ceil(from / 15); n * 15 <= to; n++) {
      if (!this.known.spots.has(n)) {
        this.known.spots.set(n, net.around(this.at(n * 15), 20, 3).map(([corner]) => {
          const [away, s] = this.closest(net.graph.nodes[corner], Math.max(0, n * 15 - 20), Math.min(this.length, n * 15 + 20));
          return [corner, s, away];
        }));
      }
      out.push(...this.known.spots.get(n));
    }
    return out.filter(([, s]) => s >= from && s <= to);
  }
}

// Joins one stretch onto the end of another, in `out`.
function attach(out, part) {
  if (!out) return { path: [...part.path], kinds: [...part.kinds], levels: [...part.levels] };
  const { path, kinds, levels } = out, last = path[path.length - 1], first = part.path[0];
  let from = 1;
  if (meters(last, first) >= 0.5) {
    const on = (p, a, b) => { const t = project(p, a, b); return t > 0 && meters(p, between(a, b, t)) < SAME; };
    if (part.path.length > 1 && on(last, first, part.path[1])) from = 1; // starts part way along
    else if (path.length > 1 && on(first, last, path[path.length - 2])) path[path.length - 1] = first; // stops part way along
    else {
      from = 0;
      kinds.push(part.kinds[0] ?? kinds[kinds.length - 1] ?? 0);
      levels.push(part.levels[0] ?? levels[levels.length - 1] ?? 2);
    }
  }
  path.push(...part.path.slice(from)); kinds.push(...part.kinds); levels.push(...part.levels);
  return out;
}

export const stretchOf = (line, from, to) => new Base(line).slice(from, to).path;

// A line with the stretch between two places left out. Where the ends meet, it
// can still go past the spot and back for a few meters, so that goes too.
export function without(line, from, to) {
  const base = new Base(line), out = attach(attach(null, base.slice(0, from)), base.slice(to, base.length)), { path, kinds, levels } = out;
  for (let i = 1, s = 0; i < path.length - 1; i++) {
    s += meters(path[i - 1], path[i]);
    if (Math.abs(s - from) > 2 * STUB) continue;
    const back = project(path[i + 1], path[i], path[i - 1]), onto = between(path[i], path[i - 1], back);
    const far = project(path[i - 1], path[i], path[i + 1]), over = between(path[i], path[i + 1], far);
    if (!(back > 0 && meters(path[i + 1], onto) < SAME) && !(far > 0 && meters(path[i - 1], over) < SAME)) continue;
    s -= meters(path[i - 1], path[i]);
    path.splice(i, 1); kinds.splice(i - 1, 1); levels.splice(i - 1, 1);
    i = Math.max(0, i - 2); s = path.slice(1, i + 1).reduce((sum, p, k) => sum + meters(path[k], p), 0);
  }
  return out;
}

// A stretch found on the map, with colors to use until it's scored.
function stretch(net, steps) {
  return { path: [net.graph.nodes[steps[0][0]], ...steps.map((s) => net.graph.nodes[s[1]])], ...net.colors(steps) };
}

const backwards = (steps) => steps.map(([a, b, length, kind]) => [b, a, length, kind]).reverse();

// ----------------------------------------------------------- The route
//
// Each point has `at`, and `s`, its place on the base. Points of a new run have
// no `s`. Once the map is there, a point also has `on` when it's on the base,
// `node` when it's on another path, or `lost` when it's too far from any.
//
// There's a leg between each two points. A leg is null until it's worked out.
// Then it has its `path` with the `kinds` and `levels` of each stretch, or it's
// `bad`, with the pieces to draw in `parts`.

export class Route {
  constructor(points = [], legs = [], base = null) { this.points = points; this.legs = legs; this.base = base; this.recording = null; }

  static from(run) {
    if (!run?.path) return new Route();
    if (run.kindList.length) return Route.along({ path: run.path, kinds: run.kindList, levels: run.levelList });
    if (run.path.length > 40) return Route.recorded(run.path);
    return new Route(run.path.map((at) => ({ at })), Array(run.path.length - 1).fill(null));
  }

  static along(line) {
    const base = new Base(line), { path, length } = base;
    return new Route([{ at: path[0], s: 0, on: 0 }, { at: path[path.length - 1], s: length, on: length }], [{ ...base.slice(0, length), way: [0, 0, length] }], base);
  }

  // A line from a GPX file, which still has to be matched to the map.
  static recorded(path) {
    const route = new Route([{ at: path[0] }, { at: path[path.length - 1] }], [null]);
    route.recording = path;
    return route;
  }

  copy() {
    const copy = new Route([...this.points], [...this.legs], this.base);
    copy.recording = this.recording;
    return copy;
  }

  // What there is to draw. A leg that isn't worked out yet is a rough line.
  parts() {
    if (this.recording) return [{ path: this.recording }];
    return this.legs.flatMap((leg, i) => leg?.parts || (leg ? [leg] : this.rough(i)));
  }

  // The parts as they're drawn: a color carries on past the points between
  // legs, instead of changing for just a few steps.
  drawn() {
    const out = [];
    for (const part of this.parts()) {
      const last = out[out.length - 1];
      if (part.levels && last?.levels) out[out.length - 1] = attach(attach(null, last), part);
      else out.push(part);
    }
    return out.map((p) => (p.levels ? { ...p, levels: steady(p.levels, gaps(p.path), SHORTEST) } : p));
  }

  path() { return this.parts().flatMap((p, i) => (i ? p.path.slice(1) : p.path)); }

  // How far along the route each point is, in meters.
  get marks() {
    const out = [0];
    this.legs.forEach((leg, i) => out.push(out[i] + (leg?.parts || (leg ? [leg] : this.rough(i))).reduce((sum, p) => sum + gaps(p.path).reduce((a, b) => a + b, 0), 0)));
    return out;
  }

  get found() { return this.legs.length > 0 && this.legs.every((l) => l && !l.bad); }

  get bad() { return this.legs.some((l) => l?.bad) || (this.legs.length === 0 && this.points.some((p) => p.lost)); }

  get loop() {
    const { points, legs } = this, last = points[points.length - 1];
    return legs.length > 0 && meters(points[0].at, last.at) < 1 && (legs.length > 1 || !!this.base?.loop);
  }

  // ------------------------------------------------------- Changing it

  move(i, to) {
    // A loop starts and ends at one point, so both ends move together.
    const last = this.points.length - 1, moved = this.loop && (i === 0 || i === last) ? [0, last] : [i];
    for (const k of moved) this.place(k, to);
  }

  place(i, to) {
    this.points[i] = { at: to, s: this.points[i].s };
    if (i > 0) this.legs[i - 1] = null;
    if (i < this.legs.length) this.legs[i] = null;
  }

  // Adds one point, by pulling the line at `from` over to `to`. Where the route
  // passes `from` more than once, its third number tells which pass is meant, as
  // meters from the start.
  pull(from, to) {
    let best = Infinity, where = null, start = 0;
    this.legs.forEach((leg, i) => {
      let along = 0;
      for (const part of leg?.parts || (leg ? [leg] : this.rough(i))) {
        for (let k = 1; k < part.path.length; k++) {
          const a = part.path[k - 1], b = part.path[k], d = meters(a, b), t = project(from, a, b);
          const away = meters(from, between(a, b, t)) + (from[2] === undefined ? 0 : Math.abs(start + along + d * t - from[2]) / 50);
          if (away < best) { best = away; where = [i, along + d * t]; }
          along += d;
        }
      }
      start += along;
    });
    if (!where) return;
    const [i, along] = where;
    this.points.splice(i + 1, 0, { at: to, s: this.source(i, along) });
    this.legs.splice(i, 1, null, null);
  }

  // The place on the base that a spot on leg `i` belongs to.
  source(i, along) {
    const a = this.points[i].s, b = this.points[i + 1].s, way = this.legs[i]?.way;
    if (a === undefined || b === undefined) return undefined;
    return Math.max(a, Math.min(b, way ? Math.max(way[1], Math.min(way[2], way[1] + along - way[0])) : (a + b) / 2));
  }

  remove(i) {
    const { points, legs, base } = this, last = points.length - 1, next = points[1];
    const turn = base?.loop && points[0].s === 0 && points[last].s === base.length && next.s !== undefined;
    if (this.loop && (i === 0 || i === last) && last > (turn ? 1 : 2)) {
      // The loop now starts and ends at the next point.
      points.shift(); legs.shift();
      if (turn) {
        this.base = base.turned(next.s);
        points.forEach((p, k) => { points[k] = { at: p.at, s: p.s === undefined ? undefined : p.s - next.s, node: p.node }; });
        legs.fill(null);
        points[last - 1] = { at: next.at, s: base.length, node: next.node };
      } else { points[last - 1] = { at: next.at }; legs[last - 2] = null; }
    } else if (i === 0) { points.shift(); legs.shift(); }
    else if (i === last) { points.pop(); legs.pop(); }
    else { points.splice(i, 1); legs.splice(i - 1, 2, null); }
  }

  // Whether points can go. A line that was there before needs its two ends.
  get spare() { return !this.base || this.points.length > 2; }

  add(at) { if (this.points.length) this.legs.push(null); this.points.push({ at }); }

  // Joins the ends of a route that nearly meet.
  close() {
    const gap = this.points.length > 1 ? meters(this.points[0].at, this.points[this.points.length - 1].at) : 0;
    if (gap < 1 || gap > NEAR_LOOP || gaps(this.path()).reduce((a, b) => a + b, 0) < 1000) return false;
    this.add([...this.points[0].at]);
    return true;
  }

  // --------------------------------------------------- Working it out

  // The part of the base where the route may leave it for a point.
  range({ at, s }) {
    const far = Math.max(LEAVE[0], Math.min(LEAVE[1], this.base.length / 3, 1.5 * meters(at, this.base.at(s))));
    return [Math.max(0, s - far), Math.min(this.base.length, s + far)];
  }

  // Whether the way between points `i` and `i + 1` can skip the base.
  direct(i) {
    const a = this.points[i], b = this.points[i + 1];
    return a.s === undefined || b.s === undefined || (this.legs.length > 1 && this.range(a)[1] >= this.range(b)[0]);
  }

  // The stretches of map needed to work out the missing legs.
  missing() {
    if (this.recording) return [this.recording];
    if (!this.legs.length) return [this.points.map((p) => p.at)];
    return this.legs.flatMap((leg, i) => {
      if (leg && !leg.bad) return [];
      const ends = [this.points[i], this.points[i + 1]];
      return [...ends.filter((p) => p.s !== undefined && p.on === undefined).map((p) => { const [from, to] = this.range(p); return [this.base.at(from), p.at, this.base.at(to)]; }), ...(this.direct(i) ? [ends.map((p) => p.at)] : [])];
    });
  }

  // Works out every missing leg. Returns false if some of the map isn't there.
  solve(net) {
    if (!this.missing().flat().every(net.covers, net)) return false;
    if (this.recording) this.match(net);
    const loop = this.loop, last = this.points.length - 1, fresh = this.points.map((p) => p.on === undefined && p.node === undefined);
    this.points.forEach((p, i) => { this.points[i] = this.settled(net, p); });
    this.points.forEach((p, i) => { if (fresh[i] && p.others && !(loop && i === last)) this.choose(net, i, loop && i === 0 ? last : null); });
    if (loop) this.points[last] = { ...this.points[last], at: this.points[0].at };
    this.legs.forEach((leg, i) => { if (!leg || leg.bad) this.legs[i] = this.leg(net, i); });
    for (let i = 1; i < last; i++) this.straighten(net, i);
    // Two points on one spot are one point.
    for (let i = 0; i < this.legs.length; i++) {
      if (this.legs[i].bad || this.legs[i].path.length > 1) continue;
      this.legs.splice(i, 1);
      this.points.splice(i + 1 < this.points.length - 1 || i === 0 ? i + 1 : i, 1);
      i--;
    }
    return true;
  }

  // A point just off a corner would send the route there and back. It moves to
  // the corner instead.
  straighten(net, i) {
    const [before, after] = [this.legs[i - 1], this.legs[i]];
    if (this.points[i].node === undefined || before.bad || after.bad) return;
    const a = before.path, b = after.path;
    let k = 1, length = 0;
    while (k < a.length && k < b.length && a[a.length - 1 - k] === b[k]) length += meters(b[k - 1], b[k++]);
    const node = k > 1 && length < STUB ? net.graph.nodes.indexOf(b[k - 1]) : -1;
    if (node < 0) return;
    this.points[i] = { at: b[k - 1], s: this.points[i].s, node };
    this.legs[i - 1] = this.leg(net, i - 1); this.legs[i] = this.leg(net, i);
  }

  // Follows a recording closely, wherever it went, and makes that the base.
  match(net) {
    const { steps } = net.follow(this.recording, RECORDED);
    this.recording = null;
    if (!steps.length) return;
    const route = Route.along(stretch(net, steps));
    Object.assign(this, { points: route.points, legs: route.legs, base: route.base });
  }

  // Puts a point on the closest path. If that's the base itself, it goes there.
  settled(net, p) {
    if (p.on !== undefined || p.node !== undefined) return p;
    const [node = null, ...others] = net.corners(p.at), { at, s } = p;
    if (s !== undefined) {
      const [from, to] = this.range(p), [away, on] = this.base.closest(at, from, to);
      const same = node === null ? away < REACH : away + 10 < meters(at, net.graph.nodes[node]) || this.base.closest(net.graph.nodes[node], from, to)[0] < SAME;
      if (same) return { at: this.base.at(on), s, on };
    }
    return node === null ? { at, s, lost: true } : { at: net.graph.nodes[node], s, node, others, meant: at };
  }

  // The closest path can be a dead end or a bit of driveway. So point `i` goes
  // to the one nearby that suits the route best, but not far for a small gain.
  // `twin` is the other end of a loop.
  choose(net, i, twin) {
    const { others, meant, s } = this.points[i], legs = [i - 1, i, ...(twin === null ? [] : [twin - 1])].filter((k) => k >= 0 && k < this.legs.length);
    let best = Infinity, choice = this.points[i];
    for (const node of [choice.node, ...others]) {
      const at = net.graph.nodes[node], point = { at, s, node };
      this.points[i] = point;
      if (twin !== null) this.points[twin] = { at, s: this.points[twin].s, node };
      const cost = legs.reduce((sum, k) => sum + this.plan(net, k).total, 0) + (meters(at, meant) / PULL) ** 2;
      if (cost < best) { best = cost; choice = point; }
    }
    this.points[i] = { at: choice.at, s, node: choice.node };
    if (twin !== null) this.points[twin] = { at: choice.at, s: this.points[twin].s, node: choice.node };
  }

  // Where the route can leave the base for a point, and what each way costs,
  // as [place, cost, corner]. A point on the base is one of those places.
  exits(net, p) {
    if (p.on !== undefined) return [[p.on, 0, null]];
    if (p.lost) return [[p.s, 0, null]];
    if (p.exits?.count === net.graph.nodes.length) return p.exits;
    const [from, to] = this.range(p), search = net.search(p.node), owners = new Map(), out = [];
    for (const spot of this.base.corners(net, from, to)) owners.set(spot[0], [...(owners.get(spot[0]) || []), spot]);
    const reached = (corner) => {
      for (const [, s, away] of owners.get(corner) || []) {
        const cost = search.cost.get(corner) + 3 * away;
        out.push([s, cost, corner]);
        after = Math.min(after, cost - STAY * s); before = Math.min(before, cost + STAY * s);
      }
    };
    let after = Infinity, before = Infinity;
    search.done.forEach(reached);
    // Go on until nothing farther away could be better, in either direction.
    const limit = 5 * (to - from) + 2000;
    while (search.edge < Math.max(after + STAY * to, before - STAY * from) && search.edge < limit) reached(search.next());
    out.sort((a, b) => a[0] - b[0]);
    return (p.exits = Object.assign(out, { count: net.graph.nodes.length }));
  }

  // The best way between points `i` and `i + 1`: along the base from `start` to
  // `end`, or straight there on the map's paths, which is `direct`.
  plan(net, i) {
    const a = this.points[i], b = this.points[i + 1];
    let best = { total: Infinity };
    if (a.s !== undefined && b.s !== undefined) {
      const leaving = this.exits(net, a), arriving = this.exits(net, b);
      let k = 0, start = null;
      for (const end of arriving) {
        for (; k < leaving.length && leaving[k][0] <= end[0]; k++) if (!start || leaving[k][1] - STAY * leaving[k][0] < start[1] - STAY * start[0]) start = leaving[k];
        const total = start ? start[1] + STAY * (end[0] - start[0]) + end[1] : Infinity;
        if (total < best.total) best = { total, start, end };
      }
    }
    if (this.direct(i) && !a.lost && !b.lost) {
      const from = a.node ?? net.corners(a.at)[0], to = b.node ?? net.corners(b.at)[0];
      const total = from === undefined || to === undefined ? Infinity : net.search(from).to(to, Math.min(best.total, 5 * Math.max(300, meters(a.at, b.at))));
      if (total < best.total) best = { total, direct: [from, to] };
    }
    return best;
  }

  leg(net, i) {
    const a = this.points[i], b = this.points[i + 1], { total, start, end, direct } = this.plan(net, i);
    if (total === Infinity) return { bad: true, parts: this.rough(i, true) };
    const dot = (p) => ({ path: [p], kinds: [], levels: [] }), found = (steps) => (steps.length ? [stretch(net, steps)] : []);
    if (direct) {
      if (direct[0] === direct[1] && meters(a.at, b.at) < 1) return dot(a.at);
      return [dot(a.at), ...found(net.search(direct[0]).steps(direct[1])), dot(b.at)].reduce(attach, null);
    }
    // From the point to the base, along it, and off it again to the next point.
    const first = a.lost ? [] : [dot(a.at), ...(start[2] === null ? [] : found(net.search(a.node).steps(start[2])))];
    const final = b.lost ? [] : [...(end[2] === null ? [] : found(backwards(net.search(b.node).steps(end[2])))), dot(b.at)];
    const line = [...first, this.base.slice(start[0], end[0]), ...final].reduce(attach, null);
    const lead = a.lost ? meters(a.at, this.base.at(start[0])) : gaps(first.reduce(attach, null).path).reduce((x, y) => x + y, 0), way = [lead, start[0], end[0]];
    if (!a.lost && !b.lost) return { ...line, way };
    const off = (p, s) => (p.lost ? [{ path: p === a ? [p.at, this.base.at(s)] : [this.base.at(s), p.at], bad: true }] : []);
    return { bad: true, parts: [...off(a, start[0]), ...(line.path.length > 1 ? [line] : []), ...off(b, end[0])], way };
  }

  // Leg `i` as straight lines to its points, and the base between them.
  rough(i, bad = false) {
    const a = this.points[i], b = this.points[i + 1], line = (from, to) => (meters(from, to) < 1 ? [] : [{ path: [from, to], bad }]);
    if (a.s === undefined || b.s === undefined || a.s > b.s) return line(a.at, b.at);
    const from = a.on ?? a.s, to = Math.max(from, b.on ?? b.s);
    return [...line(a.at, this.base.at(from)), ...(to - from > 1 ? [this.base.slice(from, to)] : []), ...line(this.base.at(to), b.at)];
  }
}
