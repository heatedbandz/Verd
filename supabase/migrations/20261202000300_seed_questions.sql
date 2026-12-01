-- 60 more daily questions, one a day from 2027-03-01 (scripts/seed-questions.mjs writes this file).
-- Safe to run twice: a question already in the database is skipped, and one whose day is taken (an editor's pick or
-- a question the queue promoted) goes to the first free day after it.
do $$
declare
  r record;
  d date;
begin
  for r in select * from (values
    ('2027-03-01'::date, 'Is your country the best place to grow up?', array['Yes', 'No', 'Not sure'], 'takes'),
    ('2027-03-02'::date, 'Would you rather read people''s minds for a day or be invisible for a day?', array['Read minds', 'Be invisible'], 'rather'),
    ('2027-03-03'::date, 'Is breakfast the most important meal of the day?', array['Yes', 'No', 'I skip it'], 'food'),
    ('2027-03-04'::date, 'Should homework be banned?', array['Ban it', 'Keep it'], 'school'),
    ('2027-03-05'::date, 'Would you rather lose your phone or your wallet?', array['My phone', 'My wallet'], 'rather'),
    ('2027-03-06'::date, 'Do you sing in the shower?', array['Every time', 'Never'], 'music'),
    ('2027-03-07'::date, 'Is it okay to wear socks with sandals?', array['Totally fine', 'Never'], 'style'),
    ('2027-03-08'::date, 'Would you rather win an Olympic gold or a Nobel Prize?', array['Olympic gold', 'Nobel Prize'], 'sports'),
    ('2027-03-09'::date, 'Should you split the bill on a first date?', array['Split it', 'Whoever asked pays'], 'dating'),
    ('2027-03-10'::date, 'Would you save or spend a surprise $500?', array['Save it', 'Spend it'], 'money'),
    ('2027-03-11'::date, 'Will robots do most jobs in 30 years?', array['Yes', 'No', 'Some of them'], 'future'),
    ('2027-03-12'::date, 'Is it rude to wear headphones while someone talks to you?', array['Rude', 'It''s fine'], 'life'),
    ('2027-03-13'::date, 'Would you rather have more time or more money?', array['More time', 'More money'], 'rather'),
    ('2027-03-14'::date, 'Is a hot dog better with ketchup or mustard?', array['Ketchup', 'Mustard', 'Both'], 'food'),
    ('2027-03-15'::date, 'Should students grade their teachers?', array['Yes', 'No'], 'school'),
    ('2027-03-16'::date, 'Would you delete all your social media for a year for $5,000?', array['Deal', 'No deal'], 'tech'),
    ('2027-03-17'::date, 'Do you like your own name?', array['I love it', 'It''s fine', 'I''d change it'], 'life'),
    ('2027-03-18'::date, 'Would you rather be a famous singer or a famous athlete?', array['Singer', 'Athlete'], 'rather'),
    ('2027-03-19'::date, 'Is it okay to listen to holiday music before December?', array['Anytime', 'Wait for December'], 'music'),
    ('2027-03-20'::date, 'Should sports teams have women and men play together?', array['Yes', 'No', 'Some sports'], 'sports'),
    ('2027-03-21'::date, 'Would you rather live without the internet or without air conditioning?', array['No internet', 'No AC'], 'rather'),
    ('2027-03-22'::date, 'Are sneakers okay with a suit?', array['Looks great', 'Never'], 'style'),
    ('2027-03-23'::date, 'Is it worth paying for an expensive phone?', array['Worth it', 'Not worth it'], 'money'),
    ('2027-03-24'::date, 'Would you rather visit the moon or the bottom of the ocean?', array['The moon', 'The ocean floor'], 'rather'),
    ('2027-03-25'::date, 'Should everyone learn a second language at school?', array['Yes', 'No'], 'school'),
    ('2027-03-26'::date, 'Is it okay to text someone you like first?', array['Go for it', 'Wait for them'], 'dating'),
    ('2027-03-27'::date, 'Do you eat pizza crust?', array['Always', 'Never'], 'food'),
    ('2027-03-28'::date, 'Would you want a robot that does all your chores?', array['Yes please', 'No thanks'], 'tech'),
    ('2027-03-29'::date, 'Are you a morning shower or a night shower person?', array['Morning', 'Night'], 'life'),
    ('2027-03-30'::date, 'Would you rather have a pet dragon or a pet unicorn?', array['Dragon', 'Unicorn'], 'rather'),
    ('2027-03-31'::date, 'Will people still drive their own cars in 2050?', array['Yes', 'No'], 'future'),
    ('2027-04-01'::date, 'Should every student get a free lunch at school?', array['Yes', 'No'], 'school'),
    ('2027-04-02'::date, 'Is it better to be early or exactly on time?', array['Early', 'Exactly on time'], 'life'),
    ('2027-04-03'::date, 'Would you rather never eat chocolate again or never eat cheese again?', array['No chocolate', 'No cheese'], 'food'),
    ('2027-04-04'::date, 'Is it okay to skip the ads you could skip?', array['Always skip', 'I watch them'], 'tech'),
    ('2027-04-05'::date, 'Would you take a free trip anywhere if you had to go alone?', array['I''d go', 'Not alone'], 'life'),
    ('2027-04-06'::date, 'Is it better to buy clothes for comfort or for style?', array['Comfort', 'Style'], 'style'),
    ('2027-04-07'::date, 'Would you rather be the best player on the team or the captain?', array['Best player', 'The captain'], 'sports'),
    ('2027-04-08'::date, 'Should lyrics with swearing be bleeped on the radio?', array['Bleep them', 'Leave them'], 'music'),
    ('2027-04-09'::date, 'Would you rather have a car that flies or a car that drives itself?', array['Flies', 'Drives itself'], 'rather'),
    ('2027-04-10'::date, 'Is it okay to have a best friend you''ve never met in person?', array['Yes', 'No'], 'tech'),
    ('2027-04-11'::date, 'Should kids get an allowance for chores?', array['Yes', 'No'], 'money'),
    ('2027-04-12'::date, 'Would you rather be really tall or really short?', array['Really tall', 'Really short'], 'rather'),
    ('2027-04-13'::date, 'Is cereal better with cold milk or no milk?', array['Cold milk', 'No milk'], 'food'),
    ('2027-04-14'::date, 'Should people be able to choose their own school subjects?', array['Yes', 'No', 'Some of them'], 'school'),
    ('2027-04-15'::date, 'Would you want to live on a space station for a year?', array['Sign me up', 'No way'], 'future'),
    ('2027-04-16'::date, 'Is it okay to ghost someone after one date?', array['It''s fine', 'Say something'], 'dating'),
    ('2027-04-17'::date, 'Do you reread your old messages?', array['All the time', 'Never'], 'tech'),
    ('2027-04-18'::date, 'Would you rather always say what you think or never speak again?', array['Say everything', 'Never speak'], 'rather'),
    ('2027-04-19'::date, 'Is it better to have a few great clothes or lots of okay ones?', array['A few great', 'Lots of okay'], 'style'),
    ('2027-04-20'::date, 'Would you rather watch a game live or at home?', array['Live', 'At home'], 'sports'),
    ('2027-04-21'::date, 'Is it worth saving for something big instead of buying small things now?', array['Save for big', 'Small things now'], 'money'),
    ('2027-04-22'::date, 'Would you rather have a song stuck in your head forever or never hear music again?', array['Song stuck forever', 'No more music'], 'music'),
    ('2027-04-23'::date, 'Should the school day end at noon?', array['Yes', 'No'], 'school'),
    ('2027-04-24'::date, 'Would you rather have a personal chef or a personal driver?', array['A chef', 'A driver'], 'rather'),
    ('2027-04-25'::date, 'Will we find life on another planet in your lifetime?', array['Yes', 'No'], 'future'),
    ('2027-04-26'::date, 'Is it okay to use your phone at the dinner table?', array['It''s fine', 'Never'], 'life'),
    ('2027-04-27'::date, 'Spicy food: love it or hate it?', array['Love it', 'Hate it'], 'food'),
    ('2027-04-28'::date, 'Would you rather always win arguments or always know when someone is lying?', array['Win arguments', 'Spot lies'], 'rather'),
    ('2027-04-29'::date, 'Is it better to have one big dream or lots of small goals?', array['One big dream', 'Small goals'], 'life')
  ) as s(day, text, answers, topic) order by day loop
    if exists (select 1 from public.questions q where verd_private.norm_q(q.text) = verd_private.norm_q(r.text)) then
      continue;
    end if;
    d := r.day;
    while exists (select 1 from public.questions q where q.active_date = d) loop
      d := d + 1;
    end loop;
    insert into public.questions (active_date, text, answers, topic) values (d, r.text, r.answers, r.topic);
  end loop;
end $$;
