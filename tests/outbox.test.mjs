// The outbox (outbox.js), in Node with its in-memory store: what's done with no signal is sent once each, in order,
// when the connection is back; a permanent "no" from the server is dropped and reported, anything else waits.
//
//   node --test tests/outbox.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOutbox, memoryStore, permanent } from '../outbox.js';

const fail = status => Object.assign(new Error('http ' + status), { status });
function rig(){
  const sent = [], dropped = [], done = [];
  let mode = 'ok';   // 'ok', 'offline', or a status code to answer with
  const box = createOutbox({
    store: memoryStore(),
    async send(item){
      if (mode === 'offline') throw new TypeError('Failed to fetch');
      if (typeof mode === 'number') throw fail(mode);
      sent.push(item.key + '=' + JSON.stringify(item.body)); return { ok: item.key };
    },
    onSent: (item, r) => done.push(r.ok),
    onDrop: (item, e) => dropped.push(item.key + ':' + e.status)
  });
  return { box, sent, dropped, done, set: m => { mode = m; } };
}

test('with no signal nothing is lost, and everything goes once, in order, when it is back', async () => {
  const { box, sent, done, set } = rig();
  set('offline');
  await box.add({ key: 'vote:2026-12-02', kind: 'vote', body: { c: 0 }, at: 1 });
  await box.add({ key: 'up:7', kind: 'upvote', body: { up: true }, at: 2 });
  assert.equal(await box.flush(), false);
  assert.equal(box.stuck, true);
  assert.equal((await box.list()).length, 2);
  set('ok');
  assert.equal(await box.flush(), true);
  assert.deepEqual(sent, ['vote:2026-12-02={"c":0}', 'up:7={"up":true}']);
  assert.deepEqual(done, ['vote:2026-12-02', 'up:7']);
  assert.equal(box.stuck, false);
  assert.equal(await box.flush(), true); assert.equal(sent.length, 2, 'a second flush sends nothing again');
});

test('the same thing tapped twice is one item: the later one replaces the earlier', async () => {
  const { box, sent, set } = rig();
  set('offline');
  await box.add({ key: 'up:9', kind: 'upvote', body: { up: true }, at: 1 });
  await box.add({ key: 'up:9', kind: 'upvote', body: { up: false }, at: 2 });
  await box.add({ key: 'vote:2026-12-02', kind: 'vote', body: { c: 1 }, at: 3 });
  await box.add({ key: 'vote:2026-12-02', kind: 'vote', body: { c: 1 }, at: 4 });
  assert.equal((await box.list()).length, 2);
  set('ok'); await box.flush();
  assert.deepEqual(sent, ['up:9={"up":false}', 'vote:2026-12-02={"c":1}']);
});

test('flushes at the same time share one run, so nothing is sent twice', async () => {
  const { box, sent } = rig();
  await box.add({ key: 'vote:2026-12-02', kind: 'vote', body: { c: 0 } });
  const [a, b, c] = await Promise.all([box.flush(), box.flush(), box.flush()]);
  assert.deepEqual([a, b, c], [true, true, true]);
  assert.equal(sent.length, 1);
});

test('a permanent no is dropped and reported; a temporary one keeps everything', async () => {
  for (const s of [400, 403, 404, 409, 422]) assert.equal(permanent(fail(s)), true, s + ' is for good');
  for (const s of [401, 408, 429, 500, 502, 503]) assert.equal(permanent(fail(s)), false, s + ' is worth another try');
  assert.equal(permanent(new TypeError('Failed to fetch')), false, 'no signal');
  const { box, dropped, sent, set } = rig();
  await box.add({ key: 'vote:2026-12-01', kind: 'vote', body: { c: 0 }, at: 1 });
  set(409);   // the question changed: the vote is never counted against other words
  await box.flush();
  assert.deepEqual(dropped, ['vote:2026-12-01:409']);
  assert.equal((await box.list()).length, 0);
  await box.add({ key: 'up:3', kind: 'upvote', body: { up: true } });
  set(503); assert.equal(await box.flush(), false);
  assert.equal((await box.list()).length, 1, 'kept for the next try');
  set('ok'); await box.flush();
  assert.deepEqual(sent, ['up:3={"up":true}']);
});

test('an item changed while it was being sent stays for the next flush', async () => {
  const store = memoryStore(), sent = [];
  let box;
  box = createOutbox({ store, async send(item){ sent.push(item.body.c); if (sent.length === 1) await box.add({ key: item.key, kind: 'vote', body: { c: 9 }, at: item.at + 1 }); return {}; } });
  await box.add({ key: 'vote:x', kind: 'vote', body: { c: 1 }, at: 10 });
  await box.flush();
  assert.deepEqual(sent, [1, 9], 'the newer version went too, after the first');
  assert.equal((await box.list()).length, 0);
});

test('an item needs a key', async () => {
  const { box } = rig();
  await assert.rejects(box.add({ kind: 'vote' }), /needs a key/);
});
