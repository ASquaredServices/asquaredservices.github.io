// Small helpers shared by the other files.

export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "style") for (const [k, v] of Object.entries(value)) node.style.setProperty(k, v);
    else if (key in node && key !== "list" && key !== "form") node[key] = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...real(children));
  return node;
}

const real = (children) => children.flat(3).filter((c) => c !== null && c !== undefined && c !== false);
export const fill = (node, ...children) => node.replaceChildren(...real(children));

// Fills a panel again. When someone is using the keyboard, it stays on the same
// button, or goes to the first one if that button is gone.
export function refill(panel, ...children) {
  const name = (node) => node.dataset.menu || node.dataset.slug || node.getAttribute("aria-label") || [...node.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)?.data;
  const at = panel.querySelector(":focus-visible"), was = at && name(at);
  fill(panel, ...children);
  if (!was) return;
  const buttons = [...panel.querySelectorAll("button, summary")];
  (buttons.find((b) => name(b) === was) || buttons[0])?.focus({ preventScroll: true });
}

// Asks in a small box at the bottom of a card before doing something that can't
// be undone. The careful answer comes first and has the focus.
export function askFirst(card, { text, no, yes, act }) {
  card.querySelector(".ask")?.remove();
  const stay = () => { box.remove(); was?.focus?.({ preventScroll: true }); }, was = document.activeElement;
  const careful = h("button", { type: "button", onclick: stay }, no);
  const box = h("div", { className: "ask", role: "alertdialog", "aria-label": text, onkeydown: (e) => { if (e.key === "Escape") { e.stopPropagation(); stay(); } } },
    h("p", {}, text),
    h("div", { className: "bar" }, careful, h("button", { type: "button", className: "risky", onclick: () => { box.remove(); act(); } }, yes)));
  card.append(box);
  careful.focus({ preventScroll: true });
}

const SVG = "http://www.w3.org/2000/svg";
export function icon(d, size = 18) {
  const svg = document.createElementNS(SVG, "svg"), path = document.createElementNS(SVG, "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("icon");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}

export const store = {
  get(key, fallback) {
    try { return JSON.parse(localStorage.getItem("trailmapper." + key)) ?? fallback; } catch { return fallback; }
  },
  set(key, value) {
    try {
      if (value === null) localStorage.removeItem("trailmapper." + key);
      else localStorage.setItem("trailmapper." + key, JSON.stringify(value));
    } catch { /* private browsing: settings last until the page closes */ }
  },
};

export const slugify = (name) => name.toLowerCase().replace(/½/g, "half").normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

// 95 -> "1h 35m"
export function duration(minutes) {
  const m = Math.round(minutes);
  if (m < 60) return m + " min";
  return Math.floor(m / 60) + "h" + (m % 60 ? " " + (m % 60) + "m" : "");
}

// 485 -> "8:05 am"
export function clock(minutes) {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440, hour = Math.floor(m / 60);
  return ((hour + 11) % 12 + 1) + ":" + String(m % 60).padStart(2, "0") + (hour < 12 ? " am" : " pm");
}

// Races get slower with distance at a well-known rate (Riegel's formula), and
// easy runs do too: a 9:30 mile over 3 miles is about 10:25 over 13.
export const paceFor = (miles, pace) => pace * Math.max(1, miles / 3) ** 0.06;

// Minutes lost to traffic lights, to sidewalks and crossings, and to crowds.
const LIGHT = 0.4, STREET_MILE = 0.4, CROWDED_MILE = 0.3;

export function runTime(run, pace) {
  const street = run.miles * (1 - (run.onTrail ?? 50) / 100), lights = run.lights ?? Math.round(street * 4);
  const crowded = (run.cons || []).includes("Crowded");
  const delay = lights * LIGHT + street * STREET_MILE + (crowded ? run.miles * CROWDED_MILE : 0);
  return { minutes: run.miles * paceFor(run.miles, pace) + delay, delay };
}

export function paceText(pace) {
  const seconds = Math.round(pace * 60);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}
