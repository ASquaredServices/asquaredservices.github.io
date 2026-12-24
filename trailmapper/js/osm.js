// Turns a rough line into a real route on OpenStreetMap paths, and measures
// how much of it is on trails and in green space.
//
// Used by the "Add a run" and "Fix the route" tools. Data comes from the
// public Overpass API, so it only runs when someone asks for it.

import { measure, streetOf, surroundings, surroundingsQuery } from "./nature.js";

const ENDPOINT = "https://overpass-api.de/api/interpreter";

const RAD = Math.PI / 180;

export function meters(a, b) {
  const h = Math.sin(((b[0] - a[0]) * RAD) / 2) ** 2 +
    Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin(((b[1] - a[1]) * RAD) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}

// ------------------------------------------------------------- Queries

// A point part of the way from `a` to `b`, and how far along `p` is between them.
export const between = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

export const project = (p, a, b) => {
  const k = Math.cos((a[0] * Math.PI) / 180), dy = b[0] - a[0], dx = (b[1] - a[1]) * k;
  return Math.max(0, Math.min(1, ((p[0] - a[0]) * dy + (p[1] - a[1]) * k * dx) / (dy * dy + dx * dx || 1)));
};

export class Busy extends Error {}

const WAITS = [3, 6, 12, 24, 30];

async function ask(query) {
  let response, data;
  try { response = await fetch(ENDPOINT, { method: "POST", body: new URLSearchParams({ data: query }) }); } catch { throw new Busy("no answer"); }
  if (!response.ok) throw new Busy("answered " + response.status);
  // When it's overloaded it can also send an error page, or stop part way with a remark.
  try { data = await response.json(); } catch { throw new Busy("sent an error page"); }
  if (/error/i.test(data.remark || "")) throw new Busy(data.remark);
  return data.elements;
}

// The service is free and often full, and asks callers to wait a little longer
// before each new try. `onWait` hears how many seconds the next wait is.
export async function overpass(query, onWait = () => {}) {
  for (const seconds of WAITS) {
    try { return await ask(query); } catch (error) { if (!(error instanceof Busy)) throw error; }
    onWait(seconds);
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  }
  return ask(query);
}

const around = (line, radius) => `(around:${radius},${line.map((p) => p[0].toFixed(5) + "," + p[1].toFixed(5)).join(",")})`;

// Everything needed to match and measure a line, in one request. The service
// is much quicker with a simple line and a wider search.
export function routeQuery(line, radius = 200, pad = 0.006) {
  const lats = line.map((p) => p[0]), lons = line.map((p) => p[1]);
  const box = `(${[Math.min(...lats) - pad, Math.min(...lons) - pad, Math.max(...lats) + pad, Math.max(...lons) + pad].map((v) => v.toFixed(5))})`;
  return `[out:json][timeout:90];way["highway"]${around(simplify(line, 60), radius)};out geom qt;` + surroundingsQuery(simplify(line, 60), box);
}

// ------------------------------------------------------------ The graph

const TRAIL = new Set(["path", "cycleway", "track", "bridleway", "footway", "pedestrian", "steps"]);
const ROADSIDE = new Set(["sidewalk", "crossing", "traffic_island", "access_aisle", "link"]);
const TRAIL_NAME = /\b(path|trail|greenway|harborwalk|bikeway|riverwalk)\b/i;
const SOFT = /^(unpaved|dirt|ground|earth|mud|grass|sand|gravel|fine_gravel|compacted|woodchips|wood)$/; // no sidewalk is made of these
const CLOSED = new Set(["motorway", "motorway_link", "trunk_link", "construction", "proposed", "corridor", "elevator", "raceway", "platform", "busway"]);

// null: can't run here. Otherwise whether it counts as trail, and how much
// longer it should feel to the route finder than a trail does.
export function wayKind(tags) {
  // A path that's closed for a while is only used if there's no other way.
  if (tags.highway === "construction" && tags.construction) {
    const later = wayKind({ ...tags, highway: tags.construction, access: null });
    return later && { ...later, cost: later.cost * 4 };
  }
  const kind = runnable(tags);
  return kind && { ...kind, street: kind.trail || tags.footway ? null : streetOf(tags), bridge: !!tags.bridge && tags.bridge !== "no" };
}

function runnable(tags) {
  const type = tags.highway;
  const invited = tags.foot === "yes" || tags.foot === "designated" || tags.foot === "permissive";
  if (CLOSED.has(type) || tags.foot === "no" || tags.foot === "private" || tags.indoor === "yes") return null;
  if ((tags.access === "no" || tags.access === "private") && !invited) return null;
  // Some sidewalks aren't tagged as one. `walk` marks the paths to check for that.
  const walk = type === "footway" && tags.bicycle !== "designated" && !SOFT.test(tags.surface || "") && !TRAIL_NAME.test(tags.name || "");
  if (TRAIL.has(type) && !ROADSIDE.has(tags.footway)) return { trail: true, walk, cost: type === "steps" ? 1.5 : 1 };
  if (tags.motor_vehicle === "no" && type !== "footway") return { trail: true, cost: 1.1 }; // a road in a park, closed to cars
  if (type === "footway") return { trail: false, cost: 1.12 };
  if (type === "trunk" || type === "primary") return { trail: false, cost: invited ? 1.3 : 1.6 };
  return { trail: false, cost: type === "service" ? 1.3 : 1.2 };
}

// A graph is a list of `nodes`, the `edges` leaving each one, and a grid of
// `cells` to look nodes up by place.
export function addNode(graph, p) { graph.edges.push([]); return graph.nodes.push(p) - 1; }

export function indexNode({ nodes, cells }, i) {
  const key = Math.floor(nodes[i][0] * 1000) + "," + Math.floor(nodes[i][1] * 1000);
  if (!cells.has(key)) cells.set(key, []);
  cells.get(key).push(i);
}

export function indexNodes(graph, from = 0) {
  for (let i = from; i < graph.nodes.length; i++) indexNode(graph, i);
}

export function buildGraph(ways) {
  const graph = { nodes: [], edges: [], cells: new Map() }, { nodes, edges } = graph, ids = new Map();
  const add = (key, p) => {
    if (!ids.has(key)) ids.set(key, addNode(graph, p));
    return ids.get(key);
  };
  for (const way of ways) {
    const kind = way.tags && wayKind(way.tags);
    if (!kind || !way.geometry) continue;
    let from = null, fromPoint = null;
    way.geometry.forEach((g, i) => {
      if (!g) { from = null; return; }
      const point = [g.lat, g.lon], to = add(way.nodes[i], point);
      if (from !== null) {
        // Long straight edges get extra points so the line can join mid-way.
        const steps = Math.max(1, Math.ceil(meters(fromPoint, point) / 40));
        let last = from;
        for (let s = 1; s <= steps; s++) {
          const next = s === steps ? to : add(way.id + ":" + i + ":" + s, [
            fromPoint[0] + ((point[0] - fromPoint[0]) * s) / steps,
            fromPoint[1] + ((point[1] - fromPoint[1]) * s) / steps,
          ]);
          const length = meters(nodes[last], nodes[next]);
          edges[last].push([next, length, kind]);
          edges[next].push([last, length, kind]);
          last = next;
        }
      }
      from = to; fromPoint = point;
    });
  }
  indexNodes(graph);
  return graph;
}

// Whether two corners are joined by a path no longer than `limit`. A sidewalk
// on a bridge can be close to the road for a long way without joining it.
function joined(graph, a, b, limit) {
  const far = new Map([[a, 0]]);
  for (const [u, so] of far) {
    if (u === b) return true;
    for (const [v, length] of graph.edges[u]) if (so + length <= limit && !far.has(v)) far.set(v, so + length);
  }
  return false;
}

export function nearest(graph, point, radius, count) {
  const found = [], reach = Math.ceil(radius / 80);
  const row = Math.floor(point[0] * 1000), column = Math.floor(point[1] * 1000);
  for (let y = row - reach; y <= row + reach; y++) {
    for (let x = column - reach; x <= column + reach; x++) {
      for (const i of graph.cells.get(y + "," + x) || []) {
        const away = meters(point, graph.nodes[i]);
        if (away <= radius) found.push([i, away]);
      }
    }
  }
  found.sort((a, b) => a[1] - b[1]);
  // Keep a spread of choices instead of several points on the same path.
  const picked = [];
  for (const f of found) {
    if (picked.every((p) => meters(graph.nodes[p[0]], graph.nodes[f[0]]) > 12 || !joined(graph, p[0], f[0], 30))) picked.push(f);
    if (picked.length === count) break;
  }
  return picked;
}

// Adds a corner to the closest path, right beside a point, unless it has one.
function cornerAt(graph, point, reach) {
  const { nodes, edges } = graph;
  let best = reach, found = null;
  for (const [u] of nearest(graph, point, reach + 20, 12)) for (const [v, , kind] of edges[u]) {
    const at = between(nodes[u], nodes[v], project(point, nodes[u], nodes[v])), away = meters(point, at);
    if (away < best) { best = away; found = [u, v, kind, at]; }
  }
  if (!found) return;
  const [u, v, kind, at] = found;
  if (meters(at, nodes[u]) < 3 || meters(at, nodes[v]) < 3) return;
  const id = addNode(graph, at);
  indexNode(graph, id);
  for (const end of [u, v]) {
    const length = meters(at, nodes[end]);
    edges[id].push([end, length, kind]);
    edges[end].push([id, length, kind]);
  }
}

// Distance from a point to a set of lines, using a grid. Its `along` finds the
// line that a stretch from `a` to `b` most likely belongs to, by how close it is
// (`away`) and whether it runs the same way (`same`, from 0 to 1). Its `past` leaves out lines that only end
// near the point, so a street isn't taken to be under the bridge it leads to.
export function lineIndex(lines) {
  const cells = new Map(), size = 500;
  lines.forEach((line, n) => {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      if (!a || !b) continue;
      const steps = Math.max(1, Math.ceil(meters(a, b) / 100)), seen = new Set();
      for (let s = 0; s <= steps; s++) {
        const key = Math.floor((a[0] + ((b[0] - a[0]) * s) / steps) * size) + "," + Math.floor((a[1] + ((b[1] - a[1]) * s) / steps) * size);
        if (seen.has(key)) continue;
        seen.add(key);
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push([a, b, n, i === 1, i === line.length - 1]);
      }
    }
  });
  // Calls `found` with the distance, direction and number of every line nearby,
  // and whether its closest spot is one of its ends.
  const search = (p, found) => {
    const kx = 111320 * Math.cos(p[0] * RAD), ky = 110574;
    const row = Math.floor(p[0] * size), column = Math.floor(p[1] * size);
    for (let y = row - 1; y <= row + 1; y++) {
      for (let x = column - 1; x <= column + 1; x++) {
        for (const [a, b, n, first, last] of cells.get(y + "," + x) || []) {
          const ax = (a[1] - p[1]) * kx, ay = (a[0] - p[0]) * ky;
          const dx = (b[1] - a[1]) * kx, dy = (b[0] - a[0]) * ky;
          const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
          found(Math.hypot(ax + t * dx, ay + t * dy), dx, dy, n, (first && t === 0) || (last && t === 1));
        }
      }
    }
  };
  const distance = (p) => { let best = Infinity; search(p, (away) => { if (away < best) best = away; }); return best; };
  distance.along = (a, b, far) => {
    const ex = (b[1] - a[1]) * Math.cos(a[0] * RAD), ey = b[0] - a[0], e = Math.hypot(ex, ey) || 1;
    let best = Infinity, found = null;
    search([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], (away, dx, dy, n) => {
      const same = Math.abs((dx * ex + dy * ey) / e / (Math.hypot(dx, dy) || 1)), off = away - 15 * same;
      if (away < far && off < best) { best = off; found = { line: n, away, same }; }
    });
    return found;
  };
  distance.past = (p) => {
    const lines = new Map();
    search(p, (away, dx, dy, n, end) => { if (away < (lines.get(n)?.[0] ?? Infinity)) lines.set(n, [away, end]); });
    return Math.min(Infinity, ...[...lines.values()].map(([away, end]) => (end ? Infinity : away)));
  };
  return distance;
}

