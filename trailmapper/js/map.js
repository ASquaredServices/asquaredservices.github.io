// The map: a quiet gray base where only the runs are green, with the chosen
// run drawn on top. Other trails turn green too when someone asks for them.

import * as maplibre from "../vendor/maplibre-gl.mjs";
import { CONFIG } from "../config.js";
import { h, icon } from "./util.js";
import { ICONS } from "./icons.js";

export const INK = {
  dark: {
    land: "#35373b", park: "#3d3f43", wood: "#3a3c40", wet: "#383c42", sand: "#403f3b", water: "#263b55", stream: "#30496a", building: "#404247",
    road: "#4a4d53", bigRoad: "#5f6269", highway: "#77715f", rail: "#51545a", footpath: "#5b5e65",
    path: "#62b980", palePath: "#5e7f6b", trail: "#3ee07f", street: "#ffb340", casing: "#1a1c1f",
    place: "#d8dade", faint: "#a0a4ab", waterName: "#86a6cb", pathName: "#94d0a9", halo: "#35373b", ends: "#ffffff", area: "#ffffff",
  },
  light: {
    land: "#e6e5e1", park: "#dddcd7", wood: "#d8d7d2", wet: "#dadcdd", sand: "#e4ded0", water: "#a8c1da", stream: "#a8c1da", building: "#d9d7d2",
    road: "#f3f2ef", bigRoad: "#fbfaf7", highway: "#dccfae", rail: "#c3c2be", footpath: "#cbc9c4",
    path: "#4d9f68", palePath: "#a9c4b0", trail: "#0f9a4a", street: "#d9730d", casing: "#ffffff",
    place: "#3b3d42", faint: "#74777d", waterName: "#4c6f95", pathName: "#3a7a50", halo: "#eceae6", ends: "#1f2124", area: "#1f2124",
  },
};

const grow = (...stops) => ["interpolate", ["exponential", 1.5], ["zoom"], ...stops];
const kind = (...names) => ["match", ["get", "class"], names, true, false];
const TRAIL = ["match", ["get", "subclass"], ["cycleway", "path", "bridleway"], true, false];
const ROUND = { "line-cap": "round", "line-join": "round" };
const PLACES = ["neighborhoods", "towns"];

// Every layer, for one set of colors. `others` turns the trails that aren't
// part of a run green. Without it they look like any other footpath.
function baseLayers(ink, others) {
  const base = (id, type, layer, extra) => ({ id, type, source: "base", "source-layer": layer, ...extra });
  const text = (size, color, more) => ({
    layout: { "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]], "text-font": ["Overpass"], "text-size": size, "text-max-width": 7, ...more },
    paint: { "text-color": color, "text-halo-color": ink.halo, "text-halo-width": 1.4 },
  });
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
    base("neighborhoods", "symbol", "place", { minzoom: 11.5, filter: kind("suburb", "neighbourhood", "quarter", "village"), ...text(grow(11.5, 11, 15, 14), ink.faint, { "text-padding": 6 }) }),
    base("towns", "symbol", "place", { minzoom: 8, maxzoom: 14.5, filter: kind("city", "town"), ...text(grow(9, 11, 13, 16), ink.place) }),
  ];
}

// The runs, drawn under the labels. With `faded`, they step back so that the
// chosen one stands out.
function runLayers(ink, others, faded) {
  const hover = ["boolean", ["feature-state", "hover"], false], one = ["get", "one"];
  const color = ["match", ["get", "ground"], "trail", ink.trail, "street", ink.street, ink.ends];
  const wide = (from, to) => grow(10, ["case", one, from, hover, from, from * 0.65], 15, ["case", one, to, hover, to, to * 0.65]);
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
    { id: "runs-edge", type: "line", source: "parts", layout: ROUND, paint: { "line-color": ink.casing, "line-width": wide(6, 11) } },
    { id: "runs-line", type: "line", source: "parts", layout: ROUND, paint: { "line-color": color, "line-width": wide(3.4, 6.5) } },
    { id: "draft-line", type: "line", source: "draft", filter: ["!=", ["get", "ground"], "rough"], layout: ROUND, paint: { "line-color": color, "line-width": 5 } },
    { id: "draft-rough", type: "line", source: "draft", filter: ["==", ["get", "ground"], "rough"], layout: ROUND, paint: { "line-color": ink.ends, "line-width": 3.5, "line-dasharray": [0.6, 1.8] } },
  ];
}

