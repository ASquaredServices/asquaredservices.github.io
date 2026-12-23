// Drop-down menus in the page's own style.

import { h, icon } from "./util.js";
import { ICONS } from "./icons.js";

let close = null;

// A button that opens a menu under itself. `items` are { text, picture, on,
// act }, where `on` marks the current choice. `name` tells the buttons apart,
// so that focus can return to the right one after the page is redrawn.
export function menuButton(name, { label, picture, text, items, note, className = "" }) {
  const button = h("button", { type: "button", className: "opens " + className, "aria-haspopup": "menu", "aria-expanded": "false", "aria-label": label + ": " + text, title: label, "data-menu": name, onclick: () => (close ? close() : open(button, items, label, note)) },
    picture && icon(picture, 16), h("span", {}, text), icon(ICONS.more, 14));
  return button;
}

function open(button, items, label, note) {
  const name = button.dataset.menu, picks = items.some((i) => i.on !== undefined);
  const menu = h("div", { className: "menu", role: "menu", "aria-label": label },
    items.map((i) => h("button", {
      type: "button", tabIndex: -1, role: picks ? "menuitemradio" : "menuitem", "aria-checked": picks ? String(!!i.on) : null,
      onclick: () => { shut(); i.act(); document.querySelector(`[data-menu="${name}"]`)?.focus({ preventScroll: true }); },
    }, i.picture && icon(i.picture, 16), h("span", {}, i.text), i.on && icon(ICONS.check, 15))),
    note && h("p", {}, note));
  const buttons = [...menu.querySelectorAll("button")];

  const away = (event) => { if (!menu.contains(event.target) && !button.contains(event.target)) shut(); };
  const keys = (event) => {
    const at = buttons.indexOf(document.activeElement), to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (event.key === "Escape" || event.key === "Tab") { shut(); button.focus(); } else if (to !== undefined) buttons[(to + buttons.length) % buttons.length].focus(); else return;
    event.preventDefault();
    event.stopPropagation();
  };
  function shut() {
    close = null;
    menu.remove();
    button.setAttribute("aria-expanded", "false");
    removeEventListener("pointerdown", away, true);
    removeEventListener("keydown", keys, true);
    removeEventListener("resize", shut);
  }
  close = shut;
  button.setAttribute("aria-expanded", "true");
  document.body.append(menu);

  // Under the button if there's room, otherwise above it.
  const box = button.getBoundingClientRect(), below = innerHeight - box.bottom - 12, above = box.top - 12, up = below < Math.min(menu.offsetHeight, 240) && above > below;
  Object.assign(menu.style, {
    minWidth: box.width + "px", maxHeight: Math.min(320, up ? above : below) + "px",
    left: Math.max(8, Math.min(box.left, innerWidth - Math.max(menu.offsetWidth, box.width) - 8)) + "px",
    ...(up ? { bottom: innerHeight - box.top + 4 + "px" } : { top: box.bottom + 4 + "px" }),
  });
  addEventListener("pointerdown", away, true);
  addEventListener("keydown", keys, true);
  addEventListener("resize", shut);
  const now = buttons[items.findIndex((i) => i.on)];
  now?.scrollIntoView({ block: "center" });
  (now || buttons[0]).focus({ preventScroll: true });
}