// Spreads out from one corner along the map's paths, nearest first. It stops
// after each corner, so it can go on later from where it was.
export class Search {
  constructor(graph, start, price = (length, kind) => length * kind.cost) {
    this.graph = graph; this.price = price;
    this.cost = new Map([[start, 0]]); this.back = new Map(); this.done = new Set(); this.open = [[0, start]];
  }

  // How far the closest corner is that hasn't been reached yet.
  get edge() {
    while (this.open.length && this.done.has(this.open[0][1])) this.pop();
    return this.open.length ? this.open[0][0] : Infinity;
  }

  // Reaches one more corner, or returns null when there are none left.
  next() {
    if (this.edge === Infinity) return null;
    const { cost, back, open } = this, [far, u] = this.pop();
    this.done.add(u);
    for (const [v, length, kind] of this.graph.edges[u]) {
      const next = far + this.price(length, kind, v);
      if (next >= (cost.get(v) ?? Infinity)) continue;
      cost.set(v, next); back.set(v, [u, length, kind]);
      let i = open.length;
      open.push(null);
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (open[parent][0] <= next) break;
        open[i] = open[parent]; i = parent;
      }
      open[i] = [next, v];
    }
    return u;
  }

  pop() {
    const { open } = this, top = open[0], tail = open.pop();
    if (!open.length) return top;
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= open.length) break;
      if (c + 1 < open.length && open[c + 1][0] < open[c][0]) c++;
      if (open[c][0] >= tail[0]) break;
      open[i] = open[c]; i = c;
    }
    open[i] = tail;
    return top;
  }

  // What it costs to get to `goal`, or Infinity when that's over `limit`.
  to(goal, limit) {
    while (!this.done.has(goal) && this.edge <= limit && this.next() !== null);
    return this.done.has(goal) ? this.cost.get(goal) : Infinity;
  }

  // The steps from the start to `goal`, as [from, to, length, kind].
  steps(goal) {
    this.to(goal, Infinity);
    const out = [];
    for (let v = goal; this.back.has(v);) { const [u, length, kind] = this.back.get(v); out.push([u, v, length, kind]); v = u; }
    return out.reverse();
  }
}

