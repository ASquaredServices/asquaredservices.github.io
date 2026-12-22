// Turns a rough line into a real route on OpenStreetMap paths, and measures
// how much of it is on trails and in green space.
//
// Used by the "Add a run" and "Fix the route" tools. Data comes from the
// public Overpass API, so it only runs when someone asks for it.

const ENDPOINT = "https://overpass-api.de/api/interpreter";

const RAD = Math.PI / 180;

export function meters(a, b) {
  const h = Math.sin(((b[0] - a[0]) * RAD) / 2) ** 2 +
    Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin(((b[1] - a[1]) * RAD) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}

// ------------------------------------------------------------- Queries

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

// The service is much quicker with a simple line and a wider search.
export const waysQuery = (line, radius = 200) =>
  `way["highway"]${around(simplify(line, 60), radius)};out geom qt;`;

export function greenQuery(line, pad = 0.006) {
  const lats = line.map((p) => p[0]), lons = line.map((p) => p[1]);
  const box = `(${Math.min(...lats) - pad},${Math.min(...lons) - pad},${Math.max(...lats) + pad},${Math.max(...lons) + pad})`;
  return `(` +
    `wr["leisure"~"^(park|nature_reserve|garden|golf_course|common)$"]${box};` +
    `wr["landuse"~"^(forest|meadow|cemetery|recreation_ground|village_green)$"]${box};` +
    `wr["natural"~"^(wood|wetland|beach|scrub|heath|grassland|sand|water)$"]${box};` +
    `way["natural"="coastline"]${box};way["waterway"~"^(river|canal)$"]${box};` +
    `);out geom qt;`;
}

// ------------------------------------------------------------ The graph

const TRAIL = new Set(["path", "cycleway", "track", "bridleway", "footway", "pedestrian", "steps"]);
const ROADSIDE = new Set(["sidewalk", "crossing", "traffic_island", "access_aisle", "link"]);
const TRAIL_NAME = /\b(path|trail|greenway|harborwalk|bikeway|riverwalk)\b/i;
const CLOSED = new Set(["motorway", "motorway_link", "trunk_link", "construction", "proposed", "corridor", "elevator", "raceway", "platform", "busway"]);

// null: can't run here. Otherwise whether it counts as trail, and how much
// longer it should feel to the route finder than a trail does.
export function wayKind(tags) {
  const type = tags.highway;
  const invited = tags.foot === "yes" || tags.foot === "designated" || tags.foot === "permissive";
  if (CLOSED.has(type) || tags.foot === "no" || tags.foot === "private" || tags.indoor === "yes") return null;
  if ((tags.access === "no" || tags.access === "private") && !invited) return null;
  const shared = tags.footway === "sidewalk" && (tags.bicycle === "designated" || TRAIL_NAME.test(tags.name || ""));
  if (TRAIL.has(type) && (shared || !ROADSIDE.has(tags.footway))) return { trail: true, cost: type === "steps" ? 1.5 : 1 };
  if (type === "footway") return { trail: false, cost: 1.12 };
  if (type === "trunk" || type === "primary") return { trail: false, cost: invited ? 1.3 : 1.6 };
  return { trail: false, cost: type === "service" ? 1.3 : 1.2 };
}

export function buildGraph(ways) {
  const nodes = [], ids = new Map(), edges = [];
  const add = (key, p) => {
    if (!ids.has(key)) { ids.set(key, nodes.length); nodes.push(p); edges.push([]); }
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
  const cells = new Map();
  nodes.forEach((p, i) => {
    const key = Math.floor(p[0] * 1000) + "," + Math.floor(p[1] * 1000);
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(i);
  });
  return { nodes, edges, cells };
}

function nearest(graph, point, radius, count) {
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
    if (picked.every((p) => meters(graph.nodes[p[0]], graph.nodes[f[0]]) > 12)) picked.push(f);
    if (picked.length === count) break;
  }
  return picked;
}

// Distance from a point to a line, using the line's own grid index.
export function lineIndex(lines) {
  const cells = new Map(), size = 500;
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      if (!a || !b) continue;
      const steps = Math.max(1, Math.ceil(meters(a, b) / 100)), seen = new Set();
      for (let s = 0; s <= steps; s++) {
        const key = Math.floor((a[0] + ((b[0] - a[0]) * s) / steps) * size) + "," + Math.floor((a[1] + ((b[1] - a[1]) * s) / steps) * size);
        if (seen.has(key)) continue;
        seen.add(key);
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push([a, b]);
      }
    }
  }
  return (p) => {
    const kx = 111320 * Math.cos(p[0] * RAD), ky = 110574;
    const row = Math.floor(p[0] * size), column = Math.floor(p[1] * size);
    let best = Infinity;
    for (let y = row - 1; y <= row + 1; y++) {
      for (let x = column - 1; x <= column + 1; x++) {
        for (const [a, b] of cells.get(y + "," + x) || []) {
          const ax = (a[1] - p[1]) * kx, ay = (a[0] - p[0]) * ky;
          const dx = (b[1] - a[1]) * kx, dy = (b[0] - a[0]) * ky;
          const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
          best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
        }
      }
    }
    return best;
  };
}

