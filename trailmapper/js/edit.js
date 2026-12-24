// Adding a run, fixing a route, and getting the result onto the site.

import { CONFIG } from "../config.js";
import { h, fill, icon, slugify, askFirst } from "./util.js";
import { Busy, meters, load, simplify, encodeLine, decodeLine, packKinds } from "./osm.js";
import { RULES } from "./nature.js";
import { Network } from "./paths.js";
import { Route, NEAR_LOOP, stretchOf, without } from "./route.js";
import { mistakes } from "./twice.js";
import { saveLocal, localEdits, bringBack, closedNote, sidePadding } from "./app.js";
import { closedOn } from "./closures.js";
import { ICONS } from "./icons.js";
import { PROS, CONS, BY_CAR } from "./tags.js";

const ORDER = ["name", "area", "start", "finish", "done", "status", "alert", "check", "miles", "natureness", "onTrail", "inGreen", "trees", "highway", "paved", "lights", "rules", "pros", "cons", "notes", "points", "line", "kinds", "levels"];
const MEASURED = ["miles", "natureness", "onTrail", "inGreen", "trees", "highway", "paved", "lights", "rules"];

// The text of a run's file, laid out so it's easy to edit by hand.
export function runFile(run) {
  const lines = ORDER.filter((k) => run[k] !== undefined && run[k] !== null && run[k] !== "").map((k) => {
    const value = k === "pros" || k === "cons" ? (run[k].length ? "[\n" + run[k].map((v) => "    " + JSON.stringify(v)).join(",\n") + "\n  ]" : "[]") : JSON.stringify(run[k]);
    return `  ${JSON.stringify(k)}: ${value}`;
  });
  return "{\n" + lines.join(",\n") + "\n}\n";
}

const length = (path) => path.slice(1).reduce((sum, p, i) => sum + meters(path[i], p), 0) / 1609.344;

// ------------------------------------------------------------- Scoring
//
// Scores need the detailed map, which is slow and often full. So they're worked
// out in the background, and a run can be saved before they're in.

const CLOSE = { gap: 80, reach: 25, pull: 4, exact: true }; // the line already follows the map

let network = null, detail = null;

async function scoreLine(path, say) {
  if (!detail || !path.every(detail.covers)) detail = await load(path, length(path) > 7 ? 250 : 350, say);
  return detail.measure(detail.follow(path, CLOSE).steps);
}

const distance = (m) => (m < 160 ? Math.round((m * 3.2808) / 10) * 10 + " ft" : (m / 1609.344).toFixed(1) + " mi");
const measured = (from) => Object.fromEntries(MEASURED.map((k) => [k, from[k]]));
const drawn = ({ line, kinds, levels }) => ({ line: encodeLine(line), kinds: packKinds(kinds), levels: packKinds(levels) });

// ---------------------------------------------------------- The editor

const TOUCH = matchMedia("(pointer: coarse)").matches, DELETE = TOUCH ? "Double-tap" : "Right-click";

