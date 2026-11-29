import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';

const args = process.argv.slice(2);
if (args.includes('--help') || args.length !== 1 || !['local', 'hubspot'].includes(args[0])) {
  console.log('Usage: node scripts/verify-replay.mjs local|hubspot');
  console.log('Requires a running n8n and provider. The hubspot mode creates synthetic CRM records.');
  process.exit(args.includes('--help') ? 0 : 2);
}

const live = args[0] === 'hubspot';
const fixture = 'http://127.0.0.1:8788';
const liveModel = !live && Boolean(process.env.SCISPOT_REHEARSAL_MODEL_URL);
const hub = live ? 'https://api.hubapi.com' : process.env.SCISPOT_HUBSPOT_BASE_URL || fixture;
const n8n = process.env.SCISPOT_N8N_WEBHOOK_URL || 'http://127.0.0.1:5679/webhook/scispot-demo-booking';
const webhookToken = requireEnv('SCISPOT_WEBHOOK_TOKEN');
const crmToken = requireEnv('SCISPOT_HUBSPOT_TOKEN');
const wonStage = live ? requireEnv('SCISPOT_HUBSPOT_WON_STAGE_ID') : 'closedwon';
const properties = [
  'dealstage', 'scispot_route', 'scispot_intake_status',
  'scispot_handoff_summary', 'scispot_context_status',
].join(',');
const proof = {
  mode: live ? 'n8n and HubSpot developer test account' : 'n8n and local provider fixture',
  ...(liveModel ? {model: process.env.SCISPOT_REHEARSAL_MODEL_NAME} : {}),
  startedAt: new Date().toISOString(),
  checks: [],
};

