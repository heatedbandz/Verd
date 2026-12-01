# The sharper question bank, 2026-12-01 to 2027-02-28, and what writes it out: the questions in index.html's
# #verd-data and supabase/migrations/20261201000100_sharper_questions.sql.
#   python3 tools/sharper-questions.py [first new day on the page, default 2026-12-01]
#
# The migration always carries every day from December 1. It changes a day only while that day still has its old
# question, nobody queued it and nobody has answered it, so days people already answered keep their question.
# The page has to show the same: if this goes live after December 1, run it again with the first day nobody has
# answered yet (today in Los Angeles if nobody has answered today, otherwise tomorrow). Days before that keep the old
# question on the page too. Only index.html changes; the migration comes out the same.
import json, re, sys, datetime, subprocess, os

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LIVE = 'ec739f959a39950e30ecea7abe7f9c31fb985c2f'   # main when this was written: the old questions, as they ran
NEW = [
  # date, text, answers, topic
  ('2026-12-01', "Would you want to know what everyone really thinks of you?", ["Tell me", "I'd rather not"], 'life'),
  ('2026-12-02', "Would you ride in a car with no steering wheel?", ["Get in", "No way"], 'tech'),
  ('2026-12-03', "If aliens sent Earth a message, should we answer?", ["Answer them", "Stay quiet"], 'future'),
  ('2026-12-04', "Would you give up your phone for a month for $10,000?", ["Easily", "No chance"], 'money'),
  ('2026-12-05', "Rich and unknown, or famous and broke?", ["Rich and unknown", "Famous and broke"], 'rather'),
  ('2026-12-06', "Is it ever okay to read someone else's texts?", ["Sometimes", "Never"], 'life'),
  ('2026-12-07', "Should kids get paid for good grades?", ["Pay them", "No way"], 'school'),
  ('2026-12-08', "Would you take a pill so you never need sleep again?", ["Give me the pill", "I love sleep"], 'future'),
  ('2026-12-09', "Would you rather explore space or the deep ocean?", ["Space", "Deep ocean"], 'rather'),
  ('2026-12-10', "Would you eat a burger grown in a lab?", ["I'd try it", "Gross"], 'food'),
  ('2026-12-11', "Have you ever faked being sick to skip school?", ["Guilty", "Never"], 'school'),
  ('2026-12-12', "Will AI make your life better or worse?", ["Better", "Worse", "Not sure"], 'tech'),
  ('2026-12-13', "Would you rather have 1 best friend or 50 good friends?", ["1 best friend", "50 good friends"], 'rather'),
  ('2026-12-14', "$1,000 today or $1,500 a year from now?", ["Today", "Wait a year"], 'money'),
  ('2026-12-15', "Would you live to 200 if nobody you love could?", ["I'd do it", "Not without them"], 'future'),
  ('2026-12-16', "Would you tell your best friend a hard truth that could end the friendship?", ["Tell them", "Keep quiet"], 'life'),
  ('2026-12-17', "Should the minimum age for social media be 16?", ["Yes", "No"], 'tech'),
  ('2026-12-18', "Would you rather have no homework or no exams?", ["No homework", "No exams"], 'school'),
  ('2026-12-19', "Do you tell people when they have food in their teeth?", ["I tell them", "I stay quiet"], 'life'),
  ('2026-12-20', "Would you give up music forever for $1 million?", ["Take the money", "Keep my music"], 'music'),
  ('2026-12-21', "Would you eat bugs to save the planet?", ["Yes", "No"], 'food'),
  ('2026-12-22', "Would you let an AI pick your future job?", ["Let it pick", "I'll decide"], 'tech'),
  ('2026-12-23', "Would you rather never be cold again or never be hot again?", ["Never cold", "Never hot"], 'rather'),
  ('2026-12-24', "Should we bring back extinct animals like the mammoth?", ["Yes", "No"], 'future'),
  ('2026-12-25', "Would you rather have a rewind button or a pause button for your life?", ["Rewind", "Pause"], 'rather'),
  ('2026-12-26', "Are you happier today than a year ago?", ["Happier", "Same", "Less happy"], 'life'),
  ('2026-12-27', "Is it okay to regift a present?", ["Totally fine", "Never"], 'takes'),
  ('2026-12-28', "Would you rather talk to animals or read minds?", ["Talk to animals", "Read minds"], 'rather'),
  ('2026-12-29', "Do you check your phone within 5 minutes of waking up?", ["Guilty", "Not me"], 'tech'),
  ('2026-12-30', "Is it rude to leave someone on read?", ["Rude", "It's fine"], 'tech'),
  ('2026-12-31', "Will next year be better than this one?", ["Better", "Worse", "Same"], 'life'),
  ('2027-01-01', "Have you ever kept a New Year's resolution all year?", ["I have", "Never"], 'life'),
  ('2027-01-02', "Would you rather be 5 years older or 5 years younger?", ["Older", "Younger"], 'rather'),
  ('2027-01-03', "Is it okay to recline your seat on a plane?", ["Go for it", "Never"], 'takes'),
  ('2027-01-04', "Should phones be banned in class?", ["Ban them", "Keep them"], 'school'),
  ('2027-01-05', "Can money buy happiness?", ["Yes", "No", "A little"], 'money'),
  ('2027-01-06', "Would you move to another country alone for a year?", ["Pack my bags", "Stay home"], 'life'),
  ('2027-01-07', "Would you get a brain chip that lets you learn anything instantly?", ["Sign me up", "No way"], 'future'),
  ('2027-01-08', "Is it worth paying more for a brand name?", ["Worth it", "Never"], 'money'),
  ('2027-01-09', "Would you take a 4-day school week with longer days?", ["Take it", "Keep 5 days"], 'school'),
  ('2027-01-10', "Best player on a losing team, or worst player on a winning team?", ["Best on a losing team", "Worst on a winning team"], 'sports'),
  ('2027-01-11', "Should tipping be replaced with higher prices?", ["Ditch tipping", "Keep tipping"], 'money'),
  ('2027-01-12', "Would you rather have a photographic memory or forget anything you want?", ["Photographic memory", "Forget on command"], 'rather'),
  ('2027-01-13', "Is it cheating to use AI on homework?", ["Cheating", "Smart", "Depends"], 'school'),
  ('2027-01-14', "Would you trade one year of your life for $1 million?", ["Deal", "No deal"], 'money'),
  ('2027-01-15', "Should zoos exist?", ["Yes", "No", "Only for rescues"], 'takes'),
  ('2027-01-16', "Would you fight 1 horse-sized duck or 100 duck-sized horses?", ["1 horse-sized duck", "100 duck-sized horses"], 'rather'),
  ('2027-01-17', "Is it ever okay to lie to protect someone's feelings?", ["Yes", "No", "Depends"], 'life'),
  ('2027-01-18', "Should the voting age be 16?", ["Lower it to 16", "Keep it at 18"], 'takes'),
  ('2027-01-19', "Would you rather always be 10 minutes late or 20 minutes early?", ["Always late", "Always early"], 'rather'),
  ('2027-01-20', "Should schools teach taxes instead of algebra?", ["Teach taxes", "Keep algebra"], 'school'),
  ('2027-01-21', "Would you trust a robot doctor over a human one?", ["Robot doctor", "Human doctor"], 'tech'),
  ('2027-01-22', "Unlimited free flights or unlimited free food?", ["Free flights", "Free food"], 'rather'),
  ('2027-01-23', "Would you survive a zombie apocalypse?", ["Easily", "Not a chance"], 'takes'),
  ('2027-01-24', "Do you secretly judge people by their music taste?", ["Guilty", "Never"], 'music'),
  ('2027-01-25', "Would you rather lose your sense of taste or smell?", ["Taste", "Smell"], 'rather'),
  ('2027-01-26', "Should cash disappear for good?", ["Go cashless", "Keep cash"], 'money'),
  ('2027-01-27', "Would you go to space if the ticket was free?", ["Book it", "I'll stay here"], 'future'),
  ('2027-01-28', "Are athletes paid too much?", ["Way too much", "They earn it"], 'sports'),
  ('2027-01-29', "Would you rather be the smartest person alive or the happiest?", ["Smartest", "Happiest"], 'rather'),
  ('2027-01-30', "Would you stay friends with someone who's rude to waiters?", ["Stay friends", "I'm out"], 'life'),
  ('2027-01-31', "Would you rather see 10 minutes into the future or 100 years?", ["10 minutes", "100 years"], 'future'),
  ('2027-02-01', "A job you love that pays little, or one you hate that pays a lot?", ["The job I love", "The big paycheck"], 'money'),
  ('2027-02-02', "Should video games be in the Olympics?", ["Add them", "Keep them out"], 'sports'),
  ('2027-02-03', "Super strength or super speed?", ["Strength", "Speed"], 'rather'),
  ('2027-02-04', "Are you smarter than most people?", ["Yes", "No", "About the same"], 'life'),
  ('2027-02-05', "Would you rather give up sweets or fast food forever?", ["Sweets", "Fast food"], 'food'),
  ('2027-02-06', "Would you clone yourself if you could?", ["Clone me", "One of me is enough"], 'future'),
  ('2027-02-07', "Win the lottery or live twice as long?", ["The lottery", "Twice as long"], 'money'),
  ('2027-02-08', "Should school uniforms be required?", ["Require them", "Wear what we want"], 'school'),
  ('2027-02-09', "Have you ever pretended to text to avoid someone?", ["Guilty", "Never"], 'life'),
  ('2027-02-10', "Would you go on a reality show for $100,000?", ["Sign me up", "Never"], 'money'),
  ('2027-02-11', "Should you be able to see who looked at your profile?", ["Show me", "Keep it private"], 'tech'),
  ('2027-02-12', "Really good at one thing, or pretty good at everything?", ["One thing", "Everything"], 'rather'),
  ('2027-02-13', "Would you eat the same meal every day for a year for $50,000?", ["Deal", "No deal"], 'food'),
  ('2027-02-14', "Is Valentine's Day overrated?", ["Overrated", "Love it"], 'takes'),
  ('2027-02-15', "Should kids under 13 have phones?", ["Yes", "Not yet"], 'tech'),
  ('2027-02-16', "Would you rather live 100 years in the past or 100 years in the future?", ["The past", "The future"], 'future'),
  ('2027-02-17', "Is it okay to cheat at a board game if nobody notices?", ["If nobody notices", "Never"], 'takes'),
  ('2027-02-18', "Should parents be able to see their kids' location?", ["Yes", "No"], 'tech'),
  ('2027-02-19', "Main character or funny sidekick?", ["Main character", "The sidekick"], 'rather'),
  ('2027-02-20', "Know every test answer, or never take a test again?", ["Every answer", "No more tests"], 'school'),
  ('2027-02-21', "Would you give up your favorite food forever to never get sick again?", ["Deal", "Keep my food"], 'food'),
  ('2027-02-22', "Will humans ever meet aliens?", ["Yes", "No", "Already have"], 'future'),
  ('2027-02-23', "$1 million, or your dream job guaranteed?", ["$1 million", "Dream job"], 'money'),
  ('2027-02-24', "Should every country share one language?", ["One language", "Keep them all"], 'takes'),
  ('2027-02-25', "Would you rather be a kid forever or an adult right now?", ["Kid forever", "Adult now"], 'rather'),
  ('2027-02-26', "Do you listen to music while you study?", ["Always", "Sometimes", "Never"], 'music'),
  ('2027-02-27', "Which matters more: being liked or being respected?", ["Liked", "Respected"], 'life'),
  ('2027-02-28', "Would you rather change one thing about the world or one thing about yourself?", ["The world", "Myself"], 'rather'),
]