const topLayers = (ink) => [
  { id: "arrows", type: "symbol", source: "route", layout: { "symbol-placement": "line", "symbol-spacing": 130, "icon-image": "arrow", "icon-size": grow(10, 0.7, 15, 1.1), "icon-allow-overlap": true, "icon-ignore-placement": true } },
  { id: "runs-touch", type: "line", source: "runs", paint: { "line-width": 14, "line-opacity": 0 } },
  { id: "draft-touch", type: "line", source: "draft", paint: { "line-width": 22, "line-opacity": 0 } },
  { id: "ends-dot", type: "circle", source: "ends", paint: { "circle-radius": 6, "circle-color": ["match", ["get", "end"], "finish", ink.ends, ink.casing], "circle-stroke-width": 3, "circle-stroke-color": ["match", ["get", "end"], "finish", ink.casing, ink.ends] } },
  { id: "ends-name", type: "symbol", source: "ends", layout: { "text-field": ["get", "name"], "text-font": ["Overpass"], "text-size": 13, "text-anchor": "bottom", "text-offset": [0, -0.9], "text-allow-overlap": true }, paint: { "text-color": ink.ends, "text-halo-color": ink.halo, "text-halo-width": 2 } },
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

const collection = (features = []) => ({ type: "FeatureCollection", features });
const flip = (line) => line.map((p) => [p[1], p[0]]);
const feature = (geometry, properties, id) => ({ type: "Feature", id, geometry, properties });
const line = (path, properties, id) => feature({ type: "LineString", coordinates: flip(path) }, properties, id);

// A path cut wherever it moves between trail and street.
function byGround(path, kinds, properties, id) {
  if (!kinds?.length) return [line(path, { ...properties, ground: "rough" }, id)];
  const parts = [], trail = (i) => kinds[i] >= 2;
  for (let i = 0, j; i < kinds.length; i = j) {
    for (j = i; j < kinds.length && trail(j) === trail(i);) j++;
    parts.push(line(path.slice(i, j + 1), { ...properties, ground: trail(i) ? "trail" : "street" }, id));
  }
  return parts;
}

function circle([lat, lon], radius) {
  const ring = Array.from({ length: 65 }, (_, i) => [lon + (radius / 111320 / Math.cos((lat * Math.PI) / 180)) * Math.cos((i * Math.PI) / 32), lat + (radius / 110574) * Math.sin((i * Math.PI) / 32)]);
  return feature({ type: "Polygon", coordinates: [ring] }, {});
}

export class RunMap {
  constructor(container, { theme, others }, handlers) {
    this.theme = theme;
    this.others = others;
    this.faded = false;
    this.handlers = handlers;
    this.picking = null;
    this.map = new maplibre.Map({
      container, center: [-71.09, 42.365], zoom: 10.6, minZoom: 8, maxZoom: 18,
      style: {
        version: 8,
        sources: {
          base: {
            type: "vector", url: CONFIG.tiles,
            attribution: '<a href="https://openfreemap.org">OpenFreeMap</a> <a href="https://www.openmaptiles.org/">&copy; OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
          },
        },
        layers: baseLayers(INK[theme], others),
      },
      maxBounds: [[-72.2, 41.8], [-70.2, 43]], attributionControl: false, dragRotate: false, pitchWithRotate: false,
    });
    this.map.touchZoomRotate.disableRotation();
    this.map.addControl(new maplibre.AttributionControl({ compact: true }), "bottom-right");
    this.map.addControl(new maplibre.NavigationControl({ showCompass: false }), "bottom-right");
    this.map.addControl(this.switch(), "bottom-right");
    this.map.on("error", (event) => { if (!this.warned && /Failed to fetch|AJAXError|NetworkError/i.test(event.error?.message || "")) { this.warned = true; handlers.onStuck(); } });
    this.ready = new Promise((resolve) => {
      let began = false;
      const begin = () => { if (!began && this.map.style?._loaded) { began = true; this.addRuns(); resolve(); } };
      this.map.on("styledata", begin);
      this.map.on("load", begin);
    });
  }

  addRuns() {
    const map = this.map, ink = INK[this.theme];
    for (const id of ["trails", "runs", "area", "parts", "route", "ends", "draft"]) map.addSource(id, { type: "geojson", data: collection() });
    map.addImage("arrow", arrow(ink), { pixelRatio: 2 });
    for (const layer of runLayers(ink, this.others, false)) map.addLayer(layer, "water-names");
    for (const layer of topLayers(ink)) map.addLayer(layer);

    let over = null;
    map.on("mousemove", (event) => {
      if (this.picking || this.dragging) return;
      const place = this.placeAt(event.point), hit = place ? null : map.queryRenderedFeatures(event.point, { layers: ["runs-touch"] })[0], slug = hit?.properties.slug ?? null;
      map.getCanvas().style.cursor = slug || place ? "pointer" : "";
      if (slug || slug !== over) { over = slug; this.handlers.onHover(slug, event.point); }
    });
    map.on("mouseout", () => { over = null; this.handlers.onHover(null); });
    map.on("click", (event) => {
      const at = [event.lngLat.lat, event.lngLat.lng];
      if (this.picking) return this.picking(at);
      const place = this.placeAt(event.point);
      if (place) return this.handlers.onPlace(place);
      const box = [[event.point.x - 6, event.point.y - 6], [event.point.x + 6, event.point.y + 6]];
      this.handlers.onPick([...new Set(map.queryRenderedFeatures(box, { layers: ["runs-touch"] }).map((f) => f.properties.slug))]);
    });
  }

  // The neighborhood or town whose name is under a point on the screen.
  placeAt(point) {
    const found = this.map.queryRenderedFeatures(point, { layers: PLACES })[0];
    return found && { name: found.properties["name:en"] || found.properties.name, kind: found.properties.class, lat: found.geometry.coordinates[1], lon: found.geometry.coordinates[0] };
  }

  setTheme(theme) {
    this.theme = theme;
    if (this.map.hasImage("arrow")) this.map.updateImage("arrow", arrow(INK[theme]));
    this.paint();
  }

  paint() {
    const ink = INK[this.theme];
    for (const layer of [...baseLayers(ink, this.others), ...runLayers(ink, this.others, this.faded), ...topLayers(ink)]) {
      if (this.map.getLayer(layer.id)) for (const [name, value] of Object.entries(layer.paint || {})) this.map.setPaintProperty(layer.id, name, value);
    }
  }

  // The button above the zoom buttons that shows or hides other trails.
  switch() {
    const button = h("button", { type: "button", className: "others", onclick: () => { this.others = !this.others; name(); this.paint(); this.handlers.onOthers(this.others); } }, icon(ICONS.trails, 18));
    const name = () => { button.title = this.others ? "Hide other trails" : "Show other trails"; button.setAttribute("aria-label", "Other trails"); button.setAttribute("aria-pressed", String(this.others)); };
    name();
    const box = h("div", { className: "maplibregl-ctrl maplibregl-ctrl-group" }, button);
    return { onAdd: () => box, onRemove: () => box.remove() };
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
    const shown = chosen ? [chosen] : lit, key = shown.map((r) => r.slug + (r.flipped ? "<" : "") + r.path.length).join() + !!chosen;
    if (key !== this.shown) {
      this.shown = key;
      this.map.removeFeatureState({ source: "parts" });
      this.map.getSource("parts").setData(collection(shown.flatMap((r, i) => byGround(r.path, r.kindList, { slug: r.slug, one: !!chosen }, i))));
      this.map.getSource("route").setData(collection(chosen ? [line(chosen.path, {})] : []));
      const point = (p, name, end) => feature({ type: "Point", coordinates: [p[1], p[0]] }, { name, end });
      this.map.getSource("ends").setData(collection(!chosen ? [] : chosen.loop ? [point(chosen.path[0], "Start and finish", "start")]
        : [point(chosen.path[0], "Start", "start"), point(chosen.path[chosen.path.length - 1], "Finish", "finish")]));
    }
    shown.forEach((r, i) => this.map.setFeatureState({ source: "parts", id: i }, { hover: r.slug === hover }));
    this.runs.forEach((r, i) => this.map.setFeatureState({ source: "runs", id: i }, { hover: r.slug === hover }));
    if (faded !== this.faded) { this.faded = faded; this.paint(); }
  }

  // The part of the map a picked neighborhood covers.
  setArea(place) { this.map.getSource("area").setData(collection(place ? [circle([place.lat, place.lon], place.radius)] : [])); }

  fit(path, padding) {
    const box = new maplibre.LngLatBounds();
    for (const p of path) box.extend([p[1], p[0]]);
    this.map.fitBounds(box, { padding, maxZoom: 15.5, duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 700 });
  }

  pin(place, element, onDrag) {
    const marker = new maplibre.Marker({ element, draggable: !!onDrag }).setLngLat([place[1], place[0]]).addTo(this.map);
    if (onDrag) marker.on("dragend", () => { const at = marker.getLngLat(); onDrag([at.lat, at.lng]); });
    return marker;
  }

  // While `handler` is set, clicks go to it instead of choosing runs.
  pick(handler, cursor = "crosshair") {
    this.picking = handler;
    this.map.getCanvas().style.cursor = handler ? cursor : "";
  }

  // The line being edited. `parts` is [{ path, kinds }], without kinds for
  // stretches that aren't matched to trails yet.
  draft(parts) { this.map.getSource("draft").setData(collection((parts || []).filter((p) => p.path.length > 1).flatMap((p) => byGround(p.path, p.kinds, {})))); }

  // Lets people pull the line being edited out of shape, with a mouse or a
  // finger. `drop` gets where they grabbed it and where they let go.
  // Returns a function that turns it off.
  pull({ drag, drop }) {
    const map = this.map, canvas = map.getCanvas();
    const at = (event) => [event.lngLat.lat, event.lngLat.lng];
    const hit = (point, slack) => map.queryRenderedFeatures([[point.x - slack, point.y - slack], [point.x + slack, point.y + slack]], { layers: ["draft-touch"] }).length > 0;
    let from = null, last = null, dot = null;
    const move = (event) => {
      if (event.points?.length > 1) return stop();
      last = at(event);
      dot ||= this.pin(last, Object.assign(document.createElement("div"), { className: "dot new" }));
      dot.setLngLat([last[1], last[0]]);
      drag(from, last);
    };
    const stop = () => {
      map.off("mousemove", move); map.off("touchmove", move);
      dot?.remove();
      if (from && last) { this.justDropped = Date.now(); drop(from, last); }
      from = last = dot = null;
      this.dragging = false;
      canvas.style.cursor = this.picking ? "crosshair" : "";
    };
    const begin = (event) => {
      if (from || event.points?.length > 1 || event.originalEvent.button > 0 || !hit(event.point, event.points ? 10 : 0)) return;
      event.preventDefault(); // keeps the map still
      from = at(event);
      this.dragging = true;
      canvas.style.cursor = "grabbing";
      map.on("mousemove", move); map.on("touchmove", move);
    };
    const hint = (event) => { if (!this.dragging) canvas.style.cursor = hit(event.point, 0) ? "grab" : this.picking ? "crosshair" : ""; };
    map.on("mousedown", begin); map.on("touchstart", begin); map.on("mousemove", hint);
    addEventListener("mouseup", stop); addEventListener("touchend", stop); addEventListener("touchcancel", stop);
    return () => {
      map.off("mousedown", begin); map.off("touchstart", begin); map.off("mousemove", hint);
      removeEventListener("mouseup", stop); removeEventListener("touchend", stop); removeEventListener("touchcancel", stop);
      from = null; stop();
    };
  }
}
