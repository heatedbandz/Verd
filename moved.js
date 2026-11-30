// The new site's half of the move from Verd's old address, https://heatedbandz.github.io/Verd/ (forward/ in this
// repo). The old address sends people here on their way in, with the link they opened in back=.
// A phone that used Verd there saved its sign-in, answers, streak and friends there, and a site can only read what
// was saved on its own address. So when this phone has nothing saved here yet, this page asks the old address for
// its copy (forward/carry.html) and takes it in. Then it opens Verd with the link the person came from.
// It only takes in a copy it asked for itself, in this same tab: a made-up link carrying someone else's sign-in does
// nothing. It never replaces anything already saved here, and it asks once per tab, so it can't go round in circles.
(function(){
  var OLD = "https://heatedbandz.github.io/Verd/";
  var HOME = new URL("./", location.href);   // Verd itself: this page's own folder
  var h = {}, parts = location.hash.slice(1).split("&"), i, j;
  for (i = 0; i < parts.length; i++){ j = parts[i].indexOf("="); if (j > 0) h[parts[i].slice(0, j)] = parts[i].slice(j + 1); }
  // Where to go next: Verd, with the ?query and #part of the link that was opened (a day's results, an invite).
  // Only those two parts are taken from it, so it can't lead anywhere else.
  var back = "", to = HOME.pathname;
  try{ back = decodeURIComponent(h.back || ""); var u = new URL(back, HOME); to += u.search + u.hash; }catch(e){ back = ""; }
  function go(){ location.replace(to); }
  function tab(k, v){ try{ if (v === undefined) return sessionStorage.getItem(k); if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); }catch(e){} return null; }
  function saved(k){ try{ return JSON.parse(localStorage.getItem(k) || "null"); }catch(e){ return null; } }
  // Nothing saved here yet: no sign-in and no answers.
  function empty(){ var sb = saved("es_sb"), v = saved("es_myVotes"); return !(sb && sb.rt) && !(v && typeof v === "object" && Object.keys(v).length); }
  function nonce(){
    try{ var b = new Uint8Array(16), s = "", k; crypto.getRandomValues(b); for (k = 0; k < b.length; k++) s += (b[k] < 16 ? "0" : "") + b[k].toString(16); return s; }
    catch(e){ return ""; }
  }
  // What came back: every key the old Verd saved, as it saved it. Saved answers for a day and question copies
  // ("res:", "q:") are fetched fresh here instead.
  function take(raw){
    var data, k, v, n = 0;
    try{ data = JSON.parse(decodeURIComponent(raw)); }catch(e){ return; }
    if (!data || typeof data !== "object" || Array.isArray(data)) return;
    for (k in data){
      if (!Object.prototype.hasOwnProperty.call(data, k)) continue;
      v = data[k];
      if (!/^es_[A-Za-z0-9:._-]{1,80}$/.test(k) || /^es_(res|q):/.test(k) || typeof v !== "string" || v.length > 200000) continue;
      try{ JSON.parse(v); localStorage.setItem(k, v); n++; }catch(e){}
    }
    tab("es_carried", String(n));
  }
  // The address bar never keeps any of this (the copy holds a sign-in).
  try{ history.replaceState(null, "", location.pathname); }catch(e){}
  if ("carry" in h){
    var want = tab("es_carryN");
    tab("es_carryN", null);
    if (want && h.carryn === want && empty()) take(h.carry);
    return go();
  }
  if (!empty() || tab("es_carryAsked")) return go();
  var n = nonce();
  tab("es_carryN", n); tab("es_carryAsked", "1");
  // A browser that keeps nothing for the tab can't tell its own copy from a made-up one, so it doesn't ask.
  if (!n || tab("es_carryN") !== n) return go();
  location.replace(OLD + "carry.html#n=" + n + "&back=" + encodeURIComponent(back));
})();
