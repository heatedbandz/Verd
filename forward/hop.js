// Verd moved from this address (https://heatedbandz.github.io/Verd/) to its own site. Every page here sends people
// on to it, keeping the link they opened, so a day's results (?d=) and invites (#f=, #i=) still work.
// A phone that used Verd here saved its sign-in, answers, streak and friends on this address, where the new site
// can't read them. So it goes through the new site's moved.html (moved.js there), which asks for them back here,
// at carry.html, only if it has nothing saved yet. carry.html sends them nowhere but the new site, and only with
// the one-time code moved.html made for that tab. Nothing here ever uses the sign-in itself, or the database.
// Served by .github/workflows/pages.yml, which fills in the new address.
(function(){
  var NEW = "__NEW_ADDRESS__";
  // Everything the old Verd saved, except copies of results and questions ("res:", "q:"), which the new site fetches.
  function keys(){
    var out = [], i, k;
    try{ for (i = 0; i < localStorage.length; i++){ k = localStorage.key(i); if (/^es_/.test(k) && !/^es_(res|q):/.test(k)) out.push(k); } }catch(e){}
    return out;
  }
  function saved(k){ try{ return JSON.parse(localStorage.getItem("es_" + k) || "null"); }catch(e){ return null; } }
  function some(x){ return !!x && (typeof x !== "object" || Object.keys(x).length > 0); }
  function params(s){
    var h = {}, parts = s.split("&"), i, j;
    for (i = 0; i < parts.length; i++){ j = parts[i].indexOf("="); if (j > 0) h[parts[i].slice(0, j)] = parts[i].slice(j + 1); }
    return h;
  }

  if (/\/carry\.html$/.test(location.pathname)){
    var h = params(location.hash.slice(1)), data = {}, all = keys(), out, i;
    try{ history.replaceState(null, "", location.pathname); }catch(e){}
    // Only for a code the new site made, and back= only as the new site wrote it (encodeURIComponent's characters).
    if (!/^[0-9a-f]{32}$/.test(h.n || "") || !/^[\w.!~*'()%-]*$/.test(h.back || "")){ location.replace(NEW); return; }
    for (i = 0; i < all.length; i++) try{ data[all[i]] = localStorage.getItem(all[i]); }catch(e){}
    out = encodeURIComponent(JSON.stringify(data));
    // A very long link can fail on some phones. Past this size only what matters goes: the sign-in, answers,
    // streak, friends and names (a long unsent draft, say, stays behind).
    if (out.length > 30000){
      var slim = {};
      for (i = 0; i < all.length; i++)
        if (/^es_(sb|myVotes|outbox|imported|streakState|born|myName|nameSent|names|nicks|friends|sent|declined|addedIn|invite|id|myCode:.*|city|state|country|signin|pkce)$/.test(all[i])) slim[all[i]] = data[all[i]];
      out = encodeURIComponent(JSON.stringify(slim));
    }
    location.replace(NEW + "moved.html#carryn=" + h.n + "&back=" + (h.back || "") + "&carry=" + out);
    return;
  }

  // Any other page: on to the new address. A phone's old offline copy (sw.js) reloads with ?moved=, left out here.
  var q = location.search.replace(/^\?/, "").split("&").filter(function(p){ return p && !/^moved(=|$)/.test(p); }).join("&");
  var rest = (q ? "?" + q : "") + location.hash;
  var had = ["sb", "myVotes", "outbox", "friends", "myName", "born"].some(function(k){ return some(saved(k)); });
  location.replace(had ? NEW + "moved.html#back=" + encodeURIComponent(rest) : NEW + rest);
})();
