// The Debates screens' styles. Kept as a string the route puts in the page when it first opens, so they download with
// the route (code-split) and never with Today. Every colour, space, radius, size and duration is a token from
// tokens.css (tests/debates-guardrails.mjs checks there are no others), so themes apply here too.
export const CSS = `
.db{--db-w:calc(var(--content-w) + var(--rail-w) + var(--space-12) * 4);max-width:var(--db-w);margin:0 auto;padding:var(--space-4) var(--gutter) var(--clear-nav);color:var(--color-ink);font-family:var(--font-sans);container:db / inline-size}
/* The page lays itself out by its own width (the @container rules below), never the window's: inside the app's wide
   layout it sits in a column, so the window says nothing about the room it has. Debates has no right rail of its own,
   so on wide screens it takes the rail's column too (the same breakpoint as app.css's wide layout). */
@media (min-width:1080px){html[data-route="debates"] .main{grid-column:2 / 4}html[data-route="debates"] .rail{display:none}}
.db *{box-sizing:border-box}
.db h1,.db h2,.db h3{margin:0;font-weight:var(--font-weight-heavy);letter-spacing:var(--tracking-tight);line-height:1.12}
.db h1{font-size:var(--font-size-3xl)}
.db h2{font-size:var(--font-size-xl)}
.db h3{font-size:var(--font-size-base)}
.db p{margin:0}
:where(.db) :where(button,a.db-btn,input,textarea,select){font:inherit;color:inherit}
.db button{cursor:pointer}
.db :focus-visible{outline:calc(var(--space-1) / 2) solid var(--color-focus);outline-offset:calc(var(--space-1) / 2)}
.db .db-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}

/* Header: title, search, the three places in the arena */
.db-head{display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-3);margin-bottom:var(--space-4)}
.db-head h1{flex:1 1 auto}
.db-search{flex:1 1 calc(var(--rail-w) - var(--space-10));position:relative;min-width:0}
.db-search input{width:100%;min-height:var(--tap);padding:0 var(--space-4) 0 var(--space-10);border-radius:var(--radius-lg);border:0;background:var(--color-surface-2);font-size:var(--font-size-base)}
.db-search input::placeholder{color:var(--color-ink-faint)}
.db-search svg{position:absolute;left:var(--space-4);top:50%;width:var(--space-5);height:var(--space-5);transform:translateY(-50%);stroke:var(--color-ink-faint);fill:none;stroke-width:2}
.db-tabs{display:flex;gap:var(--space-1);width:100%;overflow-x:auto;scrollbar-width:none}
.db-tabs::-webkit-scrollbar{display:none}
.db-tab{display:inline-flex;align-items:center;min-height:var(--tap);padding:0 var(--space-3);border-radius:var(--radius-md);color:var(--color-ink-muted);text-decoration:none;font-weight:var(--font-weight-medium);font-size:var(--font-size-md);white-space:nowrap}
.db-tab[aria-current="page"]{background:var(--color-surface-2);color:var(--color-ink)}
@container db (min-width:500px){.db-tabs{gap:var(--space-2)}.db-tab{padding:0 var(--space-4)}}

/* Filter chips */
.db-chips{display:flex;gap:var(--space-1);overflow-x:auto;padding:0 0 var(--space-2);scrollbar-width:none;margin:0 calc(-1 * var(--gutter));padding-inline:var(--gutter)}
.db-chips::-webkit-scrollbar{display:none}
.db-chip{flex:none;min-height:var(--tap);padding:0 var(--space-3);border-radius:var(--radius-md);border:0;background:var(--color-surface-2);font-size:var(--font-size-md);font-weight:var(--font-weight-medium);color:var(--color-ink-muted);transition:transform var(--motion-fast) var(--ease-out)}
.db-chip[aria-pressed="true"]{background:var(--color-accent);border-color:var(--color-accent);color:var(--color-on-accent)}
.db-chip:active,.db-btn:active,.db-side:active,.db-vote:active{transform:scale(var(--press-scale))}

/* Layout: one column, or the feed plus a side panel once the page has room for both side by side */
.db-grid{display:grid;gap:var(--space-4)}
.db-grid>*,.db-cols>*,.db-list>li{min-width:0}
@container db (min-width:740px){.db-grid{grid-template-columns:minmax(0,1fr) calc(var(--rail-w) + var(--space-10));align-items:start}.db-aside{position:sticky;top:var(--space-4)}.db-chips{margin-inline:0;padding-inline:0}}

/* Glass cards */
.db-card{position:relative;background:var(--color-surface);border:1px solid var(--color-card-edge);border-radius:var(--radius-card);padding:var(--space-3) var(--space-4)}
/* Lists (the feed, each side's arguments) are one surface with hairlines between rows, not a stack of boxes. */
.db-list{display:grid;gap:0;list-style:none;margin:0;padding:0;background:var(--color-surface);border-radius:var(--radius-card);overflow:hidden}
.db-list>li+li{border-top:1px solid var(--color-line)}
.db-list .db-card{border:0;border-radius:0;background:none}
@media (hover:hover){.db-item:hover .db-card{background:var(--color-surface-2)}}
.db-argn{display:inline-flex;align-items:center;gap:var(--space-1);color:var(--color-accent-ink);font-weight:var(--font-weight-bold)}
.db-argn svg{width:var(--space-4);height:var(--space-4);fill:none;stroke:currentColor;stroke-width:2;stroke-linejoin:round}
.db-foot{margin-top:var(--space-2);font-size:var(--font-size-sm);color:var(--color-ink-faint)}
.db-foot a{color:var(--color-ink-muted)}
.db-list>li{content-visibility:auto;contain-intrinsic-size:auto calc(var(--space-16) * 2 + var(--space-10))}
.db-item{display:block;color:inherit;text-decoration:none}
.db-kick{display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-2);font-size:var(--font-size-xs);font-weight:var(--font-weight-bold);letter-spacing:calc(var(--tracking-tight) * -1);text-transform:uppercase;color:var(--color-ink-faint)}
.db-kind{padding:var(--space-1) var(--space-2);border-radius:var(--radius-pill);background:var(--color-surface-2);color:var(--color-ink-muted)}
.db-kind.fixit{background:var(--color-accent-tint);color:var(--color-accent-ink)}
.db-title{margin:var(--space-1) 0 var(--space-2);font-size:var(--font-size-lg);font-weight:var(--font-weight-heavy);letter-spacing:var(--tracking-tight);line-height:1.2;overflow-wrap:anywhere}
.db-meta{display:flex;flex-wrap:wrap;gap:var(--space-1) var(--space-3);font-size:var(--font-size-sm);color:var(--color-ink-muted)}
.db-rank{display:inline-flex;align-items:center;gap:var(--space-1);font-weight:var(--font-weight-heavy);color:var(--color-ink);font-size:var(--font-size-sm)}
.db-up{color:var(--color-accent-ink)}
.db-down{color:var(--color-danger)}
.db-heat{display:inline-flex;align-items:center;gap:var(--space-1);color:var(--color-answer-b);font-weight:var(--font-weight-bold)}
.db-heat i{width:var(--space-2);height:var(--space-2);border-radius:var(--radius-pill);background:var(--color-answer-b);animation:db-pulse calc(var(--motion-count) * 3) var(--ease-out) infinite}
@keyframes db-pulse{0%{transform:scale(.6);opacity:1}100%{transform:scale(1.8);opacity:0}}
@media (prefers-reduced-motion:reduce){.db-heat i{animation:none}}
:root.reduce-motion .db-heat i{animation:none}

/* The split bar */
.db-split{display:flex;height:calc(var(--space-2) + var(--space-1) / 2);border-radius:var(--radius-pill);overflow:hidden;background:var(--color-surface-2);margin:var(--space-2) 0}
.db-split b{display:block;height:100%;transition:flex-grow var(--motion-slow) var(--ease-out)}
.db-split .a{background:var(--color-answer-a)}
.db-split .b{background:var(--color-answer-b)}
.db-splitlab{display:flex;justify-content:space-between;gap:var(--space-2);font-size:var(--font-size-sm);font-weight:var(--font-weight-bold)}
.db-splitlab .a{color:var(--color-answer-a)}
.db-splitlab .b{color:var(--color-answer-b);text-align:right}

/* Buttons */
.db-btn{display:inline-flex;align-items:center;justify-content:center;gap:var(--space-2);min-height:var(--tap);min-width:var(--tap);padding:0 var(--space-4);border-radius:var(--radius-lg);border:0;background:var(--color-surface-2);font-weight:var(--font-weight-bold);font-size:var(--font-size-md);text-decoration:none;transition:transform var(--motion-fast) var(--ease-out),background var(--motion-fast) var(--ease-out)}
.db-btn.primary{background:var(--color-accent);border-color:var(--color-accent);color:var(--color-on-accent)}
.db-btn.ghost{background:transparent}
.db-btn.small{min-height:var(--tap);padding:0 var(--space-3);font-size:var(--font-size-sm)}
.db-btn[disabled]{opacity:.5;cursor:default}
.db-btn svg,.db-vote svg,.db-icon svg{width:var(--space-5);height:var(--space-5);fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.db-row{display:flex;flex-wrap:wrap;gap:var(--space-2);align-items:center}
.db-back{margin-bottom:var(--space-3)}

/* Picking a side */
.db-sides{display:grid;grid-template-columns:1fr 1fr;gap:var(--space-2);margin:var(--space-3) 0}
.db-side{min-height:calc(var(--space-12) + var(--space-1));padding:var(--space-3);border-radius:var(--radius-lg);border:calc(var(--space-1) / 2) solid var(--color-card-edge);background:var(--color-surface);font-size:var(--font-size-lg);font-weight:var(--font-weight-heavy);letter-spacing:var(--tracking-tight);overflow-wrap:anywhere;transition:transform var(--motion-fast) var(--ease-out),border-color var(--motion-fast) var(--ease-out)}
.db-side.a{border-color:var(--color-answer-a-edge)}
.db-side.b{border-color:var(--color-answer-b-edge)}
.db-side.a[aria-pressed="true"]{background:var(--color-answer-a-tint);border-color:var(--color-answer-a)}
.db-side.b[aria-pressed="true"]{background:var(--color-answer-b-tint);border-color:var(--color-answer-b)}
.db-side small{display:block;font-size:var(--font-size-sm);font-weight:var(--font-weight-medium);color:var(--color-ink-muted);margin-top:var(--space-1)}

/* Arguments: two columns on wide screens, a side switch on phones */
.db-args>h2,.db-fix>h2{margin:var(--space-5) 0 var(--space-2)}
.db-argtabs{display:flex;gap:var(--space-1);margin:var(--space-2) 0}
.db-cols{display:grid;gap:var(--space-4)}
.db-col h3{display:flex;align-items:center;gap:var(--space-2);margin-bottom:var(--space-3);font-size:var(--font-size-md)}
.db-col.a h3{color:var(--color-answer-a)}
.db-col.b h3{color:var(--color-answer-b)}
.db-col.db-away{display:none}
.db-sideswitch{display:grid;grid-template-columns:1fr 1fr;gap:var(--space-2);margin-bottom:var(--space-3)}
@container db (min-width:500px){.db-cols{grid-template-columns:1fr 1fr}.db-sideswitch{display:none}.db-col.db-away{display:block}}
.db-arg{display:grid;gap:var(--space-2)}
.db-arg.a{border-left:3px solid var(--color-answer-a)}
.db-arg.b{border-left:3px solid var(--color-answer-b)}
.db-arg p{font-size:var(--font-size-base);line-height:1.45;overflow-wrap:anywhere}
.db-by{font-size:var(--font-size-sm);color:var(--color-ink-muted)}
.db-acts{display:flex;flex-wrap:wrap;gap:var(--space-2);align-items:center}
.db-vote{display:inline-flex;align-items:center;gap:var(--space-1);min-height:var(--tap);min-width:var(--tap);padding:0 var(--space-3);border-radius:var(--radius-lg);border:0;background:transparent;font-weight:var(--font-weight-bold);font-size:var(--font-size-sm);transition:transform var(--motion-fast) var(--ease-out)}
.db-vote[aria-pressed="true"]{background:var(--color-accent-tint);border-color:var(--color-accent);color:var(--color-accent-ink)}
.db-vote.mind[aria-pressed="true"]{background:var(--color-answer-b-tint);border-color:var(--color-answer-b);color:var(--color-ink)}
.db-more{margin-left:auto}
.db-pending{font-size:var(--font-size-sm);color:var(--color-ink-muted)}
.db-empty{padding:var(--space-6) var(--space-4);text-align:center;color:var(--color-ink-muted);display:grid;gap:var(--space-3);justify-items:center}

/* Writing */
.db-compose{display:grid;gap:var(--space-3)}
.db-compose label{font-weight:var(--font-weight-bold);font-size:var(--font-size-md)}
.db-compose textarea,.db-compose input,.db-compose select{width:100%;min-height:var(--tap);padding:var(--space-3);border-radius:var(--radius-md);border:1px solid var(--color-card-edge);background:var(--color-surface-2);font-size:var(--font-size-base);line-height:1.4;resize:vertical}
.db-compose textarea{min-height:calc(var(--space-12) * 2)}
.db-count{font-size:var(--font-size-sm);color:var(--color-ink-muted);text-align:right}
.db-count.over{color:var(--color-danger)}
.db-err{color:var(--color-danger);font-size:var(--font-size-md)}
.db-note{font-size:var(--font-size-sm);color:var(--color-ink-muted)}
.db-note a,.db-link{color:var(--color-accent-ink)}
.db-kinds{display:grid;grid-template-columns:repeat(3,1fr);gap:var(--space-2)}
.db-kinds button{min-height:var(--space-16);border-radius:var(--radius-md);border:1px solid var(--color-card-edge);background:var(--color-surface);font-weight:var(--font-weight-bold);font-size:var(--font-size-md);padding:var(--space-2)}
.db-kinds button[aria-pressed="true"]{border-color:var(--color-accent);background:var(--color-accent-tint)}
.db-kinds small{display:block;font-weight:var(--font-weight-medium);color:var(--color-ink-muted);font-size:var(--font-size-xs);margin-top:var(--space-1)}

/* Fix-it solutions */
.db-sol{display:grid;grid-template-columns:auto 1fr;gap:var(--space-3);align-items:start}
.db-sol .db-vote{flex-direction:column;min-height:calc(var(--tap) + var(--space-3));padding:var(--space-2)}
.db-crown{display:inline-flex;align-items:center;gap:var(--space-1);color:var(--color-accent-ink);font-weight:var(--font-weight-heavy);font-size:var(--font-size-sm)}
.db-sol details{margin-top:var(--space-2)}
.db-sol summary{min-height:var(--tap);display:flex;align-items:center;cursor:pointer;font-weight:var(--font-weight-bold);font-size:var(--font-size-sm);color:var(--color-ink-muted)}

/* Verdict */
.db-verdict{display:grid;gap:var(--space-4)}
.db-big{font-size:var(--font-size-display-s);font-weight:var(--font-weight-heavy);letter-spacing:var(--tracking-display);line-height:1.05}
.db-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:var(--space-2)}
.db-stat{padding:var(--space-3);border-radius:var(--radius-md);background:var(--color-surface-2);text-align:center}
.db-stat b{display:block;font-size:var(--font-size-2xl);font-weight:var(--font-weight-heavy)}
.db-stat span{font-size:var(--font-size-xs);color:var(--color-ink-muted);font-weight:var(--font-weight-bold)}
.db-mvp{display:flex;align-items:center;gap:var(--space-3)}
.db-medal{display:grid;place-items:center;width:var(--tap);height:var(--tap);border-radius:50%;background:var(--color-accent-tint);color:var(--color-accent-ink);font-weight:var(--font-weight-heavy)}

/* Boards */
.db-board{counter-reset:none;display:grid;gap:var(--space-2);list-style:none;margin:0;padding:0}
.db-board li{display:grid;grid-template-columns:var(--tap) 1fr auto;gap:var(--space-3);align-items:center;min-height:calc(var(--tap) + var(--space-3));padding:var(--space-2) var(--space-3);border-radius:var(--radius-md);background:var(--color-surface)}
.db-board .n{font-size:var(--font-size-xl);font-weight:var(--font-weight-heavy);text-align:center}
.db-board a{color:inherit;text-decoration:none;font-weight:var(--font-weight-bold);overflow-wrap:anywhere}
.db-board .me{outline:calc(var(--space-1) / 2) solid var(--color-accent)}
.db-spark{width:var(--space-16);height:var(--space-6);stroke:var(--color-accent);fill:none;stroke-width:2}
.db-boards{display:grid;gap:var(--space-4)}
@container db (min-width:500px){.db-boards{grid-template-columns:1fr 1fr}}

/* Debater card */
.db-me{display:grid;gap:var(--space-3)}
.db-tier{display:flex;align-items:center;gap:var(--space-3)}
.db-tier .db-medal{width:calc(var(--space-12) + var(--space-1));height:calc(var(--space-12) + var(--space-1));font-size:var(--font-size-lg)}
.db-bar{height:var(--space-2);border-radius:var(--radius-pill);background:var(--color-surface-2);overflow:hidden}
.db-bar b{display:block;height:100%;background:var(--color-accent);transform-origin:left;transition:transform var(--motion-slow) var(--ease-out)}
.db-tierup{animation:db-tierup var(--motion-count) var(--ease-spring)}
@keyframes db-tierup{from{transform:scale(.8);opacity:0}to{transform:none;opacity:1}}

/* The sheet for ⋯ (report, mute) and sharing */
.db-sheet{position:fixed;inset:0;z-index:50;display:grid;align-items:end;background:var(--color-scrim)}
.db-sheet>div{max-width:var(--content-w);width:100%;margin:0 auto;padding:var(--space-4) var(--gutter) calc(var(--space-4) + var(--safe-b));border-radius:var(--radius-card) var(--radius-card) 0 0;background:var(--color-surface);display:grid;gap:var(--space-2);animation:db-rise var(--motion-duration) var(--ease-out)}
@keyframes db-rise{from{transform:translateY(var(--space-6));opacity:0}}
.db-sheet .db-btn{width:100%;justify-content:flex-start}
.db-toast{position:fixed;left:50%;bottom:calc(var(--clear-nav) - var(--space-2));z-index:60;transform:translateX(-50%);max-width:calc(100% - 2 * var(--gutter));padding:var(--space-3) var(--space-4);border-radius:var(--radius-pill);background:var(--color-surface-2);color:var(--color-ink);font-weight:var(--font-weight-bold);font-size:var(--font-size-md);box-shadow:var(--shadow-2)}

/* Community Rules, Hall of Fame */
.db-prose{display:grid;gap:var(--space-3);max-width:calc(var(--content-w) + var(--space-10) * 3);line-height:1.5}
.db-prose ol{margin:0;padding-left:var(--space-6);display:grid;gap:var(--space-2)}
.db-hall{display:grid;gap:var(--space-4)}
@container db (min-width:740px){.db-hall{grid-template-columns:repeat(3,1fr)}}
.db-skel{height:calc(var(--space-16) * 2 + var(--space-10));border-radius:var(--radius-card);background:var(--color-surface);opacity:.6}
`;
