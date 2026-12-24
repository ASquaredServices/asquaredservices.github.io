// The map: a quiet gray base where only the runs are green, with the chosen
// run drawn on top in four colors. Buttons add other trails and transit lines.

import * as maplibre from "../vendor/maplibre-gl.mjs";
import { CONFIG } from "../config.js";
import { h, fill, icon } from "./util.js";
import { ICONS } from "./icons.js";
import { meters, between, project } from "./osm.js";
import { closedOn } from "./closures.js";
import { sideBySide, turnsBack } from "./twice.js";

export const INK = {
  dark: {
    land: "#35373b", park: "#3d3f43", wood: "#3a3c40", wet: "#383c42", sand: "#403f3b", water: "#263b55", stream: "#30496a", building: "#404247",
    road: "#4a4d53", bigRoad: "#5f6269", highway: "#77715f", rail: "#51545a", footpath: "#5b5e65",
    path: "#62b980", palePath: "#5e7f6b", trail: "#3ee07f", levels: ["#3ee07f", "#f5e050", "#ff9838", "#ff4f45"], casing: "#1a1c1f",
    // Dark blue and purple don't show up on dark gray.
    metro: { "#003DA5": "#3f7ff0", "#80276C": "#a5509a" },
    place: "#d8dade", faint: "#a0a4ab", waterName: "#86a6cb", pathName: "#94d0a9", halo: "#35373b", ends: "#ffffff", area: "#ffffff",
  },
  light: {
    land: "#e6e5e1", park: "#dddcd7", wood: "#d8d7d2", wet: "#dadcdd", sand: "#e4ded0", water: "#a8c1da", stream: "#a8c1da", building: "#d9d7d2",
    road: "#f3f2ef", bigRoad: "#fbfaf7", highway: "#dccfae", rail: "#c3c2be", footpath: "#cbc9c4",
    path: "#4d9f68", palePath: "#a9c4b0", trail: "#0f9a4a", levels: ["#0f9a4a", "#e0b400", "#ee7410", "#cc2a2a"], casing: "#ffffff",
    metro: { "#80276C": "#80276C" },
    place: "#3b3d42", faint: "#74777d", waterName: "#4c6f95", pathName: "#3a7a50", halo: "#eceae6", ends: "#1f2124", area: "#1f2124",
  },
};

const grow = (...stops) => ["interpolate", ["exponential", 1.5], ["zoom"], ...stops];
const kind = (...names) => ["match", ["get", "class"], names, true, false];
const TRAIL = ["match", ["get", "subclass"], ["cycleway", "path", "bridleway"], true, false];
const ROUND = { "line-cap": "round", "line-join": "round" };
// Where a run covers a path more than once, the passes are drawn side by side,
// each on its right. This is how far off a pass is, in pixels.
const APART = [[10, 4.5], [15, 9], [18, 12]];
const LANES = grow(...APART.flatMap(([zoom, wide]) => [zoom, ["case", [">", ["get", "lane"], 0], ["*", wide, ["-", ["get", "lane"], 0.5]], 0]]));

// The same for one zoom, to tell which pass is under the mouse.
function shift(lane, zoom) {
  if (!lane) return 0;
  let k = APART.findIndex(([z]) => z > zoom);
  if (k < 1) return (lane - 0.5) * APART[k ? APART.length - 1 : 0][1];
  const [[from, low], [to, high]] = [APART[k - 1], APART[k]];
  return (lane - 0.5) * (low + ((high - low) * (1.5 ** (zoom - from) - 1)) / (1.5 ** (to - from) - 1));
}
const NEAR = 60; // how far a point can be from the line it belongs to, in meters
const PLACES = ["neighborhoods", "towns"];
const START = "#23b45d", FINISH = "#e0362c";