function shortest(graph, start, goals, limit, weigh, fussy) {
  const search = new Search(graph, start, (length, kind, v) => length * (1 + (kind.cost - 1) * fussy) * weigh(v)), want = new Set(goals);
  while (want.size && search.edge <= limit) want.delete(search.next() ?? want.clear());
  return search;
}

// Points spaced along a line, keeping both ends and any sharp turn.
export function spaced(line, gap, corner = (i) => turnsBack(line[i - 1], line[i], line[i + 1])) {
  const out = [line[0]];
  let left = gap;
  for (let i = 1; i < line.length; i++) {
    if (i > 1 && corner(i - 1)) { out.push(line[i - 1]); left = gap; }
    let a = line[i - 1];
    const b = line[i];
    let d = meters(a, b);
    while (d > left) {
      a = [a[0] + ((b[0] - a[0]) * left) / d, a[1] + ((b[1] - a[1]) * left) / d];
      out.push(a);
      d = meters(a, b);
      left = gap;
    }
    left -= d;
  }
  if (meters(out[out.length - 1], line[line.length - 1]) > gap / 3 || out.length === 1) out.push(line[line.length - 1]);
  else out[out.length - 1] = line[line.length - 1];
  return out;
}

function turnsBack(a, b, c) {
  const k = Math.cos(b[0] * RAD) ** 2;
  const dot = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) * k;
  return dot < -0.8 * Math.sqrt(((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 * k) * ((c[0] - b[0]) ** 2 + (c[1] - b[1]) ** 2 * k));
}

