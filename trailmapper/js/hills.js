// How high a run goes, from Terrain Tiles: small pictures whose colors are
// heights. They're only loaded for a run that's open.

import { CONFIG } from "../config.js";
import { h } from "./util.js";
import { meters, between } from "./osm.js";

const ZOOM = 13, SIZE = 256; // a pixel is about 14 meters
const STEP = 25; // how often to look along a route, in meters
const SMOOTH = 75; // heights are averaged this far each way, since the tiles are a bit rough
const REAL = 3; // a rise of less than this, in meters, doesn't count as climbing
const FEET = 3.28084, MILE = 1609.344;

const tiles = new Map();
function tile(x, y) {
  const key = x + "/" + y;
  if (!tiles.has(key)) {
    const loading = (async () => {
      const response = await fetch(CONFIG.heights.replace("{z}", ZOOM).replace("{x}", x).replace("{y}", y));
      if (!response.ok) throw new Error("answered " + response.status);
      const picture = await createImageBitmap(await response.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
      const pen = Object.assign(document.createElement("canvas"), { width: SIZE, height: SIZE }).getContext("2d", { willReadFrequently: true });
      pen.drawImage(picture, 0, 0);
      return pen.getImageData(0, 0, SIZE, SIZE).data;
    })();
    loading.catch(() => tiles.delete(key));
    tiles.set(key, loading);
  }
  return tiles.get(key);
}

async function pixel(x, y) {
  const data = await tile(Math.floor(x / SIZE), Math.floor(y / SIZE)), i = 4 * ((y % SIZE) * SIZE + (x % SIZE));
  return Math.max(0, data[i] * 256 + data[i + 1] + data[i + 2] / 256 - 32768); // the sea floor doesn't count
}

async function heightAt([lat, lon]) {
  const world = SIZE * 2 ** ZOOM, x = ((lon + 180) / 360) * world - 0.5, y = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * world - 0.5;
  const left = Math.floor(x), top = Math.floor(y), [a, b, c, d] = await Promise.all([pixel(left, top), pixel(left + 1, top), pixel(left, top + 1), pixel(left + 1, top + 1)]);
  const over = x - left, down = y - top;
  return (a * (1 - over) + b * over) * (1 - down) + (c * (1 - over) + d * over) * down;
}

// Meters climbed along a list of heights, without counting every bump.
export function climbed(heights) {
  let low = heights[0], high = heights[0], sum = 0;
  for (const now of heights) {
    if (now > high) high = now;
    else if (high - now >= REAL) { if (high - low >= REAL) sum += high - low; low = high = now; }
    if (high - low < REAL && now < low) low = high = now;
  }
  return sum + (high - low >= REAL ? high - low : 0);
}

// The heights along a path in feet, evenly spaced, with where each one is.
export async function profile(path) {
  const marks = [0];
  path.slice(1).forEach((p, i) => marks.push(marks[i] + meters(path[i], p)));
  const long = marks[marks.length - 1], count = Math.max(2, Math.round(long / STEP) + 1), spots = [];
  for (let n = 0, i = 1; n < count; n++) {
    const s = (long * n) / (count - 1);
    while (i < marks.length - 1 && marks[i] < s) i++;
    spots.push(between(path[i - 1], path[i], (s - marks[i - 1]) / (marks[i] - marks[i - 1] || 1)));
  }
  const raw = await Promise.all(spots.map(heightAt)), reach = Math.round(SMOOTH / STEP);
  const smooth = raw.map((_, i) => { const near = raw.slice(Math.max(0, i - reach), i + reach + 1); return near.reduce((a, b) => a + b, 0) / near.length; });
  return { spots, miles: long / MILE, feet: smooth.map((v) => v * FEET), climb: climbed(smooth) * FEET };
}

const WIDE = 340, TALL = 56, LEAST = 100; // the graph covers at least this many feet, so a flat run looks flat
const SVG = "http://www.w3.org/2000/svg";
const draw = (tag, attributes) => { const node = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v); return node; };

// The graph. `show` hears which place on the run is under the mouse or finger,
// and how far along it is, or null when the mouse leaves.
export function graph({ spots, miles, feet, climb }, show) {
  const low = Math.min(...feet), high = Math.max(...feet), range = Math.max(LEAST, high - low) * 1.06, last = feet.length - 1;
  const x = (i) => (i / last) * WIDE, y = (v) => TALL - ((v - low) / range) * (TALL - 4) - 1.5;
  const line = feet.map((v, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1)).join(""), round = (v) => Math.round(v).toLocaleString("en-US");
  const svg = draw("svg", { viewBox: `0 0 ${WIDE} ${TALL}`, preserveAspectRatio: "none", "aria-hidden": "true" });
  for (let mile = 1; mile < miles; mile++) svg.append(draw("path", { class: "tick", d: `M${((mile / miles) * WIDE).toFixed(1)} 0V${TALL}` }));
  svg.append(draw("path", { class: "ground", d: `${line}L${WIDE} ${TALL}L0 ${TALL}Z` }), draw("path", { class: "top", d: line }));
  const mark = h("i", { className: "here", hidden: true }), said = h("span", { className: "said" });
  const quiet = `${round(low)} to ${round(high)} ft`;
  said.textContent = quiet;
  const plot = h("div", { className: "plot" }, svg, mark);
  const move = (event) => {
    const box = plot.getBoundingClientRect(), i = Math.round(Math.max(0, Math.min(1, (event.clientX - box.x) / box.width)) * last);
    mark.hidden = false;
    mark.style.left = (100 * i) / last + "%"; mark.style.top = (100 * y(feet[i])) / TALL + "%";
    said.textContent = `Mile ${((miles * i) / last).toFixed(1)}, ${round(feet[i])} ft`;
    show(spots[i], (miles * MILE * i) / last);
  };
  const leave = () => { mark.hidden = true; said.textContent = quiet; show(null); };
  for (const type of ["pointerdown", "pointermove"]) plot.addEventListener(type, move);
  for (const type of ["pointerleave", "pointercancel"]) plot.addEventListener(type, leave);
  const up = Math.round(climb / 10) * 10; // it's only an estimate
  return h("figure", { className: "hills", role: "img", "aria-label": `Elevation: about ${round(up)} feet of climbing, from ${quiet.replace("ft", "feet")}` },
    h("figcaption", {}, h("span", {}, "Climbs"), h("b", {}, `${round(up)} ft`), said), plot);
}