// Every layer, for one set of colors. `others` turns the trails that aren't
// part of a run green. Without it they look like any other footpath. `picked`
// is the name of the chosen neighborhood.
function baseLayers(ink, others, picked = "") {
  const base = (id, type, layer, extra) => ({ id, type, source: "base", "source-layer": layer, ...extra });
  const text = (size, color, more) => ({
    layout: { "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]], "text-font": ["Overpass"], "text-size": size, "text-max-width": 7, ...more },
    paint: { "text-color": color, "text-halo-color": ink.halo, "text-halo-width": 1.4 },
  });
  const name = (color) => ["case", ["==", ["coalesce", ["get", "name:en"], ["get", "name"], ""], picked || " "], ink.trail, color];
  return [
    { id: "land", type: "background", paint: { "background-color": ink.land } },
    base("wood", "fill", "landcover", { filter: kind("wood"), paint: { "fill-color": ink.wood } }),
    base("grass", "fill", "landcover", { filter: kind("grass"), paint: { "fill-color": ink.park, "fill-opacity": 0.6 } }),
    base("marsh", "fill", "landcover", { filter: kind("wetland"), paint: { "fill-color": ink.wet } }),
    base("sand", "fill", "landcover", { filter: kind("sand"), paint: { "fill-color": ink.sand } }),
    base("park", "fill", "park", { paint: { "fill-color": ink.park } }),
    base("cemetery", "fill", "landuse", { filter: kind("cemetery"), paint: { "fill-color": ink.park, "fill-opacity": 0.6 } }),
    base("water", "fill", "water", { filter: ["!=", ["get", "brunnel"], "tunnel"], paint: { "fill-color": ink.water } }),
    base("streams", "line", "waterway", { minzoom: 11, paint: { "line-color": ink.stream, "line-width": grow(11, 0.5, 16, 2.5) } }),
    base("buildings", "fill", "building", { minzoom: 14.5, paint: { "fill-color": ink.building } }),
    base("roads", "line", "transportation", {
      minzoom: 11.5, filter: kind("minor", "service", "tertiary"),
      paint: { "line-color": ink.road, "line-width": grow(11.5, 0.3, 14, 1.2, 18, 9) },
    }),
    base("big-roads", "line", "transportation", {
      minzoom: 8, filter: kind("secondary", "primary"),
      layout: { "line-cap": "round" }, paint: { "line-color": ink.bigRoad, "line-width": grow(8, 0.4, 13, 1.6, 18, 11) },
    }),
    base("highways", "line", "transportation", {
      minzoom: 7, filter: ["all", kind("trunk", "motorway"), ["!=", ["get", "brunnel"], "tunnel"]],
      layout: { "line-cap": "round" }, paint: { "line-color": ink.highway, "line-width": grow(8, 0.6, 13, 2, 18, 12) },
    }),
    base("rail", "line", "transportation", { minzoom: 11, filter: kind("rail", "transit"), paint: { "line-color": ink.rail, "line-width": grow(11, 0.5, 16, 1.6), "line-dasharray": [4, 2] } }),
    // Sidewalks and plazas stay gray, so real trails stand out.
    base("footpaths", "line", "transportation", {
      minzoom: 14, filter: ["all", kind("path"), ["!", TRAIL]],
      paint: { "line-color": ink.footpath, "line-width": grow(14, 0.5, 18, 2.5) },
    }),
    base("paths", "line", "transportation", {
      filter: ["any", kind("track"), ["all", kind("path"), TRAIL]],
      layout: { "line-cap": "round" },
      paint: others ? { "line-color": ink.palePath, "line-width": grow(12, 0.8, 15, 2.2, 18, 4), "line-opacity": 1 }
        : { "line-color": ink.footpath, "line-width": grow(13, 0.5, 18, 2.5), "line-opacity": ["interpolate", ["linear"], ["zoom"], 12.5, 0, 13.5, 1] },
    }),
    base("water-names", "symbol", "water_name", { minzoom: 10, ...text(11, ink.waterName, { "text-letter-spacing": 0.06 }) }),
    base("river-names", "symbol", "waterway", { minzoom: 12, ...text(11, ink.waterName, { "symbol-placement": "line", "text-letter-spacing": 0.1 }) }),
    base("park-names", "symbol", "park", { minzoom: 12.5, filter: ["has", "name"], ...text(11, ink.faint) }),
    base("path-names", "symbol", "transportation_name", { minzoom: 13.5, filter: ["any", kind("track"), ["all", kind("path"), TRAIL]], ...text(11, others ? ink.pathName : ink.faint, { "symbol-placement": "line" }) }),
    base("road-names", "symbol", "transportation_name", { minzoom: 14.5, filter: kind("minor", "tertiary", "secondary", "primary", "trunk"), ...text(10.5, ink.faint, { "symbol-placement": "line" }) }),
    base("neighborhoods", "symbol", "place", { minzoom: 11.5, filter: kind("suburb", "neighbourhood", "quarter", "village"), ...text(grow(11.5, 11, 15, 14), name(ink.faint), { "text-padding": 6 }) }),
    base("towns", "symbol", "place", { minzoom: 8, maxzoom: 14.5, filter: kind("city", "town"), ...text(grow(9, 11, 13, 16), name(ink.place)) }),
  ];
}

// The runs, drawn under the labels. With `faded`, they step back so that the
// chosen one stands out.
function runLayers(ink, others, faded) {
  const hover = ["boolean", ["feature-state", "hover"], false], one = ["get", "one"];
  const color = ["match", ["get", "level"], ...ink.levels.flatMap((c, i) => [i + 1, c]), -1, ink.levels[3], ink.ends];
  const wide = (from, to) => grow(10, ["case", one, from, hover, from, from * 0.65], 15, ["case", one, to, hover, to, to * 0.65]);
  const beside = { "line-offset": LANES };
  return [
    { id: "trails", type: "line", source: "trails", maxzoom: 13, layout: ROUND, paint: { "line-color": ink.palePath, "line-width": grow(9, 0.8, 13, 1.7), "line-opacity": others ? 0.9 : 0 } },
    {
      id: "all-runs", type: "line", source: "runs", layout: ROUND,
      // The color stays a hover rule when faded, because the map library fails
      // if a rule turns into a plain color while a run is being highlighted.
      paint: { "line-color": ["case", hover, faded ? ink.palePath : ink.trail, faded ? ink.palePath : ink.path], "line-width": grow(9, ["case", hover, 3, 1.5], 13, ["case", hover, 5, 2.6], 17, ["case", hover, 8, 5]), "line-opacity": faded && !others ? 0.8 : 1 },
    },
    { id: "area", type: "fill", source: "area", paint: { "fill-color": ink.area, "fill-opacity": 0.06 } },
    { id: "area-edge", type: "line", source: "area", paint: { "line-color": ink.area, "line-width": 1.2, "line-opacity": 0.45, "line-dasharray": [3, 3] } },
    { id: "runs-edge", type: "line", source: "parts", layout: ROUND, paint: { "line-color": ink.casing, "line-width": wide(6, 11), ...beside } },
    { id: "runs-line", type: "line", source: "parts", layout: ROUND, paint: { "line-color": color, "line-width": wide(3.4, 6.5), ...beside } },
    { id: "draft-line", type: "line", source: "draft", filter: [">", ["get", "level"], 0], layout: ROUND, paint: { "line-color": color, "line-width": 3, ...beside } },
    { id: "draft-rough", type: "line", source: "draft", filter: ["<", ["get", "level"], 1], layout: ROUND, paint: { "line-color": color, "line-width": 2.5, "line-dasharray": [0.6, 2] } },
  ];
}

// Transit lines, under the runs. `lines` are the ids of the picked ones.
function metroLayers(ink, lines) {
  const color = ["match", ["get", "color"], ...Object.entries(ink.metro).flat(), ["get", "color"]], on = ["in", ["get", "id"], ["literal", lines]];
  const see = (full) => ["case", on, full, lines.length ? full * 0.3 : full];
  const wide = (extra) => grow(9, ["case", on, 2.6 + extra, 1.4 + extra], 13, ["case", on, 5 + extra, 3 + extra], 17, ["case", on, 8 + extra, 5.5 + extra]);
  return [
    { id: "metro-edge", type: "line", source: "metro", layout: ROUND, paint: { "line-color": ink.casing, "line-width": wide(1.6), "line-opacity": see(0.55) } },
    { id: "metro-line", type: "line", source: "metro", layout: ROUND, paint: { "line-color": color, "line-width": wide(0), "line-opacity": see(1) } },
    { id: "stations", type: "circle", source: "stations", paint: { "circle-radius": grow(9, 1.8, 13, 4, 17, 7), "circle-color": "#ffffff", "circle-stroke-width": grow(9, 0.8, 13, 2, 17, 3), "circle-stroke-color": color } },
    { id: "metro-touch", type: "line", source: "metro", layout: ROUND, paint: { "line-width": 12, "line-opacity": 0 } },
  ];
}

// Arrows along a line. Passes that are side by side get more of them.
function arrows(id, source, beside) {
  const size = { 10: 0.7, 15: 1.1, 18: 1.1 }, down = (y) => ["literal", [0, y]]; // the map scales this by the icon's size
  const off = APART.flatMap(([zoom, wide]) => [zoom, ["match", ["get", "lane"], ...[1, 2, 3, 4].flatMap((n) => [n, down(((n - 0.5) * wide) / size[zoom])]), down(0)]]);
  return {
    id, type: "symbol", source, filter: beside ? [">", ["get", "lane"], 0] : ["==", ["get", "lane"], 0],
    layout: { "symbol-placement": "line", "symbol-spacing": beside ? 55 : 130, "icon-image": "arrow", "icon-size": grow(10, 0.7, 15, 1.1), "icon-allow-overlap": true, "icon-ignore-placement": true, ...(beside && { "icon-offset": grow(...off) }) },
  };
}

const WAYS = Array.from({ length: 8 }, (_, i) => [Math.sin((i * Math.PI) / 4), -Math.cos((i * Math.PI) / 4)]); // north, northeast and so on
const DOTS = { "icon-allow-overlap": true, "icon-ignore-placement": true };
const topLayers = (ink) => [
  arrows("arrows", "route", false),
  arrows("arrows-beside", "route", true),
  arrows("draft-arrows", "draft", true),
  // Just past the end of the line, because there's often a point there.
  { id: "draft-turns", type: "symbol", source: "draft-turns", layout: { "icon-image": "end-turn", "icon-size": 0.75, "icon-offset": ["match", ["get", "way"], ...WAYS.flatMap(([x, y], i) => [i, ["literal", [x * 24, y * 24]]]), ["literal", [0, 0]]], ...DOTS } },
  { id: "runs-touch", type: "line", source: "runs", paint: { "line-width": 14, "line-opacity": 0 } },
  // Where a mouse can grab the line: on each pass as drawn, and on the path itself.
  { id: "draft-touch", type: "line", source: "draft", paint: { "line-width": 18, "line-opacity": 0, "line-offset": LANES } },
  { id: "draft-touch-path", type: "line", source: "draft", paint: { "line-width": 18, "line-opacity": 0 } },
  { id: "ends-dot", type: "symbol", source: "ends", layout: { "icon-image": ["concat", "end-", ["get", "end"]], ...DOTS } },
  { id: "ends-name", type: "symbol", source: "ends", layout: { "text-field": ["get", "name"], "text-font": ["Overpass"], "text-size": 13, "text-anchor": "bottom", "text-offset": [0, -0.95], "text-allow-overlap": true }, paint: { "text-color": ink.ends, "text-halo-color": ink.halo, "text-halo-width": 2 } },
];

// The small arrowhead that shows which way a run goes.
function arrow({ ends: color, casing: edge }) {
  const canvas = Object.assign(document.createElement("canvas"), { width: 32, height: 32 }), pen = canvas.getContext("2d");
  const shape = new Path2D("M11 7l9 9-9 9");
  Object.assign(pen, { lineCap: "round", lineJoin: "round", strokeStyle: edge, lineWidth: 10 });
  pen.stroke(shape);
  Object.assign(pen, { strokeStyle: color, lineWidth: 5 });
  pen.stroke(shape);
  return pen.getImageData(0, 0, 32, 32);
}

// The dots at the ends of a run: green where it starts, red where it finishes,
// and half of each for a loop.
function endDot(first, second = first) {
  const canvas = Object.assign(document.createElement("canvas"), { width: 48, height: 48 }), pen = canvas.getContext("2d");
  const disc = (radius, color, from = 0, to = 2 * Math.PI) => { pen.beginPath(); pen.arc(24, 24, radius, from, to); pen.fillStyle = color; pen.fill(); };
  disc(21, "#1a1c1fcc");
  disc(19, "#ffffff");
  disc(13, first);
  if (second !== first) { disc(13, second, -Math.PI / 2, Math.PI / 2); pen.fillStyle = "#ffffff"; pen.fillRect(22.5, 11, 3, 26); }
  return pen.getImageData(0, 0, 48, 48);
}

// The sign where a run turns around and goes back the way it came.
function turnSign() {
  const canvas = Object.assign(document.createElement("canvas"), { width: 48, height: 48 }), pen = canvas.getContext("2d");
  for (const [radius, color] of [[21, "#1a1c1fcc"], [19, "#ffffff"]]) { pen.beginPath(); pen.arc(24, 24, radius, 0, 2 * Math.PI); pen.fillStyle = color; pen.fill(); }
  Object.assign(pen, { strokeStyle: "#1a1c1f", lineWidth: 3.6, lineCap: "round", lineJoin: "round" });
  pen.stroke(new Path2D("M17 33V21a6.5 6.5 0 0 1 13 0v11M25 27.5l5 5 5-5"));
  return pen.getImageData(0, 0, 48, 48);
}

// The sign where a path is closed.
function closedSign() {
  const canvas = Object.assign(document.createElement("canvas"), { width: 48, height: 48 }), pen = canvas.getContext("2d");
  for (const [radius, color] of [[21, "#1a1c1fcc"], [19, "#ffffff"], [15.5, "#c8362b"]]) { pen.beginPath(); pen.arc(24, 24, radius, 0, 2 * Math.PI); pen.fillStyle = color; pen.fill(); }
  pen.fillStyle = "#ffffff";
  pen.fillRect(15, 21, 18, 6);
  return pen.getImageData(0, 0, 48, 48);
}

const collection = (features = []) => ({ type: "FeatureCollection", features });
const flip = (line) => line.map((p) => [p[1], p[0]]);
const feature = (geometry, properties, id) => ({ type: "Feature", id, geometry, properties });
const point = (p, name, end, way) => feature({ type: "Point", coordinates: [p[1], p[0]] }, { name, end, way });
const line = (path, properties, id) => feature({ type: "LineString", coordinates: flip(path) }, properties, id);

// A path cut wherever its color changes. The levels go from 1, a trail, to 4,
// the worst roads. 0 is a rough line, and -1 can't be run.
function byLevel({ path, kinds, levels, bad }, properties, id) {
  if (bad || !kinds?.length) return [line(path, { lane: 0, ...properties, level: bad ? -1 : 0 }, id)];
  const parts = [], at = (i) => levels?.[i] || (kinds[i] > 1 ? 1 : 3 - kinds[i]);
  for (let i = 0, j; i < kinds.length; i = j) {
    for (j = i; j < kinds.length && at(j) === at(i);) j++;
    parts.push(line(path.slice(i, j + 1), { lane: 0, ...properties, level: at(i) }, id));
  }
  return parts;
}

function circle([lat, lon], radius) {
  const ring = Array.from({ length: 65 }, (_, i) => [lon + (radius / 111320 / Math.cos((lat * Math.PI) / 180)) * Math.cos((i * Math.PI) / 32), lat + (radius / 110574) * Math.sin((i * Math.PI) / 32)]);
  return feature({ type: "Polygon", coordinates: [ring] }, {});
}

// The places on a line that are a whole number of miles from its start. The last
// one is left out when it's at the finish. `parts` is a line cut into lanes.
const MILE = 1609.344;
export function mileMarks(parts) {
  const out = [];
  let s = 0;
  for (const { path, lane } of parts) for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], d = meters(a, b);
    for (let mile = out.length + 1; mile * MILE <= s + d && d; mile++) out.push({ mile, at: between(a, b, (mile * MILE - s) / d), lane, from: a, to: b });
    s += d;
  }
  return out.filter((m) => s - m.mile * MILE > 80);
}

