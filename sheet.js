// Sheets: one way to open anything over the page (the + menu, the overflow menu, sign-in, reports, the shortcuts).
// A <dialog> opened modally, so focus stays inside, Escape closes it, and the page behind can't be reached or
// read out. A bottom sheet on phones, a centred card on wide screens.
//
//   const s = openSheet({ title: "Report", build(body, close){ ... } });   s.close()
import { el, icon, calm } from "./util.js";

let open = null;
export const sheetOpen = () => !!open;

export function openSheet({ title, sub, build, onClose, label, cls }){
  if (open) open.close(true);
  const d = el("dialog", "sheet" + (cls ? " " + cls : ""));
  const head = el("div", "sheet-head"), h = el("h2", "sheet-title", title || "");
  h.id = "sheet-t-" + Math.random().toString(36).slice(2, 8);
  d.setAttribute("aria-labelledby", h.id);
  if (label) d.setAttribute("aria-label", label);
  const x = el("button", "icon-btn sheet-x"); x.type = "button"; x.setAttribute("aria-label", "Close"); x.innerHTML = icon("close");
  head.append(h, x);
  const body = el("div", "sheet-body");
  d.append(el("i", "sheet-grip"), head);
  if (sub) d.append(el("p", "sheet-sub", sub));
  d.append(body);
  document.body.append(d);
  const from = document.activeElement;
  let done = false;
  const close = quiet => {
    if (done) return; done = true; open = null;
    const finish = () => { try{ d.close(); }catch{} d.remove(); if (onClose && !quiet) onClose(); if (from && from.isConnected && !quiet) from.focus({ preventScroll: true }); };
    if (calm() || quiet) return finish();
    d.classList.add("out"); setTimeout(finish, 180);
  };
  x.onclick = () => close();
  d.addEventListener("cancel", e => { e.preventDefault(); close(); });
  // A tap on the dimmed page (the dialog's own box, outside its content) closes it.
  d.addEventListener("click", e => { if (e.target === d) close(); });
  const api = { el: d, body, close };
  open = api;
  build(body, close, api);
  try{ d.showModal(); }catch{ d.setAttribute("open", ""); }
  // The first thing to do, not the close button, gets focus.
  const first = body.querySelector("[autofocus], input, textarea, select, button, a[href]");
  if (first) first.focus({ preventScroll: true });
  return api;
}

// A list of actions in a sheet: [{ label, icon, run, danger }].
export function menu(title, items){
  return openSheet({ title, cls: "sheet-menu", build(body, close){
    const list = el("div", "menu");
    for (const it of items.filter(Boolean)){
      const b = el("button", "menu-item" + (it.danger ? " danger" : "")); b.type = "button";
      b.innerHTML = icon(it.icon || "right"); const t = el("span", "menu-text"); t.append(el("b", "", it.label)); if (it.sub) t.append(el("small", "", it.sub));
      b.append(t);
      b.onclick = () => { close(true); it.run(); };
      list.append(b);
    }
    body.append(list);
  } });
}

// A yes-or-no question in a sheet. Resolves true for yes.
export function confirmSheet({ title, body: text, yes, no = "Cancel", danger }){
  return new Promise(res => {
    let answered = false;
    openSheet({ title, onClose: () => { if (!answered) res(false); }, build(body, close){
      if (text) body.append(el("p", "sheet-p", text));
      const row = el("div", "sheet-actions"), y = el("button", "btn " + (danger ? "btn-danger" : "btn-primary"), yes), n = el("button", "btn btn-ghost", no);
      y.type = n.type = "button";
      y.onclick = () => { answered = true; close(); res(true); }; n.onclick = () => { answered = true; close(); res(false); };
      row.append(n, y); body.append(row);
    } });
  });
}
