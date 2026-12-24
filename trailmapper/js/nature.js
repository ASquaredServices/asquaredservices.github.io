// Route colors and natureness.
//
// Every stretch of a run gets a color: 1 green, 2 yellow, 3 orange or 4 red.
//   green   a trail, away from highways
//   yellow  a small street, a bridge over water, or a trail that trees or a
//           park shield from a highway
//   orange  a main road, or a trail right next to a highway
//   red     only the worst: a bare wide road through lots of pavement, a main
//           road through industry by a highway, or one under a highway
//
// It works in two steps. `feel` says how each few meters feel, as a number on
// the same scale. `settle` then picks the colors, so that a street keeps one
// color until something really changes.
//
// Natureness is the average of what the colors are worth, by distance.

import { meters, lineIndex, thin } from "./osm.js";

// Goes up when the rules below change, so that a run scored in someone's browser
// with older ones is scored again.
export const RULES = 2;

// How each kind of street feels before looking around it. "Wide" means four
// lanes or more.
const STREET = { local: 2, tertiary: 2.15, secondary: 2.6, primary: 2.9, trunk: 3.2 };
const WIDE = { local: 2.3, tertiary: 2.7, secondary: 3.2, primary: 3.3, trunk: 3.4 };

// What a color is worth, and how much more it gets with trees and green space.
const WORTH = [null, [88, 12], [60, 15], [30, 12], [0, 0]];

// What a change of color costs, as the meters it would take at one color off to
// make up for it: along one street or trail, where another street starts, where a
// small street does, and where a trail begins or ends. A street that's between two
// colors gets just one of them. Turning red costs extra. No color is shown for
// less than `SHORTEST` meters.
const HOLD = { same: 200, other: 80, small: 40, trail: 30 }, TO_RED = 60;
export const SHORTEST = 100;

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
  const parks = [], woods = [], lots = [], works = [], water = [], lakes = [], rows = [], trees = new Map(), signals = new Set();
  const noisy = { motorway: [], trunk: [], primary: [], secondary: [] }, streets = [], overhead = [];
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
      const street = streetOf(tags);
      // Sidewalks belong to streets with traffic, not to driveways.
      if (street) streets.push({ street: { ...street, traffic: type !== "service" && tags.motor_vehicle !== "no" }, line: rings[0] });
      if (/^(motorway|trunk|primary)$/.test(type) && isBridge(tags)) overhead.push(...rings);
      // A four-lane street is as loud as the next bigger kind.
      noisy[street?.wide && type !== "trunk" ? BIGGER[street.size] : type]?.push(...rings);
    } else if (tags.natural === "tree_row") rows.push(...rings);
    else if (tags.natural === "coastline" || tags.waterway || tags.natural === "water") {
      water.push(...rings);
      if (tags.natural === "water") lakes.push(shapeOf(rings));
    }
    else if (tags.amenity === "parking" || tags.building || /^(industrial|retail|garages|depot)$/.test(tags.landuse || "")) {
      const shape = shapeOf(rings);
      if (across(shape) > 45) {
        lots.push(shape);
        if (/^(industrial|depot)$/.test(tags.landuse || "") || /^(warehouse|industrial)$/.test(tags.building || "")) works.push(shape);
      }
    } else {
      const shape = shapeOf(rings);
      parks.push(shape);
      if (tags.natural === "wood" || tags.landuse === "forest") woods.push(shape);
    }
  }
  const edge = (shapes) => lineIndex(shapes.flatMap((s) => s.rings));
  const toWater = lineIndex(water), toPark = edge(parks), toWood = edge(woods), toLot = edge(lots), toWorks = edge(works), toRow = lineIndex(rows);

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
    ...roadsAround({ streets, noisy, overhead }),
    // The sea has a shore but no shape, so a bridge counts from there.
    onWater: (p) => toWater(p) < 30 || lakes.some((s) => inside(s, p)),
    paved: (p) => lots.some((s) => inside(s, p)) || toLot(p) < 20 ? 1 : toLot(p) < 45 ? 0.5 : 0,
    industry: (p) => toWorks(p) < 20 || works.some((s) => inside(s, p)),
  };
}

