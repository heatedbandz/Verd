// A stylesheet that downloads with the screen that needs it, not with Today. Works the same unbuilt (the tests serve
// the files as they are) and built (Vite copies a file named by new URL(..., import.meta.url) and rewrites the name).
//
//   const ready = loadCss(new URL("./rewards.css", import.meta.url).href);   ...   await ready;
const done = new Map();
export function loadCss(href){
  if (done.has(href)) return done.get(href);
  const p = new Promise(resolve => {
    if (typeof document === "undefined") return resolve();
    const l = document.createElement("link"); l.rel = "stylesheet"; l.href = href;
    l.onload = l.onerror = () => resolve();
    document.head.append(l);
    setTimeout(resolve, 3000);   // never hold a screen up for long over its styles
  });
  done.set(href, p);
  return p;
}
