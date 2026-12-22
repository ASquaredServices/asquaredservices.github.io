// Adding a run, fixing a route, and getting the result onto the site.

import { CONFIG } from "../config.js";
import { h, fill, slugify } from "./util.js";
import { Busy, meters, snap, simplify, spaced, encodeLine, packKinds } from "./osm.js";
import { saveLocal } from "./app.js";
import { natureColor } from "./map.js";

const ORDER = ["name", "area", "start", "finish", "done", "status", "alert", "check", "miles", "natureness", "onTrail", "inGreen", "pros", "cons", "notes", "first", "points", "line", "kinds"];

// The text of a run's file, laid out so it's easy to edit by hand.
export function runFile(run) {
  const lines = ORDER.filter((k) => run[k] !== undefined && run[k] !== null && run[k] !== "").map((k) => {
    const value = k === "pros" || k === "cons" ? (run[k].length ? "[\n" + run[k].map((v) => "    " + JSON.stringify(v)).join(",\n") + "\n  ]" : "[]") : JSON.stringify(run[k]);
    return `  ${JSON.stringify(k)}: ${value}`;
  });
  return "{\n" + lines.join(",\n") + "\n}\n";
}

const length = (path) => path.slice(1).reduce((sum, p, i) => sum + meters(path[i], p), 0) / 1609.344;

