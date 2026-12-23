// Adding a run, fixing a route, and getting the result onto the site.

import { CONFIG } from "../config.js";
import { h, fill, icon, slugify } from "./util.js";
import { Busy, meters, load, simplify, encodeLine, packKinds } from "./osm.js";
import { Network, REACH } from "./paths.js";
import { settle, steady, SHORTEST } from "./nature.js";
import { saveLocal, localEdits, sidePadding } from "./app.js";
import { ICONS } from "./icons.js";
import { PROS, CONS } from "./tags.js";

const ORDER = ["name", "area", "start", "finish", "done", "status", "alert", "check", "miles", "natureness", "onTrail", "inGreen", "trees", "highway", "paved", "lights", "pros", "cons", "notes", "points", "line", "kinds", "levels"];
const MEASURED = ["miles", "natureness", "onTrail", "inGreen", "trees", "highway", "paved", "lights"];

// The text of a run's file, laid out so it's easy to edit by hand.
export function runFile(run) {
  const lines = ORDER.filter((k) => run[k] !== undefined && run[k] !== null && run[k] !== "").map((k) => {
    const value = k === "pros" || k === "cons" ? (run[k].length ? "[\n" + run[k].map((v) => "    " + JSON.stringify(v)).join(",\n") + "\n  ]" : "[]") : JSON.stringify(run[k]);
    return `  ${JSON.stringify(k)}: ${value}`;
  });
  return "{\n" + lines.join(",\n") + "\n}\n";
}

const length = (path) => path.slice(1).reduce((sum, p, i) => sum + meters(path[i], p), 0) / 1609.344;

// ----------------------------------------------------------- The route
//
// A route is a list of points with a leg between each pair. A leg is null
// until it's found on the map. Then it has its `path`, with the `kinds` and
// `levels` of each stretch. Moving a point only clears the legs next to it, so
// the rest of the route stays as it was.

const CLOSE = { gap: 80, reach: 25, pull: 4 }; // for lines that already follow the map
const RECORDED = { gap: 160, reach: 45, pull: 15 }; // for GPX files
const NEAR_LOOP = 150; // ends closer than this, in meters, make the run a loop

export class Route {
  constructor(points = [], legs = []) { this.points = points; this.legs = legs; }

  static from(run) {
    if (!run?.path) return new Route();
    if (run.kindList.length) return Route.along(run.path, { kinds: run.kindList, levels: run.levelList });
    if (run.path.length > 40) return Route.along(run.path, { fit: RECORDED });
    return new Route(run.path.map((p) => ({ at: p })), Array(run.path.length - 1).fill(null));
  }

  static along(path, leg) { return new Route([{ at: path[0] }, { at: path[path.length - 1] }], [{ path, ...leg }]); }

  copy() { return new Route(this.points.map((p) => ({ ...p })), [...this.legs]); }

  parts() { return this.legs.map((leg, i) => leg || { path: [this.points[i].at, this.points[i + 1].at] }); }

  // The parts as they're drawn: a color carries on past the points between
  // legs, instead of changing for just a few steps.
  drawn() {
    const out = [];
    for (const part of this.parts()) {
      const last = out[out.length - 1];
      if (part.levels && last?.levels) out[out.length - 1] = { path: [...last.path, ...part.path.slice(1)], kinds: [...last.kinds, ...part.kinds], levels: [...last.levels, ...part.levels] };
      else out.push(part);
    }
    return out.map((p) => (p.levels ? { ...p, levels: steady(p.levels, gaps(p.path), SHORTEST) } : p));
  }

  path() { return this.parts().flatMap((p, i) => (i ? p.path.slice(1) : p.path)); }

  get found() { return this.legs.length > 0 && this.legs.every((l) => l && !l.fit && !l.bad); }

  get bad() { return this.legs.some((l) => l?.bad) || (this.legs.length === 0 && this.points.some((p) => p.lost)); }

  get loop() { return this.legs.length > 1 && meters(this.points[0].at, this.points[this.points.length - 1].at) < 1 || (this.legs.length === 1 && this.legs[0]?.path.length > 3 && meters(this.points[0].at, this.points[1].at) < 1); }