// What the roads near any point do to it. `streets` have a `line` each and are
// like `streetOf`, `noisy` has the lines of the loud roads by type, and
// `overhead` has the bridges of big ones.
export function roadsAround({ streets, noisy, overhead }) {
  const toNoise = Object.keys(NOISE).map((type) => [lineIndex(noisy[type]), ...NOISE[type]]), toOverhead = lineIndex(overhead);
  const busy = streets.filter((s) => s.street.traffic), toStreet = lineIndex(streets.map((s) => s.line)), toBusy = lineIndex(busy.map((s) => s.line));
  return {
    noise: (p) => {
      const heard = toNoise.map(([away, strength, near, far]) => strength * Math.max(0, Math.min(1, (far - away(p)) / (far - near))));
      return { motorway: heard[0], highway: Math.max(heard[0], heard[1]), any: Math.max(...heard) };
    },
    under: (p) => toOverhead.past(p) < 22,
    // The street a sidewalk belongs to: a close one that runs the same way.
    street: (a, b) => { const found = toStreet.along(a, b, 28); return found && streets[found.line].street; },
    // Whether a footpath is the sidewalk of a street: right beside it, all along.
    // One in a park has to be closer, since paths there can run near a street.
    sidewalk: (a, b, inPark) => toBusy.along(a, b, inPark ? 8 : 14)?.same > 0.85,
  };
}

const BIGGER = { local: "tertiary", tertiary: "secondary", secondary: "primary", primary: "primary", trunk: "trunk" };
const isSmall = ({ size, wide }) => size === "local" || (size === "tertiary" && !wide);
const isBridge = (tags) => !!tags.bridge && tags.bridge !== "no";

// What a street is like, or null if it's a path, a highway or not open.
export function streetOf(tags) {
  const type = (tags.highway || "").replace("_link", "");
  if (/^(footway|path|cycleway|steps|pedestrian|track|bridleway|corridor|construction|proposed|platform|motorway|busway)$/.test(type)) return null;
  return { size: STREET[type] ? type : "local", wide: parseInt(tags.lanes, 10) >= 4, name: tags.name || "", bridge: isBridge(tags) };
}

const LOCAL = { size: "local", wide: false, name: "", bridge: false };

// Stretches shorter than `shortest` take on what came before them, so crossing
// a street doesn't count as leaving the trail.
export function steady(values, lengths, shortest) {
  const out = values.slice();
  for (let i = 0, j; i < out.length; i = j) {
    let length = 0;
    for (j = i; j < out.length && out[j] === out[i]; j++) length += lengths[j];
    if (length < shortest && (i > 0 || j < out.length)) out.fill(i > 0 ? out[i - 1] : out[j], i, j);
  }
  return out;
}

// How a few meters of the route feel, on the scale of the colors. `beside`
// means there's a park or water within a few steps.
export function feel({ trail, street, green, beside, trees, onWater, under, highway, motorway, any, paved, industry }) {
  if (trail) {
    if (under) return 3.2;
    if (highway <= 0.75) return 1;
    // Parkways are easier to run beside than interstates.
    return Math.max(2, Math.min(3, (motorway > 0.75 ? 3.2 : 2.9) - green - trees + any / 1.2 + paved / 3));
  }
  const { size, wide } = street, small = isSmall(street), big = wide || size === "trunk";
  const bare = !beside && trees < 0.4;
  // A highway's own sidewalk already counts as one.
  const loud = size === "trunk" ? motorway : highway;
  let value = (wide ? WIDE : STREET)[size] - 0.6 * trees;
  if (onWater) value -= 1.2;
  else if (under) value = small ? 3 : (big ? 5 : 4.5) - (beside ? 0.4 : 0);
  else {
    value += (small ? 0.8 : 0.6) * loud + (big && bare ? 0.75 : 0.35) * paved - (beside ? 0.35 : 0);
    // Small streets stay yellow unless there's a highway right there. Main roads
    // are only red when they're bare, and wide or in the middle of industry.
    if (small) value = Math.min(value, bare && (loud > 0.75 || (loud > 0.4 && paved === 1)) ? 3 : 2.4);
    else if (bare && industry) value += 0.55;
    else if (!big || !bare) value = Math.min(value, 3.3);
  }
  // Only trails are green.
  return Math.max(2, Math.min(5, value));
}

// Picks a color for each stretch: close to how it feels, but without changing
// more often than it has to. `roads` says which street or trail each is on, with
// "small" in front of a small street.
export function settle(values, lengths, roads) {
  let best = [0, 0, 0, TO_RED];
  const from = [];
  values.forEach((value, i) => {
    const pair = [roads[i - 1], roads[i]];
    const change = !i ? 0 : pair[0] === pair[1] ? HOLD.same : pair.includes("trail") ? HOLD.trail : pair.some((r) => r.startsWith("small ")) ? HOLD.small : HOLD.other;
    const cheapest = best.indexOf(Math.min(...best)), moved = best.map((b, l) => best[cheapest] + change + (l === 3 ? TO_RED : 0));
    const back = best.map((b, l) => (b <= moved[l] ? l : cheapest));
    best = best.map((b, l) => Math.min(b, moved[l]) + lengths[i] * (value - l - 1) ** 2);
    from.push(back);
  });
  const levels = Array(values.length);
  let level = best.indexOf(Math.min(...best));
  for (let i = values.length - 1; i >= 0; i--) { levels[i] = level + 1; level = from[i][level]; }
  return steady(levels, lengths, SHORTEST);
}

