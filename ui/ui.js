// Shared by every screen: talking to Rust, building elements, messages and moving around.
export const { invoke } = window.__TAURI__.core;
export const { listen } = window.__TAURI__.event;
export const call = (channel, arg = null) => invoke("call", { channel, arg });
export const $ = (id) => document.getElementById(id);

/** Today's date here, not in UTC. */
export const today = () => new Date().toLocaleDateString("en-CA");

/** Builds an element. Text always goes in as text, so names can never run as HTML. */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((child) => child != null));
  return node;
}

export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.setAttribute("aria-hidden", "true");
  svg.append(use);
  return svg;
}

export const cents = (amount) => Math.round(amount * 100) / 100;
export const taka = (amount) => {
  const value = cents(Number(amount) || 0);
  return `৳ ${value.toLocaleString("en-IN", { minimumFractionDigits: value % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
};
export const day = (value) => {
  const date = new Date(`${value}T00:00`);
  return Number.isNaN(date.getTime()) ? value || "" : date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
};
export const when = (value) => new Date(value).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
export const count = (n, word) => `${n.toLocaleString("en-IN")} ${word}${n === 1 ? "" : "s"}`;

// ---------- Messages ----------

let toastTimer;
export function toast(message, action, onAction) {
  clearTimeout(toastTimer);
  $("toast-text").textContent = message;
  $("toast-action").hidden = !action;
  $("toast-action").textContent = action ?? "";
  $("toast-action").onclick = () => {
    hideToast();
    attempt(onAction);
  };
  $("toast").hidePopover();
  $("toast").showPopover();
  toastTimer = setTimeout(hideToast, action ? 8000 : 4500);
}
export const hideToast = () => $("toast").hidePopover();

/** Runs an action, shows what went wrong if it fails, and ignores double clicks on its button. */
export async function attempt(action, button) {
  if (button?.getAttribute("aria-busy") === "true") return;
  button?.setAttribute("aria-busy", "true");
  try {
    return await action();
  } catch (error) {
    toast(String(error?.message ?? error));
  } finally {
    button?.removeAttribute("aria-busy");
  }
}
export const onClick = (id, action) => $(id).addEventListener("click", () => attempt(action, $(id)));

/** Asks a question. Resolves to false, true, or the chosen value when there are choices. */
export function ask({ title, text = "", ok, cancel = "Cancel", choices }) {
  const dialog = $("dialog");
  $("dialog-title").textContent = title;
  $("dialog-text").textContent = text;
  $("dialog-ok").textContent = ok;
  $("dialog-cancel").textContent = cancel;
  $("dialog-choice").hidden = !choices;
  $("dialog-choice").replaceChildren(...(choices ?? []).map(([value, label]) => el("option", { value }, label)));
  dialog.returnValue = "";
  dialog.showModal();
  // Pressing Enter by accident should never discard or delete anything.
  (choices ? $("dialog-choice") : $("dialog-cancel")).focus();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok" && (choices ? $("dialog-choice").value : true)), { once: true });
  });
}

export function openMenu(button, actions) {
  const menu = $("menu");
  menu.replaceChildren(
    ...actions.map(([label, action, danger]) =>
      el("button", { className: danger ? "danger" : "", onclick: () => { menu.hidePopover(); attempt(action); } }, label)
    )
  );
  menu.showPopover({ source: button });
  const at = button.getBoundingClientRect();
  menu.style.left = `${at.right - menu.offsetWidth}px`;
  menu.style.top = `${at.bottom + menu.offsetHeight > innerHeight ? at.top - menu.offsetHeight : at.bottom + 4}px`;
  menu.firstElementChild.focus();
}

// ---------- Moving around ----------

export function show(view) {
  for (const section of document.querySelectorAll("main > section")) section.hidden = section.id !== `view-${view}`;
  for (const button of document.querySelectorAll(".nav")) {
    if (button.dataset.view === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  document.querySelector("main").scrollTop = 0;
}

/** How to open each page; every screen's script adds its own. */
export const open = {};

/** The invoice in the editor. */
export const editing = { id: null, invoice: null, squad: [], dirty: false };