export function openEditor({ card, map, run, taken, done }) {
  let points = run?.path ? simplify(run.path, 90).map((p) => [...p]) : [];
  let result = null, busy = "", problem = "", dense = null, pins = [], untouched = !!run?.path, closed = false;
  const text = (key, label, props = {}) => h("label", {}, h("span", {}, label), h(props.rows ? "textarea" : "input", { name: key, value: Array.isArray(run?.[key]) ? run[key].join("\n") : run?.[key] ?? "", autocomplete: "off", ...props }));

  const status = h("div", { className: "route" });
  const form = h("form", { onsubmit: save },
    text("name", "Name", { required: true, placeholder: "Alewife Loop" }),
    status,
    text("area", "Where it is", { placeholder: "Fresh Pond, Cambridge" }),
    h("div", { className: "pair" }, text("start", "Starts at", { placeholder: "Alewife station" }), text("finish", "Finishes at", { placeholder: "Alewife station" })),
    h("div", { className: "pair" }, text("pros", "Pros, one per line", { rows: 4 }), text("cons", "Cons, one per line", { rows: 4 })),
    text("notes", "Notes", { rows: 2 }),
    text("alert", "Heads-up, like a closed path", {}),
    h("label", { className: "switch" }, h("input", { type: "checkbox", name: "done", checked: !!run?.done }), h("span", {}, "I've already run this")),
    h("div", { className: "buttons end" }, h("button", { type: "button", onclick: () => close(null) }, "Cancel"), h("button", { type: "submit", className: "main" }, "Save")));
  card.dataset.slug = "";
  fill(card, h("header", {}, h("h2", {}, run ? run.path ? "Edit " + run.name : "Draw " + run.name : "Add a run")), form);
  card.scrollTop = 0;

  function touch() { untouched = false; result = null; dense = null; problem = ""; show(); }

  function show() {
    pins.forEach((p) => p.remove());
    pins = result || dense || untouched ? [] : points.map((p, i) => {
      const dot = h("div", { className: "dot" + (i === 0 ? " first" : i === points.length - 1 ? " last" : ""), title: "Drag to move. Double-click to remove." });
      dot.addEventListener("dblclick", (e) => { e.stopPropagation(); points.splice(i, 1); touch(); });
      dot.addEventListener("click", (e) => e.stopPropagation());
      return map.pin(p, dot, (to) => { points[i] = to; touch(); });
    });
    const path = result?.line || dense || (untouched ? run.path : points);
    map.draft(path, !result && !untouched, result ? natureColor(result.natureness) : untouched ? natureColor(run.natureness) : undefined);
    const drawn = points.length > 1 || dense;
    fill(status,
      h("h3", {}, "Route"),
      busy ? h("p", { className: "busy" }, busy)
        : untouched ? h("p", {}, `${run.miles.toFixed(1)} miles. Leave it as it is, or change it.`)
        : result ? h("p", {}, h("b", {}, `${result.miles.toFixed(1)} miles, natureness ${result.natureness}. `), `${result.onTrail}% on trails, ${result.inGreen}% in parks or by water.`)
        : drawn ? h("p", {}, `About ${length(dense || points).toFixed(1)} miles in straight lines. Match it to real trails to get the true length and natureness.`)
        : h("p", {}, "Click the map to drop points along the run, or open a GPX file from Strava, onthegomap or a watch."),
      problem && h("p", { className: "bad" }, problem),
      !busy && h("div", { className: "buttons" },
        untouched && h("button", { type: "button", onclick: touch }, "Change the route"),
        !untouched && drawn && !result && h("button", { type: "button", className: "main", onclick: match }, "Match to trails"),
        result && h("button", { type: "button", onclick: touch }, "Move the points"),
        !untouched && !result && points.length > 2 && !dense && meters(points[0], points[points.length - 1]) > 30 && h("button", { type: "button", onclick: () => { points.push([...points[0]]); touch(); } }, "Close the loop"),
        !untouched && !result && points.length > 0 && !dense && h("button", { type: "button", onclick: () => { points.pop(); touch(); } }, "Undo point"),
        !untouched && (points.length > 0 || dense) && h("button", { type: "button", onclick: () => { points = []; touch(); } }, "Start over"),
        !drawn && h("label", { className: "file" }, "Open a GPX file", h("input", { type: "file", accept: ".gpx,application/gpx+xml", onchange: importGPX }))));
    map.pick(busy || result || dense || untouched ? () => {} : add);
  }

  function add(place) {
    // A click on the line adds a point there; anywhere else extends the run.
    const at = map.map.project([place[1], place[0]]);
    let best = 12, where = points.length;
    for (let i = 1; i < points.length; i++) {
      const a = map.map.project([points[i - 1][1], points[i - 1][0]]), b = map.map.project([points[i][1], points[i][0]]);
      const dx = b.x - a.x, dy = b.y - a.y, t = Math.max(0, Math.min(1, ((at.x - a.x) * dx + (at.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      const away = Math.hypot(a.x + t * dx - at.x, a.y + t * dy - at.y);
      if (away < best && t > 0 && t < 1) { best = away; where = i; }
    }
    points.splice(where, 0, place);
    touch();
  }

  async function importGPX(event) {
    const file = event.target.files[0];
    if (!file) return;
    const doc = new DOMParser().parseFromString(await file.text(), "application/xml");
    const found = [...doc.getElementsByTagName("trkpt"), ...doc.getElementsByTagName("rtept")].map((p) => [+p.getAttribute("lat"), +p.getAttribute("lon")]).filter((p) => p.every(Number.isFinite) && p[0]);
    if (found.length < 2) { problem = "That file has no route in it."; return show(); }
    touch();
    dense = simplify(found, 6);
    points = simplify(found, 90);
    const name = doc.querySelector("trk > name, rte > name, metadata > name")?.textContent.trim();
    if (name && !form.elements.name.value) form.elements.name.value = name;
    show();
    map.fit(dense, { top: 60, bottom: 60, left: 60, right: innerWidth > 760 ? 440 : 60 });
  }

  async function match() {
    const say = (text) => { if (!closed) { busy = text; show(); } };
    const onWait = (seconds) => say(`The free map service is full right now. Trying again in ${seconds} seconds.`);
    problem = "";
    say("Matching to real trails. This can take a minute.");
    try {
      result = dense ? await snap(dense, { reach: 45, pull: 15, onWait }) : await snap(points, { loose: true, reach: 90, pull: 6, onWait });
    } catch (error) {
      problem = error instanceof Busy ? "The map service is busy right now. Try again in a few minutes, or save the run and match it later." : error.message + ". Try moving a point onto a path.";
    }
    if (closed) return;
    busy = "";
    show();
  }

  function save(event) {
    event.preventDefault();
    const value = (k) => form.elements[k].value.trim(), many = (k) => value(k).split("\n").map((s) => s.trim()).filter(Boolean);
    let slug = run?.slug;
    if (!slug) {
      const base = slugify(value("name")) || "run";
      slug = base;
      for (let n = 2; taken.has(slug); n++) slug = base + "-" + n;
    }
    const kept = untouched ? { line: run.line, kinds: run.kinds, points: run.points, miles: run.line ? run.miles : undefined, natureness: run.natureness, onTrail: run.onTrail, inGreen: run.inGreen, status: run.confirmed ? "confirmed" : "check", check: run.confirmed ? undefined : run.check }
      : result ? { line: encodeLine(result.line), kinds: packKinds(result.kinds), miles: result.miles, natureness: result.natureness, onTrail: result.onTrail, inGreen: result.inGreen, status: "confirmed" }
      : points.length > 1 || dense ? { points: spacedOut(dense || points), status: "check" }
      : { status: "check" };
    saveLocal(slug, JSON.parse(runFile({ name: value("name"), area: value("area"), start: value("start"), finish: value("finish"), done: form.elements.done.checked, pros: many("pros"), cons: many("cons"), notes: value("notes"), alert: value("alert"), first: run?.first, ...kept })));
    close(slug, true);
  }

  function close(slug, publish) {
    closed = true;
    pins.forEach((p) => p.remove());
    map.draft(null);
    map.pick(null);
    done(slug, publish);
  }

  if (run?.path) map.fit(run.path, { top: 60, bottom: 60, left: 60, right: innerWidth > 760 ? 440 : 60 });
  show();
}

const spacedOut = (path) => (path.length > 200 ? spaced(path, 80) : path).map((p) => p.map((v) => Math.round(v * 1e5) / 1e5));

// The last step: the changes are in this browser, and GitHub needs a copy.
const inFolder = (file) => [CONFIG.folder, "runs", file].filter(Boolean).join("/");
const site = `https://github.com/${CONFIG.repo}`;

function copier(text, label) {
  const said = h("span", { className: "good" });
  const see = h("details", {}, h("summary", {}, "See what gets pasted"), h("pre", {}, text));
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); said.textContent = " Copied."; }
    catch { said.textContent = " Your browser blocked copying. Copy the text below."; see.open = true; }
  };
  return { button: [h("button", { type: "button", onclick: copy }, label), said], see };
}

const LAST_STEPS = () => [h("li", {}, "Click the green ", h("b", {}, "Commit changes"), " button."), h("li", {}, "The site updates in a minute or two.")];
const openLink = (href) => h("a", { className: "main", href, target: "_blank", rel: "noopener noreferrer" }, "Open GitHub");

export function openPublish({ card, slug, file, exists, done }) {
  const text = runFile(file), path = inFolder(slug + ".json");
  const filled = `${site}/new/${CONFIG.branch}?` + new URLSearchParams({ filename: path, value: text });
  const ready = !exists && filled.length < 7500, { button, see } = copier(text, "Copy the run");
  const target = ready ? filled : exists ? `${site}/edit/${CONFIG.branch}/${path}` : `${site}/new/${CONFIG.branch}?` + new URLSearchParams({ filename: path });
  card.hidden = false;
  card.dataset.slug = "";
  fill(card,
    h("header", {}, h("h2", {}, "Put it on the site")),
    h("p", {}, h("b", {}, file.name), " is saved in this browser. To show it to everyone, put it on GitHub. You need to be signed in there."),
    h("ol", { className: "how" },
      ready ? h("li", {}, "Open GitHub. The file is already filled in.") : [h("li", {}, button), h("li", {}, exists ? "Open the file on GitHub, select everything in it, and paste." : "Open GitHub and paste.")],
      LAST_STEPS()),
    h("div", { className: "buttons" }, openLink(target), h("button", { type: "button", onclick: done }, "Done")),
    see);
  card.scrollTop = 0;
}

// Everything that's only in this browser. Runs marked as right all go up together.
export function openChanges({ card, index, checked, edits, one, done }) {
  const list = JSON.stringify({ ...index, confirmed: [...index.confirmed, ...checked] }, null, 1) + "\n";
  const { button, see } = copier(list, "Copy the list");
  const edited = Object.entries(edits);
  card.hidden = false;
  card.dataset.slug = "";
  fill(card,
    h("header", {}, h("h2", {}, "Put changes on the site")),
    h("p", {}, "These are saved in this browser. To show them to everyone, put them on GitHub. You need to be signed in there."),
    checked.length > 0 && h("section", {},
      h("h3", {}, checked.length === 1 ? "1 route marked as right" : checked.length + " routes marked as right"),
      h("ol", { className: "how" }, h("li", {}, button), h("li", {}, "Open the list on GitHub, select everything in it, and paste."), LAST_STEPS()),
      h("div", { className: "buttons" }, openLink(`${site}/edit/${CONFIG.branch}/${inFolder("index.json")}`)),
      see),
    edited.length > 0 && h("section", {},
      h("h3", {}, "New and edited runs"),
      h("ul", { className: "edited" }, edited.map(([slug, file]) => h("li", {}, file.name, h("button", { type: "button", onclick: () => one(slug) }, "Put it on the site"))))),
    h("div", { className: "buttons end" }, h("button", { type: "button", onclick: done }, "Done")));
  card.scrollTop = 0;
}