// The colors and the score of a route, from the facts about each stretch.
export function rate(facts, lengths) {
  // A bridge over water counts as one from end to end.
  const onBridge = (f) => !f.trail && f.street.bridge, wet = facts.map((f) => onBridge(f) && f.onWater);
  for (let i = 0, j; i < facts.length; i = j) {
    for (j = i + 1; j < facts.length && onBridge(facts[j]) && onBridge(facts[i]);) j++;
    if (wet.slice(i, j).some(Boolean)) wet.fill(true, i, j);
  }
  const values = facts.map((f, i) => feel({ ...f, onWater: wet[i] }));
  const road = (f, i) => f.trail ? "trail" : (isSmall(f.street) ? "small " : "") + (wet[i] ? "bridge " : f.under && !isSmall(f.street) ? "under " : "") + (f.street.name || f.street.size);
  const levels = settle(values, lengths, facts.map(road));
  let sum = 0, total = 0;
  facts.forEach((f, i) => {
    const [least, more] = WORTH[levels[i]];
    sum += lengths[i] * (least + more * Math.min(1, f.trees * 0.6 + (f.green || f.beside || wet[i] ? 0.5 : 0)));
    total += lengths[i];
  });
  return { levels, natureness: Math.round(sum / total) };
}

// What each step of a route is like, and the colors and score that gives.
export function judge(graph, steps, around) {
  const lengths = steps.map((s) => s[2]), points = [graph.nodes[steps[0][0]], ...steps.map((s) => graph.nodes[s[1]])];
  const middle = steps.map((s, i) => [(points[i][0] + points[i + 1][0]) / 2, (points[i][1] + points[i + 1][1]) / 2]);
  const trails = steady(steps.map(([, , , kind], i) => kind.trail && !(kind.walk && around.sidewalk(points[i], points[i + 1], around.green(middle[i], false)))), lengths, 30);
  const greens = steady(middle.map((p, i) => around.green(p, trails[i])), lengths, 40);
  // A crossing isn't on the street it crosses.
  const own = steps.map(([, , , kind], i) => (trails[i] ? null : kind.street || around.street(points[i], points[i + 1]) || LOCAL));
  const names = steady(own.map((s) => (s ? s.name + "|" + s.size + "|" + s.wide : "")), lengths, 40), known = new Map(own.map((s) => [s ? s.name + "|" + s.size + "|" + s.wide : "", s]));
  const facts = middle.map((p, i) => {
    const trail = trails[i], green = greens[i], kind = steps[i][3], street = trail ? null : known.get(names[i]) || own[i];
    const bridge = kind.bridge || own[i]?.bridge;
    return {
      trail, green, street: street && { ...street, bridge }, beside: green || around.green(p, true), trees: around.trees(p, trail, green),
      ...around.noise(p), paved: around.paved(p), industry: around.industry(p), onWater: !trail && bridge && around.onWater(p), under: !bridge && around.under(p),
    };
  });
  return { ...rate(facts, lengths), facts, lengths, points, trails, greens };
}

// The run's length, scores and drawable line. `kinds` has one digit per stretch:
// 0 street, 1 street in green space, 2 trail, 3 trail in green space. `levels`
// has its color, from 1 to 4.
export function measure(graph, steps, around) {
  const { levels, natureness, facts, lengths, points, trails, greens } = judge(graph, steps, around);
  const total = lengths.reduce((a, b) => a + b, 0), sum = { trail: 0, green: 0, trees: 0, highway: 0, paved: 0 };
  facts.forEach((f, i) => {
    const add = (key, value) => { sum[key] += value * lengths[i]; };
    add("trail", f.trail); add("green", f.green); add("trees", f.trees); add("highway", f.highway > 0.3); add("paved", f.paved > 0);
  });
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
    natureness, rules: RULES,
    onTrail: share("trail"), inGreen: share("green"), trees: share("trees"), highway: share("highway"), paved: share("paved"), lights,
    line: slim.line, kinds: slim.kinds.map((k) => Math.floor(k / 10)), levels: slim.kinds.map((k) => k % 10),
  };
}
