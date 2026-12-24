// The streets and paths a route can follow while someone draws it.
//
// They come from the same free map tiles as the background map, so a point can
// snap to a path right away. Scores need more detail than the tiles have, and
// come later from osm.js.

import { CONFIG } from "../config.js";
import { meters, addNode, indexNodes, nearest, follow, Search } from "./osm.js";
import { judge, roadsAround } from "./nature.js";

const ZOOM = 14, SIZE = 4096, WORLD = SIZE * 2 ** ZOOM;

// Places on the map as whole numbers, about half a meter each.
const across = (lon) => ((lon + 180) / 360) * WORLD;
const down = (lat) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * WORLD;
const place = (x, y) => [(Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / WORLD))) * 180) / Math.PI, (x / WORLD) * 360 - 180];

// ------------------------------------------------------- Reading a tile

// The lines in one layer of a vector tile, with their tags.
export function readTile(buffer, wanted) {
  const bytes = new Uint8Array(buffer), view = new DataView(buffer), text = new TextDecoder();
  let at = 0;
  const number = () => { let n = 0, scale = 1, b; do { b = bytes[at++]; n += (b & 127) * scale; scale *= 128; } while (b > 127); return n; };
  const fields = (end, take) => {
    while (at < end) {
      const key = number(), kind = key & 7;
      let stop = null;
      if (kind === 2) { const size = number(); stop = at + size; } // not one line: size has to be read before `at`
      take(key >> 3, stop);
      if (stop !== null) at = stop;
    }
  };
  const string = (stop) => text.decode(bytes.subarray(at, stop));
  const list = (stop) => { const out = []; while (at < stop) out.push(number()); return out; };
  const value = (stop) => {
    let out = null;
    fields(stop, (field, end) => {
      if (field === 1) out = string(end);
      else if (field === 2) { out = view.getFloat32(at, true); at += 4; }
      else if (field === 3) { out = view.getFloat64(at, true); at += 8; }
      else { out = number(); if (field === 6) out = out % 2 ? -(out + 1) / 2 : out / 2; else if (field === 7) out = !!out; }
    });
    return out;
  };
  const lines = [];
  fields(bytes.length, (field, end) => {
    if (field !== 3) return;
    const keys = [], values = [], features = [];
    let name = "", extent = SIZE;
    fields(end, (part, stop) => {
      if (part === 1) name = string(stop);
      else if (part === 2) features.push([at, stop]);
      else if (part === 3) keys.push(string(stop));
      else if (part === 4) values.push(value(stop));
      else if (part === 5) extent = number();
      else number();
    });
    if (name !== wanted) return;
    for (const [start, stop] of features) {
      let tags = [], shape = [], type = 0;
      at = start;
      fields(stop, (part, last) => {
        if (part === 2) tags = list(last);
        else if (part === 3) type = number();
        else if (part === 4) shape = list(last);
        else number();
      });
      if (type !== 2) continue;
      const about = {};
      for (let i = 0; i < tags.length; i += 2) about[keys[tags[i]]] = values[tags[i + 1]];
      let x = 0, y = 0, line = null;
      const signed = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);
      for (let i = 0; i < shape.length;) {
        const command = shape[i] & 7, count = shape[i++] >> 3;
        for (let k = 0; k < count && command !== 7; k++) {
          x += signed(shape[i++]); y += signed(shape[i++]);
          if (command === 1) lines.push({ tags: about, line: (line = []) });
          line.push([(x * SIZE) / extent, (y * SIZE) / extent]);
        }
      }
    }
    at = end;
  });
  return lines.filter((l) => l.line.length > 1);
}

// ---------------------------------------------------------- The network

const TRAILS = new Set(["path", "cycleway", "bridleway", "pedestrian", "footway", "steps"]);

const SIZES = { minor: "local", service: "local", tertiary: "tertiary", secondary: "secondary", primary: "primary", trunk: "trunk" };