  // Keeps the far part of a leg and frees the `reach` meters next to point `i`,
  // so that the leg can bend there. Legs that only join two points are found
  // again from scratch.
  free(i, side, reach) {
    const k = side < 0 ? i - 1 : i, leg = this.legs[k];
    if (!leg) return 0;
    const cut = leg.joins || leg.bad ? null : cutLeg(leg, side < 0 ? length(leg.path) * 1609.344 - reach : reach);
    if (!cut) { this.legs[k] = null; return 0; }
    this.points.splice(k + 1, 0, { at: cut.at, soft: true });
    this.legs.splice(k, 1, side < 0 ? cut.before : null, side < 0 ? null : cut.after);
    return side < 0 ? 1 : 0;
  }

  move(i, to) {
    const reach = Math.min(600, Math.max(150, meters(this.points[i].at, to))), last = this.points.length - 1;
    // A loop starts and ends at one point, so both ends move together.
    if (this.loop && (i === 0 || i === last)) {
      if (this.legs.length === 1) this.split();
      this.free(this.points.length - 1, -1, reach);
      this.free(0, 1, reach);
      this.points[0] = { at: to };
      this.points[this.points.length - 1] = { at: to };
      return;
    }
    if (i < this.legs.length) this.free(i, 1, reach);
    if (i > 0) i += this.free(i, -1, reach);
    this.points[i] = { at: to };
  }

  // Cuts a route with one leg in half.
  split() {
    const cut = cutLeg(this.legs[0], length(this.legs[0].path) * 805);
    if (!cut) return;
    this.points.splice(1, 0, { at: cut.at, soft: true });
    this.legs.splice(0, 1, cut.before, cut.after);
  }

  // Adds a point by pulling the line at `from` over to `to`.
  pull(from, to) {
    let best = Infinity, where = null;
    this.parts().forEach((part, i) => {
      let along = 0;
      for (let k = 1; k < part.path.length; k++) {
        const a = part.path[k - 1], b = part.path[k], d = meters(a, b), t = project(from, a, b);
        const away = meters(from, between(a, b, t));
        if (away < best) { best = away; where = [i, along + d * t]; }
        along += d;
      }
    });
    if (!where) return;
    const [i, along] = where, leg = this.legs[i];
    if (!leg || leg.bad) { this.points.splice(i + 1, 0, { at: to }); this.legs.splice(i, 1, null, null); return; }
    const cut = cutLeg(leg, along);
    if (!cut) return this.move(along < length(leg.path) * 805 ? i : i + 1, to);
    this.points.splice(i + 1, 0, { at: cut.at });
    this.legs.splice(i, 1, cut.before, cut.after);
    this.move(i + 1, to);
  }

  remove(i) {
    const last = this.points.length - 1;
    if (this.loop && (i === 0 || i === last) && last > 2) {
      this.points.shift(); this.legs.shift();
      this.points[last - 1] = { at: this.points[0].at };
      this.legs[last - 2] = null;
    } else if (i === 0) { this.points.shift(); this.legs.shift(); }
    else if (i === last) { this.points.pop(); this.legs.pop(); }
    else { this.points.splice(i, 1); this.legs.splice(i - 1, 2, null); }
  }

  add(at) { if (this.points.length) this.legs.push(null); this.points.push({ at }); }

  // Joins the ends of a route that nearly meet.
  close() {
    const gap = this.points.length > 1 ? meters(this.points[0].at, this.points[this.points.length - 1].at) : 0;
    if (gap < 1 || gap > NEAR_LOOP || length(this.path()) < 0.6) return false;
    this.add([...this.points[0].at]);
    return true;
  }

  // The stretches of map needed to find the missing legs.
  missing() {
    if (!this.legs.length) return [this.points.map((p) => p.at)];
    return this.legs.flatMap((leg, i) => (!leg || leg.bad ? [[this.points[i].at, this.points[i + 1].at]] : leg.fit ? [leg.path] : []));
  }

