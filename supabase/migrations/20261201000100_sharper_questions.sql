-- Sharper daily questions (Heaton, 2026-11-30: "make the daily question very intriguing, so people want to start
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
  ('2026-12-01'::date, 'Summer or winter?', 'Would you want to know what everyone really thinks of you?', array['Tell me', 'I''d rather not'], 'life'),
  ('2026-12-02'::date, 'Would you trust a self-driving car with your life?', 'Would you ride in a car with no steering wheel?', array['Get in', 'No way'], 'tech'),
  ('2026-12-03'::date, 'Do you believe in aliens?', 'If aliens sent Earth a message, should we answer?', array['Answer them', 'Stay quiet'], 'future'),
  ('2026-12-05'::date, 'Books or movies?', 'Rich and unknown, or famous and broke?', array['Rich and unknown', 'Famous and broke'], 'rather'),
  ('2026-12-06'::date, 'Should everyone learn to code at school?', 'Is it ever okay to read someone else''s texts?', array['Sometimes', 'Never'], 'life'),
  ('2026-12-07'::date, 'Would you rather be famous or rich?', 'Should kids get paid for good grades?', array['Pay them', 'No way'], 'school'),
  ('2026-12-08'::date, 'Do you shower in the morning or at night?', 'Would you take a pill so you never need sleep again?', array['Give me the pill', 'I love sleep'], 'future'),
  ('2026-12-10'::date, 'Is cereal a soup?', 'Would you eat a burger grown in a lab?', array['I''d try it', 'Gross'], 'food'),
  ('2026-12-11'::date, 'Would you rather never use social media again or never watch TV again?', 'Have you ever faked being sick to skip school?', array['Guilty', 'Never'], 'school'),
  ('2026-12-12'::date, 'Do you think AI will make life better overall?', 'Will AI make your life better or worse?', array['Better', 'Worse', 'Not sure'], 'tech'),
  ('2026-12-13'::date, 'Would you rather have no homework or no exams?', 'Would you rather have 1 best friend or 50 good friends?', array['1 best friend', '50 good friends'], 'rather'),
  ('2026-12-14'::date, 'Tea or coffee?', '$1,000 today or $1,500 a year from now?', array['Today', 'Wait a year'], 'money'),
  ('2026-12-15'::date, 'Would you live 200 years if you could?', 'Would you live to 200 if nobody you love could?', array['I''d do it', 'Not without them'], 'future'),
  ('2026-12-16'::date, 'Would you rather be the funniest or the smartest person in the room?', 'Would you tell your best friend a hard truth that could end the friendship?', array['Tell them', 'Keep quiet'], 'life'),
  ('2026-12-18'::date, 'Do you make your bed every morning?', 'Would you rather have no homework or no exams?', array['No homework', 'No exams'], 'school'),
  ('2026-12-19'::date, 'Would you rather time travel to the past or the future?', 'Do you tell people when they have food in their teeth?', array['I tell them', 'I stay quiet'], 'life'),
  ('2026-12-20'::date, 'Is it better to rent or to own a home?', 'Would you give up music forever for $1 million?', array['Take the money', 'Keep my music'], 'music'),
  ('2026-12-22'::date, 'Do you sleep with socks on?', 'Would you let an AI pick your future job?', array['Let it pick', 'I''ll decide'], 'tech'),
  ('2026-12-23'::date, 'Would you rather work from home or in an office?', 'Would you rather never be cold again or never be hot again?', array['Never cold', 'Never hot'], 'rather'),
  ('2026-12-27'::date, 'Is water wet?', 'Is it okay to regift a present?', array['Totally fine', 'Never'], 'takes'),
  ('2026-12-28'::date, 'Pancakes or waffles?', 'Would you rather talk to animals or read minds?', array['Talk to animals', 'Read minds'], 'rather'),
  ('2026-12-29'::date, 'Would you rather talk to animals or read minds?', 'Do you check your phone within 5 minutes of waking up?', array['Guilty', 'Not me'], 'tech'),
  ('2026-12-31'::date, 'Would you rather be 5 years older or 5 years younger?', 'Will next year be better than this one?', array['Better', 'Worse', 'Same'], 'life'),
  ('2027-01-01'::date, 'Would you want to know your future job right now?', 'Have you ever kept a New Year''s resolution all year?', array['I have', 'Never'], 'life'),
  ('2027-01-02'::date, 'Does ketchup go in the fridge or the cupboard?', 'Would you rather be 5 years older or 5 years younger?', array['Older', 'Younger'], 'rather'),
  ('2027-01-06'::date, 'Big city or small town?', 'Would you move to another country alone for a year?', array['Pack my bags', 'Stay home'], 'life')
  ) as n (day, was, text, answers, topic)
 where q.active_date = n.day and q.text = n.was and q.created_by is null
   and not exists (select 1 from public.votes v where v.day = q.active_date);