// null: can't run here. Otherwise as in osm.js.
export function tileKind(tags) {
  const type = String(tags.class || ""), sub = tags.subclass;
  const invited = tags.foot === "yes" || tags.foot === "designated" || tags.foot === "permissive";
  if ((tags.access === "no" || tags.access === "private" || tags.access === false) && !invited) return null;
  if (tags.foot === "no" || tags.ramp === 1 || tags.indoor === 1) return null;
  const bridge = tags.brunnel === "bridge";
  if (type === "track" || (type === "path" && TRAILS.has(sub))) return { trail: true, walk: sub === "footway" && tags.bicycle !== "designated" && tags.surface !== "unpaved", street: null, bridge, cost: sub === "steps" ? 1.5 : sub === "footway" ? 1.05 : 1 };
  if (!SIZES[type]) return null;
  return { trail: false, street: { size: SIZES[type], wide: false, name: "", bridge, traffic: type !== "service" }, bridge, cost: { service: 1.3, secondary: 1.25, primary: 1.5, trunk: 2 }[type] || 1.2 };
}

// The part of a line inside the tile. Neighbors overlap a little, and cutting
// both at the edge makes them meet there.
function clip(line) {
  const parts = [];
  let part = null;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1], [bx, by] = line[i], dx = bx - ax, dy = by - ay;
    let from = 0, to = 1;
    for (const [p, q] of [[-dx, ax], [dx, SIZE - ax], [-dy, ay], [dy, SIZE - ay]]) {
      if (p === 0) { if (q < 0) to = -1; } else if (p < 0) from = Math.max(from, q / p); else to = Math.min(to, q / p);
    }
    if (from >= to) { part = null; continue; }
    if (!part || from > 0) parts.push((part = [[ax + dx * from, ay + dy * from]]));
    part.push([ax + dx * to, ay + dy * to]);
    if (to < 1) part = null;
  }
  return parts;
}

const TOUCH = 2.2; // about a meter
const CELL = 64;

// Cuts lines wherever they meet, because tiles leave out points that don't
// change a line's shape, and that includes most corners. Bridges and tunnels
// only meet other lines at their ends.
export function crossings(lines) {
  const pieces = [], cells = new Map();
  lines.forEach((l, n) => l.line.forEach((b, i) => {
    if (!i) return;
    const a = l.line[i - 1], west = Math.min(a[0], b[0]) - TOUCH, east = Math.max(a[0], b[0]) + TOUCH, north = Math.min(a[1], b[1]) - TOUCH, south = Math.max(a[1], b[1]) + TOUCH;
    const id = pieces.push({ n, i, a, b, cuts: [], west, east, north, south }) - 1;
    for (let x = Math.floor(west / CELL); x <= east / CELL; x++) {
      for (let y = Math.floor(north / CELL); y <= south / CELL; y++) {
        const key = x * 1000 + y;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(id);
      }
    }
  }));
  // Where along a piece a point touches it, or -1.
  const touches = (p, { a, b }) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1);
    return t >= 0 && t <= 1 && Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]) < TOUCH ? t : -1;
  };
  const seen = new Set();
  for (const group of cells.values()) {
    for (let g = 0; g < group.length; g++) for (let k = g + 1; k < group.length; k++) {
      const p = pieces[group[g]], q = pieces[group[k]];
      if (p.east < q.west || q.east < p.west || p.south < q.north || q.south < p.north) continue;
      if (p.n === q.n && Math.abs(p.i - q.i) < 2) continue;
      const pair = group[g] * 1e6 + group[k];
      if (seen.has(pair)) continue;
      seen.add(pair);
      const level = lines[p.n].level === lines[q.n].level;
      let met = false;
      for (const [one, other] of [[p, q], [q, p]]) {
        for (const [end, last] of [[one.a, one.i === 1], [one.b, one.i === lines[one.n].line.length - 1]]) {
          const t = level || last ? touches(end, other) : -1;
          if (t >= 0) { other.cuts.push([t, end]); met = true; }
        }
      }
      if (met || !level) continue;
      const rx = p.b[0] - p.a[0], ry = p.b[1] - p.a[1], sx = q.b[0] - q.a[0], sy = q.b[1] - q.a[1], turn = rx * sy - ry * sx;
      if (!turn) continue;
      const t = ((q.a[0] - p.a[0]) * sy - (q.a[1] - p.a[1]) * sx) / turn, u = ((q.a[0] - p.a[0]) * ry - (q.a[1] - p.a[1]) * rx) / turn;
      if (t <= 0 || t >= 1 || u <= 0 || u >= 1) continue;
      const at = [p.a[0] + rx * t, p.a[1] + ry * t];
      p.cuts.push([t, at]); q.cuts.push([u, at]);
    }
  }
  const out = lines.map((l) => ({ ...l, line: [l.line[0]] }));
  for (const piece of pieces) out[piece.n].line.push(...piece.cuts.sort((a, b) => a[0] - b[0]).map((c) => c[1]), piece.b);
  return out;
}

