import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createBookingServer } from '../web/server.mjs';

async function listen(server, context) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise((resolve) => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

const booking = {
  bookingId: '810adc84-27df-4ff0-96e6-1a97202a2bab',
  firstName: 'Mira',
  lastName: 'Kim',
  email: 'mira.kim@example.com',
  labType: 'Bioanalytical CRO labs',
  appointmentAt: '2027-02-10T14:00:00.000Z',
  source: 'demo_page',
  notes: 'Our lab wants to migrate project metadata from spreadsheets.',
};

test('forwards the booking with server authentication but no fault controls', async (context) => {
  const calls = [];
  const upstream = await listen(createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    calls.push({ path: request.url, headers: request.headers, body: JSON.parse(Buffer.concat(chunks)) });
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({
      bookingId: booking.bookingId,
      contactId: '1',
      dealId: '2',
      status: 'replayed',
      route: 'cro',
      diagnostic: 'private-upstream-context',
    }));
  }), context);
  const local = await listen(createBookingServer({
    webhookUrl: upstream + '/webhook/bookings',
    webhookToken: 'local-fixture-token',
  }), context);
  const result = await fetch(local + '/api/bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-scispot-test-fault': 'after-contact' },
    body: JSON.stringify({ ...booking, fault: 'after-contact' }),
  });

  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), {
    bookingId: booking.bookingId, contactId: '1', dealId: '2', status: 'replayed', route: 'cro',
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, booking);
  assert.equal(calls[0].path, '/webhook/bookings');
  assert.equal(calls[0].headers['x-scispot-demo-token'], 'local-fixture-token');
  assert.equal(calls[0].headers['x-scispot-test-fault'], undefined);
});

test('rejects another origin and hides upstream diagnostics from the browser', async (context) => {
  let calls = 0;
  const upstream = await listen(createServer((_request, response) => {
    calls += 1;
    response.writeHead(503, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ diagnostic: 'private-upstream-context' }));
  }), context);
  const local = await listen(createBookingServer({
    webhookUrl: upstream + '/webhook/bookings',
    webhookToken: 'local-fixture-token',
  }), context);
  const submit = (origin) => fetch(local + '/api/bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify(booking),
  });

  assert.equal((await submit('http://other.example')).status, 403);
  assert.equal(calls, 0);
  const failure = await submit(local);
  assert.equal(failure.status, 503);
  assert.equal(calls, 1);
  assert.match((await failure.json()).error, /retry/i);
});

test('requires a webhook token before serving the booking endpoint', () => {
  assert.throws(
    () => createBookingServer({ webhookUrl: 'http://127.0.0.1:5679/webhook/bookings' }),
    /SCISPOT_WEBHOOK_TOKEN/,
  );
});
