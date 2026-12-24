// Trailmapper: loads the runs, works out trips, and draws the list and cards.

import { CONFIG } from "../config.js";
import { h, fill, refill, icon, askFirst, store, duration, clock, runTime, paceFor, paceText } from "./util.js";
import { meters, decodeLine, unpackKinds, lineIndex, spaced } from "./osm.js";
import { Transit, turnedAround, DAYS } from "./transit.js";
import { RunMap } from "./map.js";
import { spurs } from "./twice.js";
import { profile, graph } from "./hills.js";
import { ICONS } from "./icons.js";
import { PROS, CONS, current } from "./tags.js";
import { menuButton } from "./menu.js";
import { closedOn, setClosures } from "./closures.js";
import { catchUp, openEditor, openPublish, runFile } from "./edit.js";

const $ = (id) => document.getElementById(id);

// A time frame ends after it starts.
const LAST = 1410; // 11:30 pm
const inOrder = (time, long = 180) => time && (time.to > time.from ? time : { from: Math.min(time.from, LAST - 30), to: Math.min(time.from + long, LAST) });

export const state = {
  runs: [], published: new Map(), index: { runs: [], confirmed: [], edits: {}, removed: [] }, chosen: null, hover: null,
  sort: ["total", "nature"].find((k) => k === store.get("sort")) || "miles", down: store.get("down", false),
  time: inOrder(store.get("time", null)), day: [6, 0].includes(new Date().getDay()) ? (new Date().getDay() ? 1 : 2) : 0,
  show: "all", home: store.get("home", null) || CONFIG.home, pace: store.get("pace", CONFIG.pace),
  theme: store.get("theme", "dark"), others: store.get("others", false), metro: store.get("metro", false), flipped: store.get("flipped", []), place: null,
  open: innerWidth > 760, editing: false, waiting: "Loading", trips: { there: false, back: false },
};
let map, transit, homePin;

// --------------------------------------------------------------- Runs

const length = (path) => path.slice(1).reduce((sum, p, i) => sum + meters(path[i], p), 0) / 1609.344;

const LOOP = 120; // a run is a loop if its ends are closer than this, in meters

export function prepare(slug, file, local, checked) {
  const path = file.line ? decodeLine(file.line) : file.points?.length > 1 ? file.points : null;
  const run = {
    ...file, slug, local, path,
    pros: current(file.pros), cons: current(file.cons),
    kindList: path && file.kinds ? unpackKinds(file.kinds) : [],
    levelList: path && file.levels ? unpackKinds(file.levels) : [],
    rough: !file.kinds,
    // A route is confirmed once someone who knows the run has looked at it.
    confirmed: !!path && !!file.kinds && (checked || file.status === "confirmed"),
    loop: !!path && meters(path[0], path[path.length - 1]) < LOOP,
    miles: file.miles ?? (path ? Math.round(length(path) * 100) / 100 : null),
    natureness: file.natureness ?? null,
  };
  run.filed = { path, kindList: run.kindList, levelList: run.levelList, start: file.start, finish: file.finish };
  return run;
}

// The same run, from finish to start.
const reversed = (run) => ({ ...run, flipped: true, path: [...run.path].reverse(), kindList: [...run.kindList].reverse(), levelList: [...run.levelList].reverse(), start: run.finish, finish: run.start });

// A loop that starts at corner `i` instead.
function startingAt(run, i) {
  const { path, kindList, levelList } = run.filed, turn = (list) => (list.length ? [...list.slice(i), ...list.slice(0, i)] : list);
  let round = path.slice(0, -1), kinds = kindList, levels = levelList;
  if (meters(path[0], path[path.length - 1]) > 1) { // the ends don't quite meet
    round = path;
    if (kinds.length) kinds = [...kinds, kinds[kinds.length - 1]];
    if (levels.length) levels = [...levels, levels[levels.length - 1]];
  }
  const set = { path: [...round.slice(i), ...round.slice(0, i + 1)], kindList: turn(kinds), levelList: turn(levels) };
  if (run.flipped) for (const key of Object.keys(set)) set[key].reverse();
  Object.assign(run, set);
}