export class RunMap {
  constructor(container, { theme, others, metro }, handlers) {
    this.theme = theme;
    this.others = others;
    this.metro = metro;
    this.lines = []; // the picked transit lines
    this.stops = [];
    this.faded = false;
    this.handlers = handlers;
    this.picking = null;
    this.cursor = "";
    this.drafted = [];
    this.stuck = new Map(); // markers that sit on a line, and where
    this.marks = []; // the mile markers
    this.chosen = []; // the chosen run, cut into lanes
    this.ends = [];
    this.map = new maplibre.Map({
      container, center: [-71.09, 42.365], zoom: 10.6, minZoom: 8, maxZoom: 18,
      style: {
        version: 8,
        sources: {
          base: {
            type: "vector", url: CONFIG.tiles,
            attribution: '<a href="https://openfreemap.org">OpenFreeMap</a> <a href="https://www.openmaptiles.org/">&copy; OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> Heights from <a href="https://registry.opendata.aws/terrain-tiles/">Terrain Tiles</a>',
          },
        },
        layers: baseLayers(INK[theme], others),
      },
      maxBounds: [[-72.2, 41.8], [-70.2, 43]], attributionControl: false, dragRotate: false, pitchWithRotate: false,
    });
    this.map.touchZoomRotate.disableRotation();
    this.map.addControl(new maplibre.AttributionControl({ compact: true }), "bottom-right");
    this.map.addControl(this.buttons(), "bottom-right");
    this.map.on("error", (event) => { if (!this.warned && /Failed to fetch|AJAXError|NetworkError/i.test(event.error?.message || "")) { this.warned = true; handlers.onStuck(); } });
    this.map.on("zoom", () => this.settle());
    this.ready = new Promise((resolve) => {
      let began = false;
      const begin = () => { if (!began && this.map.style?._loaded) { began = true; this.addRuns(); resolve(); } };
      this.map.on("styledata", begin);
      this.map.on("load", begin);
    });
  }

