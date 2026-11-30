// Error reports through Sentry, only when the build names a DSN (VITE_SENTRY_DSN).
// Errors only: no performance tracing, no session replays, no breadcrumbs, no sessions, no user and no IP address.
// Sentry is told not to keep the address a report came from (dataCollection.userInfo off: in this version of Sentry's
// code, sendDefaultPii no longer does that, and its default would keep the address and the city it's in).
// Addresses lose their query and #part, where sign-in codes and invite names live.
// The Sentry code loads after today's question is on screen; errors before that are kept and sent once it has.
// Each report says which build sent it (production, preview or local), as the build was told by Vercel: the live
// site has a vercel.app address too, so the address can't tell.
const early = [];
const onError = e => { if (early.length < 10) early.push(e.error || new Error(String(e.message || "error"))); };
const onRejection = e => { if (early.length < 10) early.push(e.reason instanceof Error ? e.reason : new Error(String(e.reason))); };
export function catchEarly(){ addEventListener("error", onError); addEventListener("unhandledrejection", onRejection); }

const bare = u => { try{ const x = new URL(u, location.href); return x.origin + x.pathname; }catch{ return ""; } };
export function scrub(event){
  delete event.user; delete event.breadcrumbs;
  if (event.request){ event.request = { url: bare(event.request.url || location.href) }; }
  for (const ex of (event.exception && event.exception.values) || [])
    for (const f of (ex.stacktrace && ex.stacktrace.frames) || []) if (f.filename) f.filename = bare(f.filename) || f.filename;
  return event;
}

export async function startErrors(dsn, release, environment){
  if (!dsn) return;
  let S;
  try{ S = await import("./sentry-lite.js"); }catch{ return; }
  // A client with only these integrations: Sentry's usual extras (breadcrumbs, sessions, page details) never load.
  const client = new S.BrowserClient({
    dsn, release, environment: environment || "local",
    transport: S.makeFetchTransport, stackParser: S.defaultStackParser, sendClientReports: false,
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, urlQueryParams: false },
    integrations: [S.globalHandlersIntegration(), S.linkedErrorsIntegration(), S.dedupeIntegration(),
      S.browserApiErrorsIntegration(), S.functionToStringIntegration(), S.eventFiltersIntegration()],
    beforeSend: scrub
  });
  S.getCurrentScope().setClient(client); client.init();
  removeEventListener("error", onError); removeEventListener("unhandledrejection", onRejection);
  for (const e of early.splice(0)) S.captureException(e);
}