async function getJSON(url) {
  const response = await fetch(url, { cache: "no-cache" });
  if (!response.ok) throw new Error(url + " answered " + response.status);
  return response.json();
}

const getIndex = async () => ({ runs: [], confirmed: [], edits: {}, removed: [], ...await getJSON("runs/index.json") });

async function loadRuns() {
  state.index = await getIndex();
  const load = async (slug) => {
    try { state.published.set(slug, await getJSON(`runs/${slug}.json`)); } catch (error) { console.warn("Skipped a run file:", slug, error.message); }
  };
  // Runs added or changed on the site are kept in runs/index.json.
  const ready = () => { for (const [slug, file] of Object.entries(state.index.edits)) state.published.set(slug, file); state.waiting = ""; rebuild(); };
  await Promise.all(state.index.runs.map(load));
  ready();
  // Files added on GitHub show up without anyone editing runs/index.json.
  // GitHub limits how often it can be asked, so the answer is kept for a while.
  let found = null;
  try { const kept = JSON.parse(sessionStorage.getItem("trailmapper.files")); if (Date.now() - kept.at < 600000) found = kept.files; } catch { /* ask again */ }
  if (!found) {
    try {
      const where = [CONFIG.folder, "runs"].filter(Boolean).join("/");
      found = (await getJSON(`https://api.github.com/repos/${CONFIG.repo}/contents/${where}?ref=${CONFIG.branch}`)).map((f) => f.name);
      sessionStorage.setItem("trailmapper.files", JSON.stringify({ at: Date.now(), files: found }));
    } catch { return; }
  }
  const extra = found.filter((f) => f.endsWith(".json") && f !== "index.json").map((f) => f.slice(0, -5)).filter((s) => !state.published.has(s) && !state.index.removed.includes(s));
  if (extra.length) { await Promise.all(extra.map(load)); ready(); }
}

export function rebuild() {
  const edits = store.get("edits", {}), published = new Set([...state.published.values()].map(runFile));
  for (const slug of Object.keys(edits)) {
    // Edits saved by the first version, with a `first`, have no real route.
    if (edits[slug].first) { delete edits[slug]; store.set("edits", edits); continue; }
    if (published.has(runFile(edits[slug]))) { delete edits[slug]; store.set("edits", edits); }
  }
  const checked = store.get("checked", []).filter((slug) => !state.index.confirmed.includes(slug) && state.published.has(slug));
  store.set("checked", checked);
  const isChecked = (slug) => checked.includes(slug) || state.index.confirmed.includes(slug);
  const removed = store.get("removed", []).filter((slug) => state.published.has(slug));
  store.set("removed", removed);
  state.runs = [...state.published].filter(([slug]) => !edits[slug] && !removed.includes(slug)).map(([slug, file]) => prepare(slug, file, false, isChecked(slug)))
    .concat(Object.entries(edits).map(([slug, file]) => prepare(slug, file, true, isChecked(slug) && file.line === state.published.get(slug)?.line)))
    .map((run) => (run.path && state.flipped.includes(run.slug) ? reversed(run) : run));
  if (map) map.setRuns(state.runs.filter((r) => r.path));
  plan();
}

export const localEdits = () => store.get("edits", {});

export function saveLocal(slug, file) {
  store.set("edits", { ...localEdits(), [slug]: file });
  rebuild();
}

export function dropLocal(slug) {
  const edits = store.get("edits", {});
  delete edits[slug];
  store.set("edits", edits);
  store.set("checked", store.get("checked", []).filter((s) => s !== slug));
  rebuild();
}

function toggleDone(run) {
  saveLocal(run.slug, { ...(localEdits()[run.slug] || state.published.get(run.slug)), done: !run.done });
}

// A published run stays on the site for everyone else until this is published.
function removeRun(run) {
  if (state.published.has(run.slug)) store.set("removed", [...store.get("removed", []), run.slug]);
  dropLocal(run.slug);
  choose(null);
}

export function bringBack(slug) {
  store.set("removed", store.get("removed", []).filter((s) => s !== slug));
  rebuild();
}

