// Cloudflare Turnstile, the bot check before Verd makes an account. Only when the build names a site key
// (VITE_TURNSTILE_SITE_KEY) and the database's sign-in has CAPTCHA protection on with the matching secret.
// Most people never see it: it runs in the background, and only when Cloudflare isn't sure does a small card
// ask for one tap. Its code loads from Cloudflare the first time an account is made, never before.
let api = null;
function load(){
  return api ||= new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"; s.async = true;
    s.onload = () => window.turnstile ? res(window.turnstile) : rej(new Error("turnstile"));
    s.onerror = () => { api = null; s.remove(); rej(new Error("turnstile didn't load")); };
    document.head.append(s);
  });
}
// A one-time token for one sign-up. card: shown only if the check needs a tap; slot: where the check goes.
export async function captchaToken(sitekey, card, slot){
  const ts = await load();
  return new Promise((res, rej) => {
    let id = null, over = false;
    const done = (f, v) => { if (over) return; over = true; clearTimeout(t); card.hidden = true; try{ if (id !== null) ts.remove(id); }catch{} f(v); };
    const t = setTimeout(() => done(rej, new Error("turnstile timed out")), 120000);
    id = ts.render(slot, {
      sitekey, action: "signup", appearance: "interaction-only", retry: "never", "refresh-expired": "never",
      callback: tok => done(res, tok),
      "error-callback": () => { done(rej, new Error("turnstile error")); return true; },
      "timeout-callback": () => done(rej, new Error("turnstile timed out")),
      "unsupported-callback": () => done(rej, new Error("turnstile unsupported")),
      "before-interactive-callback": () => { card.hidden = false; }
    });
  });
}