  addRuns() {
    const map = this.map, ink = INK[this.theme];
    for (const id of ["trails", "metro", "stations", "runs", "area", "parts", "route", "ends", "draft", "draft-turns"]) map.addSource(id, { type: "geojson", data: collection() });
    map.addImage("arrow", arrow(ink), { pixelRatio: 2 });
    for (const [end, ...colors] of [["start", START], ["finish", FINISH], ["loop", START, FINISH]]) map.addImage("end-" + end, endDot(...colors), { pixelRatio: 2 });
    map.addImage("end-turn", turnSign(), { pixelRatio: 2 });
    map.addImage("end-closed", closedSign(), { pixelRatio: 2 });
    for (const layer of runLayers(ink, this.others, false)) map.addLayer(layer, "water-names");
    for (const layer of metroLayers(ink, [])) map.addLayer(layer, "all-runs");
    this.showMetro(this.metro);
    for (const layer of topLayers(ink)) map.addLayer(layer);

    let over = null;
    map.on("mousemove", (event) => {
      if (this.picking || this.dragging) return;
      const place = this.placeAt(event.point), slug = place ? null : this.under(event.point, "runs-touch", 0)[0]?.slug ?? null;
      const stop = !place && this.under(event.point, "stations", 3)[0], lines = place || slug || stop ? [] : this.linesAt(event.point, 0);
      map.getCanvas().style.cursor = slug || place || lines.length ? "pointer" : "";
      const now = slug || stop?.name || lines.join();
      if (now || over) this.handlers.onHover(stop ? null : slug, event.point, stop ? [stop.name] : this.known?.filter((l) => lines.includes(l.id)).map((l) => l.name));
      over = now;
    });
    map.on("mouseout", () => { over = null; this.handlers.onHover(null); });
    // A click picks the smallest thing under it: a place name, then a run, then
    // a transit line. Anywhere else clears what was picked.
    map.on("click", (event) => {
      if (this.picking) return this.picking([event.lngLat.lat, event.lngLat.lng]);
      const place = this.placeAt(event.point);
      if (place) return this.handlers.onPlace(place);
      const runs = [...new Set(this.under(event.point, "runs-touch", 6).map((f) => f.slug))];
      if (!runs.length) {
        const lines = this.linesAt(event.point, 5), had = this.lines;
        if (lines.length || had.length) this.pickLines(lines.join() === had.join() ? [] : lines);
        if (lines.length || had.length) return;
      }
      this.handlers.onPick(runs);
    });
  }