export function openEditor({ card, map, run, taken, done }) {
  network ||= new Network();
  let route = Route.from(run), scores = null, waiting = "", busy = "", problem = "", pins = [], held = false, past = [], untouched = !!run?.kindList.length, closed = false, saved = null, letGo = null, turn = 0;

  const text = (key, label, props = {}) => h("label", {}, h("span", {}, label), h(props.rows ? "textarea" : "input", { name: key, value: run?.[key] ?? "", autocomplete: "off", ...props }));
  const chosen = { pros: new Set(run?.pros), cons: new Set(run?.cons) };
  const chips = (key, label, pictures) => h("fieldset", { className: "chips " + key }, h("legend", {}, label), [...new Set([...Object.keys(pictures), ...chosen[key]])].map((t) =>
    h("button", { type: "button", "aria-pressed": String(chosen[key].has(t)), onclick: (e) => { if (t === BY_CAR) car = null; if (!chosen[key].delete(t)) chosen[key].add(t); e.currentTarget.setAttribute("aria-pressed", String(chosen[key].has(t))); } }, icon(pictures[t] || ICONS.plus, 14), t)));

  // Someone who drives has to end up where they parked. So a new run gets this
  // tag when it's a loop, unless they've picked or dropped it themselves.
  let car = run ? null : false;
  function tagLoop() {
    if (car === null || car === route.loop) return;
    car = route.loop;
    chosen.pros[car ? "add" : "delete"](BY_CAR);
    [...form.querySelectorAll(".pros button")].find((b) => b.textContent === BY_CAR)?.setAttribute("aria-pressed", String(car));
  }

  const status = h("div", { className: "route" });
  const ends = h("div", { className: "pair" }, text("start", "Start"), text("finish", "Finish")); // a loop's depend on where home is
  const submit = h("button", { type: "submit", className: "main" }, icon(ICONS.check, 16), "Save");
  const asNew = run && h("button", { type: "button", onclick: needsName }, "Save as new run");
  const form = h("form", { onsubmit: save },
    status,
    text("name", "Name", { required: true }),
    text("area", "Where it is"),
    ends,
    text("notes", "Description", { rows: 3 }),
    chips("pros", "Pros", PROS), chips("cons", "Cons", CONS),
    text("alert", "Heads-up, like a closed path"),
    h("label", { className: "switch" }, h("input", { type: "checkbox", name: "done", checked: !!run?.done }), h("span", {}, "Done this run")),
    h("div", { className: "bar" }, h("button", { type: "button", onclick: leave }, "Cancel"), asNew, submit));
  form.elements.name.addEventListener("input", naming);
  card.dataset.slug = "";
  fill(card, h("header", {}, h("h2", {}, run ? run.name : "Add a run"), h("button", { type: "button", className: "quiet", "aria-label": "Close", onclick: leave }, icon(ICONS.close))), form);
  card.scrollTop = 0;
  const written = () => JSON.stringify([...form.elements].filter((e) => e.name).map((e) => (e.type === "checkbox" ? e.checked : e.value)).concat([...chosen.pros].sort(), "/", [...chosen.cons].sort())), before = written();

  // Asks before throwing changes away, if there are any.
  function leave() {
    if (!past.length && written() === before) return close();
    askFirst(card, { text: "Throw away your changes?", no: "Keep editing", yes: "Throw away", act: () => close() });
  }

  // A new name may mean a new run, so then that's the main button, and the one
  // that Enter presses.
  function naming() {
    if (!run) return;
    const renamed = form.elements.name.value.trim() !== run.name;
    form.elements.name.setCustomValidity("");
    asNew.type = renamed ? "submit" : "button";
    asNew.classList.toggle("main", renamed);
    submit.classList.toggle("main", !renamed);
    submit.lastChild.textContent = renamed ? "Rename" : "Save";
  }

  // Two runs with one name would be hard to tell apart in the list.
  function needsName() {
    const name = form.elements.name;
    if (name.value.trim() !== run.name) return;
    name.setCustomValidity("Give the new run its own name.");
    name.reportValidity();
    name.select();
  }

  // Makes a change to the route, and keeps the old one for Undo.
  function change(edit) {
    next = null;
    past.push({ route: route.copy(), untouched, scores });
    route = route.copy();
    edit(route);
    untouched = false; scores = null;
    settle();
  }

  function undo() {
    if (!past.length || held) return;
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
    if (scores || !route.found || (untouched && run.rules === RULES)) return;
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
        wanted = null; waiting = found ? "" : "The scoring service is busy. You can save now, and it's scored when there's room.";
        if (found && saved) rescore(saved, path, found);
        else if (!closed) { scores = found; show(); }
      }
      working = false;
    }, wait);
  }

  // Only the points people made themselves are shown, and the two ends.
  function draw() {
    if (held) return; // a point is being dragged
    pins.forEach((p) => map.unstick(p));
    map.draft(scores ? [{ path: scores.line, kinds: scores.kinds, levels: scores.levels }] : route.drawn());
    // The scored line can be a few steps off the one the points were made on,
    // so each point goes where it is on the line that's shown.
    const marks = route.marks, stretch = scores ? length(scores.line) / (length(route.path()) || 1) : 1;
    const loop = route.loop, last = route.points.length - 1;
    pins = route.points.slice(0, loop ? last : undefined).map((p, i) => {
      const end = p.lost ? " lost" : i === 0 ? (loop ? " loop" : " first") : i === last ? " last" : "";
      const dot = h("div", { className: "dot" + end, title: (p.lost ? "Too far from any path. " : "") + `Drag to move. ${DELETE} to delete.` });
      dot.addEventListener("click", (e) => e.stopPropagation());
      dot.addEventListener("dblclick", (e) => { e.stopPropagation(); if (TOUCH) remove(i); });
      const pin = map.pin(p.at, dot, { start: () => { held = true; }, move: (to) => preview((r) => r.move(i, to)), drop: (to) => { held = false; change((r) => r.move(i, to)); } });
      map.stick(pin, (!p.lost && map.onLine(map.drafted, p.at, marks[i] * stretch)) || p);
      return pin;
    });
  }

  function remove(i) {
    if (!held && route.spare) change((r) => r.remove(i));
  }

  // A right-click deletes the point under it, or one just beside it.
  function menu(event) {
    event.preventDefault();
    if (event.pointerType === "touch") return; // a long press, maybe to drag
    const away = pins.map((p) => { const box = p.getElement().getBoundingClientRect(); return Math.hypot(box.x + box.width / 2 - event.clientX, box.y + box.height / 2 - event.clientY); });
    const i = away.indexOf(Math.min(...away));
    if (away[i] < 18) remove(i);
  }

  function keys(event) {
    if (event.key.toLowerCase() !== "z" || !(event.metaKey || event.ctrlKey) || event.shiftKey || /^(INPUT|TEXTAREA)$/.test(event.target.tagName)) return;
    event.preventDefault();
    undo();
  }

  // Shows where the route would go while a point is still being dragged.
  let next = null;
  function preview(edit) {
    if (!next) requestAnimationFrame(() => {
      const bent = route.copy(), latest = next;
      next = null;
      if (closed || !latest) return; // it was dropped in the meantime
      latest(bent);
      try { if (!bent.solve(network)) for (const line of bent.missing()) network.cover(line).catch(() => {}); } catch { /* shown when it's dropped */ }
      map.draft(bent.drawn());
    });
    next = edit;
  }

  function show() {
    draw();
    map.pick(add, route.base || route.recording || route.loop ? "" : "crosshair");
    const path = route.path(), many = route.points.length > 1, gap = many ? meters(route.points[0].at, route.points.at(-1).at) : 0;
    const numbers = scores || (untouched && run.miles ? run : null), miles = numbers?.miles ?? (route.found ? length(path) : null);
    const figure = (picture, value, label) => h("span", { title: label }, icon(picture, 16), h("b", {}, value));
    const whole = route.found && !busy ? (scores ? [{ path: scores.line, kinds: scores.kinds, levels: scores.levels }] : route.drawn()) : [], turns = whole.length === 1 ? mistakes(whole[0].path) : [];
    submit.disabled = route.bad || !!busy;
    tagLoop();
    if (asNew) asNew.disabled = submit.disabled;
    ends.hidden = route.loop;
    fill(status,
      busy ? h("p", { className: "busy" }, busy)
        : miles !== null && h("p", { className: "figures" }, figure(ICONS.length, miles.toFixed(1) + " mi", "Length"),
          numbers && numbers.natureness !== null ? figure(ICONS.leaf, String(numbers.natureness), "Natureness") : waiting === "Scoring" && h("span", { className: "busy" }, waiting)),
      problem && [h("p", { className: "bad" }, problem), h("button", { type: "button", onclick: settle }, "Try again")],
      route.bad && h("p", { className: "bad" }, "The red part can't be reached on foot. Move or remove its point to save."),
      route.found && !busy && closedOn(path).map(closedNote),
      waiting && waiting !== "Scoring" && h("p", { className: "hint" }, waiting),
      !busy && !many && h("p", {}, "Click along the route on the map, or open a GPX file."),
      // Going back the same way may be a slip. Points of a new run can be deleted.
      turns.map((t) => h("div", { className: "bar" },
        h("button", { type: "button", title: "Show it on the map", onclick: () => map.fit(stretchOf(whole[0], t.from, t.to), sidePadding()) }, icon(ICONS.turn, 16), "Doubles back " + distance(t.back)),
        route.base && h("button", { type: "button", onclick: () => change((r) => Object.assign(r, Route.along(without(whole[0], t.from, t.to)))) }, icon(ICONS.trash, 16), "Take out"))),
      many && h("p", { className: "hint" }, `Drag the line to add a point. ${DELETE} a point to delete it.`),
      h("div", { className: "bar" },
        past.length > 0 && h("button", { type: "button", onclick: undo }, icon(ICONS.undo, 16), "Undo"),
        !busy && gap > 1 && (route.points.length > 2 || gap < NEAR_LOOP) && !run?.kindList.length && h("button", { type: "button", onclick: () => change((r) => r.add([...r.points[0].at])) }, icon(ICONS.loop, 16), "Close loop"),
        !busy && route.points.length > 0 && h("button", { type: "button", onclick: () => change((r) => Object.assign(r, new Route())) }, icon(ICONS.trash, 16), "Clear"),
        !busy && !many && h("label", { className: "file" }, icon(ICONS.file, 16), "GPX file", h("input", { type: "file", accept: ".gpx,application/gpx+xml", onchange: importGPX }))));
  }

  // While a new run is being drawn, a click carries it on from its last point.
  function add(place) {
    if (Date.now() - (map.justDropped || 0) < 300 || route.base || route.recording || route.loop) return;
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
    change((r) => Object.assign(r, Route.recorded(line)));
    map.fit(line, sidePadding());
  }

  function save(event) {
    event.preventDefault();
    if (route.bad || busy) return;
    const value = (k) => form.elements[k].value.trim();
    let slug = event.submitter === asNew ? null : run?.slug;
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
    } else {
      // The map didn't load, so the whole line is kept, to be matched next time.
      const rough = route.base || route.recording ? route.path() : route.points.map((p) => p.at);
      kept = { points: rough.length > 1 ? rough.map((p) => p.map((v) => Math.round(v * 1e5) / 1e5)) : undefined, status: "check" };
    }
    saveLocal(slug, JSON.parse(runFile({ name: value("name"), area: value("area"), start: value("start"), finish: value("finish"), done: form.elements.done.checked, pros: [...chosen.pros], cons: [...chosen.cons], notes: value("notes"), alert: value("alert"), ...kept })));
    saved = slug;
    close(slug);
  }

  function close(slug) {
    closed = true;
    if (!saved) { clearTimeout(timer); wanted = null; }
    letGo?.();
    map.map.getContainer().removeEventListener("contextmenu", menu);
    removeEventListener("keydown", keys);
    pins.forEach((p) => map.unstick(p));
    map.draft(null);
    map.pick(null);
    done(slug);
  }

  if (run?.path) map.fit(run.path, sidePadding());
  map.map.getContainer().addEventListener("contextmenu", menu);
  addEventListener("keydown", keys);
  letGo = map.pull({ drag: (from, to) => preview((r) => r.pull(from, to)), drop: (from, to) => change((r) => r.pull(from, to)) });
  settle();
}