  // Finds every missing leg on the map's paths and streets. A point close to a
  // path moves onto it. One that's too far from everything stays where it is,
  // and the legs that lead to it are marked `bad`.
  solve(net) {
    if (!this.missing().flat().every(net.covers, net)) return false;
    this.legs.forEach((leg, i) => {
      if (leg?.bad) this.legs[i] = null;
      if (!leg?.fit) return;
      // A recording is followed closely, wherever it went.
      const { steps } = net.follow(leg.path, leg.fit);
      this.legs[i] = steps.length ? legOf(net, steps) : null;
    });
    const loop = this.loop;
    this.points.forEach((p, i) => { p.lost = !this.legs[i] && !this.legs[i - 1] && net.near(p.at) === null; });
    this.legs.forEach((leg, i) => { if (!leg && (this.points[i].lost || this.points[i + 1].lost)) this.legs[i] = { bad: true }; });
    const home = loop && !this.points[0].lost ? this.node(net, 0) ?? this.node(net, this.points.length - 1) ?? net.near(this.points[0].at) : null;
    for (let i = 0; i < this.legs.length; i++) {
      if (this.legs[i]) continue;
      let j = i;
      while (j < this.legs.length && !this.legs[j]) j++;
      i = this.join(net, i, j, home) - 1;
    }
    if (!this.legs.length && this.points.length > 1) this.points.length = 1;
    // Points sit on the line, now that it's known.
    this.points.forEach((p, i) => {
      const before = this.legs[i - 1], after = this.legs[i];
      if (before && !before.bad) p.at = before.path[before.path.length - 1];
      else if (after && !after.bad) p.at = after.path[0];
      else if (!p.lost) { const n = net.near(p.at); if (n !== null) p.at = net.graph.nodes[n]; }
    });
    this.legs.forEach((leg, i) => { if (leg.bad) this.legs[i] = { bad: true, path: [this.points[i].at, this.points[i + 1].at] }; });
    return true;
  }

  // The corner where a leg that's already known meets point `i`.
  node(net, i) {
    const known = [this.legs[i - 1], this.legs[i]].some((l) => l && !l.bad);
    return known ? net.near(this.points[i].at, 150) : null;
  }

  // Fills in legs `i` to `j`. Returns where the ones after them now start.
  join(net, i, j, home) {
    const last = this.points.length - 1, spots = this.points.slice(i, j + 1).map((p) => p.at);
    const first = this.node(net, i) ?? (i === 0 ? home : null), final = this.node(net, j) ?? (j === last ? home : null);
    const find = (from, to, start, end) => net.follow(spots.slice(from, to + 1), { loose: true, reach: REACH, pull: 3.5, fussy: 1, from: start, to: end }).steps;
    let steps;
    try { steps = find(0, j - i, first, final); } catch {
      // Some of these can't be reached from the others. Find out which.
      steps = [];
      let at = first;
      for (let k = 0; k < j - i; k++) {
        try { const some = find(k, k + 1, at, k === j - i - 1 ? final : null); some.forEach((s) => { s[4] = k; }); steps.push(...some); at = some.at(-1)?.[1] ?? at; }
        catch { this.legs[i + k] = { bad: true }; at = null; }
      }
    }
    for (let k = i, n = 0; k < j; k++, n++) {
      if (this.legs[k]) continue;
      const own = steps.filter((s) => s[4] === n);
      if (own.length) {
        const leg = legOf(net, own);
        if (k === i && this.node(net, i) !== null) meet(leg, this.points[i].at, false);
        if (k === j - 1 && this.node(net, j) !== null) meet(leg, this.points[j].at, true);
        this.legs[k] = { ...leg, joins: true };
      } else { // two points on one corner
        this.points.splice(k + 1 < this.points.length - 1 ? k + 1 : k, 1);
        this.legs.splice(k, 1);
        k--; j--;
      }
    }
    return j;
  }
}

function legOf(net, steps) {
  const ground = steps.map((s) => net.ground(s));
  const levels = settle(ground.map((g) => g.level), steps.map((s) => s[2]), ground.map((g) => (g.trail ? "trail" : "street")));
  return { path: [net.graph.nodes[steps[0][0]], ...steps.map((s) => net.graph.nodes[s[1]])], kinds: ground.map((g) => (g.trail ? 2 : 0)), levels };
}

// Makes a leg start or end exactly at `at`, where the next leg takes over. When
// `at` is part way along the first stretch, the corner before it isn't needed.
function meet(leg, at, end) {
  const { path, kinds, levels } = leg, [one, two] = end ? [path[path.length - 1], path[path.length - 2]] : [path[0], path[1]];
  if (meters(one, at) < 0.5) { path[end ? path.length - 1 : 0] = at; return; }
  const t = project(at, one, two);
  if (t > 0 && meters(at, between(one, two, t)) < 4) { path[end ? path.length - 1 : 0] = at; return; }
  if (end) { path.push(at); kinds.push(kinds[kinds.length - 1]); levels.push(levels[levels.length - 1]); }
  else { path.unshift(at); kinds.unshift(kinds[0]); levels.unshift(levels[0]); }
}