function flipRun(run) {
  state.flipped = run.flipped ? state.flipped.filter((s) => s !== run.slug) : [...state.flipped, run.slug];
  store.set("flipped", state.flipped);
  rebuild();
}

// A loop can start anywhere, so it starts at the corner that's easiest to get
// to from home and back. One with a long spur starts at the tip of it, and an
// out-and-back at one of its ends.
function bestStart(run, going, coming) {
  const { path } = run.filed, near = transit.near(path), ends = spurs(path);
  let best = Infinity, found = ends[0] ?? 0, since = Infinity;
  for (let i = 0; i < path.length - 1; i++) {
    since += i ? meters(path[i - 1], path[i]) : 0;
    if (ends.length ? !ends.includes(i) : since < 80) continue;
    since = 0;
    const there = transit.trip(going, path[i], near), back = transit.trip(coming, path[i], near);
    if (there && back && there.cost + back.cost < best - 0.5) { best = there.cost + back.cost; found = i; }
  }
  return meters(path[0], path[found]) < 80 ? 0 : found; // not a few steps from where the run is saved to start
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
    if (run.loop) startingAt(run, bestStart(run, going, coming));
    const trips = (first, last) => [transit.trip(going, first), turnedAround(transit.trip(coming, last))];
    const first = run.path[0], last = run.path[run.path.length - 1];
    [run.there, run.back] = trips(first, last);
    if (!run.there || !run.back) continue;
    run.total = Math.round(run.there.minutes) + Math.round(run.back.minutes) + Math.round(run.running); // so the parts shown add up
    const [there, back] = run.loop ? [] : trips(last, first);
    // Minutes saved by going the other way.
    if (there && back) run.gain = Math.round(run.there.minutes + run.back.minutes - there.minutes - back.minutes);
  }
  draw();
}

// The other trails to show when zoomed out. The overview file is rough, so
// the stretches that a run already covers are left out.
function otherTrails(rough) {
  const away = lineIndex(state.runs.filter((r) => r.path).map((r) => r.path)), rest = [];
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
  return rest;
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

// The time frame only counts while runs are sorted by time.
const room = () => (state.time && state.sort === "total" ? (state.time.to - state.time.from + 1440) % 1440 : null);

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

function setTime(change) {
  const old = { from: 480, to: 660, ...state.time };
  state.time = change && inOrder({ ...old, ...change }, old.to - old.from);
  store.set("time", state.time);
  draw();
}

const capital = (word) => word[0].toUpperCase() + word.slice(1);

// Every half hour from 5 am to 11:30 pm.
const TIMES = Array.from({ length: 38 }, (_, i) => 300 + i * 30);
const timeMenu = (name, label, value, times, act) => menuButton(name, { label, picture: name === "from" ? ICONS.clock : null, text: (name === "to" ? "to " : "") + clock(value), items: times.map((t) => ({ text: clock(t), on: t === value, act: () => act(t) })) });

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
      h("span", { className: "run-name" }, run.name, run.done && h("span", { className: "tick", title: "Done" }, icon(ICONS.check, 14)),
        run.path && closedOn(run.path).length > 0 && h("span", { className: "closed", title: "Part of it is closed" }, icon(ICONS.alert, 14))),
      h("span", { className: "run-figure" }, String(sort.text(run))),
      h("span", { className: "run-more" }, run.path
        ? Object.values(SORTS).filter((s) => s !== sort && s !== SORTS.nature).map((s) => h("span", { title: s.label }, icon(s.icon, 13), s.text(run)))
        : "Needs a route"),
      run.path && natureBar(run.natureness)));
}

