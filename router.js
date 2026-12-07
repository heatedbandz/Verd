// Routes, the nav, the + sheet's entries and the desktop rail, from one registry.
//
//   registerRoute({ name: "debates", path: "/debates", flag: "FEATURE_DEBATES", title: "Debates",
//                   nav: { label: "Debates", icon: "debates", order: 2 }, swipe: true,
//                   load: () => import("./routes/debates.js") });
//
// A route module's default export is { mount(root, ctx), unmount() }. Its code is downloaded the first time the route
// opens, or earlier when the browser is idle or a finger lands on its nav item (prefetch). A route whose flag is off
// isn't in the nav, never downloads, and its address shows the not-found screen.
//
// Today is the one route that isn't downloaded: it's in the page itself (index.html, app.js), so the question is on
// screen in the first paint. Each route keeps its own scroll position, and only one is ever shown (the others are
// hidden outright, so nothing from one shows through another).
import { flag } from "./flags.js";

const routes = [], creates = [], rails = [];
const loaded = new Map();   // name -> Promise of the module
let current = null, ctxOf = () => ({}), onChange = () => {};
const scrollAt = new Map();

const on = r => !r.flag || flag(r.flag);
export function registerRoute(r){ routes.push({ swipe: false, ...r }); }
// The + sheet: what "new" means on each space. run() opens the flow.
export function registerCreate(c){ creates.push(c); }
// The right-hand rail on wide screens: render(el, ctx) fills it for its space.
export function registerRail(r){ rails.push(r); }
// Sections other threads add to Me and Settings: { id, order, flag, render(el, ctx) }. Me and Settings draw theirs
// first, then these in order (Me's own come at orders 10 to 40, Settings' at 10 to 90, so 45 lands in between).
const sections = { me: [], settings: [] };
export function registerMeSection(s){ sections.me.push({ order: 50, ...s }); }
export function registerSettingsSection(s){ sections.settings.push({ order: 50, ...s }); }
export const sectionsFor = where => (sections[where] || []).filter(on).sort((a, b) => a.order - b.order);
// Start hooks: fn(ctx) runs once, after the first screen is up, with the same ctx routes get (Thread 3 applies the
// saved look, fills #xpSlot and starts its measurement here). { flag } keeps one off with its feature.
const starts = [];
export function registerStart(fn, opts = {}){ starts.push({ fn, ...opts }); }
export function runStarts(ctx){
  for (const s of starts.splice(0)) if (on(s)){ try{ s.fn(ctx); }catch(e){ console.error("start hook", e); } }
}

export const navRoutes = () => routes.filter(r => r.nav && on(r)).sort((a, b) => a.nav.order - b.nav.order);
export const createsFor = space => creates.filter(c => on(c) && (!c.space || c.space === space || c.any));
export const allCreates = () => creates.filter(on);
export const railFor = space => rails.find(r => on(r) && r.space === space) || null;
export const currentRoute = () => current;
// The spaces a swipe moves between, in nav order (Today, Debates, Friends), whichever are on.
export const swipeRoutes = () => navRoutes().filter(r => r.swipe);

const strip = p => (p.replace(/\/+$/, "") || "/");
// The route for an address: its own path, or a path under it (/debates/abc), or null (not found).
export function routeFor(pathname){
  const p = strip(pathname);
  // Someone's own link, /@name, is the "person" route (registered with path "/@").
  if (/^\/@[A-Za-z0-9_]{1,30}$/.test(p)) return routes.find(x => x.path === "/@") || null;
  const r = routes.find(x => x.path === p || (x.path !== "/" && x.path !== "/@" && p.startsWith(x.path + "/")));
  return r || null;
}
export function prefetch(name){
  const r = routes.find(x => x.name === name);
  if (!r || !r.load || !on(r) || loaded.has(name)) return;
  // A failed download (no signal) is tried again on the next visit; a prefetch nobody waited for fails quietly.
  const p = r.load().catch(e => { loaded.delete(name); throw e; });
  p.catch(() => {});
  loaded.set(name, p);
}
// Prefetch the likely next route while the browser is idle (Me, the most opened after Today).
export function prefetchIdle(names){
  const go = () => names.forEach(n => { try{ prefetch(n); }catch{} });
  if ("requestIdleCallback" in window) requestIdleCallback(go, { timeout: 4000 }); else setTimeout(go, 2500);
}

