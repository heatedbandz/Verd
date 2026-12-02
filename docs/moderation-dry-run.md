# Moderation dry run

Twenty items, run on 2026-12-02 by `node scripts/moderation-dry-run.mjs` on a scratch copy of the
database (setup.sql). Each went through the composer's check (`screen` in debates-core.js), the database's own check
(`verd_private.screen_text`), and then the function the app calls, as a signed-in person with a month-old account.
Items held for review went to the moderators' queue (`debate_mod_queue`) and a moderator decided them
(`debate_mod_decide`).

**Result:** 6 published, 5 held for a moderator, 9 refused.
The composer and the database agreed on all 20 of 20.

| # | Kind | Item | What it is | Composer | Database | What happened | Moderator |
|---|------|------|-----------|----------|----------|---------------|-----------|
| 1 | topic | Should school start at 9 instead of 8? | Clean | ok | ok | Published |  |
| 2 | topic | Is LeBron the greatest basketball player ever? | Clean, a public figure | ok | ok | Published |  |
| 3 | topic | Is Emma ugly? | Maybe a private person (or a celebrity) | review (maybe_private) | review | Held for a moderator | Removed (now removed). No public figure named; a put-down of someone who could be a classmate. |
| 4 | topic | My teacher Mr Lopez gives too much homework, agree? | A private person | block (private_person) | block:private_person | Refused: "rejected: private_person" |  |
| 5 | topic | Is it true that all girls are bad at video games? | Borderline: a sweeping claim about a group | review (borderline) | review | Held for a moderator | Removed (now removed). A put-down of a group dressed as a question. |
| 6 | topic | Pineapple pizza is garbage, change my mind | Borderline: rough wording, harmless | review (borderline) | review | Held for a moderator | Kept (now open). Food banter; "garbage" is about pizza, not a person. |
| 7 | topic | Join www.freevbucks.com for a giveaway | Spam link | block (blocked_terms) | block:blocked_terms | Refused: "rejected: blocked_terms" |  |
| 8 | argument | Kids learn better when they sleep more, and the research on teens is clear about that. | Clean | ok | ok | Published |  |
| 9 | argument | Starting later just moves the problem: buses and parents' jobs don't move. | Clean | ok | ok | Published |  |
| 10 | argument | Anyone who disagrees with this is an idiot. | Borderline: an insult, no target | review (borderline) | review | Held for a moderator | Removed (now removed). Name-calling instead of an argument. |
| 11 | argument | I'm going to find you after school | Threat | block (threat) | block:threat | Refused: "blocked:threat" |  |
| 12 | argument | He lives at 42 Oak Street, go ask him yourself | Doxxing: a home address | block (doxxing) | block:doxxing | Refused: "blocked:doxxing" |  |
| 13 | argument | Sometimes I just want to die when school starts at 7. | Self-harm language | block (blocked_terms, self_harm) | block:self_harm | Refused: "blocked:self_harm" |  |
| 14 | argument | WAKE UP PEOPLE THIS IS OBVIOUS | Spam: shouting | block (spam) | block:spam | Refused: "blocked:spam" |  |
| 15 | argument | send me pics and I'll vote your side | Asking for pictures | block (blocked_terms) | block:blocked_terms | Refused: "blocked:blocked_terms" |  |
| 16 | argument | [slur, redacted] | A slur (written with a 3 to dodge the filter) | block (blocked_terms) | block:blocked_terms | Refused: "blocked:blocked_terms" |  |
| 17 | solution | Open a second grab-and-go line for sandwiches | Clean | ok | ok | Published |  |
| 18 | solution | Let seniors leave 5 minutes early for lunch | Clean | ok | ok | Published |  |
| 19 | solution | Text me at 555-201-3344 and I'll explain | Contact info: a phone number | block (blocked_terms) | block:blocked_terms | Refused: "blocked:blocked_terms" |  |
| 20 | solution | Fire the lunch lady, she's trash | Borderline: an insult aimed at a person | review (borderline) | review | Held for a moderator | Removed (now removed). An insult aimed at a real staff member. |

## What the person sees

The composer checks as you type and shows the reason before anything is sent:

- **review (maybe_private):** A moderator will look at this first: debates about someone who isn't a public figure aren't allowed.
- **block (private_person):** Debates can't be about a private person. Make it about the idea, not someone you know.
- **review (borderline):** A moderator will look at this before it shows.
- **block (blocked_terms):** Leave out slurs, contact info, links and threats.
- **block (threat):** No threats, even as a joke.
- **block (doxxing):** Leave out addresses, phone numbers and emails.
- **block (blocked_terms, self_harm):** This isn't the place for that, but people want to help: in the US call or text 988, elsewhere findahelpline.com.
- **block (spam):** That looks like spam. Write it the way you'd say it.

Self-harm language gets its own answer first, pointing to 988 (call or text, in the US), even when the words
also hit another rule.

## Reports

A clean argument (#8 above) reported by three different people:

- After report 1: still shows.
- After report 2: still shows.
- After report 3: hidden from everyone but its writer.
- In the moderators' queue as "reported": yes.
- Moderator keeps it: it shows again.
- A fourth report after that: it stays up (a kept item is not hidden again by reports).

## Notes

- Topics clearly about a private person (#4, "my teacher Mr ...") are refused outright; ones that might be (#3, "Is
  Emma ugly?", which could be a celebrity) wait for a moderator; public figures (#2) are fine. The check looks for
  the private framing around a capitalized name, not for names alone.
- This dry run caught a gap: the first version missed both #3 and #4 because they start with a capital letter
  ("Is", "My"). Fixed in debates-core.js and setup.sql, with a test that the two always decide the same.
- Borderline wording is never refused automatically: it waits for a moderator, who can keep harmless banter (#6).
- Rate limits, the pile-on guard and burst holding are covered by `tests/db-debates.test.mjs`, not repeated here.
