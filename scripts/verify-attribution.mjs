import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { createHubSpot, verifyTestPortal } from './hubspot.mjs';
import { summarizeCohort } from '../workflows/attribution.mjs';

if (process.argv.includes('--help')) {
  console.log('Usage: node --env-file=.env scripts/verify-attribution.mjs');
  console.log('Requires the published intake and attribution workflows and a HubSpot Developer Test Account.');
  process.exit(0);
}

function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} before running verification.`);
  return value;
}

const origin = new URL(process.env.SCISPOT_DEMO_N8N_ORIGIN || 'http://127.0.0.1:5689');
if (origin.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname) ||
    origin.pathname !== '/' || origin.username || origin.password || origin.search || origin.hash) {
  throw new Error('SCISPOT_DEMO_N8N_ORIGIN must be a local HTTP origin.');
}
const token = requireEnv('SCISPOT_WEBHOOK_TOKEN');
const pipeline = requireEnv('SCISPOT_HUBSPOT_PIPELINE_ID');
const bookedStage = requireEnv('SCISPOT_HUBSPOT_BOOKED_STAGE_ID');
const qualifiedStage = requireEnv('SCISPOT_HUBSPOT_QUALIFIED_STAGE_ID');
assert.notEqual(bookedStage, qualifiedStage, 'Choose different booked and qualified stages.');
requireEnv('SCISPOT_HUBSPOT_TEST_PORTAL_ID');
const hubSpotOrigin = process.env.SCISPOT_HUBSPOT_BASE_URL || 'https://api.hubapi.com';
if (new URL(hubSpotOrigin).origin !== 'https://api.hubapi.com') {
  throw new Error('Attribution verification requires the official HubSpot API.');
}

const hubspot = createHubSpot();
const source = 'attribution_demo_' + randomBytes(6).toString('hex');
const proof = {
  mode: 'n8n and HubSpot developer test account',
  startedAt: new Date().toISOString(),
  scope: 'synthetic demo cohort',
  checks: [],
  private: { source, dealIds: [] },
};

function pass(message) {
  proof.checks.push(message);
  console.log('PASS ' + message);
}

async function webhook(path, payload, authenticated = true) {
  const server = new URL('/webhook/' + path, origin);
  const response = await fetch(server, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(authenticated ? { 'x-scispot-demo-token': token } : {}),
    },
    body: JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  return { status: response.status, data: await response.json().catch(() => null) };
}

function touchTrail(entryPath) {
  const bookedAt = Date.now();
  return [
    { kind: 'visit', path: entryPath, at: new Date(bookedAt - (3 * 60 * 60 * 1000)).toISOString() },
    { kind: 'booking', path: '/demo-request', at: new Date(bookedAt).toISOString() },
  ];
}

function scenario(entryPath, firstTouchSource, surname) {
  const bookingId = randomUUID();
  return {
    request: {
      bookingId,
      firstName: 'Demo',
      lastName: surname,
      email: `demo-attribution+${bookingId}@example.com`,
      labType: 'Other',
      appointmentAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      source,
    },
    trail: { bookingId, source, touches: touchTrail(entryPath) },
    firstTouchSource,
  };
}

function expectAttribution(result, expected, status) {
  assert.equal(result.status, 200, `The attribution endpoint did not accept the booking. HTTP ${result.status}.`);
  assert.deepEqual(result.data, {
    status,
    dealId: expected.dealId,
    firstTouchSource: expected.firstTouchSource,
    bookingTouchSource: 'direct',
  });
}

const reportProperties = [
  'pipeline', 'dealstage', 'scispot_booking_source', 'scispot_intake_status',
  'scispot_first_touch_source', 'scispot_booking_touch_source',
];

function dealById(id, associations = false) {
  const query = new URLSearchParams({ properties: reportProperties.join(',') });
  if (associations) query.set('associations', 'contacts');
  return hubspot(`/crm/v3/objects/deals/${encodeURIComponent(id)}?${query}`);
}

async function readCohort(expectedIds, qualifiedId) {
  const filterGroups = [{ filters: [
    { propertyName: 'pipeline', operator: 'EQ', value: pipeline },
    { propertyName: 'scispot_booking_source', operator: 'EQ', value: source },
    { propertyName: 'scispot_intake_status', operator: 'EQ', value: 'ready' },
  ] }];
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const page = await hubspot('/crm/v3/objects/0-3/search', {
      method: 'POST',
      body: { filterGroups, properties: reportProperties, limit: 50 },
    });
    assert.ok(!page.paging?.next, 'The synthetic cohort must fit in one search page.');
    const byId = new Map(page.results.map(deal => [String(deal.id), deal.properties]));
    for (const id of byId.keys()) assert.ok(expectedIds.includes(id), 'Search returned a deal outside the verification cohort.');
    if (expectedIds.every(id => byId.get(id)?.scispot_first_touch_source &&
        byId.get(id).dealstage === (id === qualifiedId ? qualifiedStage : bookedStage))) {
      return page.results;
    }
    await pause(1_000);
  }
  throw new Error('The HubSpot search index did not reflect all booked deals and the qualification in time.');
}

async function run() {
  await verifyTestPortal(hubspot);
  pass('The credential belongs to the expected HubSpot developer test account.');

  const visits = [
    scenario('/all-integrations', 'integration_directory', 'Integration return'),
    scenario('/all-integrations', 'integration_directory', 'Integration booked'),
    scenario('/', 'direct', 'Direct booked'),
  ];
  const first = visits[0];
  assert.equal((await webhook('scispot-lead-attribution', first.trail, false)).status, 401);
  assert.equal((await webhook('scispot-lead-attribution', { ...first.trail, touches: [] })).status, 400);
  pass('The attribution webhook rejects unauthenticated and invalid requests.');

  for (const contact of visits) {
    const booked = await webhook('scispot-demo-booking', contact.request);
    assert.equal(booked.status, 200, `The intake endpoint did not accept a synthetic booking. HTTP ${booked.status}.`);
    assert.equal(booked.data?.status, 'ready');
    contact.dealId = String(booked.data.dealId);
    contact.contactId = String(booked.data.contactId);
    proof.private.dealIds.push(contact.dealId);
    if (contact === first) {
      const results = await Promise.all([
        webhook('scispot-lead-attribution', contact.trail),
        webhook('scispot-lead-attribution', contact.trail),
      ]);
      const [replayed, saved] = results.sort((a, b) => (a.data?.status ?? '').localeCompare(b.data?.status ?? ''));
      expectAttribution(replayed, contact, 'replayed');
      expectAttribution(saved, contact, 'saved');
      pass('Two concurrent submissions produce one attribution write and one replay.');
    } else {
      expectAttribution(await webhook('scispot-lead-attribution', contact.trail), contact, 'saved');
    }
  }
  proof.private.primaryDealId = first.dealId;
  assert.equal(new Set(proof.private.dealIds).size, visits.length);
  pass('Three synthetic bookings received their original and booking touch sources in HubSpot.');

  const sameBooking = await webhook('scispot-demo-booking', first.request);
  assert.equal(sameBooking.status, 200);
  assert.equal(sameBooking.data?.status, 'replayed');
  assert.equal(String(sameBooking.data.dealId), first.dealId);
  assert.equal(String(sameBooking.data.contactId), first.contactId);
  expectAttribution(await webhook('scispot-lead-attribution', first.trail), first, 'replayed');

  const contradictory = { ...first.trail, touches: [{ ...first.trail.touches[0], path: '/demo-request' }, first.trail.touches[1]] };
  assert.equal((await webhook('scispot-lead-attribution', contradictory)).status, 409);
  const outside = { ...first.trail, source: 'attribution_demo_' + randomBytes(6).toString('hex') };
  assert.equal((await webhook('scispot-lead-attribution', outside)).status, 404);
  const saved = await dealById(first.dealId, true);
  assert.equal(saved.properties.scispot_first_touch_source, 'integration_directory');
  assert.equal(saved.properties.scispot_booking_touch_source, 'direct');
  assert.equal(saved.properties.scispot_booking_source, source);
  assert.deepEqual(saved.associations.contacts.results.map(item => String(item.id)), [first.contactId]);
  pass('A later direct booking and exact replay preserve the integrations first touch and the same linked deal.');
  pass('Contradictory or out-of-cohort requests leave both attribution fields intact.');

  await hubspot('/crm/v3/objects/deals/' + encodeURIComponent(first.dealId), {
    method: 'PATCH',
    body: { properties: { dealstage: qualifiedStage } },
  });
  expectAttribution(await webhook('scispot-lead-attribution', first.trail), first, 'replayed');
  const qualified = await dealById(first.dealId);
  assert.equal(qualified.properties.dealstage, qualifiedStage);
  pass('Replaying attribution preserves the Qualified stage.');

  const cohort = await readCohort(proof.private.dealIds, first.dealId);
  proof.funnel = summarizeCohort(cohort, bookedStage, qualifiedStage);
  assert.deepEqual(proof.funnel, [
    { firstTouchSource: 'direct', booked: 1, qualified: 0, conversionRate: 0 },
    { firstTouchSource: 'integration_directory', booked: 2, qualified: 1, conversionRate: 0.5 },
  ]);
  proof.definition = 'Distinct attributed deal IDs currently in Demo booked or Qualified. Qualified is a subset of the booked denominator.';
  proof.journey = {
    touches: first.trail.touches,
    firstTouchSource: 'integration_directory',
    bookingTouchSource: 'direct',
  };
  pass('HubSpot search confirms two integration-origin deals with one qualified and one direct-origin deal with none qualified.');
}

const output = process.env.SCISPOT_PROOF_PATH || '.local/proof-attribution.json';
try {
  await run();
  proof.status = 'passed';
} catch (error) {
  proof.status = 'failed';
  proof.error = error.message;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(proof, null, 2) + '\n', { mode: 0o600 });
  console.log(`Evidence saved to ${output}`);
}