export class Network {
  constructor(fetchTile = getTile) {
    this.graph = { nodes: [], edges: [], cells: new Map() };
    this.tiles = new Map();
    this.spots = new Map(); // where each corner is, to join lines that meet
    this.roads = { streets: [], noisy: { motorway: [], trunk: [], primary: [], secondary: [] }, overhead: [] };
    this.searches = new Map();
    this.fetchTile = fetchTile;
  }

  // Loads what's needed to join up `points`. Resolves once it's all there.
  async cover(points) {
    if (points.some((p, i) => i && meters(points[i - 1], p) > FARTHEST)) throw new Error("Those points are too far apart");
    const wanted = new Set(), add = (x, y) => wanted.add(Math.floor(x / SIZE) + "/" + Math.floor(y / SIZE));
    const spots = points.map((p) => [across(p[1]), down(p[0])]);
    spots.forEach(([x, y], i) => {
      const [px, py] = spots[Math.max(0, i - 1)], steps = Math.ceil(Math.hypot(x - px, y - py) / (SIZE / 3)), wide = Math.min(2600, 900 + Math.hypot(x - px, y - py) / 5);
      for (let k = 0; k <= steps; k++) {
        const cx = px + ((x - px) * k) / (steps || 1), cy = py + ((y - py) * k) / (steps || 1);
        for (const dx of [-wide, 0, wide]) for (const dy of [-wide, 0, wide]) add(cx + dx, cy + dy);
      }
    });
    await Promise.all([...wanted].map((key) => {
      if (!this.tiles.has(key)) {
        const [x, y] = key.split("/").map(Number);
        const job = this.fetchTile(x, y).then((buffer) => { this.add(x, y, buffer ? readTile(buffer, "transportation") : []); this.tiles.set(key, true); });
        job.catch(() => this.tiles.delete(key)); // so that it's asked for again
        this.tiles.set(key, job);
      }
      return this.tiles.get(key);
    }));
  }

  add(tx, ty, found) {
    const lines = [];
    for (const { tags, line } of found) {
      const kind = tileKind(tags);
      this.hear(tags, line.map(([x, y]) => place(tx * SIZE + x, ty * SIZE + y)));
      if (kind) for (const part of clip(line)) lines.push({ kind, level: (tags.brunnel || "ground") + (tags.layer || 0), line: part });
    }
    const fresh = this.graph.nodes.length;
    const node = ([x, y]) => {
      const wx = tx * SIZE + x, wy = ty * SIZE + y, cx = Math.round(wx / 2), cy = Math.round(wy / 2);
      // Corners less than a meter apart are the same corner.
      for (let a = cx - 1; a <= cx + 1; a++) for (let b = cy - 1; b <= cy + 1; b++) {
        const known = this.spots.get(a * WORLD + b);
        if (known && Math.hypot(known[1] - wx, known[2] - wy) < TOUCH) return known[0];
      }
      const id = addNode(this.graph, place(wx, wy));
      this.spots.set(cx * WORLD + cy, [id, wx, wy]);
      return id;
    };
    const { nodes, edges } = this.graph;
    for (const { kind, line } of crossings(lines)) {
      let from = null;
      for (const p of line) {
        const to = node(p);
        if (from !== null && to !== from) {
          // Extra points on long stretches, so a route can start mid-way.
          const a = nodes[from], b = nodes[to], parts = Math.ceil(meters(a, b) / 20);
          let last = from;
          for (let s = 1; s <= parts; s++) {
            const next = s === parts ? to : addNode(this.graph, [a[0] + ((b[0] - a[0]) * s) / parts, a[1] + ((b[1] - a[1]) * s) / parts]), length = meters(nodes[last], nodes[next]);
            edges[last].push([next, length, kind]);
            edges[next].push([last, length, kind]);
            last = next;
          }
        }
        from = to;
      }
    }
    indexNodes(this.graph, fresh);
    this.known = null;
  }