const gaps = (path) => path.slice(1).map((p, i) => meters(path[i], p));

const between = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

const project = (p, a, b) => {
  const k = Math.cos((a[0] * Math.PI) / 180), dy = b[0] - a[0], dx = (b[1] - a[1]) * k;
  return Math.max(0, Math.min(1, ((p[0] - a[0]) * dy + (p[1] - a[1]) * k * dx) / (dy * dy + dx * dx || 1)));
};

// Splits a leg `along` meters from its start, or returns null when that's too
// close to an end to be worth it.
function cutLeg(leg, along) {
  const { path, kinds, levels, fit } = leg;
  if (along < 20 || along > length(path) * 1609.344 - 20) return null;
  let done = 0;
  for (let k = 1; k < path.length; k++) {
    const d = meters(path[k - 1], path[k]);
    if (done + d < along) { done += d; continue; }
    // Cut at a corner if there's one close by.
    if (d < 25 && k < path.length - 1) {
      return { at: path[k], before: { path: path.slice(0, k + 1), kinds: kinds?.slice(0, k), levels: levels?.slice(0, k), fit }, after: { path: path.slice(k), kinds: kinds?.slice(k), levels: levels?.slice(k), fit } };
    }
    const at = between(path[k - 1], path[k], (along - done) / (d || 1));
    return { at, before: { path: [...path.slice(0, k), at], kinds: kinds?.slice(0, k), levels: levels?.slice(0, k), fit }, after: { path: [at, ...path.slice(k)], kinds: kinds?.slice(k - 1), levels: levels?.slice(k - 1), fit } };
  }
  return null;
}

// ------------------------------------------------------------- Scoring
//
// Scores need the detailed map, which is slow and often full. So they're worked
// out in the background, and a run can be saved before they're in.

let network = null, detail = null;

async function scoreLine(path, say) {
  if (!detail || !path.every(detail.covers)) detail = await load(path, length(path) > 7 ? 250 : 350, say);
  return detail.measure(detail.follow(path, CLOSE).steps);
}

const measured = (from) => Object.fromEntries(MEASURED.map((k) => [k, from[k]]));
const drawn = ({ line, kinds, levels }) => ({ line: encodeLine(line), kinds: packKinds(kinds), levels: packKinds(levels) });

// ---------------------------------------------------------- The editor

