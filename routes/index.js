// Every route, nav item and + entry, in one place. Today is in the page itself; the rest download when first opened.
// Threads 2 and 3 fill in routes/debates.js and routes/friends.js and their + entries here; their flags keep them out
// of sight until they're done (flags.js).
import { registerRoute, registerCreate } from "../router.js";
import { currentScope } from "../today.js";

registerRoute({ name: "today", path: "/", title: "", swipe: true, nav: { label: "Home", icon: "life", order: 1 } });
// The bottom bar is Home, Explore, + and Me (2026-12-07). Debates open from Explore and Friends from Me.
registerRoute({ name: "explore", path: "/explore", title: "Explore", nav: { label: "Explore", icon: "search", order: 2 }, load: () => import("./explore.js") });
registerRoute({ name: "debates", path: "/debates", flag: "FEATURE_DEBATES", title: "Debates", load: () => import("./debates.js") });
registerRoute({ name: "friends", path: "/friends", flag: "FEATURE_FRIENDS", title: "Friends", load: () => import("./friends.js") });
registerRoute({ name: "me", path: "/me", title: "Me", nav: { label: "Me", icon: "me", order: 5 }, load: () => import("./me.js") });
registerRoute({ name: "settings", path: "/settings", title: "Settings", load: () => import("./settings.js") });
registerRoute({ name: "archive", path: "/archive", title: "Past verdicts", load: () => import("./archive.js") });
registerRoute({ name: "queue", path: "/queue", title: "Ask the world", load: () => import("./queue.js") });
// Someone's own link (/@name, for bios) and the page that says what Verd is, for people who arrived by a link.
registerRoute({ name: "person", path: "/@", title: "On Verd", load: () => import("./person.js") });
registerRoute({ name: "welcome", path: "/welcome", title: "Welcome to Verd", load: () => import("./welcome.js") });

// The + button: a new post for the tab you're on (Friends, World, Country, Near me), or a daily question to suggest.
// Debates add theirs on the Debates pages.
registerCreate({ space: "today", id: "post", label: "New post", sub: "For the tab you're on", icon: "plus",
  run: ctx => import("../posts.js").then(m => m.compose(ctx, () => dispatchEvent(new Event("verd:posted")), currentScope())) });
registerCreate({ space: "today", id: "suggest", label: "Suggest a daily question", sub: "People vote on what gets asked next", icon: "ask",
  run: ctx => ctx.navigate("/queue") });
registerCreate({ space: "debates", id: "start-debate", flag: "FEATURE_DEBATES", label: "Start a debate", sub: "Put a question to the arena.", icon: "debates",
  run: ctx => ctx.navigate("/debates?new=debate") });
registerCreate({ space: "friends", id: "ask-friends", flag: "FEATURE_ASKS", label: "Ask my friends", sub: "Only your friends see it.", icon: "friends",
  run: ctx => ctx.navigate("/friends?new=ask") });
import "../thread3.js";   // Thread 3: Friends, rewards and customization (its pages, sections and start hooks)