const GAP = { trail: false, gap: true, street: { size: "local", wide: false, name: "", bridge: false }, cost: 1 };

// Finds the most likely real route along `line`. `gap` is how often the route
// has to come back to the line, `reach` is how far off the line may be, and a
// smaller `pull` keeps it closer. `fussy` is how much it prefers trails. With
// `loose`, the line is just a few points to visit and the best paths between
// them win. With `exact`, the line's ends and the places where it turns around
// are on purpose, so the route gets right to them. `from` and `to` fix the first
// and last node, so that a piece joins up with its neighbors. Each step ends with
// the number of the leg it's on.
export function follow(graph, line, { gap = 160, reach = 70, choices = 6, pull = 5, loose = false, fussy = loose ? 2 : 0.5, exact = false, from: first = null, to: final = null } = {}) {
  const shape = exact ? new Set(simplify(line, 10)) : null; // or small detours would be skipped
  const stops = loose ? line : exact ? spaced(line, gap, (i) => shape.has(line[i])) : spaced(line, gap), off = lineIndex([line]);
  const furthest = loose ? 5 * Math.max(300, ...line.slice(1).map((p, i) => meters(line[i], p))) : gap * 14;
  const memo = new Map();
  const weigh = loose ? () => 1 : (v) => {
    if (!memo.has(v)) memo.set(v, 1 + Math.min(4, (Math.max(0, off(graph.nodes[v]) - 15) / 35) ** 2));
    return memo.get(v);
  };
  // A route would save a little by stopping short of the corners that give the
  // line its shape, so being off the line there counts double.
  const meant = exact ? line.filter((p, i) => !i || i === line.length - 1 || turnsBack(line[i - 1], p, line[i + 1])) : [];
  if (exact && stops[stops.length - 1] !== line[line.length - 1]) stops.push(line[line.length - 1]);
  for (const p of meant) cornerAt(graph, p, reach);
  let stages = stops.map((p) => nearest(graph, p, reach, choices).map(([v, away]) => [v, shape?.has(p) ? 2 * away : away]));
  if (first !== null) stages[0] = [[first, 0]];
  if (final !== null) stages[stages.length - 1] = [[final, 0]];
  const skipped = stages.filter((s) => !s.length).length, legs = stages.flatMap((s, i) => (s.length ? [i - 1] : []));
  stages = stages.filter((s) => s.length);
  if (stages.length < 2) throw new Error("No paths found near this line");
  let score = stages[0].map((c) => (c[1] / pull) ** 2);
  const trail = [];
  for (let i = 1; i < stages.length; i++) {
    const next = stages[i].map(() => [Infinity, -1, null]);
    stages[i - 1].forEach((from, a) => {
      if (!isFinite(score[a])) return;
      const run = shortest(graph, from[0], stages[i].map((c) => c[0]), furthest, weigh, fussy);
      stages[i].forEach((to, b) => {
        const total = score[a] + (run.cost.get(to[0]) ?? Infinity) + (to[1] / pull) ** 2;
        if (total < next[b][0]) next[b] = [total, a, run.back];
      });
    });
    if (!next.some((n) => isFinite(n[0]))) {
      // Some real paths are missing from the map, so cross a short gap directly.
      stages[i - 1].forEach((from, a) => stages[i].forEach((to, b) => {
        const wide = meters(graph.nodes[from[0]], graph.nodes[to[0]]), total = score[a] + 3 * wide + (to[1] / pull) ** 2;
        if (wide < 400 && total < next[b][0]) next[b] = [total, a, null];
      }));
      if (!next.some((n) => isFinite(n[0]))) throw new Error("Two of the points aren't connected by paths");
    }
    trail.push(next);
    score = next.map((n) => n[0]);
  }
  let at = score.indexOf(Math.min(...score));
  const steps = [];
  for (let i = trail.length - 1; i >= 0; i--) {
    const [, from, back] = trail[i][at];
    let v = stages[i + 1][at][0];
    const start = stages[i][from][0];
    if (!back && v !== start) { steps.push([start, v, meters(graph.nodes[start], graph.nodes[v]), GAP, legs[i + 1]]); v = start; }
    while (v !== start) { const [u, length, kind] = back.get(v); steps.push([u, v, length, kind, legs[i + 1]]); v = u; }
    at = from;
  }
  steps.reverse();
  // Drop short there-and-back stubs left over from joining points, but not ones
  // that are in the line itself.
  const kept = (v) => meant.some((p) => meters(p, graph.nodes[v]) <= reach);
  for (let i = 1; i < steps.length; i++) {
    let k = 0, length = 0;
    while (i - 1 - k >= 0 && i + k < steps.length && steps[i - 1 - k][0] === steps[i + k][1]) { length += steps[i + k][2]; k++; }
    if (k && length < (loose ? 60 : 150) && !kept(steps[i][0])) { steps.splice(i - k, 2 * k); i = Math.max(0, i - k - 1); }
  }
  return { steps, skipped };
}

