// The outbox: anything you do with no signal waits here and goes when the connection is back, once each.
//
//   const box = createOutbox({ store: idbStore(), send: item => api.call(item) });
//   await box.add({ key: "vote:2026-12-02", kind: "vote", body: { d, c, n } });   // a second add with the same key replaces it
//   await box.flush();                                                         // true once it's empty
//
// Items are kept by key, so the same thing tapped twice (or retried) is only ever sent once: a vote is keyed by its
// day, an upvote by its question. Each send is tried in the order they were made. A send that fails for good (the
// server said no: a 4xx other than 401, 408 or 429) is dropped and reported to onDrop; any other failure (no signal,
// a timeout, the server down) stops the flush and keeps everything for the next one.
// No screen code: tests/outbox.test.mjs runs it in Node with memoryStore().

export const permanent = e => !!e && e.status >= 400 && e.status < 500 && ![401, 408, 429].includes(e.status);

export function createOutbox({ store, send, onSent = () => {}, onDrop = () => {} }){
  let flushing = null, stuck = false;
  const box = {
    async add(item){
      if (!item || !item.key) throw new Error("an outbox item needs a key");
      await store.put({ ...item, at: item.at || Date.now() });
    },
    async remove(key){ await store.del(key); },
    async list(){ return (await store.all()).sort((a, b) => a.at - b.at); },
    async has(key){ return (await store.all()).some(x => x.key === key); },
    // Saved, but not sent yet because the last try had no connection.
    get stuck(){ return stuck; },
    flush(){
      return flushing ||= (async () => {
        try{
          for (;;){
            const next = (await box.list())[0];
            if (!next) return true;
            let result;
            try{ result = await send(next); }
            catch(e){
              if (permanent(e)){ await store.del(next.key); onDrop(next, e); continue; }
              stuck = true; return false;
            }
            // Only the item that was sent goes: one added again with the same key while it was on its way stays.
            const now = (await store.all()).find(x => x.key === next.key);
            if (now && now.at === next.at) await store.del(next.key);
            stuck = false; onSent(next, result);
          }
        } finally { flushing = null; }
      })();
    }
  };
  return box;
}

// For tests, and for browsers with no storage at all.
export function memoryStore(){
  const m = new Map();
  return { async all(){ return [...m.values()].map(x => ({ ...x })); }, async put(x){ m.set(x.key, { ...x }); }, async del(k){ m.delete(k); } };
}

// IndexedDB (database "verd", store "outbox"), or this browser's localStorage where IndexedDB can't open (some
// private windows). Votes saved by the old Verd (localStorage es_outbox) come along once.
export function idbStore(){
  const ls = {
    read(){ try{ return JSON.parse(localStorage.getItem("es_outbox2") || "[]"); }catch{ return []; } },
    write(a){ try{ localStorage.setItem("es_outbox2", JSON.stringify(a)); }catch{} },
    async all(){ return ls.read(); }, async put(x){ ls.write([...ls.read().filter(y => y.key !== x.key), x]); }, async del(k){ ls.write(ls.read().filter(y => y.key !== k)); }
  };
  let db = null;
  const open = () => db ||= new Promise(res => {
    try{
      const r = indexedDB.open("verd", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("outbox", { keyPath: "key" });
      r.onsuccess = () => res(r.result);
      r.onerror = r.onblocked = () => res(null);
    }catch{ res(null); }
  });
  const tx = async (mode, fn) => {
    const d = await open();
    if (!d) return fn(null);
    return new Promise((res, rej) => {
      try{ const t = d.transaction("outbox", mode), s = t.objectStore("outbox"), r = fn(s); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); }
      catch(e){ rej(e); }
    });
  };
  const store = {
    async all(){ return (await tx("readonly", s => s ? s.getAll() : null)) || (await open() ? [] : ls.read()); },
    async put(x){ if (await open()) await tx("readwrite", s => s.put(x)); else await ls.put(x); },
    async del(k){ if (await open()) await tx("readwrite", s => s.delete(k)); else await ls.del(k); }
  };
  // The old outbox: [{ d, c, n, place }], one vote a day.
  (async () => {
    try{
      const old = JSON.parse(localStorage.getItem("es_outbox") || "[]");
      for (const v of old) await store.put({ key: "vote:" + v.d, kind: "vote", body: { d: v.d, c: v.c, n: v.n, place: v.place }, at: Date.now() });
      localStorage.removeItem("es_outbox");
    }catch{}
  })();
  return store;
}
