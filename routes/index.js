// Every route, nav item and + entry, in one place. Today is in the page itself; the rest download when first opened.
// Threads 2 and 3 fill in routes/debates.js and routes/friends.js and their + entries here; their flags keep them out
// of sight until they're done (flags.js).
import { registerRoute, registerCreate } from "../router.js";

registerRoute({ name: "today", path: "/", title: "", swipe: true, nav: { label: "Today", icon: "today", order: 1 } });
registerRoute({ name: "debates", path: "/debates", flag: "FEATURE_DEBATES", title: "Debates", swipe: true,
  nav: { label: "Debates", icon: "debates", order: 2 }, load: () => import("./debates.js") });
registerRoute({ name: "friends", path: "/friends", flag: "FEATURE_FRIENDS", title: "Friends", swipe: true,
  nav: { label: "Friends", icon: "friends", order: 4 }, load: () => import("./friends.js") });
registerRoute({ name: "me", path: "/me", title: "Me", nav: { label: "Me", icon: "me", order: 5 }, load: () => import("./me.js") });
registerRoute({ name: "settings", path: "/settings", title: "Settings", load: () => import("./settings.js") });
registerRoute({ name: "archive", path: "/archive", title: "Past verdicts", load: () => import("./archive.js") });
registerRoute({ name: "queue", path: "/queue", title: "Ask the world", load: () => import("./queue.js") });

// The + button: on Today it's a new post for the tab you're on (Friends, World, Country...). Debates and Friends add
// theirs with their flags. Suggesting a daily question lives on /queue (Me > Verdict history).
registerCreate({ space: "today", id: "post", label: "New post", sub: "A question for the tab you're on", icon: "plus",
  run: ctx => Promise.all([import("../posts.js"), import("../today.js")]).then(([m, t]) => m.compose(ctx, () => dispatchEvent(new Event("verd:posted")), t.currentScope())) });
registerCreate({ space: "debates", id: "start-debate", flag: "FEATURE_DEBATES", label: "Start a debate", sub: "Put a question to the arena.", icon: "debates",
  run: ctx => ctx.navigate("/debates?new=debate") });
registerCreate({ space: "debates", id: "fix-issue", flag: "FEATURE_DEBATES", label: "Post an issue to fix", sub: "Ask people how they'd solve it.", icon: "fix",
  run: ctx => ctx.navigate("/debates?new=fix") });
registerCreate({ space: "friends", id: "ask-friends", flag: "FEATURE_FRIENDS", label: "Ask my friends", sub: "Only your friends see it.", icon: "friends",
  run: ctx => ctx.navigate("/friends?new=ask") });
import "../thread3.js";   // Thread 3: Friends, rewards and customization (its pages, sections and start hooks)