  // Notes what a road does to the paths around it.
  hear(tags, line) {
    const { streets, noisy, overhead } = this.roads, type = tags.class, bridge = tags.brunnel === "bridge";
    if (tags.brunnel === "tunnel") return;
    if (SIZES[type]) streets.push({ line, street: { size: SIZES[type], wide: false, name: "", bridge, traffic: type !== "service" } });
    if (bridge && /^(motorway|trunk|primary)$/.test(type)) overhead.push(line);
    noisy[type]?.push(line);
  }

  covers(p) { return this.tiles.get(Math.floor(across(p[1]) / SIZE) + "/" + Math.floor(down(p[0]) / SIZE)) === true; }

  // The closest corner to a point, or null if there's no path near enough.
  near(p, reach = REACH) { return nearest(this.graph, p, reach, 1)[0]?.[0] ?? null; }

  follow(line, options) { return follow(this.graph, line, options); }

  around(p, reach, count) { return nearest(this.graph, p, reach, count); }

  // A search of the paths around one corner. The last few are kept, because
  // most of a route stays put while one point is being dragged.
  search(node) {
    const kept = this.searches.get(node), search = kept?.size === this.graph.nodes.length ? kept.search : new Search(this.graph, node);
    this.searches.delete(node);
    this.searches.set(node, { search, size: this.graph.nodes.length });
    if (this.searches.size > 24) this.searches.delete(this.searches.keys().next().value);
    return search;
  }

  // The corners a point could go on, closest first, without scraps of path that
  // lead nowhere.
  corners(p) {
    const near = nearest(this.graph, p, REACH, 6).map(([node]) => node);
    const good = near.filter((node) => {
      const search = this.search(node);
      while (search.done.size < 60 && search.edge < Infinity) search.next();
      return search.edge < Infinity;
    });
    return good.length ? good : near;
  }

  // The colors to show until the route is scored. They follow the same rules,
  // but the tiles only say where the roads are, not the trees, parks and lots.
  // Bridges here mostly cross water.
  colors(steps) {
    this.known ||= { ...roadsAround(this.roads), green: () => false, trees: (p, trail) => (trail ? 0.3 : 0), paved: () => 0, industry: () => false, onWater: () => true };
    const { trails, levels } = judge(this.graph, steps, this.known);
    return { kinds: trails.map((t) => (t ? 2 : 0)), levels };
  }
}

// A point farther than this from every path and street can't be reached.
export const REACH = 60;
const FARTHEST = 15000; // meters between two points

let template = null;
async function getTile(x, y) {
  template ||= fetch(CONFIG.tiles).then((r) => { if (!r.ok) throw new Error("answered " + r.status); return r.json(); }).then((d) => d.tiles[0]);
  template.catch(() => { template = null; });
  const response = await fetch((await template).replace("{z}", ZOOM).replace("{x}", x).replace("{y}", y));
  if (response.status === 204 || response.status === 404) return null; // open sea
  if (!response.ok) throw new Error("The map answered " + response.status);
  return response.arrayBuffer();
}
