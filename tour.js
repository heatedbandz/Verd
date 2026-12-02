// The first-run tour: a few one-line cards, shown once, after the first verdict (never before it), skippable.
// Cards come from a list, so Threads 2 and 3 add theirs when they turn their flag on:
//
//   registerTourCard({ id: "debates", flag: "FEATURE_DEBATES", order: 2, title: "Debates", body: "Argue and solve things in public." });
import { flag } from "./flags.js";

const cards = [];
export function registerTourCard(c){ if (!cards.some(x => x.id === c.id)) cards.push({ order: 50, ...c }); }
export const tourCards = () => cards.filter(c => !c.flag || flag(c.flag)).sort((a, b) => a.order - b.order);

registerTourCard({ id: "today", order: 1, title: "Today", body: "One question for everyone, every day. Answer, then see the world's verdict." });
// Thread 2's card, shown once FEATURE_DEBATES is on.
registerTourCard({ id: "debates", flag: "FEATURE_DEBATES", order: 2, title: "Debates", body: "Pick a side, make your case in 280 characters, and change minds. The best arguments climb the Top 10." });
registerTourCard({ id: "me", order: 9, title: "Me", body: "Your streak and your answers. Save them to keep them on every device." });
