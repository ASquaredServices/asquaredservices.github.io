// Adding a run, fixing a route, and getting the result onto the site.

import { CONFIG } from "../config.js";
import { h, fill, icon, slugify } from "./util.js";
import { Busy, meters, load, simplify, spaced, encodeLine, packKinds } from "./osm.js";
import { saveLocal } from "./app.js";
import { ICONS } from "./icons.js";
import { PROS, CONS } from "./tags.js";

const ORDER = ["name", "area", "start", "finish", "done", "status", "alert", "check", "miles", "natureness", "onTrail", "inGreen", "trees", "highway", "paved", "lights", "pros", "cons", "notes", "points", "line", "kinds"];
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
// until it's matched to trails, and then holds its `path`, and its `steps`
// once the trail data is loaded. Moving a point only clears the legs next to
// it, so the rest of the route stays as it was.

const CLOSE = { gap: 80, reach: 25, pull: 4 }; // for lines that were matched before
const RECORDED = { gap: 160, reach: 45, pull: 15 }; // for GPX files

export class Route {
  constructor(points = [], legs = []) { this.points = points; this.legs = legs; }

  static from(run) {
    if (!run?.path) return new Route();
    if (run.kindList.length) return Route.along(run.path, { kinds: run.kindList, fit: CLOSE });
    if (run.path.length > 40) return Route.along(run.path, { fit: RECORDED });
    return new Route(run.path.map((p) => ({ at: p })), Array(run.path.length - 1).fill(null));
  }

  static along(path, leg) { return new Route([{ at: path[0] }, { at: path[path.length - 1] }], [{ path, ...leg }]); }

  copy() { return new Route(this.points.map((p) => ({ ...p })), [...this.legs]); }

  parts() { return this.legs.map((leg, i) => (leg ? { path: leg.path, kinds: leg.kinds } : { path: [this.points[i].at, this.points[i + 1].at] })); }

  path() { return this.parts().flatMap((p, i) => (i ? p.path.slice(1) : p.path)); }

  get matched() { return this.legs.length > 0 && this.legs.every((l) => l?.steps); }

  // Keeps the far part of a matched leg and frees the `reach` meters next to
  // point `i`, so that the leg can bend there. Legs that only join two points
  // are found again from scratch.
  free(i, side, reach) {
    const k = side < 0 ? i - 1 : i, leg = this.legs[k];
    if (!leg) return 0;
    if (leg.joins) { this.legs[k] = null; return 0; }
    const cut = cutLeg(leg, side < 0 ? length(leg.path) * 1609.344 - reach : reach);
    if (!cut) { this.legs[k] = null; return 0; }
    this.points.splice(k + 1, 0, { at: cut.at, soft: true });
    this.legs.splice(k, 1, side < 0 ? cut.before : null, side < 0 ? null : cut.after);
    return side < 0 ? 1 : 0;
  }

  move(i, to) {
    const reach = Math.min(600, Math.max(150, meters(this.points[i].at, to)));
    if (i < this.legs.length) this.free(i, 1, reach);
    if (i > 0) i += this.free(i, -1, reach);
    this.points[i] = { at: to };
  }