export const simplify = (line, slack) => line.length < 3 ? line : thin(line, Array(line.length - 1).fill(0), slack).line;

// Removes points that don't change the shape by more than `slack` meters.
export function thin(line, kinds, slack) {
  const keep = new Uint8Array(line.length);
  keep[0] = keep[line.length - 1] = 1;
  const cuts = [0];
  for (let i = 1; i < kinds.length; i++) if (kinds[i] !== kinds[i - 1]) { keep[i] = 1; cuts.push(i); }
  cuts.push(line.length - 1);
  const work = [];
  for (let i = 1; i < cuts.length; i++) work.push([cuts[i - 1], cuts[i]]);
  while (work.length) {
    const [i, j] = work.pop();
    let worst = 0, at = -1;
    const kx = 111320 * Math.cos(line[i][0] * RAD), ky = 110574;
    const dx = (line[j][1] - line[i][1]) * kx, dy = (line[j][0] - line[i][0]) * ky, l2 = dx * dx + dy * dy;
    for (let k = i + 1; k < j; k++) {
      const px = (line[k][1] - line[i][1]) * kx, py = (line[k][0] - line[i][0]) * ky;
      const t = l2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / l2)) : 0;
      const d = Math.hypot(px - t * dx, py - t * dy);
      if (d > worst) { worst = d; at = k; }
    }
    if (worst > slack) { keep[at] = 1; work.push([i, at], [at, j]); }
  }
  const out = { line: [], kinds: [] };
  for (let i = 0; i < line.length; i++) {
    if (!keep[i]) continue;
    out.line.push(line[i]);
    if (i) out.kinds.push(kinds[i - 1]);
  }
  return out;
}