-- January 10 to February 28, after the queue that ended on January 9.
insert into public.questions (active_date, text, answers, topic) values
  ('2027-01-10', 'Best player on a losing team, or worst player on a winning team?', array['Best on a losing team', 'Worst on a winning team'], 'sports'),
  ('2027-01-11', 'Should tipping be replaced with higher prices?', array['Ditch tipping', 'Keep tipping'], 'money'),
  ('2027-01-12', 'Would you rather have a photographic memory or forget anything you want?', array['Photographic memory', 'Forget on command'], 'rather'),
  ('2027-01-13', 'Is it cheating to use AI on homework?', array['Cheating', 'Smart', 'Depends'], 'school'),
  ('2027-01-14', 'Would you trade one year of your life for $1 million?', array['Deal', 'No deal'], 'money'),
  ('2027-01-15', 'Should zoos exist?', array['Yes', 'No', 'Only for rescues'], 'takes'),
  ('2027-01-16', 'Would you fight 1 horse-sized duck or 100 duck-sized horses?', array['1 horse-sized duck', '100 duck-sized horses'], 'rather'),
  ('2027-01-17', 'Is it ever okay to lie to protect someone''s feelings?', array['Yes', 'No', 'Depends'], 'life'),
  ('2027-01-18', 'Should the voting age be 16?', array['Lower it to 16', 'Keep it at 18'], 'takes'),
  ('2027-01-19', 'Would you rather always be 10 minutes late or 20 minutes early?', array['Always late', 'Always early'], 'rather'),
  ('2027-01-20', 'Should schools teach taxes instead of algebra?', array['Teach taxes', 'Keep algebra'], 'school'),
  ('2027-01-21', 'Would you trust a robot doctor over a human one?', array['Robot doctor', 'Human doctor'], 'tech'),
  ('2027-01-22', 'Unlimited free flights or unlimited free food?', array['Free flights', 'Free food'], 'rather'),
  ('2027-01-23', 'Would you survive a zombie apocalypse?', array['Easily', 'Not a chance'], 'takes'),
  ('2027-01-24', 'Do you secretly judge people by their music taste?', array['Guilty', 'Never'], 'music'),
  ('2027-01-25', 'Would you rather lose your sense of taste or smell?', array['Taste', 'Smell'], 'rather'),
  ('2027-01-26', 'Should cash disappear for good?', array['Go cashless', 'Keep cash'], 'money'),
  ('2027-01-27', 'Would you go to space if the ticket was free?', array['Book it', 'I''ll stay here'], 'future'),
  ('2027-01-28', 'Are athletes paid too much?', array['Way too much', 'They earn it'], 'sports'),
  ('2027-01-29', 'Would you rather be the smartest person alive or the happiest?', array['Smartest', 'Happiest'], 'rather'),
  ('2027-01-30', 'Would you stay friends with someone who''s rude to waiters?', array['Stay friends', 'I''m out'], 'life'),
  ('2027-01-31', 'Would you rather see 10 minutes into the future or 100 years?', array['10 minutes', '100 years'], 'future'),
  ('2027-02-01', 'A job you love that pays little, or one you hate that pays a lot?', array['The job I love', 'The big paycheck'], 'money'),
  ('2027-02-02', 'Should video games be in the Olympics?', array['Add them', 'Keep them out'], 'sports'),
  ('2027-02-03', 'Super strength or super speed?', array['Strength', 'Speed'], 'rather'),
  ('2027-02-04', 'Are you smarter than most people?', array['Yes', 'No', 'About the same'], 'life'),
  ('2027-02-05', 'Would you rather give up sweets or fast food forever?', array['Sweets', 'Fast food'], 'food'),
  ('2027-02-06', 'Would you clone yourself if you could?', array['Clone me', 'One of me is enough'], 'future'),
  ('2027-02-07', 'Win the lottery or live twice as long?', array['The lottery', 'Twice as long'], 'money'),
  ('2027-02-08', 'Should school uniforms be required?', array['Require them', 'Wear what we want'], 'school'),
  ('2027-02-09', 'Have you ever pretended to text to avoid someone?', array['Guilty', 'Never'], 'life'),
  ('2027-02-10', 'Would you go on a reality show for $100,000?', array['Sign me up', 'Never'], 'money'),
  ('2027-02-11', 'Should you be able to see who looked at your profile?', array['Show me', 'Keep it private'], 'tech'),
  ('2027-02-12', 'Really good at one thing, or pretty good at everything?', array['One thing', 'Everything'], 'rather'),
  ('2027-02-13', 'Would you eat the same meal every day for a year for $50,000?', array['Deal', 'No deal'], 'food'),
  ('2027-02-14', 'Is Valentine''s Day overrated?', array['Overrated', 'Love it'], 'takes'),
  ('2027-02-15', 'Should kids under 13 have phones?', array['Yes', 'Not yet'], 'tech'),
  ('2027-02-16', 'Would you rather live 100 years in the past or 100 years in the future?', array['The past', 'The future'], 'future'),
  ('2027-02-17', 'Is it okay to cheat at a board game if nobody notices?', array['If nobody notices', 'Never'], 'takes'),
  ('2027-02-18', 'Should parents be able to see their kids'' location?', array['Yes', 'No'], 'tech'),
  ('2027-02-19', 'Main character or funny sidekick?', array['Main character', 'The sidekick'], 'rather'),
  ('2027-02-20', 'Know every test answer, or never take a test again?', array['Every answer', 'No more tests'], 'school'),
  ('2027-02-21', 'Would you give up your favorite food forever to never get sick again?', array['Deal', 'Keep my food'], 'food'),
  ('2027-02-22', 'Will humans ever meet aliens?', array['Yes', 'No', 'Already have'], 'future'),
  ('2027-02-23', '$1 million, or your dream job guaranteed?', array['$1 million', 'Dream job'], 'money'),
  ('2027-02-24', 'Should every country share one language?', array['One language', 'Keep them all'], 'takes'),
  ('2027-02-25', 'Would you rather be a kid forever or an adult right now?', array['Kid forever', 'Adult now'], 'rather'),
  ('2027-02-26', 'Do you listen to music while you study?', array['Always', 'Sometimes', 'Never'], 'music'),
  ('2027-02-27', 'Which matters more: being liked or being respected?', array['Liked', 'Respected'], 'life'),
  ('2027-02-28', 'Would you rather change one thing about the world or one thing about yourself?', array['The world', 'Myself'], 'rather')
on conflict (active_date) do nothing;
