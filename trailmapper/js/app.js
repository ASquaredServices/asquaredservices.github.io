// Trailmapper: loads the runs, works out trips, and draws the list and cards.

import { CONFIG } from "../config.js";
import { h, fill, icon, store, duration, clock, runMinutes, paceText } from "./util.js";
import { meters, decodeLine, unpackKinds } from "./osm.js";
import { Transit, turnedAround, DAYS } from "./transit.js";
import { RunMap, natureColor } from "./map.js";
import { openEditor, openPublish, openChanges, runFile } from "./edit.js";

const $ = (id) => document.getElementById(id);
const ICONS = {
  home: "M4 11 12 4l8 7M6 9.5V20h12V9.5M10 20v-6h4v6",
  close: "M6 6l12 12M18 6 6 18",
  plus: "M12 5v14M5 12h14",
  list: "M4 7h16M4 12h16M4 17h16",
  down: "M12 5v14M6 13l6 6 6-6",
  up: "M12 19V5M6 11l6-6 6 6",
  out: "M8 16 17 7M9 7h8v8",
  check: "m5 12.5 4.5 4.5L19 7.5",
  link: "M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1-1",
};

export const state = {
  runs: [], published: new Map(), index: { runs: [], confirmed: [] }, chosen: null, hover: null,
  sort: store.get("sort", "miles"), down: store.get("down", false),
  time: store.get("time", null), day: [6, 0].includes(new Date().getDay()) ? (new Date().getDay() ? 1 : 2) : 0,
  show: "all", home: store.get("home", null) || CONFIG.home, pace: store.get("pace", CONFIG.pace),
  open: innerWidth > 760, editing: false, homeMenu: false,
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
    miles: file.miles ?? (path ? Math.round(length(path) * 100) / 100 : file.first?.miles ?? null),
    natureness: file.natureness ?? null,
  };
}

async function getJSON(url) {
  const response = await fetch(url, { cache: "no-cache" });
  if (!response.ok) throw new Error(url + " answered " + response.status);
  return response.json();
}