  // Adds a point by pulling the line at `from` over to `to`.
  pull(from, to) {
    let best = Infinity, where = null;
    this.parts().forEach((part, i) => {
      let along = 0;
      for (let k = 1; k < part.path.length; k++) {
        const a = part.path[k - 1], b = part.path[k], d = meters(a, b), t = project(from, a, b);
        const away = meters(from, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        if (away < best) { best = away; where = [i, along + d * t]; }
        along += d;
      }
    });
    if (!where) return;
    const [i, along] = where, leg = this.legs[i];
    if (!leg) { this.points.splice(i + 1, 0, { at: to }); this.legs.splice(i, 1, null, null); return; }
    const cut = cutLeg(leg, along);
    if (!cut) return this.move(along < length(leg.path) * 805 ? i : i + 1, to);
    this.points.splice(i + 1, 0, { at: cut.at });
    this.legs.splice(i, 1, cut.before, cut.after);
    this.move(i + 1, to);
  }

  remove(i) {
    if (i === 0) { this.points.shift(); this.legs.shift(); }
    else if (i === this.points.length - 1) { this.points.pop(); this.legs.pop(); }
    else { this.points.splice(i, 1); this.legs.splice(i - 1, 2, null); }
  }

  add(at) { if (this.points.length) this.legs.push(null); this.points.push({ at }); }

  // Fills in every leg from the trail data. Returns false if a point is
  // outside the data, so that more has to be loaded.
  solve(area) {
    if (!this.path().every(area.covers)) return false;
    // A leg too short to follow is left empty, and joined up below.
    this.legs.forEach((leg, i) => {
      if (!leg || leg.steps) return;
      const { steps } = area.follow(leg.path, leg.fit);
      this.legs[i] = steps.length ? legOf(area, steps) : null;
    });
    // A loop has to end exactly where it starts.
    const loop = this.legs.length > 1 && meters(this.points[0].at, this.points.at(-1).at) < 1;
    const home = loop ? this.legs[0]?.steps[0][0] ?? this.legs.at(-1)?.steps.at(-1)[1] ?? area.near(this.points[0].at) : null;
    for (let i = 0; i < this.legs.length; i++) {
      if (this.legs[i]) continue;
      let j = i;
      while (j < this.legs.length && !this.legs[j]) j++;
      const { steps, skipped } = area.follow(this.points.slice(i, j + 1).map((p) => p.at), {
        loose: true, reach: 90, pull: 3.5, from: i ? this.legs[i - 1].steps.at(-1)[1] : home, to: j < this.legs.length ? this.legs[j].steps[0][0] : home,
      });
      if (skipped) throw new Error("One of the points isn't near a path or street");
      for (let k = i; k < j; k++) {
        const own = steps.filter((s) => s[4] === k - i);
        if (own.length) this.legs[k] = { ...legOf(area, own), joins: true };
        else { this.points.splice(k + 1 < this.points.length - 1 ? k + 1 : k, 1); this.legs.splice(k, 1); steps.forEach((s) => { if (s[4] > k - i) s[4]--; }); k--; j--; }
      }
      i = j - 1;
    }
    if (!this.legs.length) throw new Error("The points are too close together");
    this.points = this.points.map((p, i) => ({ ...p, at: i ? this.legs[i - 1].path.at(-1) : this.legs[0].path[0] }));
    return true;
  }

  measure(area) { return area.measure(this.legs.flatMap((l) => l.steps)); }
}

const legOf = (area, steps) => ({ steps, path: [area.graph.nodes[steps[0][0]], ...steps.map((s) => area.graph.nodes[s[1]])], kinds: steps.map((s) => (s[3].trail ? 2 : 0)) });

const project = (p, a, b) => {
  const k = Math.cos((a[0] * Math.PI) / 180), dy = b[0] - a[0], dx = (b[1] - a[1]) * k;
  return Math.max(0, Math.min(1, ((p[0] - a[0]) * dy + (p[1] - a[1]) * k * dx) / (dy * dy + dx * dx || 1)));
};

// Splits a leg `along` meters from its start, or returns null when that's too
// close to an end to be worth it.
function cutLeg(leg, along) {
  let done = 0;
  for (let k = 1; k < leg.path.length; k++) {
    const d = meters(leg.path[k - 1], leg.path[k]);
    if (done + d < along) { done += d; continue; }
    const { path, kinds, steps, fit } = leg;
    if (steps) {
      if (k >= path.length - 1) return null;
      return { at: path[k], before: { path: path.slice(0, k + 1), kinds: kinds.slice(0, k), steps: steps.slice(0, k) }, after: { path: path.slice(k), kinds: kinds.slice(k), steps: steps.slice(k) } };
    }
    if (along < 20 || along > length(path) * 1609.344 - 20) return null;
    const t = (along - done) / (d || 1), at = path[k - 1].map((v, n) => v + (path[k][n] - v) * t);
    return { at, before: { path: [...path.slice(0, k), at], kinds: kinds?.slice(0, k), fit }, after: { path: [at, ...path.slice(k)], kinds: kinds?.slice(k - 1), fit } };
  }
  return null;
}

// ---------------------------------------------------------- The editor

export function openEditor({ card, map, run, taken, done }) {
  let route = Route.from(run), result = null, area = null, busy = "", problem = "", pins = [], past = [], untouched = !!run?.kindList.length, closed = false, letGo = null, turn = 0;

  const text = (key, label, props = {}) => h("label", {}, h("span", {}, label), h(props.rows ? "textarea" : "input", { name: key, value: run?.[key] ?? "", autocomplete: "off", ...props }));
  const chosen = { pros: new Set(run?.pros), cons: new Set(run?.cons) };
  const chips = (key, label, pictures) => h("fieldset", { className: "chips " + key }, h("legend", {}, label), [...new Set([...Object.keys(pictures), ...chosen[key]])].map((t) =>
    h("button", { type: "button", "aria-pressed": String(chosen[key].has(t)), onclick: (e) => { if (!chosen[key].delete(t)) chosen[key].add(t); e.currentTarget.setAttribute("aria-pressed", String(chosen[key].has(t))); } }, icon(pictures[t] || ICONS.plus, 14), t)));

  const status = h("div", { className: "route" });
  const form = h("form", { onsubmit: save },
    status,
    text("name", "Name", { required: true }),
    text("area", "Where it is"),
    h("div", { className: "pair" }, text("start", "Start"), text("finish", "Finish")),
    text("notes", "Description", { rows: 3 }),
    chips("pros", "Pros", PROS), chips("cons", "Cons", CONS),
    text("alert", "Heads-up, like a closed path"),
    h("label", { className: "switch" }, h("input", { type: "checkbox", name: "done", checked: !!run?.done }), h("span", {}, "Done this run")),
    h("div", { className: "bar" }, h("button", { type: "button", onclick: () => close() }, "Cancel"), h("button", { type: "submit", className: "main" }, icon(ICONS.check, 16), "Save")));
  card.dataset.slug = "";
  fill(card, h("header", {}, h("h2", {}, run ? run.name : "Add a run"), h("button", { type: "button", className: "quiet", "aria-label": "Close", onclick: () => close() }, icon(ICONS.close))), form);
  card.scrollTop = 0;

  // Makes a change to the route, and keeps the old one for Undo.
  function change(edit) {
    past.push({ route: route.copy(), untouched, result });
    route = route.copy();
    edit(route);
    untouched = false; result = null; problem = "";
    if (area || run?.kindList.length) match(); else show();
  }

  function undo() {
    ({ route, untouched, result } = past.pop());
    problem = ""; turn++; busy = "";
    if (area && !result && !untouched) match(); else show();
  }

  function draw() {
    pins.forEach((p) => p.remove());
    pins = route.points.map((p, i) => {
      const end = i === 0 ? " first" : i === route.points.length - 1 ? " last" : p.soft ? " soft" : "";
      const dot = h("div", { className: "dot" + end, title: "Drag to move. Double-click to remove." });
      dot.addEventListener("dblclick", (e) => { e.stopPropagation(); if (route.points.length > 2 || !route.legs[0]) change((r) => r.remove(i)); });
      dot.addEventListener("click", (e) => e.stopPropagation());
      return map.pin(p.at, dot, (to) => change((r) => r.move(i, to)));
    });
    map.draft(route.parts());
  }

  function show() {
    draw();
    const drawn = route.points.length > 1, open = drawn && meters(route.points[0].at, route.points.at(-1).at) > 30;
    const numbers = result || (untouched && run.miles ? run : null);
    const figure = (picture, value, label) => h("span", { title: label }, icon(picture, 16), h("b", {}, value));
    fill(status,
      busy ? h("p", { className: "busy" }, busy)
        : numbers ? h("p", { className: "figures" }, figure(ICONS.length, numbers.miles.toFixed(1) + " mi", "Length"), numbers.natureness !== null && figure(ICONS.leaf, String(numbers.natureness), "Natureness"))
        : drawn ? h("p", { className: "figures" }, figure(ICONS.length, "about " + length(route.path()).toFixed(1) + " mi", "Length in straight lines"))
        : null,
      problem && h("p", { className: "bad" }, problem),
      !busy && !drawn && h("p", {}, "Click along the route on the map, or open a GPX file."),
      !busy && drawn && !result && !untouched && h("button", { type: "button", className: "main", onclick: match }, icon(ICONS.leaf, 16), "Match to trails"),
      drawn && h("p", { className: "hint" }, `Drag the line anywhere to add a point. ${matchMedia("(pointer: coarse)").matches ? "Double-tap" : "Double-click"} a point to remove it.`),
      h("div", { className: "bar" },
        past.length > 0 && h("button", { type: "button", onclick: undo }, icon(ICONS.undo, 16), "Undo"),
        !busy && open && route.points.length > 2 && !run?.kindList.length && h("button", { type: "button", onclick: () => change((r) => r.add([...r.points[0].at])) }, icon(ICONS.loop, 16), "Close loop"),
        !busy && route.points.length > 0 && h("button", { type: "button", onclick: () => { change((r) => { r.points = []; r.legs = []; }); } }, icon(ICONS.trash, 16), "Clear"),
        !busy && !drawn && h("label", { className: "file" }, icon(ICONS.file, 16), "GPX file", h("input", { type: "file", accept: ".gpx,application/gpx+xml", onchange: importGPX }))));
  }

  // A click carries the route on from its last point.
  function add(place) {
    if (Date.now() - (map.justDropped || 0) < 300 || untouched) return;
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
    map.fit(line, padding());
  }

  async function match() {
    if (route.points.length < 2) return show();
    const mine = ++turn, current = () => !closed && mine === turn;
    const say = (words) => { if (current()) { busy = words; show(); } };
    problem = "";
    try {
      if (!area || !route.path().every(area.covers)) {
        say("Loading trails. This can take a minute.");
        const loaded = await load(route.path(), length(route.path()) > 7 ? 250 : 350, (seconds) => say(`The free trail service is full. Trying again in ${seconds} seconds.`));
        if (closed) return;
        area = loaded;
        if (!current()) return;
      }
      const next = route.copy();
      if (!next.solve(area)) throw new Error("Part of the route is too far from the rest");
      route = next;
      result = route.measure(area);
    } catch (error) {
      if (!current()) return;
      problem = error instanceof Busy ? "The trail service is busy. Try again in a few minutes, or save now and match later." : error.message + ". Try moving a point.";
    }
    busy = "";
    show();
  }

  function save(event) {
    event.preventDefault();
    const value = (k) => form.elements[k].value.trim();
    let slug = run?.slug;
    if (!slug) {
      const base = slugify(value("name")) || "run";
      slug = base;
      for (let n = 2; taken.has(slug); n++) slug = base + "-" + n;
    }
    const numbers = (from) => Object.fromEntries(MEASURED.map((k) => [k, from[k]]));
    const kept = untouched ? { ...(run.line ? { line: run.line, kinds: run.kinds, ...numbers(run) } : { points: run.points }), status: run.confirmed ? "confirmed" : "check", check: run.confirmed ? undefined : run.check }
      : result ? { ...numbers(result), line: encodeLine(result.line), kinds: packKinds(result.kinds), status: "confirmed" }
      : route.points.length > 1 ? { points: rounded(route.path()), status: "check" }
      : { status: "check" };
    saveLocal(slug, JSON.parse(runFile({ name: value("name"), area: value("area"), start: value("start"), finish: value("finish"), done: form.elements.done.checked, pros: [...chosen.pros], cons: [...chosen.cons], notes: value("notes"), alert: value("alert"), ...kept })));
    close(slug);
  }

  function close(slug) {
    closed = true;
    letGo?.();
    pins.forEach((p) => p.remove());
    map.draft(null);
    map.pick(null);
    done(slug);
  }

  const padding = () => (innerWidth > 760 ? { top: 60, bottom: 60, left: 60, right: 440 } : { top: 50, bottom: Math.round(innerHeight * 0.58), left: 36, right: 36 });
  if (run?.path) map.fit(run.path, padding());
  map.pick(add);
  letGo = map.pull({
    drag: (from, to) => { const bent = route.copy(); bent.pull(from, to); map.draft(bent.parts()); },
    drop: (from, to) => change((r) => r.pull(from, to)),
  });
  show();
}

const rounded = (path) => (path.length > 200 ? spaced(path, 80) : path).map((p) => p.map((v) => Math.round(v * 1e5) / 1e5));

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
