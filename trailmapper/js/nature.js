// Natureness: a score from 0 to 100 for how much a run feels like nature.
//
// Every few meters of the route gets its own score, and the run's score is
// their average. A stretch starts from what it runs on, gains from green space,
// water and trees, and loses from highways and big paved lots nearby.

import { meters, lineIndex, thin } from "./osm.js";

const GROUND = { trail: 45, local: 20, tertiary: 14, secondary: 8, primary: 3, trunk: 0 };
const NARROWER = { trail: "trail", local: "tertiary", tertiary: "secondary", secondary: "primary", primary: "trunk", trunk: "trunk" };
const GREEN = 30, TREES = 30, LOUD = 25, PAVED = 10;

// How far the noise of a road carries: full strength up to `near` meters, none past `far`.
const NOISE = { motorway: [1, 25, 165], trunk: [0.8, 15, 100], primary: [0.6, 10, 60], secondary: [0.4, 8, 40] };

const flat = (line) => line.map((p) => p[0].toFixed(5) + "," + p[1].toFixed(5)).join(",");

// What to ask OpenStreetMap for around a line. `box` is "(south,west,north,east)".
export function surroundingsQuery(rough, box) {
  const near = (radius) => `(around:${radius},${flat(rough)})`;
  return "(" +
    `wr["leisure"~"^(park|nature_reserve|garden|golf_course|common)$"]${box};` +
    `wr["landuse"~"^(forest|meadow|cemetery|recreation_ground|village_green)$"]${box};` +
    `wr["natural"~"^(wood|wetland|beach|scrub|heath|grassland|sand|water)$"]${box};` +
    `way["natural"="coastline"]${box};way["waterway"~"^(river|canal)$"]${box};` +
    `way["highway"~"^(motorway|trunk)(_link)?$"]${near(230)};` +
    `wr["amenity"="parking"]["parking"!~"underground|multi-storey|street_side|lane"]${near(110)};` +
    `wr["landuse"~"^(industrial|retail|garages|depot)$"]${near(110)};` +
    `way["building"~"^(warehouse|industrial|retail|supermarket)$"]${near(110)};` +
    `way["natural"="tree_row"]${near(80)};` +
    `);out geom qt;(node["natural"="tree"]${near(80)};node["highway"~"^(traffic_signals|crossing)$"]${near(80)};);out qt;`;
}

const inside = (shape, p) => {
  if (p[0] < shape.s || p[0] > shape.n || p[1] < shape.w || p[1] > shape.e) return false;
  let within = false;
  for (const r of shape.rings) {
    for (let i = 1; i < r.length; i++) {
      const a = r[i - 1], b = r[i];
      if ((a[0] > p[0]) !== (b[0] > p[0]) && p[1] < ((b[1] - a[1]) * (p[0] - a[0])) / (b[0] - a[0]) + a[1]) within = !within;
    }
  }
  return within;
};

const shapeOf = (rings) => {
  const all = rings.flat(), lat = all.map((p) => p[0]), lon = all.map((p) => p[1]);
  return { rings, s: Math.min(...lat), n: Math.max(...lat), w: Math.min(...lon), e: Math.max(...lon) };
};
const across = (shape) => meters([shape.s, shape.w], [shape.n, shape.e]);