function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} before running verification.`);
  return value;
}

async function request(url, {body, headers, ...options} = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {...headers, ...(body === undefined ? {} : {'Content-Type': 'application/json'})},
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  try {
    return {status: response.status, data: JSON.parse(text)};
  } catch {
    return {status: response.status, data: text};
  }
}

function crm(path, options = {}) {
  return request(`${hub}${path}`, {
    ...options,
    headers: {Authorization: `Bearer ${crmToken}`},
  });
}

function book(body, extra = {}, authorized = true) {
  return request(n8n, {
    method: 'POST',
    headers: {
      ...(authorized ? {'x-scispot-demo-token': webhookToken} : {}),
      ...extra,
    },
    body,
  });
}

function record(kind, id, idProperty) {
  const query = new URLSearchParams();
  if (idProperty) query.set('idProperty', idProperty);
  if (kind === 'deals') {
    query.set('properties', properties);
    query.set('associations', 'contacts');
  }
  return crm(`/crm/v3/objects/${kind}/${encodeURIComponent(id)}${query.size ? `?${query}` : ''}`);
}

async function until(check, message, timeoutMs = 25_000) {
  const stop = Date.now() + timeoutMs;
  while (Date.now() < stop) {
    const result = await check();
    if (result) return result;
    await pause(1_000);
  }
  throw new Error(message);
}

function note(what) {
  proof.checks.push(what);
  console.log(`PASS ${what}`);
}

function success(result, status, route) {
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.status, status, JSON.stringify(result.data));
  assert.equal(result.data.route, route, JSON.stringify(result.data));
  assert.ok(result.data.contactId);
  assert.ok(result.data.dealId);
}

async function tasks(dealId) {
  const ids = await crm(`/crm/v4/objects/deals/${dealId}/associations/tasks`);
  assert.equal(ids.status, 200, 'HubSpot task associations must be readable.');
  const records = await Promise.all(ids.data.results.map(async ({toObjectId}) => {
    const task = await crm(`/crm/v3/objects/tasks/${toObjectId}?properties=hs_task_subject`);
    assert.equal(task.status, 200, 'HubSpot task records must be readable.');
    return {id: String(toObjectId), title: task.data.properties.hs_task_subject};
  }));
  return records;
}

async function waitForTask(dealId, title) {
  return until(async () => {
    const matches = (await tasks(dealId)).filter(task => task.title === title);
    assert.ok(matches.length <= 1, `HubSpot created more than one ${title} task.`);
    return matches[0];
  }, `The native HubSpot workflow did not create a linked ${title} task.`, 120_000);
}

async function run() {
  const base = JSON.parse(await readFile(new URL('../fixtures/diagnostics-booking.json', import.meta.url)));
  const booking = {...base, bookingId: randomUUID(), email: `scispot-test+${randomUUID()}@example.com`};
  if (live) {
    const expectedPortalId = requireEnv('SCISPOT_HUBSPOT_TEST_PORTAL_ID');
    const account = await crm('/account-info/v3/details');
    assert.equal(account.status, 200, 'The credential must support the read-only account identity check.');
    assert.equal(account.data.accountType, 'DEVELOPER_TEST', 'Use a HubSpot developer test account.');
    assert.equal(String(account.data.portalId), expectedPortalId, 'The token belongs to a different portal.');
    note('The credential belongs to the expected HubSpot developer test account.');
  }

  assert.equal((await book(booking, {}, false)).status, 401);
  assert.equal((await book({...booking, email: 'invalid'})).status, 400);
  assert.equal((await record('contacts', booking.email, 'email')).status, 404);
  note('Unauthenticated and invalid requests leave CRM unchanged.');

  const forced = await book(booking, {'x-scispot-test-fault': 'after-contact'});
  assert.ok(forced.status >= 500, JSON.stringify(forced.data));
  const brokenContact = await record('contacts', booking.email, 'email');
  assert.equal(brokenContact.status, 200);
  assert.equal((await record('deals', booking.bookingId, 'scispot_booking_id')).status, 404);
  note('The forced failure leaves one contact and no deal.');
  if (!live) {
    await until(async () => {
      const {data} = await request(`${hub}/__state`);
      return data.slack.some(message => /execution/i.test(message.text || ''));
    }, 'The n8n Error Trigger did not reach the local Slack fixture.');
    note('The n8n error workflow posts an execution reference to the local Slack fixture.');
  }

  const created = await book(booking);
  success(created, 'ready', 'diagnostics');
  assert.equal(String(created.data.contactId), String(brokenContact.data.id));
  const {contactId, dealId} = created.data;
  if (live) {
    const prep = await waitForTask(dealId, 'Diagnostics demo prep');
    proof.records = {diagnostics: {bookingId: booking.bookingId, contactId, dealId, prepTaskId: prep.id}};
    note('HubSpot native routing created one linked demo prep task.');
  }

  const [first, second] = await Promise.all([book(booking), book(booking)]);
  for (const result of [first, second]) {
    success(result, 'replayed', 'diagnostics');
    assert.equal(String(result.data.dealId), String(dealId));
    assert.equal(String(result.data.contactId), String(contactId));
  }
  const linked = await record('deals', booking.bookingId, 'scispot_booking_id');
  assert.equal(linked.status, 200);
  assert.deepEqual(linked.data.associations.contacts.results.map(item => String(item.id)), [String(contactId)]);
  assert.equal(linked.data.properties.scispot_intake_status, 'ready');
  if (!live || process.env.SCISPOT_MODEL_URL) {
    assert.equal(linked.data.properties.scispot_context_status, 'extracted');
    assert.match(linked.data.properties.scispot_handoff_summary, /migrate historical records/);
    if (live || liveModel) note('The model extracts migration context that matches the booking notes.');
    if (live) proof.records.diagnostics.handoffContext = linked.data.properties.scispot_handoff_summary;
  }
  note('Two concurrent replays reuse the original contact, deal, and association.');

  const conflictEmail = `different+${randomUUID()}@example.com`;
  assert.equal((await book({...booking, email: conflictEmail})).status, 409);
  assert.equal((await record('contacts', conflictEmail, 'email')).status, 404);
  note('A booking ID submitted with another email returns 409 before a CRM write.');

  const move = await crm(`/crm/v3/objects/deals/${dealId}`, {
    method: 'PATCH',
    body: {properties: {dealstage: wonStage}},
  });
  assert.equal(move.status, 200, JSON.stringify(move.data));
  if (live) {
    const handoff = await waitForTask(dealId, 'Customer success handoff');
    proof.records.diagnostics.handoffTaskId = handoff.id;
  }
  success(await book(booking), 'replayed', 'diagnostics');
  const closed = await record('deals', booking.bookingId, 'scispot_booking_id');
  assert.equal(closed.data.properties.dealstage, wonStage);
  if (live) {
    const {prepTaskId, handoffTaskId} = proof.records.diagnostics;
    assert.deepEqual((await tasks(dealId)).map(task => task.id).sort(), [prepTaskId, handoffTaskId].sort());
    note('After Closed Won, the same native onboarding and prep task IDs survive replay.');
  }
  note('Replay preserves Closed Won.');

  if (!live) {
    const pendingBooking = {
      ...booking,
      bookingId: randomUUID(),
      email: `pending+${randomUUID()}@example.com`,
    };
    const seeded = await crm('/crm/v3/objects/deals', {
      method: 'POST',
      body: {properties: {
        dealname: 'Interrupted fixture booking',
        pipeline: 'demo-operations',
        dealstage: 'booked',
        scispot_booking_id: pendingBooking.bookingId,
        scispot_booking_email: pendingBooking.email,
        scispot_route: 'diagnostics',
        scispot_intake_status: 'pending',
      }},
    });
    assert.equal(seeded.status, 201);
    assert.equal(seeded.data.associations.contacts.results.length, 0);
    const resumed = await book(pendingBooking);
    success(resumed, 'ready', 'diagnostics');
    assert.equal(String(resumed.data.dealId), String(seeded.data.id));
    const reconciled = await record('deals', pendingBooking.bookingId, 'scispot_booking_id');
    assert.equal(reconciled.data.properties.scispot_intake_status, 'ready');
    assert.deepEqual(reconciled.data.associations.contacts.results.map(item => String(item.id)),
      [String(resumed.data.contactId)]);
    note('An interrupted pending deal is linked and made ready without a replacement.');
  }


  const manual = await book({
    ...booking,
    bookingId: randomUUID(),
    email: `review+${randomUUID()}@example.com`,
    labType: 'Other',
    notes: 'Unverified context sentinel.',
  });
  success(manual, 'ready', 'review');
  const manualDeal = await record('deals', String(manual.data.dealId));
  assert.equal(manualDeal.status, 200);
  if (!live && !liveModel) assert.equal(manualDeal.data.properties.scispot_context_status, 'review');
  if (live) {
    const review = await waitForTask(manual.data.dealId, 'Review demo booking');
    proof.records.review = {...manual.data, reviewTaskId: review.id};
  }
  note('Other lab types reach the manual-review route.');

  const cro = await book({
    ...booking,
    bookingId: randomUUID(),
    email: `cro+${randomUUID()}@example.com`,
    labType: 'Bioanalytical CRO labs',
  });
  success(cro, 'ready', 'cro');
  if (live) {
    const prep = await waitForTask(cro.data.dealId, 'CRO demo prep');
    proof.records.cro = {...cro.data, prepTaskId: prep.id};
  }
  note('Bioanalytical CRO bookings reach the CRO route.');

  const form = process.env.SCISPOT_FORM_ORIGIN;
  if (form) {
    const page = await request(form);
    assert.equal(page.status, 200);
    const formBooking = {
      ...booking,
      bookingId: randomUUID(),
      email: `form+${randomUUID()}@example.com`,
    };
    const received = await request(`${form}/api/bookings`, {
      method: 'POST',
      headers: {Origin: form},
      body: formBooking,
    });
    success(received, 'ready', 'diagnostics');
    const stored = await record('deals', formBooking.bookingId, 'scispot_booking_id');
    assert.equal(stored.status, 200);
    assert.equal(String(stored.data.id), String(received.data.dealId));
    note('The form proxy submits through n8n and returns the stored deal ID.');
  }

}

const output = process.env.SCISPOT_PROOF_PATH || `.local/proof-${liveModel ? 'local-model' : args[0]}.json`;
try {
  await run();
  proof.status = 'passed';
} catch (error) {
  proof.status = 'failed';
  proof.error = error.message;
  console.error(error.stack);
  process.exitCode = 1;
} finally {
  await mkdir(dirname(output), {recursive: true});
  await writeFile(output, `${JSON.stringify(proof, null, 2)}\n`);
  console.log(`Evidence saved to ${output}`);
}