export function openEditor({ card, map, run, taken, done }) {
  network ||= new Network();
  let route = Route.from(run), scores = null, waiting = "", busy = "", problem = "", pins = [], past = [], untouched = !!run?.kindList.length, closed = false, saved = null, letGo = null, turn = 0;

  const text = (key, label, props = {}) => h("label", {}, h("span", {}, label), h(props.rows ? "textarea" : "input", { name: key, value: run?.[key] ?? "", autocomplete: "off", ...props }));
  const chosen = { pros: new Set(run?.pros), cons: new Set(run?.cons) };
  const chips = (key, label, pictures) => h("fieldset", { className: "chips " + key }, h("legend", {}, label), [...new Set([...Object.keys(pictures), ...chosen[key]])].map((t) =>
    h("button", { type: "button", "aria-pressed": String(chosen[key].has(t)), onclick: (e) => { if (!chosen[key].delete(t)) chosen[key].add(t); e.currentTarget.setAttribute("aria-pressed", String(chosen[key].has(t))); } }, icon(pictures[t] || ICONS.plus, 14), t)));

  const status = h("div", { className: "route" });
  const ends = h("div", { className: "pair" }, text("start", "Start"), text("finish", "Finish")); // a loop's depend on where home is
  const submit = h("button", { type: "submit", className: "main" }, icon(ICONS.check, 16), "Save");
  const form = h("form", { onsubmit: save },
    status,
    text("name", "Name", { required: true }),
    text("area", "Where it is"),
    ends,
    text("notes", "Description", { rows: 3 }),
    chips("pros", "Pros", PROS), chips("cons", "Cons", CONS),
    text("alert", "Heads-up, like a closed path"),
    h("label", { className: "switch" }, h("input", { type: "checkbox", name: "done", checked: !!run?.done }), h("span", {}, "Done this run")),
    h("div", { className: "bar" }, h("button", { type: "button", onclick: () => close() }, "Cancel"), submit));
  card.dataset.slug = "";
  fill(card, h("header", {}, h("h2", {}, run ? run.name : "Add a run"), h("button", { type: "button", className: "quiet", "aria-label": "Close", onclick: () => close() }, icon(ICONS.close))), form);
  card.scrollTop = 0;

  // Makes a change to the route, and keeps the old one for Undo.
  function change(edit) {
    past.push({ route: route.copy(), untouched, scores });
    route = route.copy();
    edit(route);
    untouched = false; scores = null;
    settle();
  }

  function undo() {
    ({ route, untouched, scores } = past.pop());
    settle();
  }

  // Puts the route on real paths, then has it scored.
  async function settle() {
    const mine = ++turn;
    busy = ""; problem = "";
    if (!untouched && !route.found && route.points.length) {
      try {
        if (!route.solve(network)) {
          busy = "Finding the way"; show();
          await Promise.all(route.missing().map((line) => network.cover(line)));
          if (closed || mine !== turn) return;
          route.solve(network);
        }
      } catch (error) {
        if (closed || mine !== turn) return;
        problem = /too far apart/.test(error.message) ? error.message + "." : "The map isn't loading. Check your connection and try again.";
      }
      busy = "";
    }
    show();
    score();
  }

  // Asks for scores once the route has been left alone for a moment. Only the
  // latest route counts, and it's updated even after it was saved.
  let timer = null, wanted = null, working = false;
  function score(wait = 1200) {
    clearTimeout(timer);
    wanted = null; waiting = "";
    if (scores || !route.found || (untouched && run.natureness !== null)) return;
    waiting = "Scoring"; show();
    timer = setTimeout(async () => {
      wanted = route.path();
      if (working) return;
      working = true;
      while (wanted) {
        const path = wanted;
        let found = null;
        try { found = await scoreLine(path, () => {}); } catch (error) { if (!(error instanceof Busy)) console.warn("No scores:", error.message); }
        if (wanted !== path) continue;
        wanted = null; waiting = found ? "" : "The scoring service is busy. You can save now, and it's scored next time you open Edit.";
        if (found && saved) rescore(saved, path, found);
        else if (!closed) { scores = found; show(); }
      }
      working = false;
    }, wait);
  }

  function draw() {
    pins.forEach((p) => p.remove());
    const loop = route.loop, last = route.points.length - 1;
    pins = route.points.slice(0, loop ? last : undefined).map((p, i) => {
      const end = p.lost ? " lost" : i === 0 ? (loop ? " loop" : " first") : i === last ? " last" : p.soft ? " soft" : "";
      const dot = h("div", { className: "dot" + end, title: p.lost ? "Too far from any path. Drag it closer, or double-click to remove it." : "Drag to move. Double-click to remove." });
      dot.addEventListener("dblclick", (e) => { e.stopPropagation(); if (route.points.length > 2 || !route.legs[0] || route.bad) change((r) => r.remove(i)); });
      dot.addEventListener("click", (e) => e.stopPropagation());
      return map.pin(p.at, dot, (to) => change((r) => r.move(i, to)), (to) => preview((r) => r.move(i, to)));
    });
    map.draft(scores ? [{ path: scores.line, kinds: scores.kinds, levels: scores.levels }] : route.drawn());
  }

  // Shows where the route would go while a point is still being dragged.
  let next = null;
  function preview(edit) {
    if (!next) requestAnimationFrame(() => {
      const bent = route.copy(), latest = next;
      next = null;
      if (closed || !latest) return;
      latest(bent);
      try { if (!bent.solve(network)) for (const line of bent.missing()) network.cover(line).catch(() => {}); } catch { /* shown when it's dropped */ }
      map.draft(bent.drawn());
    });
    next = edit;
  }

  function show() {
    draw();
    const path = route.path(), many = route.points.length > 1, gap = many ? meters(route.points[0].at, route.points.at(-1).at) : 0;
    const numbers = scores || (untouched && run.miles ? run : null), miles = numbers?.miles ?? (route.found ? length(path) : null);
    const figure = (picture, value, label) => h("span", { title: label }, icon(picture, 16), h("b", {}, value));
    submit.disabled = route.bad || !!busy;
    ends.hidden = route.loop;
    fill(status,
      busy ? h("p", { className: "busy" }, busy)
        : miles !== null && h("p", { className: "figures" }, figure(ICONS.length, miles.toFixed(1) + " mi", "Length"),
          numbers && numbers.natureness !== null ? figure(ICONS.leaf, String(numbers.natureness), "Natureness") : waiting === "Scoring" && h("span", { className: "busy" }, waiting)),
      problem && [h("p", { className: "bad" }, problem), h("button", { type: "button", onclick: settle }, "Try again")],
      route.bad && h("p", { className: "bad" }, "The red part can't be reached on foot. Move or remove its point to save."),
      waiting && waiting !== "Scoring" && h("p", { className: "hint" }, waiting),
      !busy && !many && h("p", {}, "Click along the route on the map, or open a GPX file."),
      many && h("p", { className: "hint" }, `Drag the line anywhere to add a point. ${matchMedia("(pointer: coarse)").matches ? "Double-tap" : "Double-click"} a point to remove it.`),
      h("div", { className: "bar" },
        past.length > 0 && h("button", { type: "button", onclick: undo }, icon(ICONS.undo, 16), "Undo"),
        !busy && gap > 1 && (route.points.length > 2 || gap < NEAR_LOOP) && !run?.kindList.length && h("button", { type: "button", onclick: () => change((r) => r.add([...r.points[0].at])) }, icon(ICONS.loop, 16), "Close loop"),
        !busy && route.points.length > 0 && h("button", { type: "button", onclick: () => change((r) => { r.points = []; r.legs = []; }) }, icon(ICONS.trash, 16), "Clear"),
        !busy && !many && h("label", { className: "file" }, icon(ICONS.file, 16), "GPX file", h("input", { type: "file", accept: ".gpx,application/gpx+xml", onchange: importGPX }))));
  }

  // A click carries the route on from its last point.
  function add(place) {
    if (Date.now() - (map.justDropped || 0) < 300 || untouched || route.loop) return;
    change((r) => r.add(place));
  }

  async function importGPX(event) {
    const file = event.target.files[0];
    if (!file) return;
    const doc = new DOMParser().parseFromString(await file.text(), "application/xml");
    const found = [...doc.getElementsByTagName("trkpt"), ...doc.getElementsByTagName("rtept")].map((p) => [+p.getAttribute("lat"), +p.getAttribute("lon")]).filter((p) => p.every(Number.isFinite) && p[0]);
    if (found.length < 2) { problem = "That file has no route in it."; return show(); }
    const line = simplify(found, 6);
    const name = doc.querySelector("trk > name, rte > name, metadata > name")?.textContent.trim();
    if (name && !form.elements.name.value) form.elements.name.value = name;
    change((r) => Object.assign(r, Route.along(line, { fit: RECORDED })));
    map.fit(line, sidePadding());
  }

  function save(event) {
    event.preventDefault();
    if (route.bad || busy) return;
    const value = (k) => form.elements[k].value.trim();
    let slug = run?.slug;
    if (!slug) {
      const base = slugify(value("name")) || "run";
      slug = base;
      for (let n = 2; taken.has(slug); n++) slug = base + "-" + n;
    }
    // A run that ends right by its start is a loop, so close it properly.
    if (!untouched && route.found) {
      const closer = route.copy();
      if (closer.close() && closer.solve(network) && closer.found) { route = closer; scores = null; score(0); }
    }
    let kept;
    if (untouched && !scores) kept = { ...measured(run), line: run.line, kinds: run.kinds, levels: run.levels, status: run.confirmed ? "confirmed" : "check", check: run.confirmed ? undefined : run.check };
    else if (scores) kept = { ...measured(scores), ...drawn(scores), status: "confirmed" };
    else if (route.found) {
      const parts = route.drawn(), kinds = parts.flatMap((p) => p.kinds), levels = parts.flatMap((p) => p.levels || p.kinds.map((k) => (k > 1 ? 1 : 2))), path = route.path();
      const trail = path.slice(1).reduce((sum, p, i) => sum + (kinds[i] > 1 ? meters(path[i], p) : 0), 0) / 1609.344;
      kept = { miles: Math.round(length(path) * 100) / 100, onTrail: Math.round((100 * trail) / length(path)), ...drawn({ line: path, kinds, levels }), status: "confirmed" };
    } else kept = { points: route.points.length > 1 ? route.points.map((p) => p.at.map((v) => Math.round(v * 1e5) / 1e5)) : undefined, status: "check" };
    saveLocal(slug, JSON.parse(runFile({ name: value("name"), area: value("area"), start: value("start"), finish: value("finish"), done: form.elements.done.checked, pros: [...chosen.pros], cons: [...chosen.cons], notes: value("notes"), alert: value("alert"), ...kept })));
    saved = slug;
    close(slug);
  }

  function close(slug) {
    closed = true;
    if (!saved) { clearTimeout(timer); wanted = null; }
    letGo?.();
    pins.forEach((p) => p.remove());
    map.draft(null);
    map.pick(null);
    done(slug);
  }

  if (run?.path) map.fit(run.path, sidePadding());
  map.pick(add);
  letGo = map.pull({ drag: (from, to) => preview((r) => r.pull(from, to)), drop: (from, to) => change((r) => r.pull(from, to)) });
  settle();
}