TOPICS = {'school', 'food', 'style', 'dating', 'sports', 'music', 'money', 'tech', 'rather', 'takes', 'future', 'life'}

def check():
    seen_text = set()
    d0 = datetime.date(2026, 12, 1)
    for i, (d, t, a, topic) in enumerate(NEW):
        assert d == (d0 + datetime.timedelta(days=i)).isoformat(), (i, d)
        assert 5 <= len(t) <= 140, t
        assert 2 <= len(a) <= 4, t
        assert all(1 <= len(x) <= 30 and x == x.strip() and ',' not in x for x in a), (t, a)
        assert len({x.lower() for x in a}) == len(a), a
        assert topic in TOPICS and re.fullmatch(r'[a-z]{2,12}', topic), topic
        assert t.lower() not in seen_text, t
        seen_text.add(t.lower())
    assert len(NEW) == 90

def sql_str(s): return "'" + s.replace("'", "''") + "'"
def sql_arr(a): return 'array[' + ', '.join(sql_str(x) for x in a) + ']'

BLOCK = r'(<script type="application/json" id="verd-data">\n)(.*?)(\n    </script>)'

def bank(first, old, day):
    # The rows from before `first` stay as they ran; from `first` on, the new bank.
    old_by_day = {day(i): q for i, q in enumerate(old)}
    out = list(old[:14])
    for d, t, a, topic in NEW:
        out.append(list(old_by_day[d]) if d < first and d in old_by_day else [t, a, topic])
    assert len(out) == 104
    return out, old_by_day

