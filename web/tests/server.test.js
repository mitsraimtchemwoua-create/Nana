import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../server.js';

async function jsonRequest(base, path, options = {}) {
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined
  });
  const body = await response.json();
  return { response, body };
}

function join(base, room, clientId) {
  return jsonRequest(base, '/api/join', {
    method: 'POST',
    body: JSON.stringify({ room, clientId })
  });
}

function signal(base, room, from, to, payload) {
  return jsonRequest(base, '/api/signal', {
    method: 'POST',
    body: JSON.stringify({ room, from, to, payload })
  });
}

function poll(base, room, clientId) {
  return jsonRequest(base, `/api/poll?room=${room}&clientId=${clientId}`);
}

test('le serveur apparie deux appareils et transmet les signals', async (t) => {
  const server = createAppServer({ pollTimeoutMs: 40 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const room = '123456';

  const hostJoin = await join(base, room, 'host-client');
  assert.equal(hostJoin.response.status, 200);
  assert.deepEqual(hostJoin.body.peers, []);

  const guestJoin = await join(base, room, 'guest-client');
  assert.equal(guestJoin.response.status, 200);
  assert.deepEqual(guestJoin.body.peers, ['host-client']);

  const presence = await poll(base, room, 'host-client');
  assert.equal(presence.body.messages[0].kind, 'presence');
  assert.equal(presence.body.messages[0].clientId, 'guest-client');

  const offer = await signal(base, room, 'guest-client', 'host-client', { type: 'offer', sdp: { type: 'offer' } });
  assert.equal(offer.response.status, 200);
  const offerMessage = await poll(base, room, 'host-client');
  assert.equal(offerMessage.body.messages[0].kind, 'signal');
  assert.equal(offerMessage.body.messages[0].payload.type, 'offer');

  await signal(base, room, 'host-client', 'guest-client', { type: 'answer', sdp: { type: 'answer' } });
  const answerMessage = await poll(base, room, 'guest-client');
  assert.equal(answerMessage.body.messages[0].payload.type, 'answer');

  const emptyPoll = await poll(base, room, 'guest-client');
  assert.deepEqual(emptyPoll.body.messages, []);

  const thirdJoin = await join(base, room, 'third-client');
  assert.equal(thirdJoin.response.status, 409);

  const unknownRecipient = await signal(base, room, 'host-client', 'unknown-client', { type: 'ice' });
  assert.equal(unknownRecipient.response.status, 404);

  const invalidRoom = await join(base, 'abc', 'host-client');
  assert.equal(invalidRoom.response.status, 400);

  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /NanaDrop/);
});
