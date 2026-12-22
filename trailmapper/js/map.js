// The map: a dark base that plays down roads and brings out paths and parks,
// with the runs drawn on top.

import * as maplibre from "../vendor/maplibre-gl.mjs";
import { CONFIG } from "../config.js";

const INK = {
  land: "#0b1312", park: "#173526", wood: "#13301f", marsh: "#153229", sand: "#1d211a", water: "#10304a", stream: "#1b4a69",
  road: "#1c2827", bigRoad: "#273533", rail: "#2a3836", path: "#6cbf9a", footpath: "#45705d", building: "#101b19",
  place: "#8b9f98", faint: "#5e726b", waterName: "#5b93b3", halo: "#0b1312",
};
export const NATURE = [[0, "#ff9f43"], [35, "#f6c945"], [65, "#a8e05f"], [100, "#3fe0a0"]];
export const UNKNOWN = "#9aaca5";

export function natureColor(n) {
  if (n === null || n === undefined) return UNKNOWN;
  let i = 1;
  while (i < NATURE.length - 1 && n > NATURE[i][0]) i++;
  const [a, from] = NATURE[i - 1], [b, to] = NATURE[i], t = Math.max(0, Math.min(1, (n - a) / (b - a)));
  const channel = (c, k) => parseInt(c.slice(1 + 2 * k, 3 + 2 * k), 16);
  return "#" + [0, 1, 2].map((k) => Math.round(channel(from, k) * (1 - t) + channel(to, k) * t).toString(16).padStart(2, "0")).join("");
}

const grow = (...stops) => ["interpolate", ["exponential", 1.5], ["zoom"], ...stops];
const kind = (...names) => ["match", ["get", "class"], names, true, false];

const TRAIL = ["match", ["get", "subclass"], ["cycleway", "path", "bridleway"], true, false];

