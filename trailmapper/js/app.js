// Trailmapper: loads the runs, works out trips, and draws the list and cards.

import { CONFIG } from "../config.js";
import { h, fill, icon, store, duration, clock, runTime, paceFor, paceText } from "./util.js";
import { meters, decodeLine, unpackKinds, lineIndex, spaced } from "./osm.js";
import { Transit, turnedAround, DAYS } from "./transit.js";
import { RunMap } from "./map.js";
import { ICONS } from "./icons.js";
import { PROS, CONS } from "./tags.js";
import { openEditor, openPublish, runFile } from "./edit.js";

const $ = (id) => document.getElementById(id);

export const state = {
  runs: [], published: new Map(), index: { runs: [], confirmed: [], edits: {} }, chosen: null, hover: null,
  sort: ["total", "nature"].find((k) => k === store.get("sort")) || "miles", down: store.get("down", false),
  time: store.get("time", null), day: [6, 0].includes(new Date().getDay()) ? (new Date().getDay() ? 1 : 2) : 0,
  show: "all", home: store.get("home", null) || CONFIG.home, pace: store.get("pace", CONFIG.pace),
  theme: store.get("theme", "dark"), flipped: store.get("flipped", []), place: null, placing: false, places: [],
  open: innerWidth > 760, editing: false, homeMenu: false, trips: { there: false, back: false },
};
let map, transit, homePin;

// --------------------------------------------------------------- Runs

const length = (path) => path.slice(1).reduce((sum, p, i) => sum + meters(path[i], p), 0) / 1609.344;

export function prepare(slug, file, local, checked) {
  const path = file.line ? decodeLine(file.line) : file.points?.length > 1 ? file.points : null;
  return {
    ...file, slug, local, path,
    kindList: path && file.kinds ? unpackKinds(file.kinds) : [],
    rough: !file.kinds,
    // A route is confirmed once someone who knows the run has looked at it.
    confirmed: !!path && !!file.kinds && (checked || file.status === "confirmed"),
    loop: !!path && meters(path[0], path[path.length - 1]) < 120,
    miles: file.miles ?? (path ? Math.round(length(path) * 100) / 100 : null),
    natureness: file.natureness ?? null,
  };
}

// The same run, from finish to start.
const reversed = (run) => ({ ...run, flipped: true, path: [...run.path].reverse(), kindList: [...run.kindList].reverse(), start: run.finish, finish: run.start });

async function getJSON(url) {
  const response = await fetch(url, { cache: "no-cache" });
  if (!response.ok) throw new Error(url + " answered " + response.status);
  return response.json();
}

const getIndex = async () => ({ runs: [], confirmed: [], edits: {}, ...await getJSON("runs/index.json") });

async function loadRuns() {
  state.index = await getIndex();
  const load = async (slug) => {
    try { state.published.set(slug, await getJSON(`runs/${slug}.json`)); } catch (error) { console.warn("Skipped a run file:", slug, error.message); }
  };
  // Runs added or changed on the site are kept in runs/index.json.
  const ready = () => { for (const [slug, file] of Object.entries(state.index.edits)) state.published.set(slug, file); rebuild(); };
  await Promise.all(state.index.runs.map(load));
  ready();
  // Files added on GitHub show up without anyone editing runs/index.json.
  let found = null;
  try { found = JSON.parse(sessionStorage.getItem("trailmapper.found")); } catch { /* ask again */ }
  if (!found) {
    try {
      const where = [CONFIG.folder, "runs"].filter(Boolean).join("/");
      found = (await getJSON(`https://api.github.com/repos/${CONFIG.repo}/contents/${where}?ref=${CONFIG.branch}`)).map((f) => f.name);
      sessionStorage.setItem("trailmapper.found", JSON.stringify(found));
    } catch { return; }
  }
  const extra = found.filter((f) => f.endsWith(".json") && f !== "index.json").map((f) => f.slice(0, -5)).filter((s) => !state.published.has(s));
  if (extra.length) { await Promise.all(extra.map(load)); ready(); }
}