// Works out what's around any point, from the map data for a run.
export function surroundings(elements) {
  const parks = [], woods = [], lots = [], water = [], rows = [], trees = new Map(), signals = new Set();
  const noisy = { motorway: [], trunk: [], primary: [], secondary: [] }, streets = {};
  for (const e of elements) {
    const tags = e.tags || {};
    if (e.type === "node") {
      if (tags.natural === "tree") {
        const key = Math.floor(e.lat * 4000) + "," + Math.floor(e.lon * 4000);
        if (!trees.has(key)) trees.set(key, []);
        trees.get(key).push([e.lat, e.lon]);
      } else if (tags.highway === "traffic_signals" || tags.crossing === "traffic_signals" || tags["crossing:signals"] === "yes") signals.add(e.lat.toFixed(6) + "," + e.lon.toFixed(6));
      continue;
    }
    const lines = [];
    if (e.type === "way" && e.geometry) lines.push(e.geometry);
    for (const m of e.members || []) if (m.type === "way" && m.geometry) lines.push(m.geometry);
    const rings = lines.map((l) => l.filter(Boolean).map((g) => [g.lat, g.lon])).filter((r) => r.length > 1);
    if (!rings.length) continue;
    if (tags.highway) {
      // Tunnels don't count: nobody hears them.
      const type = tags.highway.replace("_link", ""), buried = (tags.tunnel && tags.tunnel !== "no") || tags.covered === "yes";
      if (buried) continue;
      const size = width(tags);
      if (size) (streets[size] ||= []).push(...rings);
      // A four-lane street is as loud as the next bigger kind.
      const loud = type === "motorway" || type === "trunk" ? type : size === "trunk" ? "primary" : size;
      noisy[loud]?.push(...rings);
    } else if (tags.natural === "tree_row") rows.push(...rings);
    else if (tags.natural === "coastline" || tags.waterway || tags.natural === "water") water.push(...rings);
    else if (tags.amenity === "parking" || tags.building || /^(industrial|retail|garages|depot)$/.test(tags.landuse || "")) {
      const shape = shapeOf(rings);
      if (across(shape) > 45) lots.push(shape);
    } else {
      const shape = shapeOf(rings);
      parks.push(shape);
      if (tags.natural === "wood" || tags.landuse === "forest") woods.push(shape);
    }
  }
  const edge = (shapes) => lineIndex(shapes.flatMap((s) => s.rings));
  const toWater = lineIndex(water), toPark = edge(parks), toWood = edge(woods), toLot = edge(lots), toRow = lineIndex(rows);
  const toNoise = Object.fromEntries(Object.entries(noisy).map(([k, v]) => [k, lineIndex(v)]));
  const toStreet = Object.entries(streets).map(([k, v]) => [k, lineIndex(v)]);

  const treesNear = (p) => {
    const y = Math.floor(p[0] * 4000), x = Math.floor(p[1] * 4000);
    let n = 0;
    for (let a = y - 1; a <= y + 1; a++) for (let b = x - 1; b <= x + 1; b++) for (const t of trees.get(a + "," + b) || []) if (meters(p, t) < 15) n++;
    return n;
  };
  return {
    signal: (p) => signals.has(p[0].toFixed(6) + "," + p[1].toFixed(6)),
    // An old rail line is often mapped as a gap between two pieces of woods or
    // marsh, so a trail along the edge of one counts as being in it.
    green: (p, trail) => (trail && toPark(p) < 40) || parks.some((s) => inside(s, p)) || toWater(p) < 45,
    trees: (p, trail, green) => woods.some((s) => inside(s, p)) || (trail && toWood(p) < 15) ? 1
      : Math.max(toRow(p) < 15 ? 0.8 : 0, Math.min(0.8, treesNear(p) * 0.2), green ? 0.3 : 0),
    noise: (p) => {
      const heard = Object.entries(NOISE).map(([type, [strength, near, far]]) => strength * Math.max(0, Math.min(1, (far - toNoise[type](p)) / (far - near))));
      return { highway: Math.max(heard[0], heard[1]), any: Math.max(...heard) };
    },
    paved: (p) => lots.some((s) => inside(s, p)) || toLot(p) < 20 ? 1 : toLot(p) < 45 ? 0.5 : 0,
    // The street a sidewalk belongs to is the nearest one.
    street: (p) => toStreet.map(([k, away]) => [away(p), k]).filter((s) => s[0] < 25).sort((a, b) => a[0] - b[0])[0]?.[1] ?? "local",
  };
}