function baseStyle() {
  const base = (id, type, layer, extra) => ({ id, type, source: "base", "source-layer": layer, ...extra });
  const text = (size, color, more) => ({
    layout: { "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]], "text-font": ["Noto Sans Regular"], "text-size": size, "text-max-width": 7, ...more },
    paint: { "text-color": color, "text-halo-color": INK.halo, "text-halo-width": 1.4 },
  });
  return {
    version: 8,
    glyphs: CONFIG.glyphs,
    sources: {
      base: {
        type: "vector", url: CONFIG.tiles,
        attribution: '<a href="https://openfreemap.org">OpenFreeMap</a> <a href="https://www.openmaptiles.org/">&copy; OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      },
    },
    layers: [
      { id: "land", type: "background", paint: { "background-color": INK.land } },
      base("wood", "fill", "landcover", { filter: kind("wood"), paint: { "fill-color": INK.wood } }),
      base("grass", "fill", "landcover", { filter: kind("grass"), paint: { "fill-color": INK.park, "fill-opacity": 0.55 } }),
      base("marsh", "fill", "landcover", { filter: kind("wetland"), paint: { "fill-color": INK.marsh } }),
      base("sand", "fill", "landcover", { filter: kind("sand"), paint: { "fill-color": INK.sand } }),
      base("park", "fill", "park", { paint: { "fill-color": INK.park } }),
      base("cemetery", "fill", "landuse", { filter: kind("cemetery"), paint: { "fill-color": INK.park, "fill-opacity": 0.5 } }),
      base("water", "fill", "water", { filter: ["!=", ["get", "brunnel"], "tunnel"], paint: { "fill-color": INK.water } }),
      base("streams", "line", "waterway", { minzoom: 11, paint: { "line-color": INK.stream, "line-width": grow(11, 0.5, 16, 2.5) } }),
      base("buildings", "fill", "building", { minzoom: 14.5, paint: { "fill-color": INK.building } }),
      base("roads", "line", "transportation", {
        minzoom: 11.5, filter: kind("minor", "service", "tertiary"),
        paint: { "line-color": INK.road, "line-width": grow(11.5, 0.3, 14, 1.2, 18, 9) },
      }),
      base("big-roads", "line", "transportation", {
        minzoom: 8, filter: kind("secondary", "primary", "trunk", "motorway"),
        layout: { "line-cap": "round" }, paint: { "line-color": INK.bigRoad, "line-width": grow(8, 0.4, 13, 1.6, 18, 11) },
      }),
      base("rail", "line", "transportation", { minzoom: 11, filter: kind("rail", "transit"), paint: { "line-color": INK.rail, "line-width": grow(11, 0.5, 16, 1.6), "line-dasharray": [4, 2] } }),
      // Sidewalks and plazas stay faint, so real trails stand out.
      base("footpaths", "line", "transportation", {
        minzoom: 14, filter: ["all", kind("path"), ["!", TRAIL]],
        paint: { "line-color": INK.footpath, "line-width": grow(14, 0.5, 18, 2.5), "line-opacity": 0.8 },
      }),
      base("paths", "line", "transportation", {
        filter: ["any", kind("track"), ["all", kind("path"), TRAIL]],
        layout: { "line-cap": "round" }, paint: { "line-color": INK.path, "line-width": grow(12, 0.8, 15, 2.2, 18, 4), "line-opacity": 0.9 },
      }),
      base("water-names", "symbol", "water_name", { minzoom: 10, ...text(11, INK.waterName, { "text-letter-spacing": 0.08 }) }),
      base("river-names", "symbol", "waterway", { minzoom: 12, ...text(11, INK.waterName, { "symbol-placement": "line", "text-letter-spacing": 0.12 }) }),
      base("park-names", "symbol", "park", { minzoom: 12.5, filter: ["has", "name"], ...text(11, "#74b395") }),
      base("path-names", "symbol", "transportation_name", { minzoom: 13.5, filter: kind("path", "track"), ...text(11, "#7fb79d", { "symbol-placement": "line" }) }),
      base("road-names", "symbol", "transportation_name", { minzoom: 14.5, filter: kind("minor", "tertiary", "secondary", "primary", "trunk"), ...text(10.5, INK.faint, { "symbol-placement": "line" }) }),
      base("neighborhoods", "symbol", "place", { minzoom: 12, filter: kind("suburb", "neighbourhood", "quarter", "village"), ...text(11, INK.faint, { "text-letter-spacing": 0.06 }) }),
      base("towns", "symbol", "place", { minzoom: 8, maxzoom: 14.5, filter: kind("city", "town"), ...text(grow(9, 11, 13, 15), INK.place) }),
    ],
  };
}

const empty = { type: "FeatureCollection", features: [] };
const flip = (line) => line.map((p) => [p[1], p[0]]);
const feature = (geometry, properties, id) => ({ type: "Feature", id, geometry, properties });

export class RunMap {
  constructor(container, { onPick, onHover, onStuck }) {
    this.map = new maplibre.Map({
      container, style: baseStyle(), center: [-71.09, 42.365], zoom: 10.6, minZoom: 8, maxZoom: 18,
      maxBounds: [[-72.2, 41.8], [-70.2, 43]], attributionControl: false, dragRotate: false, pitchWithRotate: false,
    });
    this.map.touchZoomRotate.disableRotation();
    this.map.addControl(new maplibre.AttributionControl({ compact: true }), "bottom-right");
    this.map.addControl(new maplibre.NavigationControl({ showCompass: false }), "bottom-right");
    this.map.on("error", (event) => { if (!this.warned && /Failed to fetch|AJAXError|NetworkError/i.test(event.error?.message || "")) { this.warned = true; onStuck(); } });
    this.handlers = { onPick, onHover };
    this.picking = null;
    this.ready = new Promise((resolve) => {
      let began = false;
      const begin = () => { if (!began && this.map.style?._loaded) { began = true; this.addRuns(); resolve(); } };
      this.map.on("styledata", begin);
      this.map.on("load", begin);
    });
  }

  addRuns() {
    const map = this.map, chosen = ["boolean", ["feature-state", "chosen"], false], hover = ["boolean", ["feature-state", "hover"], false], quiet = ["boolean", ["feature-state", "quiet"], false];
    for (const id of ["runs", "parts", "ends", "draft", "draft-points"]) map.addSource(id, { type: "geojson", data: empty });
    const round = { "line-cap": "round", "line-join": "round" };
    map.addLayer({ id: "runs-glow", type: "line", source: "runs", layout: round, paint: { "line-color": ["get", "color"], "line-width": grow(10, 7, 15, 18), "line-blur": grow(10, 6, 15, 14), "line-opacity": ["case", quiet, 0, hover, 0.45, 0.2] } }, "water-names");
    map.addLayer({ id: "runs-line", type: "line", source: "runs", filter: ["!", ["get", "rough"]], layout: round, paint: { "line-color": ["get", "color"], "line-width": grow(10, 2, 15, 5), "line-opacity": ["case", chosen, 0, quiet, 0.16, 1] } }, "water-names");
    map.addLayer({ id: "runs-rough", type: "line", source: "runs", filter: ["get", "rough"], layout: round, paint: { "line-color": ["get", "color"], "line-width": grow(10, 2, 15, 4), "line-dasharray": [0.6, 1.8], "line-opacity": ["case", chosen, 0, quiet, 0.16, 1] } }, "water-names");
    map.addLayer({ id: "chosen-edge", type: "line", source: "parts", layout: round, paint: { "line-color": "#f4fff9", "line-width": grow(10, 5.5, 15, 11) } }, "water-names");
    map.addLayer({ id: "chosen-line", type: "line", source: "parts", layout: round, paint: { "line-color": ["get", "color"], "line-width": grow(10, 3, 15, 6.5) } }, "water-names");
    map.addLayer({ id: "runs-touch", type: "line", source: "runs", paint: { "line-width": 18, "line-opacity": 0 } });
    map.addLayer({ id: "ends-dot", type: "circle", source: "ends", paint: { "circle-radius": 6, "circle-color": ["get", "color"], "circle-stroke-width": 2.5, "circle-stroke-color": "#f4fff9" } });
    map.addLayer({ id: "ends-name", type: "symbol", source: "ends", layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": 12, "text-anchor": "bottom", "text-offset": [0, -0.9] }, paint: { "text-color": "#f4fff9", "text-halo-color": INK.halo, "text-halo-width": 1.6 } });
    map.addLayer({ id: "draft-line", type: "line", source: "draft", layout: round, paint: { "line-color": ["get", "color"], "line-width": 4, "line-dasharray": ["case", ["get", "rough"], ["literal", [0.6, 1.8]], ["literal", [1, 0]]] } });

    let over = null;
    map.on("mousemove", (event) => {
      if (this.picking) return;
      const hit = map.queryRenderedFeatures(event.point, { layers: ["runs-touch"] })[0], slug = hit?.properties.slug ?? null;
      map.getCanvas().style.cursor = slug ? "pointer" : "";
      if (slug !== over) { over = slug; this.handlers.onHover(slug, event.point); } else if (slug) this.handlers.onHover(slug, event.point);
    });
    map.on("mouseout", () => { over = null; this.handlers.onHover(null); });
    map.on("click", (event) => {
      const place = [event.lngLat.lat, event.lngLat.lng];
      if (this.picking) return this.picking(place);
      const box = [[event.point.x - 6, event.point.y - 6], [event.point.x + 6, event.point.y + 6]];
      const slugs = [...new Set(map.queryRenderedFeatures(box, { layers: ["runs-touch"] }).map((f) => f.properties.slug))];
      this.handlers.onPick(slugs);
    });
  }

  // The background map leaves paths out below zoom 13, so longer trails come
  // from data/trails.json until then.
  addTrails(lines) {
    this.map.addSource("trails", { type: "geojson", data: feature({ type: "MultiLineString", coordinates: lines.map(flip) }, {}) });
    this.map.addLayer({ id: "trails", type: "line", source: "trails", maxzoom: 13, layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": INK.path, "line-width": grow(9, 0.7, 13, 1.5), "line-opacity": 0.6 } }, "runs-glow");
  }

  setRuns(runs) {
    this.slugs = runs.map((r) => r.slug);
    this.map.getSource("runs").setData({
      type: "FeatureCollection",
      features: runs.map((r, i) => feature({ type: "LineString", coordinates: flip(r.path) }, { slug: r.slug, color: natureColor(r.natureness), rough: r.rough }, i)),
    });
  }

  // Which runs to dim, light up and pick out.
  mark({ chosen, hover, shown }) {
    if (!this.slugs) return;
    this.slugs.forEach((slug, i) => this.map.setFeatureState({ source: "runs", id: i }, {
      chosen: slug === chosen?.slug, hover: slug === hover, quiet: chosen ? slug !== chosen.slug : shown ? !shown.has(slug) : false,
    }));
    const parts = [], ends = [];
    if (chosen?.path) {
      const kinds = chosen.kindList;
      if (kinds.length) {
        for (let i = 0, j; i < kinds.length; i = j) {
          j = i;
          while (j < kinds.length && kinds[j] === kinds[i]) j++;
          parts.push(feature({ type: "LineString", coordinates: flip(chosen.path.slice(i, j + 1)) }, { color: natureColor([0, 45, 72, 100][kinds[i]]) }));
        }
      } else parts.push(feature({ type: "LineString", coordinates: flip(chosen.path) }, { color: natureColor(chosen.natureness) }));
      const point = (p, name, color) => feature({ type: "Point", coordinates: [p[1], p[0]] }, { name, color });
      const first = chosen.path[0], last = chosen.path[chosen.path.length - 1];
      if (chosen.loop) ends.push(point(first, "Start and finish", "#0b1312"));
      else ends.push(point(first, "Start", "#3fe0a0"), point(last, "Finish", "#ff6b57"));
    }
    this.map.getSource("parts").setData({ type: "FeatureCollection", features: parts });
    this.map.getSource("ends").setData({ type: "FeatureCollection", features: ends });
  }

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
  pick(handler) {
    this.picking = handler;
    this.map.getCanvas().style.cursor = handler ? "crosshair" : "";
  }

  draft(path, rough = true, color = "#f4fff9") {
    this.map.getSource("draft").setData(path && path.length > 1 ? { type: "FeatureCollection", features: [feature({ type: "LineString", coordinates: flip(path) }, { rough, color })] } : empty);
  }
}