async function loadRuns() {
  state.index = { runs: [], confirmed: [], ...await getJSON("runs/index.json") };
  const load = async (slug) => {
    try { state.published.set(slug, await getJSON(`runs/${slug}.json`)); } catch (error) { console.warn("Skipped a run file:", slug, error.message); }
  };
  await Promise.all(state.index.runs.map(load));
  rebuild();
  // Runs added on GitHub show up without anyone editing runs/index.json.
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
  if (extra.length) { await Promise.all(extra.map(load)); rebuild(); }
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
    .concat(Object.entries(edits).map(([slug, file]) => prepare(slug, file, true, false)));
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

// Works out travel and total times for every run from the current home.
function plan() {
  const home = [state.home.lat, state.home.lon];
  const going = transit?.reach(home, state.day, true), coming = transit?.reach(home, state.day, false);
  for (const run of state.runs) {
    run.running = run.miles ? runMinutes(run.miles, state.pace) : null;
    run.there = run.back = run.travel = run.total = null;
    if (!run.path || !transit) continue;
    run.there = transit.trip(going, run.path[0]);
    run.back = turnedAround(transit.trip(coming, run.path[run.path.length - 1]));
    if (run.there && run.back) { run.travel = run.there.minutes + run.back.minutes; run.total = run.travel + run.running; }
  }
  draw();
}

// ---------------------------------------------------------------- List

const SORTS = {
  miles: { label: "Length", value: (r) => r.miles, text: (r) => r.miles ? r.miles.toFixed(1) + " mi" : "?", low: true },
  travel: { label: "Travel", value: (r) => r.travel, text: (r) => r.travel === null ? "?" : duration(r.travel), low: true },
  total: { label: "Total time", value: (r) => r.total, text: (r) => r.total === null ? "?" : duration(r.total), low: true },
  nature: { label: "Natureness", value: (r) => r.natureness, text: (r) => r.natureness ?? "?", low: false },
};

const SHOWS = {
  all: { label: "All", test: () => true },
  new: { label: "New to me", test: (r) => !r.done },
  done: { label: "Already run", test: (r) => r.done },
  check: { label: "To check", test: (r) => r.path && !r.confirmed },
};

const room = () => state.time ? (state.time.to - state.time.from + 1440) % 1440 : null;

function arranged() {
  const sort = SORTS[state.sort] || SORTS.miles, sign = (sort.low ? 1 : -1) * (state.down ? -1 : 1);
  const runs = state.runs.filter(SHOWS[state.show].test);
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

function row(run) {
  const sort = SORTS[state.sort] || SORTS.miles, free = room();
  const others = Object.entries(SORTS).filter(([k]) => k !== state.sort && k !== "nature").map(([k, s]) => {
    const text = s.text(run);
    return text === "?" ? null : k === "miles" ? text : k === "travel" ? text + " travel" : text + " total";
  }).filter(Boolean);
  if (free !== null && run.total > free) others.unshift(duration(run.total - free) + " too long");
  return h("li", {},
    h("button", {
      type: "button", className: "run" + (run.slug === state.chosen ? " chosen" : ""), "data-slug": run.slug,
      onclick: () => choose(run.slug),
      onmouseenter: () => hover(run.slug), onmouseleave: () => hover(null), onfocus: () => hover(run.slug), onblur: () => hover(null),
    },
      h("span", { className: "run-name" }, run.name, run.done && h("span", { className: "tick", title: "Already run" }, icon(ICONS.check, 14))),
      h("span", { className: "run-figure" }, String(sort.text(run))),
      h("span", { className: "run-more" }, run.path ? others.join(", ") : "Needs a route"),
      run.path && h("span", { className: "nature", title: run.natureness === null ? "Natureness not measured yet" : "Natureness " + run.natureness },
        h("i", { style: { width: (run.natureness ?? 0) + "%", background: natureColor(run.natureness) } })),
    ));
}

function drawList() {
  const { fits, over, unmapped } = arranged(), list = $("list"), scroll = list.querySelector(".runs")?.scrollTop || 0;
  const unsaved = Object.keys(store.get("edits", {})).length + store.get("checked", []).length;
  document.body.classList.toggle("list-open", state.open);
  if (!state.open) {
    fill(list, h("button", { type: "button", className: "opener", onclick: () => { state.open = true; draw(); } }, icon(ICONS.list), h("b", {}, "Trailmapper"), h("span", {}, state.runs.length + " runs")));
    return;
  }
  const group = (title, runs, className) => runs.length ? [title && h("h2", {}, title), h("ul", { className }, runs.map(row))] : [];
  const time = state.time;
  fill(list, 
    h("header", {},
      h("h1", {}, "Trailmapper"),
      h("button", { type: "button", className: "quiet round", "aria-label": "Hide the list", onclick: () => { state.open = false; draw(); } }, icon(ICONS.close))),
    h("div", { className: "home" },
      h("button", { type: "button", className: "home-button", "aria-expanded": String(state.homeMenu), onclick: () => { state.homeMenu = !state.homeMenu; draw(); } },
        icon(ICONS.home), h("span", {}, "Starting from ", h("b", {}, state.home.name)), h("span", { className: "change" }, "Change")),
      state.homeMenu && h("div", { className: "home-menu" },
        h("button", { type: "button", onclick: pickHome }, "Pick home on the map"),
        navigator.geolocation && h("button", { type: "button", onclick: locate }, "Use where I am now"),
        state.home.name !== CONFIG.home.name && h("button", { type: "button", onclick: () => setHome(null) }, "Back to " + CONFIG.home.name),
        h("p", {}, "Your home is saved in this browser only."))),
    h("div", { className: "sorts", role: "group", "aria-label": "Sort by" }, Object.entries(SORTS).map(([key, sort]) =>
      h("button", {
        type: "button", "aria-pressed": String(state.sort === key),
        onclick: () => { state.down = state.sort === key ? !state.down : false; state.sort = key; store.set("sort", key); store.set("down", state.down); draw(); },
      }, sort.label, state.sort === key && icon(sort.low === state.down ? ICONS.down : ICONS.up, 13)))),
    h("div", { className: "time" },
      h("label", { className: "switch" }, h("input", { type: "checkbox", checked: !!time, onchange: (e) => setTime(e.target.checked ? {} : null) }), h("span", {}, "I'm free")),
      time ? [
        h("input", { type: "time", value: toTime(time.from), "aria-label": "Free from", onchange: (e) => e.target.value && setTime({ from: fromTime(e.target.value) }) }), h("span", {}, "to"),
        h("input", { type: "time", value: toTime(time.to), "aria-label": "Free until", onchange: (e) => e.target.value && setTime({ to: fromTime(e.target.value) }) }),
      ] : h("span", { className: "hint" }, "Set a time frame to see what fits"),
      h("select", { "aria-label": "Day", onchange: (e) => { state.day = +e.target.value; plan(); } }, DAYS.map((d, i) => h("option", { value: i, selected: i === state.day }, d[0].toUpperCase() + d.slice(1))))),
    h("div", { className: "shows", role: "group", "aria-label": "Show" }, Object.entries(SHOWS).filter(([key, show]) => key !== "check" || state.show === key || state.runs.some(show.test)).map(([key, show]) =>
      h("button", { type: "button", "aria-pressed": String(state.show === key), onclick: () => { state.show = key; draw(); } }, show.label))),
    h("div", { className: "runs" },
      group(time && `Fits ${clock(time.from)} to ${clock(time.to)}`, fits),
      time && !fits.length && h("p", { className: "none" }, "Nothing fits in " + duration(room()) + ". Try a longer time frame or a faster pace."),
      group("Too long for that", over, "dim"),
      group("Needs a route", unmapped, "dim")),
    h("footer", {},
      h("button", { type: "button", className: "main", onclick: () => edit(null) }, icon(ICONS.plus), "Add a run"),
      h("div", { className: "pace", role: "group", "aria-label": "Easy pace for 3 miles" },
        h("button", { type: "button", "aria-label": "Faster", onclick: () => setPace(-0.25) }, "−"),
        h("span", { title: "Easy pace for 3 miles. Longer runs are worked out a little slower." }, paceText(state.pace), h("small", {}, " /mi")),
        h("button", { type: "button", "aria-label": "Slower", onclick: () => setPace(0.25) }, "+")),
      unsaved > 0 && h("p", {}, unsaved === 1 ? "1 change is in this browser only. " : unsaved + " changes are in this browser only. ", h("button", { type: "button", className: "text", onclick: publishAll }, unsaved === 1 ? "Put it on the site" : "Put them on the site"))),
  );
  list.querySelector(".runs").scrollTop = scroll;
}

function setPace(change) {
  state.pace = Math.max(5, Math.min(16, state.pace + change));
  store.set("pace", state.pace);
  plan();
}

// ---------------------------------------------------------------- Card

const maps = (from, to) => "https://www.google.com/maps/dir/?" + new URLSearchParams({ api: 1, origin: from.join(","), destination: to.join(","), travelmode: "transit" });

const tripTitle = (title, trip) => h("h3", {}, title, trip?.legs.length > 0 && h("small", {}, duration(trip.minutes) + (trip.legs.some((l) => l.line) ? " with waits" : "")));

function tripSteps(trip, end) {
  if (!trip) return h("p", { className: "none" }, "No T, bus or train close enough. You'd need a ride.");
  if (!trip.legs.length) return h("p", { className: "none" }, "You're already there.");
  return h("ol", { className: "steps" }, trip.legs.map((leg) => leg.line
    ? h("li", {}, h("b", { className: "line", style: { "--line": leg.color } }, leg.line), ` to ${leg.to}`, h("span", {}, duration(leg.ride) + (leg.every[state.day] > 20 ? `, every ${Math.round(leg.every[state.day] / 5) * 5} min` : "")))
    : h("li", {}, `Walk to ${leg.to || end}`, h("span", {}, duration(Math.max(1, leg.walk))))));
}

function timeline(run) {
  if (run.total === null) return null;
  const parts = [["there", run.there.minutes, "Travel"], ["running", run.running, "Run"], ["back", run.back.minutes, "Back"]];
  const start = state.time?.from ?? null, free = room();
  let at = start;
  const marks = start === null ? null : [at, ...parts.map((p) => (at += p[1]))];
  return h("div", { className: "timeline" },
    h("div", { className: "bar" }, parts.map(([name, minutes, label]) => h("div", { className: name, style: { "flex-grow": Math.max(minutes, run.total * 0.08) } }, h("b", {}, duration(minutes)), h("span", {}, label)))),
    marks && h("p", {}, `Leave ${clock(marks[0])}, start running ${clock(marks[1])}, home by ${clock(marks[3])}. `,
      h("b", { className: free >= run.total ? "good" : "bad" }, free >= run.total ? duration(free - run.total) + " to spare." : duration(run.total - free) + " too long.")));
}

function drawCard() {
  const card = $("card");
  if (state.editing) return;
  const run = state.runs.find((r) => r.slug === state.chosen);
  card.hidden = !run;
  document.body.classList.toggle("card-open", !!run);
  if (!run) return card.replaceChildren();
  const home = [state.home.lat, state.home.lon], first = run.path?.[0], last = run.path?.[run.path.length - 1];
  const points = (title, items, className) => items?.length ? h("div", { className }, h("h3", {}, title), h("ul", {}, items.map((i) => h("li", {}, i)))) : null;
  const was = run.first;
  const changed = was?.miles && run.path && Math.abs(was.miles - run.miles) >= 0.3;
  const same = card.dataset.slug === run.slug, scroll = same ? card.scrollTop : 0;
  card.dataset.slug = run.slug;
  fill(card,
    h("header", {},
      h("div", {}, h("h2", {}, run.name), run.area && h("p", {}, run.area)),
      h("button", { type: "button", className: "quiet round", "aria-label": "Close", onclick: () => choose(null) }, icon(ICONS.close))),
    h("dl", { className: "facts" },
      h("div", {}, h("dt", {}, "Length"), h("dd", {}, run.miles ? run.miles.toFixed(1) : "?", h("small", {}, " mi"))),
      h("div", {}, h("dt", {}, "Natureness"), h("dd", { style: { color: natureColor(run.natureness) } }, String(run.natureness ?? "?"), run.natureness !== null && h("small", {}, " /100"))),
      h("div", {}, h("dt", {}, "Door to door"), h("dd", {}, run.total === null ? "?" : duration(run.total)))),
    run.alert && h("p", { className: "alert" }, run.alert),
    timeline(run),
    !run.path && h("div", { className: "note" }, h("p", {}, "This run needs a route before it can go on the map."), h("button", { type: "button", className: "main", onclick: () => edit(run) }, "Draw the route")),
    run.path && !run.confirmed && h("div", { className: "note" },
      h("p", {}, h("b", {}, run.rough ? "Approximate route. " : "Is this route right? "), run.rough ? "It hasn't been matched to real trails yet, so the length is a rough guess." : run.check || "It was traced from a map screenshot and matched to real trails, but nobody has checked it."),
      h("div", { className: "buttons" },
        !run.rough && h("button", { type: "button", className: "main", onclick: () => confirm(run) }, icon(ICONS.check), "Looks right"),
        h("button", { type: "button", onclick: () => edit(run) }, "Fix the route"))),
    run.onTrail !== undefined && h("section", { className: "shares" },
      [["On trails", run.onTrail], ["In parks or by water", run.inGreen]].map(([label, n]) => h("div", {}, h("span", {}, label), h("b", {}, n + "%"), h("i", {}, h("i", { style: { width: n + "%" } })))),
      h("p", {}, "Natureness is the average of these two.")),
    (run.pros?.length || run.cons?.length) ? h("section", { className: "sides" }, points("Pros", run.pros, "pros"), points("Cons", run.cons, "cons")) : null,
    run.notes && h("section", {}, h("h3", {}, "Notes"), h("p", {}, run.notes)),
    run.path && h("section", {}, tripTitle("Getting there", run.there), tripSteps(run.there, run.start || "the start"), h("a", { className: "out", href: maps(home, first), target: "_blank", rel: "noopener noreferrer" }, "Live directions", icon(ICONS.out, 14))),
    run.path && h("section", {}, tripTitle("Getting home", run.back), tripSteps(run.back, state.home.name), h("a", { className: "out", href: maps(last, home), target: "_blank", rel: "noopener noreferrer" }, "Live directions", icon(ICONS.out, 14))),
    h("section", { className: "small" },
      run.path && h("p", {}, "Travel times are estimates from the MBTA's usual schedule. Check live directions before you go."),
      was && (changed || was.travel) && h("p", {}, "First estimate: " + [was.miles && was.miles + " mi", was.travel && duration(was.travel) + " of travel"].filter(Boolean).join(", ") + "."),
      run.local && h("p", {}, h("b", {}, "Saved in this browser only. "), h("button", { type: "button", className: "text", onclick: () => publish(run.slug) }, "Put it on the site")),
      h("div", { className: "buttons" },
        h("button", { type: "button", onclick: () => edit(run) }, "Edit"),
        h("button", { type: "button", onclick: (e) => share(e.currentTarget) }, icon(ICONS.link, 15), "Copy link"),
        run.local && h("button", { type: "button", onclick: () => { dropLocal(run.slug); if (!state.published.has(run.slug)) choose(null); } }, state.published.has(run.slug) ? "Undo my changes" : "Delete"))),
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

const sidePadding = () => innerWidth > 760
  ? { top: 60, bottom: 60, left: state.open && (innerWidth > 1080 || !(state.chosen || state.editing)) ? 430 : 60, right: state.chosen || state.editing ? 440 : 60 }
  : { top: 60, bottom: Math.round(innerHeight * 0.58), left: 36, right: 36 };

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
    fill(tip, h("b", {}, run.name), h("span", {}, [run.miles && run.miles.toFixed(1) + " mi", run.total && duration(run.total) + " door to door"].filter(Boolean).join(", ")));
    tip.style.transform = `translate(${Math.min(point.x + 14, innerWidth - 230)}px, ${point.y + 14}px)`;
  }
}

function markMap() {
  if (!map) return;
  const { fits, over } = arranged(), limited = state.time || state.show !== "all";
  map.mark({ chosen: state.editing ? null : state.runs.find((r) => r.slug === state.chosen), hover: state.hover, shown: limited ? new Set((state.time ? fits : [...fits, ...over]).map((r) => r.slug)) : null });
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
  const pin = h("div", { className: "home-pin", title: state.home.name + ". Drag to change where you start from." }, icon(ICONS.home, 17));
  homePin = map.pin([state.home.lat, state.home.lon], pin, ([lat, lon]) => setHome({ name: "My home", lat, lon }));
}

function pickHome() {
  state.homeMenu = false;
  if (innerWidth <= 760) state.open = false;
  draw();
  const stop = () => { map.pick(null); banner(null); removeEventListener("keydown", escape); };
  const escape = (e) => { if (e.key === "Escape") stop(); };
  addEventListener("keydown", escape);
  banner("Click the map where your trips start.", stop);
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
  openEditor({ card: $("card"), map, run, taken: new Set(state.runs.map((r) => r.slug)), done: finishEdit });
}

function publish(slug) {
  state.editing = true;
  openPublish({ card: $("card"), slug, file: store.get("edits", {})[slug], exists: state.published.has(slug), done: () => finishEdit(slug) });
}

function publishAll() {
  state.editing = true;
  if (innerWidth <= 760) state.open = false;
  drawList();
  document.body.classList.add("card-open");
  openChanges({ card: $("card"), index: state.index, checked: store.get("checked", []), edits: store.get("edits", {}), one: publish, done: () => finishEdit() });
}

function finishEdit(slug, thenPublish) {
  state.editing = false;
  choose(slug ?? state.chosen);
  if (thenPublish) publish(slug);
}

// --------------------------------------------------------------- Start

async function start() {
  map = new RunMap("map", {
    onPick: (slugs) => {
      if (state.editing) return;
      // Clicking again where runs overlap moves on to the next one.
      choose(slugs.length ? slugs[(slugs.indexOf(state.chosen) + 1) % slugs.length] : null, { move: false });
    },
    onHover: hover,
    onStuck: () => banner("The background map isn't loading. Your runs still work.", () => banner(null), "OK"),
  });
  if (new URLSearchParams(location.search).has("debug")) window.trailmapper = { state, map };
  draw();
  addEventListener("keydown", (e) => { if (e.key === "Escape" && state.chosen && !state.editing && !map.picking) choose(null); });
  addEventListener("hashchange", () => { const slug = location.hash.slice(1); if (slug !== (state.chosen || "")) choose(state.runs.some((r) => r.slug === slug) ? slug : null); });
  const ready = Promise.all([map.ready, getJSON("data/transit.json").then((d) => { transit = new Transit(d); }).catch((e) => console.warn("No travel times:", e.message))]);
  await ready;
  getJSON("data/trails.json").then((d) => map.addTrails(d.lines.map((line) => decodeLine(line, 1e4)))).catch((e) => console.warn("No trail overview:", e.message));
  placeHome();
  await loadRuns();
  const wanted = location.hash.slice(1);
  if (state.runs.some((r) => r.slug === wanted)) choose(wanted);
  else {
    const all = state.runs.filter((r) => r.path).flatMap((r) => r.path);
    if (all.length) map.fit(all, { ...sidePadding(), right: 60, ...(innerWidth <= 760 ? { bottom: 110 } : {}) });
  }
}

start();