export function rebuild() {
  const edits = store.get("edits", {});
  for (const slug of Object.keys(edits)) {
    if (state.published.has(slug) && runFile(edits[slug]) === runFile(state.published.get(slug))) { delete edits[slug]; store.set("edits", edits); }
  }
  const checked = store.get("checked", []).filter((slug) => !state.index.confirmed.includes(slug) && state.published.has(slug));
  store.set("checked", checked);
  const isChecked = (slug) => checked.includes(slug) || state.index.confirmed.includes(slug);
  state.runs = [...state.published].filter(([slug]) => !edits[slug]).map(([slug, file]) => prepare(slug, file, false, isChecked(slug)))
    .concat(Object.entries(edits).map(([slug, file]) => prepare(slug, file, true, false)))
    .map((run) => (run.path && !run.loop && state.flipped.includes(run.slug) ? reversed(run) : run));
  if (map) map.setRuns(state.runs.filter((r) => r.path));
  plan();
}

export function saveLocal(slug, file) {
  store.set("edits", { ...store.get("edits", {}), [slug]: file });
  rebuild();
}

export function dropLocal(slug) {
  const edits = store.get("edits", {});
  delete edits[slug];
  store.set("edits", edits);
  store.set("checked", store.get("checked", []).filter((s) => s !== slug));
  rebuild();
}

function flipRun(run) {
  state.flipped = run.flipped ? state.flipped.filter((s) => s !== run.slug) : [...state.flipped, run.slug];
  store.set("flipped", state.flipped);
  rebuild();
}

// Works out travel and total times for every run from the current home.
function plan() {
  const home = [state.home.lat, state.home.lon];
  const going = transit?.reach(home, state.day, true), coming = transit?.reach(home, state.day, false);
  for (const run of state.runs) {
    const time = run.miles ? runTime(run, state.pace) : null;
    run.running = time && time.minutes;
    run.delay = time && time.delay;
    run.there = run.back = run.total = run.gain = null;
    if (!run.path || !transit) continue;
    const trips = (first, last) => [transit.trip(going, first), turnedAround(transit.trip(coming, last))];
    const first = run.path[0], last = run.path[run.path.length - 1];
    [run.there, run.back] = trips(first, last);
    if (!run.there || !run.back) continue;
    run.total = run.there.minutes + run.back.minutes + run.running;
    const [there, back] = run.loop ? [] : trips(last, first);
    // Minutes saved by going the other way.
    if (there && back) run.gain = Math.round(run.there.minutes + run.back.minutes - there.minutes - back.minutes);
  }
  draw();
}

// The trails to show when zoomed out. The overview file is rough, so where a
// run follows the same trail, its exact line is used instead.
function overview(rough) {
  const exact = [];
  for (const { path, kindList } of state.runs) {
    kindList.forEach((k, i) => { if (k < 2) return; if (i && kindList[i - 1] >= 2) exact.at(-1).push(path[i + 1]); else exact.push([path[i], path[i + 1]]); });
  }
  const away = lineIndex(exact), rest = [];
  for (const line of rough) {
    let piece = [];
    for (const p of spaced(line, 60)) {
      piece.push(p);
      if (away(p) > 110) continue;
      if (piece.length > 4) rest.push(piece);
      piece = [p];
    }
    if (piece.length > 4) rest.push(piece);
  }
  return [...exact, ...rest];
}

// ---------------------------------------------------------------- List

const SORTS = {
  miles: { label: "Length", icon: ICONS.length, value: (r) => r.miles, text: (r) => (r.miles ? r.miles.toFixed(1) + " mi" : "?"), low: true },
  total: { label: "Time", icon: ICONS.clock, value: (r) => r.total, text: (r) => (r.total === null ? "?" : duration(r.total)), low: true },
  nature: { label: "Nature", icon: ICONS.leaf, value: (r) => r.natureness, text: (r) => r.natureness ?? "?", low: false },
};

const SHOWS = {
  all: { label: "All", test: () => true },
  new: { label: "New", test: (r) => !r.done },
  done: { label: "Done", test: (r) => r.done },
  check: { label: "To check", test: (r) => r.path && !r.confirmed },
};