  // What's drawn in a layer near a point on the screen.
  under({ x, y }, layer, slack) { return this.map.queryRenderedFeatures([[x - slack, y - slack], [x + slack, y + slack]], { layers: [layer] }).map((f) => f.properties); }

  // The transit lines at a point. Lines that share a track come together, but
  // only those of one color.
  linesAt(point, slack) {
    const found = this.metro ? this.under(point, "metro-touch", slack) : [];
    return [...new Set(found.filter((l) => l.color === found[0].color).map((l) => l.id))].sort();
  }

  // The neighborhood or town whose name is under a point on the screen.
  placeAt(point) {
    const found = this.map.queryRenderedFeatures(point, { layers: PLACES })[0];
    return found && { name: found.properties["name:en"] || found.properties.name, kind: found.properties.class, lat: found.geometry.coordinates[1], lon: found.geometry.coordinates[0] };
  }

  setTheme(theme) {
    this.theme = theme;
    this.name();
    if (this.map.hasImage("arrow")) this.map.updateImage("arrow", arrow(INK[theme]));
    this.paint();
  }

  paint() {
    const ink = INK[this.theme];
    for (const layer of [...baseLayers(ink, this.others, this.area), ...runLayers(ink, this.others, this.faded), ...metroLayers(ink, this.lines), ...topLayers(ink)]) {
      if (this.map.getLayer(layer.id)) for (const [name, value] of Object.entries(layer.paint || {})) this.map.setPaintProperty(layer.id, name, value);
    }
  }

