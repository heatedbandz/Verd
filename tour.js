// The first-run tour: a few one-line cards, shown once, after the first verdict (never before it), skippable.
// Cards come from a list, so Threads 2 and 3 add theirs when they turn their flag on:
//
//   registerTourCard({ id: "debates", flag: "FEATURE_DEBATES", order: 2, title: "Debates", body: "Argue and solve things in public." });
import { flag } from "./flags.js";

const cards = [];
export function registerTourCard(c){ if (!cards.some(x => x.id === c.id)) cards.push({ order: 50, ...c }); }
export const tourCards = () => cards.filter(c => !c.flag || flag(c.flag)).sort((a, b) => a.order - b.order);

// Three quick cards at most (2026-12-07): Home, Explore, Friends.
registerTourCard({ id: "today", order: 1, title: "Home", body: "One question for everyone each day, then what your friends and the world are posting." });
// Thread 2's card, shown once FEATURE_DEBATES is on.
registerTourCard({ id: "debates", flag: "FEATURE_DEBATES", order: 2, title: "Explore", body: "Debates, the Top 10 and past verdicts live in Explore, so Home stays about people." });