// Where the route's base path ends and its own part starts: /debates/abc -> ["abc"].
const paramsOf = (r, pathname) => r.path === "/@" ? [strip(pathname).slice(2)] : strip(pathname).slice(r.path === "/" ? 1 : r.path.length + 1).split("/").filter(Boolean);

async function show(pathname, how){
  const r = routeFor(pathname), name = r && on(r) ? r.name : "notfound";
  const prev = current;
  if (prev) scrollAt.set(prev, scrollY);
  const views = document.querySelectorAll("[data-view]");
  let view = document.querySelector('[data-view="' + name + '"]');
  if (!view){
    view = document.createElement("section"); view.className = "view"; view.dataset.view = name; view.hidden = true;
    document.getElementById("views").append(view);
  }
  const swap = async () => {
    for (const v of views) if (v !== view) v.hidden = true;
    view.hidden = false; current = name;
    document.documentElement.dataset.route = name;
    if (r && on(r) && r.load && !view.dataset.mounted){
      view.setAttribute("aria-busy", "true");
      try{
        if (!loaded.has(name)) prefetch(name);
        const mod = (await loaded.get(name)).default;
        view.replaceChildren(); view.dataset.mounted = "1";
        await mod.mount(view, { ...ctxOf(), params: paramsOf(r, pathname), route: r });
        r.unmount = () => mod.unmount && mod.unmount(view);
      }catch(e){
        view.replaceChildren(errorScreen(() => { delete view.dataset.mounted; show(location.pathname, "retry"); }));
      }
      view.removeAttribute("aria-busy");
    } else if (r && on(r) && r.load && view.dataset.mounted){
      const mod = loaded.get(name) && (await loaded.get(name)).default;
      if (mod && mod.update) mod.update(view, { ...ctxOf(), params: paramsOf(r, pathname), route: r });
    }
    if (name === "notfound") view.replaceChildren(notFound());
    document.title = (r && on(r) && r.title ? r.title + " · " : "") + "Verd";
    // Back to where you were on this route; a new route starts at the top.
    scrollTo(0, how === "pop" || how === "nav" ? (scrollAt.get(name) || 0) : 0);
    onChange(name, r, how);
  };
  const vt = document.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches && !document.hidden && prev && prev !== name;
  if (vt){ document.documentElement.dataset.vt = (navIndex(name) < navIndex(prev) ? "back" : "fwd"); await document.startViewTransition(swap).finished.catch(() => {}); delete document.documentElement.dataset.vt; }
  else await swap();
}
const navIndex = name => { const i = navRoutes().findIndex(r => r.name === name); return i < 0 ? 99 : i; };

export function navigate(path, opts = {}){
  if (path === location.pathname + location.search && !opts.force) return show(location.pathname, "same");
  history[opts.replace ? "replaceState" : "pushState"]({ v: 1 }, "", path);
  return show(new URL(path, location.href).pathname, opts.how || "nav");
}

export function startRouter(opts){
  ctxOf = opts.ctx || ctxOf; onChange = opts.onChange || onChange;
  addEventListener("popstate", () => show(location.pathname, "pop"));
  // Links inside Verd move between routes without a page load.
  document.addEventListener("click", e => {
    const a = e.target instanceof Element && e.target.closest("a[data-route]");
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
    e.preventDefault(); navigate(a.getAttribute("href"));
  });
  return show(location.pathname, "start");
}

function notFound(){
  const box = document.createElement("div"); box.className = "nf";
  box.innerHTML = '<h1 class="nf-h">Nothing here</h1><p class="nf-p">This page doesn\'t exist, or isn\'t open yet.</p>' +
    '<a class="btn btn-primary" href="/" data-route>Go to today\'s question</a>';
  return box;
}
function errorScreen(retry){
  const box = document.createElement("div"); box.className = "nf";
  box.innerHTML = '<h1 class="nf-h">Couldn\'t open this</h1><p class="nf-p">Check your connection and try again.</p>';
  const b = document.createElement("button"); b.className = "btn btn-primary"; b.type = "button"; b.textContent = "Try again"; b.onclick = retry;
  box.append(b); return box;
}