def main():
    check()
    first = sys.argv[1] if len(sys.argv) > 1 else '2026-12-01'
    assert re.fullmatch(r'2026-12-\d\d|2027-0[12]-\d\d', first), 'a day from 2026-12-01 to 2027-02-28, like 2026-12-02'
    live = subprocess.check_output(['git', '-C', REPO, 'show', LIVE + ':index.html'], text=True)
    old = json.loads(re.search(BLOCK, live, re.S).group(2))['questions']
    assert len(old) == 54
    html = open(REPO + '/index.html').read()
    m = re.search(BLOCK, html, re.S)
    data = json.loads(m.group(2))
    start = datetime.date.fromisoformat(data['start'])
    day = lambda i: (start + datetime.timedelta(days=i)).isoformat()
    out, old_by_day = bank(first, old, day)
    # The migration always holds every change from December 1 (its own checks skip answered and queued days).
    full, _ = bank('2026-12-01', old, day)
    updates, inserts = [], []
    for i in range(14, 104):
        d, q = day(i), full[i]
        if d in old_by_day:
            was = old_by_day[d]
            if list(was) != list(q): updates.append((d, was, q))
        else:
            inserts.append((d, q))
    # index.html
    lines = ',\n'.join(json.dumps(q, ensure_ascii=False, separators=(',', ':')) for q in out)
    body = m.group(2)
    new_body = re.sub(r'"questions":\[\n.*\n\]\}$', '"questions":[\n' + lines + '\n]}', body, flags=re.S)
    assert new_body != body or len(data['questions']) == 104
    html = html[:m.start(2)] + new_body + html[m.end(2):]
    open(REPO + '/index.html', 'w').write(html)
    # the migration
    up = ',\n'.join(f"  ({sql_str(d)}::date, {sql_str(w[0])}, {sql_str(q[0])}, {sql_arr(q[1])}, {sql_str(q[2])})" for d, w, q in updates)
    ins = ',\n'.join(f"  ({sql_str(d)}, {sql_str(q[0])}, {sql_arr(q[1])}, {sql_str(q[2])})" for d, q in inserts)
    sql = f"""-- Sharper daily questions (Heaton, 2026-11-30: "make the daily question very intriguing, so people want to start
-- using the app more"). The days still to come get questions with a real dilemma, a price on both sides or an
-- honest confession, so nobody can guess how the world splits before they answer. Plain this-or-that picks
-- (summer or winter, tea or coffee) are gone, and the bank now runs to February 28.
--
-- A day only changes while it still holds the question it was given here, nobody queued it, and nobody has answered
-- it: a question people already answered never changes under their answers, and an editor's day is never touched.
-- Running this file again changes nothing more.

update public.questions q
   set text = n.text, answers = n.answers, topic = n.topic
  from (values
{up}
  ) as n (day, was, text, answers, topic)
 where q.active_date = n.day and q.text = n.was and q.created_by is null
   and not exists (select 1 from public.votes v where v.day = q.active_date);

-- January 10 to February 28, after the queue that ended on January 9.
insert into public.questions (active_date, text, answers, topic) values
{ins}
on conflict (active_date) do nothing;
"""
    open(REPO + '/supabase/migrations/20261201000100_sharper_questions.sql', 'w').write(sql)
    print(f'The page has the new questions from {first}. The migration changes up to {len(updates)} days and adds {len(inserts)}.')

main()