const room = () => (state.time ? (state.time.to - state.time.from + 1440) % 1440 : null);

// How far a neighborhood or town reaches from its name on the map, in meters.
const REACH = { neighbourhood: 900, quarter: 900, suburb: 1200, village: 1200, town: 2200, city: 2500 };

const nearPlace = (run, place) => {
  if (!run.path) return false;
  const at = [place.lat, place.lon];
  return run.path.some((p, i) => {
    if (meters(p, at) <= place.radius) return true;
    if (!i) return false;
    // Long straight pieces can pass by without a point inside.
    const q = run.path[i - 1], n = Math.floor(meters(p, q) / 300);
    for (let k = 1; k <= n; k++) if (meters([q[0] + ((p[0] - q[0]) * k) / (n + 1), q[1] + ((p[1] - q[1]) * k) / (n + 1)], at) <= place.radius) return true;
    return false;
  });
};

function arranged() {
  const sort = SORTS[state.sort] || SORTS.miles, sign = (sort.low ? 1 : -1) * (state.down ? -1 : 1);
  const runs = state.runs.filter(SHOWS[state.show].test).filter((r) => !state.place || nearPlace(r, state.place));
  const mapped = runs.filter((r) => r.path).sort((a, b) => {
    const x = sort.value(a), y = sort.value(b);
    if (x === null || y === null) return (x === null) - (y === null) || a.name.localeCompare(b.name);
    return sign * (x - y) || a.name.localeCompare(b.name);
  });
  const free = room();
  return {
    fits: free === null ? mapped : mapped.filter((r) => r.total !== null && r.total <= free),
    over: free === null ? [] : mapped.filter((r) => r.total === null || r.total > free),
    unmapped: runs.filter((r) => !r.path).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

const toTime = (m) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
const fromTime = (t) => { const [a, b] = t.split(":").map(Number); return a * 60 + b; };

function setTime(change) {
  state.time = change && { from: 480, to: 660, ...state.time, ...change };
  store.set("time", state.time);
  draw();
}

// Several buttons joined into one bar.
const bar = (label, items, className = "") => h("div", { className: "bar " + className, role: "group", "aria-label": label }, items);

const natureBar = (n) => h("span", { className: "nature", title: "Natureness " + (n ?? "not measured yet") }, h("i", { style: { width: (n ?? 0) + "%" } }));

function row(run) {
  const sort = SORTS[state.sort] || SORTS.miles;
  return h("li", {},
    h("button", {
      type: "button", className: "run" + (run.slug === state.chosen ? " chosen" : ""), "data-slug": run.slug,
      onclick: () => choose(run.slug),
      onmouseenter: () => hover(run.slug), onmouseleave: () => hover(null), onfocus: () => hover(run.slug), onblur: () => hover(null),
    },
      h("span", { className: "run-name" }, run.name, run.done && h("span", { className: "tick", title: "Done" }, icon(ICONS.check, 14))),
      h("span", { className: "run-figure" }, String(sort.text(run))),
      h("span", { className: "run-more" }, run.path
        ? Object.values(SORTS).filter((s) => s !== sort && s !== SORTS.nature).map((s) => h("span", { title: s.label }, icon(s.icon, 13), s.text(run)))
        : "Needs a route"),
      run.path && natureBar(run.natureness)));
}

function drawList() {
  const { fits, over, unmapped } = arranged(), list = $("list"), scroll = list.querySelector(".runs")?.scrollTop || 0;
  const unsaved = Object.keys(store.get("edits", {})).length + store.get("checked", []).length;
  document.body.classList.toggle("list-open", state.open);
  document.body.classList.toggle("near", !!state.place);
  if (!state.open) {
    fill(list, h("button", { type: "button", className: "opener", "aria-label": "Show the runs", title: "Show the runs", onclick: () => { state.open = true; draw(); } }, icon(ICONS.list, 20)));
    return;
  }
  const group = (title, runs, className) => (runs.length ? [title && h("h2", {}, title), h("ul", { className }, runs.map(row))] : []);
  const time = state.time, picking = state.placing || state.place;
  fill(list,
    h("header", {},
      h("h1", {}, "Trailmapper"),
      h("button", { type: "button", className: "quiet", "aria-label": state.theme === "dark" ? "Light mode" : "Dark mode", title: state.theme === "dark" ? "Light mode" : "Dark mode", onclick: switchTheme }, icon(state.theme === "dark" ? ICONS.sun : ICONS.moon)),
      h("button", { type: "button", className: "quiet", "aria-label": "Hide the runs", title: "Hide the runs", onclick: () => { state.open = false; draw(); } }, icon(ICONS.close))),
    h("div", { className: "controls" },
      bar("Where and when", [
        h("button", { type: "button", className: "home-button", "aria-expanded": String(state.homeMenu), title: "Where you start from", onclick: () => { state.homeMenu = !state.homeMenu; draw(); } }, icon(ICONS.home, 16), h("span", {}, state.home.name), icon(ICONS.more, 14)),
        h("label", { className: "day", title: "Day" }, icon(ICONS.day, 16), h("select", { "aria-label": "Day", onchange: (e) => { state.day = +e.target.value; plan(); } }, DAYS.map((d, i) => h("option", { value: i, selected: i === state.day }, d[0].toUpperCase() + d.slice(1))))),
      ]),
      state.homeMenu && h("div", { className: "menu" },
        h("button", { type: "button", onclick: pickHome }, icon(ICONS.pin, 16), "Pick on the map"),
        navigator.geolocation && h("button", { type: "button", onclick: locate }, icon(ICONS.home, 16), "Where I am now"),
        state.home.name !== CONFIG.home.name && h("button", { type: "button", onclick: () => setHome(null) }, icon(ICONS.undo, 16), CONFIG.home.name),
        h("p", {}, "Saved in this browser only.")),
      bar("Sort by", Object.entries(SORTS).map(([key, sort]) =>
        h("button", {
          type: "button", "aria-pressed": String(state.sort === key),
          onclick: () => { state.down = state.sort === key ? !state.down : false; state.sort = key; store.set("sort", key); store.set("down", state.down); draw(); },
        }, icon(sort.icon, 16), sort.label, state.sort === key && icon(sort.low === state.down ? ICONS.down : ICONS.up, 13)))),
      bar("Show", Object.entries(SHOWS).filter(([key, show]) => key !== "check" || state.show === key || state.runs.some(show.test)).map(([key, show]) =>
        h("button", { type: "button", "aria-pressed": String(state.show === key), onclick: () => { state.show = key; draw(); } }, show.label))),
      bar("Narrow down", [
        h("button", { type: "button", "aria-pressed": String(!!time), onclick: () => setTime(time ? null : {}) }, icon(ICONS.clock, 16), "Time frame"),
        h("button", { type: "button", "aria-pressed": String(!!picking), onclick: () => { if (picking) setPlace(null); else { state.placing = true; draw(); } } }, icon(ICONS.pin, 16), "Neighborhood", h("small", { className: "beta" }, "Beta")),
      ]),
      time && bar("Time frame", [
        h("input", { type: "time", value: toTime(time.from), "aria-label": "Free from", onchange: (e) => e.target.value && setTime({ from: fromTime(e.target.value) }) }),
        h("input", { type: "time", value: toTime(time.to), "aria-label": "Free until", onchange: (e) => e.target.value && setTime({ to: fromTime(e.target.value) }) }),
      ], "times"),
      picking && bar("Neighborhood", placePicker())),
    h("div", { className: "runs" },
      group(time && "Fits", fits),
      !fits.length && !unmapped.length && h("p", { className: "none" }, time ? "Nothing fits." : "No runs here."),
      group("Too long", over, "dim"),
      group("Needs a route", unmapped, "dim")),
    h("footer", {},
      unsaved > 0 && h("div", { className: "unsaved" }, h("span", {}, unsaved === 1 ? "1 change not published" : unsaved + " changes not published"), h("button", { type: "button", className: "text", onclick: publish }, "Publish")),
      bar("Runs and pace", [
        h("button", { type: "button", className: "add", onclick: () => edit(null) }, icon(ICONS.plus, 16), "Add run"),
        h("button", { type: "button", className: "step", "aria-label": "Faster pace", title: "Faster", onclick: () => setPace(-0.25) }, icon(ICONS.minus, 16)),
        h("span", { className: "pace", title: "Your easy pace for 3 miles. Longer runs are a little slower." }, paceText(state.pace), h("small", {}, "/mi")),
        h("button", { type: "button", className: "step", "aria-label": "Slower pace", title: "Slower", onclick: () => setPace(0.25) }, icon(ICONS.plus, 16)),
      ])),
  );
  list.querySelector(".runs").scrollTop = scroll;
}

function setPace(change) {
  state.pace = Math.max(5, Math.min(16, state.pace + change));
  store.set("pace", state.pace);
  plan();
}

function switchTheme() {
  state.theme = state.theme === "dark" ? "light" : "dark";
  store.set("theme", state.theme);
  document.documentElement.dataset.theme = state.theme;
  map?.setTheme(state.theme);
  draw();
}

// ------------------------------------------------------- Neighborhoods

function placePicker() {
  const near = state.places.map((p) => [p, state.runs.filter((r) => nearPlace(r, p)).length]).filter(([p, n]) => n || p.name === state.place?.name);
  if (state.place && !near.some(([p]) => p.name === state.place.name)) near.unshift([state.place, state.runs.filter((r) => nearPlace(r, state.place)).length]);
  return h("label", {}, icon(ICONS.pin, 16), h("select", { "aria-label": "Neighborhood or town", onchange: (e) => setPlace(near.find(([p]) => p.name === e.target.value)?.[0]) },
    h("option", { value: "", disabled: true, selected: !state.place }, "Choose, or click a name on the map"),
    near.map(([p, n]) => h("option", { value: p.name, selected: p.name === state.place?.name }, `${p.name} (${n})`))));
}

function setPlace(place) {
  state.place = place ? { ...place, radius: REACH[place.kind] || 1200 } : null;
  state.placing = false;
  if (place) { state.chosen = null; history.replaceState(null, "", location.pathname + location.search); if (innerWidth <= 760) state.open = true; }
  map.setArea(state.place);
  draw();
  if (!place) return;
  const { lat, lon, radius } = state.place, y = (radius * 1.7) / 110574, x = y / Math.cos((lat * Math.PI) / 180);
  map.fit([[lat - y, lon - x], [lat + y, lon + x]], sidePadding());
}

// ---------------------------------------------------------------- Card

const maps = (from, to) => "https://www.google.com/maps/dir/?" + new URLSearchParams({ api: 1, origin: from.join(","), destination: to.join(","), travelmode: "transit" });

const badge = (leg) => h("b", { className: "line", style: { "--line": leg.color } }, leg.line);

function tripView(key, label, trip, from, to, end) {
  const rides = trip?.legs.filter((l) => l.line) || [];
  return h("details", { className: "trip", open: state.trips[key], ontoggle: (e) => { state.trips[key] = e.target.open; } },
    h("summary", {}, icon(key === "there" ? ICONS.transit : ICONS.home, 17), h("span", { className: "trip-lines" }, h("span", { className: "hidden" }, label), rides.length ? rides.map(badge) : !trip ? "No transit nearby" : trip.legs.length ? "Walk" : "You're there"),
      trip && h("span", {}, duration(trip.minutes)), icon(ICONS.more, 15)),
    h("div", {},
      trip && h("ol", {}, trip.legs.map((leg) => (leg.line
        ? h("li", {}, badge(leg), h("span", {}, leg.to), h("span", { title: "Including the wait" }, duration(leg.ride + leg.wait)), leg.every[state.day] > 12 && h("small", {}, `every ${Math.round(leg.every[state.day] / 5) * 5} min`))
        : h("li", {}, h("span", {}, "Walk to " + (leg.to || end)), h("span", {}, duration(Math.max(1, leg.walk))))))),
      h("a", { href: maps(from, to), target: "_blank", rel: "noopener noreferrer", title: "Times here are estimates from the usual schedule" }, "Live directions", icon(ICONS.out, 14))));
}

function timeline(run) {
  if (run.total === null) return null;
  const parts = [["there", run.there.minutes, ICONS.transit, "Travel there"], ["running", run.running, ICONS.run, "Run"], ["back", run.back.minutes, ICONS.home, "Travel back"]];
  const free = room();
  let at = state.time?.from;
  const marks = state.time && [at, ...parts.map((p) => (at += p[1]))];
  return h("div", { className: "timeline" },
    h("div", { className: "split" }, parts.map(([name, minutes, image, label], i) => h("div", { className: name, title: label, style: { "flex-grow": Math.max(minutes, run.total * 0.12) } },
      h("b", {}, icon(image, 16), duration(minutes)), marks && h("small", {}, clock(marks[i]))))),
    marks && h("p", { className: free >= run.total ? "good" : "bad" }, icon(ICONS.home, 14), `${clock(marks[3])}, `, free >= run.total ? duration(free - run.total) + " to spare" : duration(run.total - free) + " over"),
    h("p", {}, icon(ICONS.run, 14), paceText(paceFor(run.miles, state.pace)) + " /mi",
      run.delay >= 0.5 && h("span", { title: "Time lost to traffic lights, streets and crowds" }, icon(ICONS.lights, 14), "+" + duration(run.delay))));
}

const tags = (items, pictures, className, label) => (items?.length ? h("ul", { className: "tags " + className, "aria-label": label }, items.map((t) => h("li", {}, icon(pictures[t] || (className === "pros" ? ICONS.plus : ICONS.minus), 15), t))) : null);

function shares(run) {
  if (run.onTrail === undefined) return null;
  const rows = [["On trails", run.onTrail], ["Green space or water", run.inGreen], ["Under trees", run.trees], ["Near highways", run.highway, true], ["By parking lots", run.paved, true]];
  return h("section", { className: "shares" }, rows.filter(([, n, bad]) => n !== undefined && !(bad && !n)).map(([label, n, bad]) =>
    h("div", { className: bad ? "worse" : "" }, h("span", {}, label), h("i", {}, h("i", { style: { width: n + "%" } })), h("b", {}, n + "%"))));
}

function drawCard() {
  const card = $("card");
  if (state.editing) return;
  const run = state.runs.find((r) => r.slug === state.chosen);
  card.hidden = !run;
  document.body.classList.toggle("card-open", !!run);
  if (!run) return card.replaceChildren();
  const home = [state.home.lat, state.home.lon], first = run.path?.[0], last = run.path?.[run.path.length - 1];
  const same = card.dataset.slug === run.slug, scroll = same ? card.scrollTop : 0;
  card.dataset.slug = run.slug;
  const fact = (key) => h("div", { title: SORTS[key].label }, h("dt", {}, icon(SORTS[key].icon, 18), h("span", { className: "hidden" }, SORTS[key].label)), h("dd", {}, String(SORTS[key].text(run))));
  fill(card,
    h("header", {},
      h("div", {}, h("h2", {}, run.name), run.area && h("p", {}, run.area)),
      h("button", { type: "button", className: "quiet", "aria-label": "Close", onclick: () => choose(null) }, icon(ICONS.close))),
    h("dl", { className: "facts" }, fact("miles"), fact("total"), fact("nature")),
    run.alert && h("p", { className: "alert" }, icon(ICONS.alert), h("span", {}, run.alert)),
    run.notes && h("p", {}, run.notes),
    (run.pros?.length || run.cons?.length) ? h("section", { className: "sides" }, tags(run.pros, PROS, "pros", "Pros"), tags(run.cons, CONS, "cons", "Cons")) : null,
    !run.path && h("div", { className: "note" }, h("button", { type: "button", className: "main", onclick: () => edit(run) }, icon(ICONS.edit, 16), "Draw the route")),
    run.path && !run.confirmed && h("div", { className: "note" },
      h("p", {}, h("b", {}, run.rough ? "Rough route, not matched to trails yet." : "Is this route right?"), !run.rough && run.check && " " + run.check),
      bar("Check the route", [
        !run.rough && h("button", { type: "button", onclick: () => confirm(run) }, icon(ICONS.check, 16), "Yes"),
        h("button", { type: "button", onclick: () => edit(run) }, icon(ICONS.edit, 16), "Fix it"),
      ])),
    timeline(run),
    run.path && h("section", { className: "trips" },
      tripView("there", "Getting there", run.there, home, first, run.start || "the start"),
      tripView("back", "Getting home", run.back, last, home, state.home.name)),
    shares(run),
    run.local && h("p", { className: "unsaved" }, h("span", {}, "In this browser only"), h("button", { type: "button", className: "text", onclick: () => { dropLocal(run.slug); if (!state.published.has(run.slug)) choose(null); } }, state.published.has(run.slug) ? "Undo" : "Delete"), h("button", { type: "button", className: "text", onclick: publish }, "Publish")),
    bar("Run", [
      run.path && !run.loop && h("button", { type: "button", "aria-pressed": String(!!run.flipped), title: "Swap the start and finish", onclick: () => flipRun(run) }, icon(ICONS.flip, 16), "Flip", run.gain >= 3 && h("small", {}, `saves ${run.gain} min`)),
      h("button", { type: "button", onclick: () => edit(run) }, icon(ICONS.edit, 16), "Edit"),
      h("button", { type: "button", onclick: (e) => share(e.currentTarget) }, icon(ICONS.link, 16), "Copy link"),
    ]),
  );
  card.scrollTop = scroll;
}

async function share(button) {
  try { await navigator.clipboard.writeText(location.href); button.lastChild.textContent = "Copied"; } catch { button.lastChild.textContent = "Copy the address bar"; }
}

function confirm(run) {
  if (run.local) {
    const { check, ...file } = store.get("edits", {})[run.slug];
    saveLocal(run.slug, { ...file, status: "confirmed" });
  } else {
    store.set("checked", [...store.get("checked", []), run.slug]);
    rebuild();
  }
}

// ------------------------------------------------------------- Actions

const sidePadding = () => (innerWidth > 760
  ? { top: 60, bottom: 60, left: state.open && (innerWidth > 1080 || !(state.chosen || state.editing)) ? 430 : 60, right: state.chosen || state.editing ? 440 : 60 }
  : { top: 50, bottom: Math.round(innerHeight * 0.58), left: 36, right: 36 });

export function choose(slug, { move = true } = {}) {
  state.chosen = slug;
  if (innerWidth <= 760 && slug) state.open = false;
  history.replaceState(null, "", slug ? "#" + slug : location.pathname + location.search);
  draw();
  const run = state.runs.find((r) => r.slug === slug);
  if (run?.path && move) map.fit(run.path, sidePadding());
}

function hover(slug, point) {
  const tip = $("tip"), run = slug && state.runs.find((r) => r.slug === slug);
  if (slug !== state.hover) { state.hover = slug; markMap(); }
  tip.hidden = !run || !point;
  if (run && point) {
    fill(tip, h("b", {}, run.name), h("span", {}, icon(ICONS.length, 13), SORTS.miles.text(run), icon(ICONS.clock, 13), SORTS.total.text(run)));
    tip.style.transform = `translate(${Math.min(point.x + 14, innerWidth - 230)}px, ${point.y + 14}px)`;
  }
}

// Routes stay off the map until someone picks a run or a neighborhood.
function markMap() {
  if (!map) return;
  const { fits } = state.place ? arranged() : { fits: [] };
  map.mark({ chosen: state.editing ? null : state.runs.find((r) => r.slug === state.chosen && r.path), lit: state.editing ? [] : fits, hover: state.hover, faded: state.editing || !!state.chosen || !!state.place });
}

export function draw() { drawList(); drawCard(); markMap(); }

export function banner(text, action, label = "Cancel") {
  const box = $("banner");
  box.hidden = !text;
  if (text) fill(box, h("span", {}, text), action && h("button", { type: "button", onclick: action }, label));
}

function setHome(home) {
  state.home = home || CONFIG.home;
  state.homeMenu = false;
  store.set("home", home);
  placeHome();
  plan();
}

function placeHome() {
  homePin?.remove();
  const pin = h("div", { className: "home-pin", title: state.home.name + ". Drag to move." }, icon(ICONS.home, 17));
  homePin = map.pin([state.home.lat, state.home.lon], pin, ([lat, lon]) => setHome({ name: "My home", lat, lon }));
}

function pickHome() {
  state.homeMenu = false;
  if (innerWidth <= 760) state.open = false;
  draw();
  const stop = () => { map.pick(null); banner(null); removeEventListener("keydown", escape); };
  const escape = (e) => { if (e.key === "Escape") stop(); };
  addEventListener("keydown", escape);
  banner("Click where your trips start", stop);
  map.pick(([lat, lon]) => { stop(); setHome({ name: "My home", lat, lon }); });
}

function locate() {
  navigator.geolocation.getCurrentPosition(
    (at) => setHome({ name: "My location", lat: at.coords.latitude, lon: at.coords.longitude }),
    () => { state.homeMenu = false; draw(); banner("Your browser didn't share your location. Pick your home on the map instead.", () => banner(null), "OK"); });
}

function edit(run) {
  state.editing = true;
  if (innerWidth <= 760) state.open = false;
  document.body.classList.add("card-open");
  $("card").hidden = false;
  draw();
  // The editor works on the run as it's filed, not flipped.
  openEditor({ card: $("card"), map, run: run?.flipped ? reversed(run) : run, taken: new Set(state.runs.map((r) => r.slug)), done: finishEdit });
}

async function publish() {
  state.editing = true;
  if (innerWidth <= 760) state.open = false;
  drawList();
  document.body.classList.add("card-open");
  // Someone else may have published since this page loaded.
  try { state.index = await getIndex(); } catch { /* keep what we have */ }
  openPublish({ card: $("card"), index: state.index, checked: store.get("checked", []), edits: store.get("edits", {}), done: () => finishEdit() });
}

function finishEdit(slug) {
  state.editing = false;
  choose(slug ?? state.chosen);
}

// --------------------------------------------------------------- Start

async function start() {
  document.documentElement.dataset.theme = state.theme;
  map = new RunMap("map", state.theme, {
    onPick: (slugs) => {
      if (state.editing) return;
      // Clicking again where runs overlap moves on to the next one.
      choose(slugs.length ? slugs[(slugs.indexOf(state.chosen) + 1) % slugs.length] : null, { move: slugs.length > 0 && !state.chosen });
    },
    onPlace: (place) => { if (!state.editing) setPlace(place); },
    onHover: (slug, point) => { if (!state.editing) hover(slug, point); },
    onStuck: () => banner("The background map isn't loading. Your runs still work.", () => banner(null), "OK"),
  });
  if (new URLSearchParams(location.search).has("debug")) window.trailmapper = { state, map };
  draw();
  addEventListener("keydown", (e) => { if (e.key === "Escape" && !state.editing && !map.picking) { if (state.chosen) choose(null); else if (state.place) setPlace(null); } });
  addEventListener("hashchange", () => { const slug = location.hash.slice(1); if (slug !== (state.chosen || "")) choose(state.runs.some((r) => r.slug === slug) ? slug : null); });
  await Promise.all([map.ready, getJSON("data/transit.json").then((d) => { transit = new Transit(d); }).catch((e) => console.warn("No travel times:", e.message))]);
  getJSON("data/places.json").then((d) => { state.places = d.places.map(([name, lat, lon, kind]) => ({ name, lat, lon, kind, radius: REACH[kind] || 1200 })); }).catch((e) => console.warn("No neighborhoods:", e.message));
  placeHome();
  await loadRuns();
  getJSON("data/trails.json").then((d) => map.addTrails(overview(d.lines.map((line) => decodeLine(line, 1e4))))).catch((e) => console.warn("No trail overview:", e.message));
  const wanted = location.hash.slice(1);
  if (state.runs.some((r) => r.slug === wanted)) choose(wanted);
  else {
    const all = state.runs.filter((r) => r.path).flatMap((r) => r.path);
    if (all.length) map.fit(all, { ...sidePadding(), right: 60, ...(innerWidth <= 760 ? { bottom: 110 } : {}) });
  }
}

start();