// Scores the runs in this browser that were saved before their scores were in, or
// with older rules. They go one at a time, because everyone shares the service.
export async function catchUp() {
  for (const [slug, file] of Object.entries(localEdits())) {
    if (!file.kinds || file.rules === RULES) continue;
    const path = decodeLine(file.line);
    try { rescore(slug, path, await scoreLine(path, () => {})); } catch (error) {
      if (error instanceof Busy) return; // next time the page is opened
      console.warn("No scores:", slug, error.message);
    }
  }
}

// Puts scores on a saved run, unless its route has changed since.
function rescore(slug, path, found) {
  const file = localEdits()[slug];
  if (file && file.rules !== RULES && file.line === encodeLine(path)) saveLocal(slug, { ...file, ...measured(found), ...drawn(found) });
}

// ---------------------------------------------------------- Publishing
//
// Changes are kept in this browser until someone puts them on GitHub. They all
// go in one file, runs/index.json, so it's one copy and one paste every time.

export function openPublish({ card, index, checked, edits, removed, done }) {
  const file = [CONFIG.folder, "runs/index.json"].filter(Boolean).join("/");
  const gone = new Set(removed.map(([slug]) => slug)), left = (slugs) => [...new Set(slugs)].filter((slug) => !gone.has(slug));
  const all = {
    ...index, runs: left(index.runs), confirmed: left([...index.confirmed, ...checked]),
    edits: Object.fromEntries(Object.entries({ ...index.edits, ...edits }).filter(([slug]) => !gone.has(slug))),
    removed: [...new Set([...index.removed, ...gone])],
  };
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
    h("header", {}, h("h2", {}, "Publish"), h("button", { type: "button", className: "quiet", "aria-label": "Close", onclick: () => done() }, icon(ICONS.close))),
    h("p", {}, "Your changes are only in this browser. These steps put all of them on the site for everyone."),
    h("ul", { className: "changes" },
      checked.length > 0 && h("li", {}, icon(ICONS.check, 15), checked.length === 1 ? "1 route checked" : checked.length + " routes checked"),
      names.map((n) => h("li", {}, icon(ICONS.edit, 15), n)),
      removed.map(([slug, name]) => h("li", {}, icon(ICONS.trash, 15), name, h("button", { type: "button", className: "text", onclick: () => { bringBack(slug); done(slug); } }, "Undo")))),
    h("ol", { className: "how" },
      h("li", {}, h("b", {}, "Copy the changes."), h("button", { type: "button", className: "main", onclick: copy }, icon(ICONS.copy, 16), said)),
      h("li", {}, h("b", {}, "Open the file on GitHub"), " and sign in if it asks.", h("a", { className: "main", href: `https://github.com/${CONFIG.repo}/edit/${CONFIG.branch}/${file}`, target: "_blank", rel: "noopener noreferrer" }, icon(ICONS.out, 16), "Open GitHub")),
      h("li", {}, h("b", {}, "Replace everything in the big text box."), " Click in it, then press ", key("A"), " to select it all and ", key("V"), " to paste."),
      h("li", {}, h("b", {}, "Click the green Commit changes button"), " at the top right. A box opens. Click ", h("b", {}, "Commit changes"), " there too."),
      h("li", {}, h("b", {}, "Wait two minutes, then reload this page."), " When the \"not published\" line at the bottom of the list is gone, everyone can see your changes.")),
    h("p", { className: "hint" }, "If GitHub says you need to fork the repository, your account can't edit the site yet. Ask its owner to add you as a collaborator."),
    see,
    h("div", { className: "bar" }, h("button", { type: "button", onclick: () => done() }, "Close")));
  card.scrollTop = 0;
}