function shortest(graph, start, goals, limit, weigh, fussy) {
  const cost = new Map([[start, 0]]), back = new Map(), done = new Set(), open = [[0, start]];
  const want = new Set(goals);
  while (open.length && want.size) {
    const top = open[0], tail = open.pop();
    if (open.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= open.length) break;
        if (c + 1 < open.length && open[c + 1][0] < open[c][0]) c++;
        if (open[c][0] >= tail[0]) break;
        open[i] = open[c]; i = c;
      }
      open[i] = tail;
    }
    const [far, u] = top;
    if (done.has(u)) continue;
    if (far > limit) break;
    done.add(u); want.delete(u);
    for (const [v, length, kind] of graph.edges[u]) {
      const next = far + length * (1 + (kind.cost - 1) * fussy) * weigh(v);
      if (next < (cost.get(v) ?? Infinity)) {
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
    }
  }
  return { cost, back };
}

// Points spaced along a line, keeping both ends and any sharp turn.
export function spaced(line, gap) {
  const out = [line[0]];
  let left = gap;
  for (let i = 1; i < line.length; i++) {
    if (i > 1 && turnsBack(line[i - 2], line[i - 1], line[i])) { out.push(line[i - 1]); left = gap; }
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

// Finds the most likely real route along `line`. `gap` is how often the route
// has to come back to the line, `reach` is how far off the line may be, and a
// smaller `pull` keeps it closer. `fussy` is how much it prefers trails. With
// `loose`, the line is just a few points to visit and the best paths between
// them win.
export function follow(graph, line, { gap = 160, reach = 70, choices = 6, pull = 5, loose = false, fussy = loose ? 1 : 0.5 } = {}) {
  const stops = loose ? line : spaced(line, gap), off = lineIndex([line]);
  const furthest = loose ? 5 * Math.max(300, ...line.slice(1).map((p, i) => meters(line[i], p))) : gap * 14;
  const memo = new Map();
  const weigh = loose ? () => 1 : (v) => {
    if (!memo.has(v)) memo.set(v, 1 + Math.min(4, (Math.max(0, off(graph.nodes[v]) - 15) / 35) ** 2));
    return memo.get(v);
  };
  let stages = stops.map((p) => nearest(graph, p, reach, choices));
  const skipped = stages.filter((s) => !s.length).length;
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
    if (!next.some((n) => isFinite(n[0]))) throw new Error("The paths don't connect near point " + (i + 1));
    trail.push(next);
    score = next.map((n) => n[0]);
  }
  let at = score.indexOf(Math.min(...score));
  const steps = [];
  for (let i = trail.length - 1; i >= 0; i--) {
    const [, from, back] = trail[i][at];
    let v = stages[i + 1][at][0];
    const start = stages[i][from][0];
    while (v !== start) { const [u, length, kind] = back.get(v); steps.push([u, v, length, kind]); v = u; }
    at = from;
  }
  steps.reverse();
  // Drop short there-and-back stubs left over from joining points.
  for (let i = 1; i < steps.length; i++) {
    let k = 0, length = 0;
    while (i - 1 - k >= 0 && i + k < steps.length && steps[i - 1 - k][0] === steps[i + k][1]) { length += steps[i + k][2]; k++; }
    if (k && length < (loose ? 60 : 150)) { steps.splice(i - k, 2 * k); i = Math.max(0, i - k - 1); }
  }
  return { steps, skipped };
}

// ---------------------------------------------------------- Green space

// Says whether a point is in a park, woods or similar, or within 45 m of
// water. A trail also counts when it runs along the edge of one, since old
// rail lines are often mapped as a gap between two pieces of woods or marsh.
export function greenTest(elements) {
  const shapes = [], water = [];
  for (const e of elements) {
    const tags = e.tags || {}, lines = [];
    if (e.type === "way" && e.geometry) lines.push(e.geometry);
    for (const m of e.members || []) if (m.type === "way" && m.geometry) lines.push(m.geometry);
    const rings = lines.map((l) => l.filter(Boolean).map((g) => [g.lat, g.lon]));
    if (tags.natural === "water" || tags.natural === "coastline" || tags.waterway) water.push(...rings);
    if (tags.natural === "coastline" || tags.waterway || tags.natural === "water") continue;
    let s = 90, n = -90, w = 180, x = -180;
    for (const r of rings) for (const p of r) { s = Math.min(s, p[0]); n = Math.max(n, p[0]); w = Math.min(w, p[1]); x = Math.max(x, p[1]); }
    shapes.push({ rings, s, n, w, e: x });
  }
  const toWater = lineIndex(water), toEdge = lineIndex(shapes.flatMap((shape) => shape.rings));
  return (p, trail = false) => {
    if (trail && toEdge(p) < 40) return true;
    for (const shape of shapes) {
      if (p[0] < shape.s || p[0] > shape.n || p[1] < shape.w || p[1] > shape.e) continue;
      let inside = false;
      for (const r of shape.rings) {
        for (let i = 1; i < r.length; i++) {
          const a = r[i - 1], b = r[i];
          if ((a[0] > p[0]) !== (b[0] > p[0]) && p[1] < ((b[1] - a[1]) * (p[0] - a[0])) / (b[0] - a[0]) + a[1]) inside = !inside;
        }
      }
      if (inside) return true;
    }
    return toWater(p) < 45;
  };
}

// ------------------------------------------------------------ Measuring

export const natureness = (trail, green) => Math.round(50 * trail + 50 * green);

// Stretches shorter than `shortest` take on what came before them, so crossing
// a street doesn't count as leaving the trail.
function steady(values, lengths, shortest) {
  const out = values.slice();
  for (let i = 0, j; i < out.length; i = j) {
    let length = 0;
    for (j = i; j < out.length && out[j] === out[i]; j++) length += lengths[j];
    if (length < shortest && (i > 0 || j < out.length)) out.fill(i > 0 ? out[i - 1] : out[j], i, j);
  }
  return out;
}

// kinds: one digit per stretch of the line. 0 street, 1 street in green space,
// 2 trail, 3 trail in green space.
export function measure(graph, steps, isGreen) {
  const lengths = steps.map((s) => s[2]), points = [graph.nodes[steps[0][0]], ...steps.map((s) => graph.nodes[s[1]])];
  const trails = steady(steps.map((s) => s[3].trail), lengths, 30);
  const greens = steady(steps.map((s, i) => isGreen([(points[i][0] + points[i + 1][0]) / 2, (points[i][1] + points[i + 1][1]) / 2], trails[i])), lengths, 40);
  const add = (which) => lengths.reduce((sum, length, i) => sum + (which(i) ? length : 0), 0);
  const total = add(() => true), trail = add((i) => trails[i]) / total, green = add((i) => greens[i]) / total;
  const slim = thin(points, trails.map((t, i) => (t ? 2 : 0) + (greens[i] ? 1 : 0)), 4);
  return {
    miles: Math.round((total / 1609.344) * 100) / 100,
    onTrail: Math.round(100 * trail),
    inGreen: Math.round(100 * green),
    natureness: natureness(trail, green),
    line: slim.line,
    kinds: slim.kinds,
  };
}

export const simplify = (line, slack) => line.length < 3 ? line : thin(line, Array(line.length - 1).fill(0), slack).line;

// Removes points that don't change the shape by more than `slack` meters.
function thin(line, kinds, slack) {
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

// The whole job: a rough line in, a measured route out.
export async function snap(line, options = {}) {
  // One request for both the paths and the green space, so there's less to wait for.
  const found = await overpass("[out:json][timeout:90];" + waysQuery(line, options.loose ? 350 : 200) + greenQuery(line), options.onWait);
  const isWay = (e) => e.type === "way" && !!e.tags?.highway;
  const graph = buildGraph(found.filter(isWay)), route = follow(graph, line, options);
  return { ...measure(graph, route.steps, greenTest(found.filter((e) => !isWay(e)))), skipped: route.skipped };
}