// The size of a street, from its type and how many lanes it has.
function width(tags) {
  const type = (tags.highway || "").replace("_link", "");
  if (/^(footway|path|cycleway|steps|pedestrian|track|bridleway|corridor|construction|proposed|platform|motorway|busway)$/.test(type)) return null;
  const size = GROUND[type] !== undefined ? type : "local";
  return parseInt(tags.lanes, 10) >= 4 ? NARROWER[size] : size;
}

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

// The color of a stretch on the map: 1 green, 2 yellow, 3 orange, 4 red.
//   green   a trail, away from highways
//   yellow  a small street, or a trail that a park shields from a highway
//   orange  a main road, or a trail right next to a highway
//   red     a big road without trees, or any street next to or under a highway
// `beside` means there's a park or water within a few steps, even if the
// street itself isn't in one.
function levelOf({ trail, ground, beside, trees, highway, paved, score }) {
  const loud = highway > 0.75, leafy = trees >= 0.4 || beside;
  if (trail) return !loud ? 1 : score >= 62 ? 2 : 3;
  if (ground === "local") return loud ? (leafy ? 3 : 4) : paved === 1 && !leafy ? 3 : 2;
  if (loud && !leafy) return 4;
  if (ground === "tertiary") return trees >= 0.4 && !loud ? 2 : 3;
  if (ground === "secondary") return paved === 1 && !leafy ? 4 : 3;
  return leafy ? 3 : 4;
}

// The run's length, scores and drawable line. `kinds` has one digit per stretch:
// 0 street, 1 street in green space, 2 trail, 3 trail in green space. `levels`
// has its color, from 1 to 4.
export function measure(graph, steps, around) {
  const lengths = steps.map((s) => s[2]), points = [graph.nodes[steps[0][0]], ...steps.map((s) => graph.nodes[s[1]])];
  const middle = steps.map((s, i) => [(points[i][0] + points[i + 1][0]) / 2, (points[i][1] + points[i + 1][1]) / 2]);
  const trails = steady(steps.map((s) => s[3].trail), lengths, 30);
  const greens = steady(middle.map((p, i) => around.green(p, trails[i])), lengths, 40);
  const total = lengths.reduce((a, b) => a + b, 0), sum = { score: 0, trail: 0, green: 0, trees: 0, highway: 0, paved: 0 };
  const colors = middle.map((p, i) => {
    const trail = trails[i], green = greens[i], trees = around.trees(p, trail, green), noise = around.noise(p), paved = around.paved(p);
    const ground = trail ? "trail" : steps[i][3].street || around.street(p);
    // On a street, the ground score already covers that street's own traffic.
    const score = GROUND[ground] + GREEN * green + TREES * trees - LOUD * (trail ? noise.any : noise.highway) - PAVED * paved;
    const add = (key, value) => { sum[key] += value * lengths[i]; };
    add("score", Math.max(0, Math.min(100, score)));
    add("trail", trail); add("green", green); add("trees", trees); add("highway", noise.highway > 0.3); add("paved", paved > 0);
    return levelOf({ trail, ground, beside: green || around.green(p, true), trees, highway: noise.highway, paved, score });
  });
  const levels = steady(colors, lengths, 50);
  // Each junction counts once, however many signals it has.
  let lights = 0, far = Infinity;
  points.forEach((p, i) => {
    if (i) far += lengths[i - 1];
    if (around.signal(p)) { if (far > 40) lights++; far = 0; }
  });
  const slim = thin(points, trails.map((t, i) => (t ? 20 : 0) + (greens[i] ? 10 : 0) + levels[i]), 4);
  const share = (key) => Math.round((100 * sum[key]) / total);
  return {
    miles: Math.round((total / 1609.344) * 100) / 100,
    natureness: Math.round(sum.score / total),
    onTrail: share("trail"), inGreen: share("green"), trees: share("trees"), highway: share("highway"), paved: share("paved"), lights,
    line: slim.line, kinds: slim.kinds.map((k) => Math.floor(k / 10)), levels: slim.kinds.map((k) => k % 10),
  };
}

// What the route finder needs to know about a street it runs along.
export const streetSize = (tags) => tags.footway ? null : width(tags);