  // The buttons in the corner of the map.
  buttons() {
    const button = (act) => h("button", { type: "button", onclick: act });
    const theme = button(() => this.handlers.onTheme());
    const others = button(() => { this.others = !this.others; this.name(); this.paint(); this.handlers.onOthers(this.others); });
    const metro = button(() => { this.showMetro(!this.metro); this.handlers.onMetro(this.metro); });
    const closer = button(() => this.map.zoomIn()), farther = button(() => this.map.zoomOut());
    const label = (node, text, picture, on) => {
      node.title = text;
      node.setAttribute("aria-label", text);
      if (on !== undefined) node.setAttribute("aria-pressed", String(on));
      fill(node, icon(picture, 20));
    };
    label(closer, "Zoom in", ICONS.plus);
    label(farther, "Zoom out", ICONS.minus);
    // Keeps the names and pictures in step with what's shown.
    this.name = () => {
      label(theme, this.theme === "dark" ? "Light mode" : "Dark mode", this.theme === "dark" ? ICONS.sun : ICONS.moon);
      label(others, this.others ? "Hide other trails" : "Show other trails", ICONS.trails, this.others);
      label(metro, this.metro ? "Hide transit lines" : "Show transit lines", ICONS.transit, this.metro);
    };
    this.name();
    const box = h("div", { className: "maplibregl-ctrl cluster" }, theme, others, metro, closer, farther);
    return { onAdd: () => box, onRemove: () => box.remove() };
  }

  showMetro(on) {
    this.metro = on;
    this.name();
    if (!on) this.pickLines([]);
    for (const layer of metroLayers(INK[this.theme], [])) this.map.setLayoutProperty(layer.id, "visibility", on ? "visible" : "none");
  }

  // Transit lines: { id, name, color, paths, stops: [[name, lat, lon]] }.
  setMetro(lines) {
    this.known = lines;
    this.map.getSource("metro").setData(collection(lines.flatMap((l) => l.paths.map((path) => line(path, { id: l.id, color: l.color })))));
  }

  // Shows the stations of some lines, without moving the map.
  pickLines(ids) {
    if (ids.join() === this.lines.join()) return;
    this.lines = ids;
    const seen = new Set(), dots = [];
    for (const l of this.known || []) if (ids.includes(l.id)) for (const [name, lat, lon] of l.stops) {
      // Branches share stations.
      const key = name + lat.toFixed(2) + lon.toFixed(2);
      if (!seen.has(key)) { seen.add(key); dots.push(feature({ type: "Point", coordinates: [lon, lat] }, { name, color: l.color })); }
    }
    this.map.getSource("stations").setData(collection(dots));
    this.paint();
  }

  // The background map leaves paths out below zoom 13, so longer trails come
  // from data/trails.json until then.
  addTrails(lines) { this.map.getSource("trails").setData(feature({ type: "MultiLineString", coordinates: lines.map(flip) }, {})); }

  // Every run, as one thin green line that can be clicked.
  setRuns(runs) {
    this.runs = runs;
    this.map.getSource("runs").setData(collection(runs.map((r, i) => line(r.path, { slug: r.slug }, i))));
  }

  // Draws the chosen run, or otherwise the `lit` ones.
  mark({ chosen, lit = [], hover, faded = !!chosen }) {
    if (!this.runs) return;
    const shown = chosen ? [chosen] : lit, key = shown.map((r) => [r.slug, r.flipped, r.path.length, r.path[0], r.levelList.length]).join() + !!chosen;
    if (key !== this.shown) {
      this.shown = key;
      this.map.removeFeatureState({ source: "parts" });
      const whole = shown.map((r) => [{ path: r.path, kinds: r.kindList, levels: r.levelList }]), passes = chosen ? [sideBySide(whole[0])] : whole;
      this.map.getSource("parts").setData(collection(passes.flatMap((parts, i) => parts.flatMap((p) => byLevel(p, { slug: shown[i].slug, one: !!chosen, lane: p.lane || 0 }, i)))));
      this.map.getSource("route").setData(collection(chosen ? passes[0].map((p) => line(p.path, { lane: p.lane })) : []));
      this.map.getSource("ends").setData(collection(!chosen ? [] : [...turnsBack(chosen.path).map((t) => point(t.at, "", "turn")), ...closedOn(chosen.path).map((c) => point(c.middle, "", "closed")),
        ...(chosen.loop ? [point(chosen.path[0], "Start/finish", "loop")] : [point(chosen.path[0], "Start", "start"), point(chosen.path[chosen.path.length - 1], "Finish", "finish")])]));
      this.chosen = chosen ? passes[0] : [];
      this.here(null);
      this.showMiles();
    }
    shown.forEach((r, i) => this.map.setFeatureState({ source: "parts", id: i }, { hover: r.slug === hover }));
    this.runs.forEach((r, i) => this.map.setFeatureState({ source: "runs", id: i }, { hover: r.slug === hover }));
    if (faded !== this.faded) { this.faded = faded; this.paint(); }
  }