// Adds scores to a run that was saved before they were in, unless its route
// has changed since.
function rescore(slug, path, found) {
  const file = localEdits()[slug];
  if (file && file.natureness === undefined && file.line === encodeLine(path)) saveLocal(slug, { ...file, ...measured(found), ...drawn(found) });
}

// ---------------------------------------------------------- Publishing
//
// Changes are kept in this browser until someone puts them on GitHub. They all
// go in one file, runs/index.json, so it's one copy and one paste every time.

export function openPublish({ card, index, checked, edits, done }) {
  const file = [CONFIG.folder, "runs/index.json"].filter(Boolean).join("/");
  const all = { ...index, confirmed: [...new Set([...index.confirmed, ...checked])], edits: { ...index.edits, ...edits } };
  const content = JSON.stringify(all, null, 1) + "\n";
  const said = h("span", {}, "Copy"), see = h("details", {}, h("summary", {}, "See the text"), h("pre", {}, content));
  const copy = async () => {
    try { await navigator.clipboard.writeText(content); said.textContent = "Copied"; }
    catch { said.textContent = "Copy it from below"; see.open = true; }
  };
  const mac = /Mac|iPhone|iPad/.test(navigator.platform), key = (letter) => h("kbd", {}, (mac ? "\u2318 " : "Ctrl ") + letter);
  const names = Object.values(edits).map((e) => e.name);
  card.hidden = false;
  card.dataset.slug = "";
  fill(card,
    h("header", {}, h("h2", {}, "Publish"), h("button", { type: "button", className: "quiet", "aria-label": "Close", onclick: done }, icon(ICONS.close))),
    h("p", {}, "Your changes are only in this browser. These steps put all of them on the site for everyone."),
    h("ul", { className: "changes" },
      checked.length > 0 && h("li", {}, icon(ICONS.check, 15), checked.length === 1 ? "1 route checked" : checked.length + " routes checked"),
      names.map((n) => h("li", {}, icon(ICONS.edit, 15), n))),
    h("ol", { className: "how" },
      h("li", {}, h("b", {}, "Copy the changes."), h("button", { type: "button", className: "main", onclick: copy }, icon(ICONS.copy, 16), said)),
      h("li", {}, h("b", {}, "Open the file on GitHub"), " and sign in if it asks.", h("a", { className: "main", href: `https://github.com/${CONFIG.repo}/edit/${CONFIG.branch}/${file}`, target: "_blank", rel: "noopener noreferrer" }, icon(ICONS.out, 16), "Open GitHub")),
      h("li", {}, h("b", {}, "Replace everything in the big text box."), " Click in it, then press ", key("A"), " to select it all and ", key("V"), " to paste."),
      h("li", {}, h("b", {}, "Click the green Commit changes button"), " at the top right. A box opens. Click ", h("b", {}, "Commit changes"), " there too."),
      h("li", {}, h("b", {}, "Wait two minutes, then reload this page."), " When the \"not published\" line at the bottom of the list is gone, everyone can see your changes.")),
    h("p", { className: "hint" }, "If GitHub says you need to fork the repository, your account can't edit the site yet. Ask its owner to add you as a collaborator."),
    see,
    h("div", { className: "bar" }, h("button", { type: "button", onclick: done }, "Close")));
  card.scrollTop = 0;
}