// --------------------------------------------------- Compact line format

export function encodeLine(line) {
  let out = "", lastA = 0, lastB = 0;
  const put = (v) => { v = v < 0 ? ~(v << 1) : v << 1; while (v >= 32) { out += String.fromCharCode((32 | (v & 31)) + 63); v >>= 5; } out += String.fromCharCode(v + 63); };
  for (const p of line) { const a = Math.round(p[0] * 1e5), b = Math.round(p[1] * 1e5); put(a - lastA); put(b - lastB); lastA = a; lastB = b; }
  return out;
}

export function decodeLine(text, scale = 1e5) {
  const out = [];
  let i = 0, a = 0, b = 0;
  const get = () => { let r = 0, s = 0, c; do { c = text.charCodeAt(i++) - 63; r |= (c & 31) << s; s += 5; } while (c >= 32); return r & 1 ? ~(r >> 1) : r >> 1; };
  while (i < text.length) { a += get(); b += get(); out.push([a / scale, b / scale]); }
  return out;
}

// [3,3,3,2] <-> "3*3,2"
export const packKinds = (kinds) => {
  const out = [];
  for (let i = 0, j; i < kinds.length; i = j) { j = i; while (kinds[j] === kinds[i]) j++; out.push(j - i > 1 ? kinds[i] + "*" + (j - i) : "" + kinds[i]); }
  return out.join(",");
};
export const unpackKinds = (text) => text ? text.split(",").flatMap((p) => { const [k, n] = p.split("*"); return Array(+(n || 1)).fill(+k); }) : [];

// The map data around a line, ready to match lines against.
export async function load(line, radius = 200, onWait) {
  const found = await overpass(routeQuery(line, radius), onWait);
  const graph = buildGraph(found.filter((e) => e.type === "way" && e.tags?.highway)), around = surroundings(found), covered = lineIndex([line]);
  return {
    graph,
    covers: (p) => covered(p) < radius * 0.8,
    near: (p) => nearest(graph, p, 90, 1)[0]?.[0] ?? null,
    follow: (target, options) => follow(graph, target, options),
    measure: (steps) => measure(graph, steps, around),
  };
}