  // The part of the map a picked neighborhood covers.
  setArea(place) {
    this.map.getSource("area").setData(collection(place ? [circle([place.lat, place.lon], place.radius)] : []));
    this.area = place?.name;
    this.paint();
  }

  fit(path, padding) {
    const box = new maplibre.LngLatBounds();
    for (const p of path) box.extend([p[1], p[0]]);
    this.map.fitBounds(box, { padding, maxZoom: 15.5, duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 700 });
  }

  // Puts an element on the map. With `drop`, it can be dragged.
  pin(place, element, { start, move, drop } = {}) {
    const marker = new maplibre.Marker({ element, draggable: !!drop }).setLngLat([place[1], place[0]]).addTo(this.map);
    const at = () => { const { lat, lng } = marker.getLngLat(); return [lat, lng]; };
    if (!drop) return marker;
    let to = null;
    marker.on("dragstart", () => { this.dragging = true; start?.(); });
    marker.on("drag", () => {
      to = at();
      if (!move) return;
      if (this.held?.spot) this.stick(marker, this.held.spot); // until the line has caught up
      this.held = { ...this.held, marker, at: to };
      move(to);
    });
    marker.on("dragend", () => { this.dragging = false; this.held = null; this.justDropped = Date.now(); drop(to || at()); });
    return marker;
  }

  // Keeps a marker on a line, on the side where its pass is drawn. `spot` has
  // the place `at`, its `lane`, and the two ends of the stretch it's on.
  stick(marker, spot) {
    this.stuck.set(marker, spot);
    marker.setLngLat([spot.at[1], spot.at[0]]);
    this.aside(marker, spot);
  }

  aside(marker, { at, lane, from, to }) {
    const off = shift(lane, this.map.getZoom()), x = (to?.[1] - from?.[1]) * Math.cos((at[0] * Math.PI) / 180), y = from?.[0] - to?.[0], long = Math.hypot(x, y);
    marker.setOffset(off && long ? [(-y / long) * off, (x / long) * off] : [0, 0]);
  }

  unstick(marker) { this.stuck.delete(marker); marker.remove(); }

  // After zooming, passes are farther apart, and there may be room for more
  // mile markers.
  settle() {
    for (const [marker, spot] of this.stuck) if (spot.lane) this.aside(marker, spot);
    const taken = this.ends.map((p) => [this.map.project([p[1], p[0]]), this.drafted.length ? 14 : 19]);
    for (const { marker, spot } of this.marks) {
      const p = this.map.project([spot.at[1], spot.at[0]]).add(marker.getOffset()), free = taken.every(([q, room]) => p.dist(q) > room);
      marker.getElement().hidden = !free;
      if (free) taken.push([p, 17]);
    }
  }

  // Numbers each mile of the line being edited, or else of the chosen run.
  showMiles() {
    const parts = this.drafted.length ? this.drafted : this.chosen, spots = mileMarks(parts);
    while (this.marks.length > spots.length) this.unstick(this.marks.pop().marker);
    spots.forEach((spot, i) => {
      if (!this.marks[i]) {
        const element = h("div", { className: "mile", "aria-hidden": "true" }, String(spot.mile));
        this.marks.push({ marker: new maplibre.Marker({ element }).setLngLat([spot.at[1], spot.at[0]]).addTo(this.map) });
      }
      this.marks[i].spot = spot;
      this.stick(this.marks[i].marker, spot);
    });
    this.ends = parts.length ? [parts[0].path[0], parts[parts.length - 1].path.at(-1)] : []; // they have a sign of their own
    this.settle();
  }

  // Shows a place on the chosen run, for as long as there is one.
  here(at, along) {
    if (!at) { if (this.shownHere) this.unstick(this.shownHere); this.shownHere = null; return; }
    this.shownHere ||= this.pin(at, h("div", { className: "dot new" }));
    this.stick(this.shownHere, this.onLine(this.chosen, at, along) || { at });
  }

  // Where a place is on a line that's cut into lanes, or null if it isn't near
  // it. `along` tells which pass is meant, in meters from the start.
  onLine(parts, at, along) {
    let best = Infinity, spot = null, s = 0;
    for (const { path, lane, bad } of parts) for (let i = 1; i < path.length; i++) {
      const from = path[i - 1], to = path[i], t = project(at, from, to), place = between(from, to, t), d = meters(from, to), away = meters(at, place);
      const off = away + (along === undefined ? 0 : Math.abs(s + d * t - along) / 20);
      if (away < NEAR && off < best && (!bad || away < 1)) { best = off; spot = { at: place, lane, from, to }; }
      s += d;
    }
    return spot;
  }

