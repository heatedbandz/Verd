// Google Analytics 4 for Verd: page views and ten events, nothing personal.
// It runs only when the build names a measurement ID (VITE_GA_ID), never for someone who said they're under 13,
// and in the EU, the UK and Switzerland only after a yes. What's sent: the event's name and small numbers or
// one-word labels (which question number, how many answers, where a sign-up started). Never names, emails, friend
// codes, @names, questions or answers. Google signals and ad personalisation are off, and the address goes without
// its query and #part, where sign-in codes and invite names live.
export const EVENTS = ["question_viewed", "vote_cast", "results_viewed", "share_clicked", "streak_extended",
  "signup_started", "signup_completed", "friend_request_sent", "friend_added", "invite_link_opened"];
// The EU, the EEA, the UK and Switzerland: they're asked first.
const ASK = new Set(["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT",
  "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE", "IS", "LI", "NO", "GB", "CH"]);
export function asksFirst(country){
  if (ASK.has(country)) return true;
  try{ return /^Europe\//.test(Intl.DateTimeFormat().resolvedOptions().timeZone); }catch{ return false; }
}

let state = "waiting", queue = [], id = "";   // waiting (not started yet), on, off
// Only numbers and one-word labels get through.
function clean(params){
  const out = {};
  for (const [k, v] of Object.entries(params || {}))
    if ((typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && /^[a-z_]{1,20}$/.test(v))) out[k] = v;
  return out;
}
export function track(name, params){
  if (state === "off" || !EVENTS.includes(name)) return;
  const p = clean(params);
  if (state === "on") window.gtag("event", name, p);
  else if (queue.length < 30) queue.push([name, p]);   // before it starts: kept, then sent once it does
}
export function startAnalytics(measurementId){
  if (!measurementId || state === "on" || !/^G-[A-Z0-9]{4,16}$/.test(measurementId)) return;
  if (id){ window["ga-disable-" + id] = false; state = "on"; return; }   // turned back on from Me after a no
  id = measurementId; state = "on";
  window.dataLayer = window.dataLayer || [];
  window.gtag = function(){ window.dataLayer.push(arguments); };
  window.gtag("js", new Date());
  window.gtag("config", id, { allow_google_signals: false, allow_ad_personalization_signals: false, page_location: location.origin + location.pathname });
  const sc = document.createElement("script"); sc.async = true; sc.src = "https://www.googletagmanager.com/gtag/js?id=" + encodeURIComponent(id);
  document.head.append(sc);
  for (const [n, p] of queue.splice(0)) window.gtag("event", n, p);
}
// No, or under 13: nothing more is sent, and anything waiting is dropped.
export function stopAnalytics(){ state = "off"; queue = []; if (id) window["ga-disable-" + id] = true; }