function drawList() {
  const { fits, over, unmapped } = arranged(), list = $("list"), scroll = list.querySelector(".runs")?.scrollTop || 0;
  const unsaved = Object.keys(store.get("edits", {})).length + store.get("checked", []).length + store.get("removed", []).length;
  document.body.classList.toggle("list-open", state.open);
  document.body.classList.toggle("near", !!state.place);
  list.inert = state.editing; // one thing at a time
  if (!state.open) {
    refill(list, h("button", { type: "button", className: "opener", "aria-label": "Show the runs", title: "Show the runs", onclick: () => { state.open = true; draw(); } }, icon(ICONS.list, 20)));
    return;
  }
  const group = (title, runs, className) => (runs.length ? [title && h("h2", {}, title), h("ul", { className }, runs.map(row))] : []);
  const time = state.sort === "total" && state.time;
  refill(list,
    h("header", {},
      h("h1", {}, "Trailmapper"),
      h("button", { type: "button", className: "quiet", "aria-label": "Hide the runs", title: "Hide the runs", onclick: () => { state.open = false; draw(); } }, icon(ICONS.close))),
    h("div", { className: "controls" },
      bar("Where and when", [
        menuButton("home", {
          label: "Where you start from", picture: ICONS.home, text: state.home.name, className: "home-button", note: "Saved in this browser only.",
          items: [
            { text: "Pick on the map", picture: ICONS.pin, act: pickHome },
            navigator.geolocation && { text: "Where I am now", picture: ICONS.home, act: locate },
            state.home.name !== CONFIG.home.name && { text: CONFIG.home.name, picture: ICONS.undo, act: () => setHome(null) },
          ].filter(Boolean),
        }),
        menuButton("day", { label: "Day", picture: ICONS.day, text: capital(DAYS[state.day]), className: "day", items: DAYS.map((d, i) => ({ text: capital(d), on: i === state.day, act: () => { state.day = i; plan(); } })) }),
      ]),
      bar("Sort by", Object.entries(SORTS).map(([key, sort]) =>
        h("button", {
          type: "button", "aria-pressed": String(state.sort === key),
          onclick: () => { state.down = state.sort === key ? !state.down : false; state.sort = key; store.set("sort", key); store.set("down", state.down); draw(); },
        }, icon(sort.icon, 16), sort.label, state.sort === key && icon(sort.low === state.down ? ICONS.down : ICONS.up, 13)))),
      state.sort === "total" && bar("Time frame", time ? [
        timeMenu("from", "Leave home at", time.from, TIMES.filter((t) => t < LAST), (from) => setTime({ from })),
        timeMenu("to", "Back home by", time.to, TIMES.filter((t) => t > time.from), (to) => setTime({ to })),
        h("button", { type: "button", className: "step", "aria-label": "No time frame", title: "No time frame", onclick: () => setTime(null) }, icon(ICONS.close, 15)),
      ] : [h("button", { type: "button", onclick: () => setTime({}) }, icon(ICONS.clock, 16), "Time frame")]),
      bar("Show", Object.entries(SHOWS).filter(([key, show]) => key !== "check" || state.show === key || state.runs.some(show.test)).map(([key, show]) =>
        h("button", { type: "button", "aria-pressed": String(state.show === key), onclick: () => { state.show = key; draw(); } }, show.label)))),
    h("div", { className: "runs" },
      state.place && h("h2", { className: "where" }, icon(ICONS.pin, 14), "Near " + state.place.name),
      group(time && "Fits", fits),
      !fits.length && !unmapped.length && h("p", { className: "none" }, state.waiting || (time ? "Nothing fits." : "No runs here.")),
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

// Shows or hides transit lines. They're loaded the first time.
let metro = null;
async function switchMetro(on) {
  state.metro = on;
  store.set("metro", on);
  if (!on || metro) return;
  metro = getJSON("data/metro.json").then((d) => map.setMetro(d.lines.map((l) => ({ ...l, paths: l.shapes.map((s) => decodeLine(s)) }))));
  try { await metro; } catch (error) { metro = null; console.warn("No transit lines:", error.message); }
}

function switchTheme() {
  state.theme = state.theme === "dark" ? "light" : "dark";
  store.set("theme", state.theme);
  document.documentElement.dataset.theme = state.theme;
  map?.setTheme(state.theme);
  draw();
}

// ------------------------------------------------------- Neighborhoods

function setPlace(place) {
  state.place = place ? { ...place, radius: REACH[place.kind] || 1200 } : null;
  if (place) { state.chosen = null; history.replaceState(null, "", location.pathname + location.search); if (innerWidth <= 760) state.open = true; }
  map.setArea(state.place);
  draw();
  if (!place) return;
  const { lat, lon, radius } = state.place, y = (radius * 1.7) / 110574, x = y / Math.cos((lat * Math.PI) / 180);
  map.fit([[lat - y, lon - x], [lat + y, lon + x]], sidePadding());
}

// ---------------------------------------------------------------- Card

const maps = (from, to) => "https://www.google.com/maps/dir/?" + new URLSearchParams({ api: 1, origin: from.join(","), destination: to.join(","), travelmode: "transit" });

// A line's name the way MBTA signs show it, like OL or SL5.
const badge = (leg) => h("b", { className: "line" + (/ bus$/.test(leg.line) ? " bus" : ""), title: leg.line, style: { "--line": leg.color } }, h("span", { "aria-hidden": "true" }, leg.badge), h("span", { className: "hidden" }, leg.line));

function tripView(key, label, trip, from, to, end) {
  const rides = trip?.legs.filter((l) => l.line) || [];
  // Whole minutes for each leg that add up to the whole trip.
  const long = (leg) => (leg.line ? leg.ride + leg.wait : leg.walk);
  let sum = trip ? trip.legs.reduce((left, l) => left - long(l), trip.minutes) : 0, shown = 0; // very short walks aren't listed
  const minutes = trip?.legs.map((l) => { const before = shown; shown = Math.round((sum += long(l))); return shown - before; });
  return h("details", { className: "trip", open: state.trips[key], ontoggle: (e) => { state.trips[key] = e.target.open; } },
    h("summary", {}, icon(key === "there" ? ICONS.transit : ICONS.home, 17), h("span", { className: "trip-lines" }, h("span", { className: "hidden" }, label), rides.length ? rides.map(badge) : !transit ? "No travel times" : !trip ? "No transit nearby" : trip.legs.length ? "Walk" : "You're there"),
      trip && h("span", {}, duration(trip.minutes)), icon(ICONS.more, 15)),
    h("div", {},
      trip && h("ol", {}, trip.legs.map((leg, i) => (leg.line
        ? h("li", {}, badge(leg), h("span", {}, leg.to), h("span", { title: "Including the wait" }, duration(minutes[i])), leg.every[state.day] > 12 && h("small", {}, `every ${Math.round(leg.every[state.day] / 5) * 5} min`))
        : h("li", {}, h("span", {}, "Walk to " + (leg.to || end)), h("span", {}, duration(minutes[i])))))),
      h("a", { href: maps(from, to), target: "_blank", rel: "noopener noreferrer", title: "Times here are estimates from the usual schedule" }, "Live directions", icon(ICONS.out, 14))));
}

function timeline(run) {
  if (run.total === null) return null;
  const parts = [["there", run.there.minutes, ICONS.transit, "Travel there"], ["running", run.running, ICONS.run, "Run"], ["back", run.back.minutes, ICONS.home, "Travel back"]];
  const free = room();
  let at = state.time?.from;
  const marks = free !== null && [at, ...parts.map((p) => (at += Math.round(p[1])))];
  return h("div", { className: "timeline" },
    h("div", { className: "split" }, parts.map(([name, minutes, image, label], i) => h("div", { className: name, title: label, style: { "flex-grow": Math.max(minutes, run.total * 0.12) } },
      h("b", {}, icon(image, 16), duration(minutes)), marks && h("small", {}, clock(marks[i]))))),
    marks && h("p", { className: free >= run.total ? "good" : "bad" }, icon(ICONS.home, 14), `${clock(marks[3])}, `, free >= run.total ? duration(free - run.total) + " to spare" : duration(run.total - free) + " over"),
    h("p", {}, icon(ICONS.run, 14), paceText(paceFor(run.miles, state.pace)) + " /mi",
      run.delay >= 0.5 && h("span", { title: "Time lost to traffic lights, streets and crowds" }, icon(ICONS.lights, 14), "+" + duration(run.delay))));
}

const tags = (items, pictures, className, label) => (items?.length ? h("ul", { className: "tags " + className, "aria-label": label }, items.map((t) => h("li", {}, icon(pictures[t] || (className === "pros" ? ICONS.plus : ICONS.minus), 15), t))) : null);

// The route colors, best first.
const LEVELS = [
  ["Natural", "Trails and paths"],
  ["Quiet", "Small streets, bridges over water, or a trail with a highway not far off"],
  ["Busy", "Main roads, or a trail right next to a highway"],
  ["Harsh", "Only the worst: bare wide roads through pavement or industry, or main roads under a highway"],
];

// How much of a run is in each color, from 0 to 1.
function levelShares({ path, levelList }) {
  if (!levelList.length) return null;
  const sums = [0, 0, 0, 0];
  levelList.forEach((l, i) => { sums[l - 1] += meters(path[i], path[i + 1]); });
  const all = sums.reduce((a, b) => a + b, 0);
  return sums.map((s) => s / all);
}

function shares(run) {
  if (run.onTrail === undefined) return null;
  const levels = levelShares(run), percent = (n) => Math.round(n * 100) + "%";
  const rows = [["On trails", run.onTrail], ["Green space or water", run.inGreen], ["Under trees", run.trees], ["Near highways", run.highway, true], ["By parking lots", run.paved, true]];
  return h("section", { className: "shares" },
    levels && h("p", { className: "levels", "aria-hidden": "true" }, levels.map((n, i) => n > 0 && h("i", { className: "l" + (i + 1), style: { "flex-grow": n } }))),
    levels && h("ul", { className: "key" }, levels.map((n, i) => n >= 0.005 && h("li", { title: LEVELS[i][1] }, h("i", { className: "l" + (i + 1) }), LEVELS[i][0], h("b", {}, percent(n))))),
    rows.filter(([, n, bad]) => n !== undefined && !(bad && !n)).map(([label, n, bad]) =>
      h("div", { className: bad ? "worse" : "" }, h("span", {}, label), h("i", {}, h("i", { style: { width: n + "%" } })), h("b", {}, n + "%"))));
}

// The elevation graph, which appears once its heights are in. It's kept until
// the run changes, so that it doesn't blink.
let hill = null;
function hills(run) {
  if (!run.path || run.rough) return null;
  const { path } = run, key = [run.slug, path.length, path[0], path[1], path[path.length - 1]].join();
  if (hill?.key === key) return hill.box;
  const box = h("section", { className: "elevation" });
  hill = { key, box };
  profile(path).then((found) => box.append(graph(found, (at, along) => map.here(at, along)))).catch((error) => {
    console.warn("No elevation:", error.message);
    box.remove();
    if (hill?.box === box) hill = null;
  });
  return box;
}

// A warning about a closed path. Clicking it shows the closed part.
export const closedNote = ({ text, part, source }) => h("p", { className: "alert" }, icon(ICONS.alert), h("span", {}, text, " ",
  h("button", { type: "button", className: "text", onclick: () => map.fit(part, sidePadding()) }, "Show"), " ",
  h("a", { href: source, target: "_blank", rel: "noopener" }, "Source")));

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
  refill(card,
    h("header", {},
      h("div", {}, h("h2", {}, run.name), run.area && h("p", {}, run.area)),
      h("button", { type: "button", className: "quiet", "aria-label": "Close", onclick: () => choose(null) }, icon(ICONS.close))),
    h("dl", { className: "facts" }, fact("miles"), fact("total"), fact("nature")),
    closedOn(run.path || []).map(closedNote),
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
      tripView("there", "Getting there", run.there, home, first, (!run.loop && run.start) || "the start"),
      tripView("back", "Getting home", run.back, last, home, state.home.name)),
    hills(run),
    shares(run),
    run.local && h("p", { className: "unsaved" }, h("span", {}, "In this browser only"), state.published.has(run.slug) && h("button", { type: "button", className: "text", onclick: () => dropLocal(run.slug) }, "Undo"), h("button", { type: "button", className: "text", onclick: publish }, "Publish")),
    bar("Run", [
      run.path && h("button", { type: "button", "aria-pressed": String(!!run.flipped), title: run.loop ? "Run it the other way around" : "Swap the start and finish", onclick: () => flipRun(run) }, icon(ICONS.flip, 16), "Flip", run.gain >= 3 && h("small", {}, `saves ${run.gain} min`)),
      h("button", { type: "button", onclick: () => edit(run) }, icon(ICONS.edit, 16), "Edit"),
      state.published.has(run.slug) && h("button", { type: "button", onclick: (e) => share(e.currentTarget) }, icon(ICONS.link, 16), "Copy link"),
    ]),
    bar("Your list", [
      h("button", { type: "button", "aria-pressed": String(!!run.done), onclick: () => toggleDone(run) }, icon(ICONS.check, 16), "Done"),
      h("button", { type: "button", onclick: () => askFirst(card, { text: `Delete ${run.name} forever?`, no: "Keep it", yes: "Delete", act: () => removeRun(run) }) }, icon(ICONS.trash, 16), "Delete"),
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

export const sidePadding = () => (innerWidth > 760
  ? { top: 60, bottom: 60, left: state.open && (innerWidth > 1080 || !(state.chosen || state.editing)) ? 430 : 60, right: state.chosen || state.editing ? 440 : 60 }
  : { top: 100, bottom: Math.round(innerHeight * 0.58), left: 44, right: 44 });

export function choose(slug, { move = true } = {}) {
  state.chosen = slug;
  if (innerWidth <= 760 && slug) state.open = false;
  history.replaceState(null, "", slug ? "#" + slug : location.pathname + location.search);
  draw();
  const run = state.runs.find((r) => r.slug === slug);
  if (run?.path && move) map.fit(run.path, sidePadding());
}

// "Green Line B, C, D", for lines that share a track.
const together = ([first, ...rest]) => [first, ...rest.map((n) => (n.slice(0, 8) === first.slice(0, 8) ? n.split(" ").pop() : n))].join(", ");

// `names` is what's under the pointer when it's a station or transit lines.
function hover(slug, point, names) {
  const tip = $("tip"), run = slug && state.runs.find((r) => r.slug === slug), at = () => { tip.style.transform = `translate(${Math.min(point.x + 14, innerWidth - 230)}px, ${Math.min(point.y + 14, innerHeight - 70)}px)`; };
  if (slug !== state.hover) { state.hover = slug; markMap(); }
  tip.hidden = !point || !(run || names?.length);
  if (run && point) {
    fill(tip, h("b", {}, run.name), h("span", {}, icon(ICONS.length, 13), SORTS.miles.text(run), icon(ICONS.clock, 13), SORTS.total.text(run)));
    at();
  } else if (names?.length && point) { fill(tip, h("b", {}, together(names))); at(); }
}

// Runs are thin green lines until someone picks one, or a neighborhood.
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
  store.set("home", home);
  placeHome();
  plan();
}

function placeHome() {
  homePin?.remove();
  const pin = h("div", { className: "home-pin", title: state.home.name + ". Drag to move." }, icon(ICONS.home, 17));
  homePin = map.pin([state.home.lat, state.home.lon], pin, { drop: ([lat, lon]) => setHome({ name: "My home", lat, lon }) });
}

let stopPicking = null;
function pickHome() {
  stopPicking?.();
  if (innerWidth <= 760) state.open = false;
  draw();
  const stop = stopPicking = () => { stopPicking = null; map.pick(null); banner(null); removeEventListener("keydown", escape); };
  const escape = (e) => { if (e.key === "Escape") stop(); };
  addEventListener("keydown", escape);
  banner("Click where your trips start", stop);
  map.pick(([lat, lon]) => { stop(); setHome({ name: "My home", lat, lon }); });
}

function locate() {
  navigator.geolocation.getCurrentPosition(
    (at) => setHome({ name: "My location", lat: at.coords.latitude, lon: at.coords.longitude }),
    () => { banner("Your browser didn't share your location. Pick your home on the map instead.", () => banner(null), "OK"); });
}

function edit(run) {
  stopPicking?.();
  state.editing = true;
  if (innerWidth <= 760) state.open = false;
  document.body.classList.add("card-open");
  $("card").hidden = false;
  draw();
  // The editor works on the run as it's filed, not flipped or turned.
  const taken = new Set([...state.runs.map((r) => r.slug), ...state.published.keys(), ...state.index.removed]);
  openEditor({ card: $("card"), map, run: run && { ...run, ...run.filed }, taken, done: finishEdit });
}

async function publish() {
  stopPicking?.();
  state.editing = true;
  if (innerWidth <= 760) state.open = false;
  drawList();
  document.body.classList.add("card-open");
  // Someone else may have published since this page loaded.
  try { state.index = await getIndex(); } catch { /* keep what we have */ }
  openPublish({ card: $("card"), index: state.index, checked: store.get("checked", []), edits: store.get("edits", {}), removed: store.get("removed", []).map((slug) => [slug, state.published.get(slug)?.name || slug]), done: finishEdit });
}

function finishEdit(slug) {
  state.editing = false;
  choose(slug ?? state.chosen);
}

// --------------------------------------------------------------- Start

const makeMap = () => new RunMap("map", { theme: state.theme, others: state.others, metro: state.metro }, {
  onPick: (slugs) => {
    if (state.editing) return;
    // Clicking again where runs overlap moves on to the next one.
    if (!slugs.length && !state.chosen) return state.place && setPlace(null);
    choose(slugs.length ? slugs[(slugs.indexOf(state.chosen) + 1) % slugs.length] : null, { move: slugs.length > 0 && !state.chosen });
  },
  onPlace: (place) => { if (!state.editing) setPlace(place.name === state.place?.name ? null : place); },
  onHover: (slug, point, names) => { if (!state.editing) hover(slug, point, names); },
  onTheme: switchTheme,
  onMetro: switchMetro,
  onOthers: (on) => { state.others = on; store.set("others", on); },
  onStuck: () => banner("The background map isn't loading. Your runs still work.", () => banner(null), "OK"),
});

async function start() {
  document.documentElement.dataset.theme = state.theme;
  try { map = makeMap(); } catch (error) {
    console.warn("No map:", error.message);
    return banner("This browser can't draw the map. Try a newer one, such as Chrome, Safari or Firefox.");
  }
  if (new URLSearchParams(location.search).has("debug")) window.trailmapper = { state, map };
  draw();
  addEventListener("keydown", (e) => { if (e.key === "Escape" && !state.editing && !map.picking) { if (state.chosen) choose(null); else if (state.place) setPlace(null); } });
  addEventListener("hashchange", () => { const slug = location.hash.slice(1); if (!state.editing && slug !== (state.chosen || "")) choose(state.runs.some((r) => r.slug === slug) ? slug : null); });
  await Promise.all([map.ready, getJSON("data/transit.json").then((d) => { transit = new Transit(d); }).catch((e) => console.warn("No travel times:", e.message)),
    getJSON("data/closures.json").then((d) => setClosures(d)).catch((e) => console.warn("No closures:", e.message))]);
  placeHome();
  if (state.metro) switchMetro(true);
  try { await loadRuns(); } catch (error) {
    console.warn("No runs:", error.message);
    state.waiting = "Not loaded";
    draw();
    return banner("The runs aren't loading. Check your connection and try again.", () => location.reload(), "Try again");
  }
  setTimeout(catchUp, 5000);
  getJSON("data/trails.json").then((d) => map.addTrails(otherTrails(d.lines.map((line) => decodeLine(line, 1e4))))).catch((e) => console.warn("No trail overview:", e.message));
  const wanted = location.hash.slice(1);
  if (state.runs.some((r) => r.slug === wanted)) choose(wanted);
  else {
    const all = state.runs.filter((r) => r.path).flatMap((r) => r.path);
    if (all.length) map.fit(all, { ...sidePadding(), right: 60, ...(innerWidth <= 760 ? { bottom: 110 } : {}) });
  }
}

start();