  // While `handler` is set, clicks go to it instead of choosing runs.
  pick(handler, cursor = "crosshair") {
    this.picking = handler;
    this.cursor = handler ? cursor : "";
    if (!this.dragging) this.map.getCanvas().style.cursor = this.cursor;
  }

  // The line being edited, as [{ path, kinds, levels }]. Stretches without
  // `kinds` aren't on the map's paths yet, and `bad` ones never will be.
  draft(parts) {
    this.drafted = sideBySide((parts || []).filter((p) => p.path?.length > 1));
    if (!this.dragging) this.letGo?.(); // the line may have moved from under the dot
    this.map.getSource("draft").setData(collection(this.drafted.flatMap((p) => byLevel(p, { lane: p.lane }))));
    this.map.getSource("draft-turns").setData(collection(turnsBack(this.drafted.flatMap((p, i) => p.path.slice(i ? 1 : 0))).map((t) => point(t.at, "", "turn", (Math.round((Math.atan2(t.x, t.y) * 4) / Math.PI) + 8) % 8))));
    if (this.held) {
      // What's being dragged stays on the line, not under the mouse.
      this.held.spot = this.onLine(this.drafted, this.held.at) || { at: this.held.at };
      this.stick(this.held.marker, this.held.spot);
    }
    this.showMiles();
  }

  // The spot on the line being edited that's under the mouse or finger, if any,
  // and how far along the line that is, in meters.
  draftAt(point, slack) {
    if (!this.map.queryRenderedFeatures([[point.x - slack, point.y - slack], [point.x + slack, point.y + slack]], { layers: ["draft-touch", "draft-touch-path"] }).length) return null;
    let best = Infinity, spot = null, along = 0;
    for (const { path, lane } of this.drafted) {
      const off = shift(lane, this.map.getZoom());
      let a = this.map.project([path[0][1], path[0][0]]);
      for (let i = 1; i < path.length; i++) {
        const b = this.map.project([path[i][1], path[i][0]]), dx = b.x - a.x, dy = b.y - a.y, long = Math.hypot(dx, dy) || 1, d = meters(path[i - 1], path[i]);
        const x = point.x - a.x + (off * dy) / long, y = point.y - a.y - (off * dx) / long; // as if the pass weren't moved aside
        const t = Math.max(0, Math.min(1, (x * dx + y * dy) / (long * long))), away = Math.hypot(t * dx - x, t * dy - y);
        if (away < best) { best = away; spot = [...between(path[i - 1], path[i], t), along + d * t]; }
        a = b; along += d;
      }
    }
    return spot;
  }

  // Lets people pull the line being edited out of shape, with a mouse or a
  // finger. A dot shows where they'd grab it. `drop` gets where they grabbed it
  // and where they let go. Returns a function that turns it off.
  pull({ drag, drop }) {
    const map = this.map, canvas = map.getCanvas();
    let from = null, last = null, dot = null, began = null;
    const show = (at) => {
      if (!at) { if (dot) this.unstick(dot); dot = null; return; }
      dot ||= this.pin(at, h("div", { className: "dot new" }));
      this.stick(dot, this.onLine(this.drafted, at, at[2]) || { at });
      if (last) this.held = { marker: dot, at };
    };
    this.letGo = () => show(null);
    const move = (event) => {
      if (event.points?.length > 1) return stop();
      if (!last && event.point.dist(began) < 4) return; // still just a click
      last = [event.lngLat.lat, event.lngLat.lng];
      show(last);
      drag(from, last);
    };
    const stop = () => {
      if (!from) return;
      const pulled = last && [from, last];
      map.off("mousemove", move); map.off("touchmove", move);
      from = last = null;
      this.dragging = false; this.held = null;
      show(null);
      canvas.style.cursor = this.cursor;
      if (pulled) { this.justDropped = Date.now(); drop(...pulled); }
    };
    // A point that's on top of the line is dragged instead of the line.
    const free = (event) => !this.dragging && event.originalEvent.target === canvas;
    const begin = (event) => {
      if (!free(event) || event.points?.length > 1 || event.originalEvent.button > 0 || event.originalEvent.ctrlKey) return;
      from = this.draftAt(event.point, event.points ? 10 : 0);
      if (!from) return;
      event.preventDefault(); // keeps the map still
      began = event.point;
      this.dragging = true;
      canvas.style.cursor = "grabbing";
      map.on("mousemove", move); map.on("touchmove", move);
    };
    const hint = (event) => {
      if (this.dragging) return;
      const spot = free(event) && this.draftAt(event.point, 0);
      show(spot);
      canvas.style.cursor = spot ? "grab" : this.cursor;
    };
    const leave = () => { if (!from) show(null); };
    map.on("mousedown", begin); map.on("touchstart", begin); map.on("mousemove", hint); map.on("mouseout", leave);
    addEventListener("mouseup", stop); addEventListener("touchend", stop); addEventListener("touchcancel", stop);
    return () => {
      map.off("mousedown", begin); map.off("touchstart", begin); map.off("mousemove", hint); map.off("mouseout", leave);
      removeEventListener("mouseup", stop); removeEventListener("touchend", stop); removeEventListener("touchcancel", stop);
      last = null; stop(); show(null); this.letGo = null;
    };
  }
}
