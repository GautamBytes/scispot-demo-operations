import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

import { createHubSpot, verifyTestPortal } from './hubspot.mjs';

const args = process.argv.slice(2);
if (args.includes('--help') || (args.length && (args.length !== 2 || args[0] !== '--output' || !args[1]))) {
  console.log('Usage: node --env-file=.env scripts/verify-health.mjs [--output PATH]');
  console.log('Creates synthetic cases in the expected HubSpot developer test account.');
  console.log('Produces an ignored local report and optional sanitized evidence.');
  process.exit(args.includes('--help') ? 0 : 2);
}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set ${name} before running verification.`);
  return value;
}

const origin = new URL(process.env.SCISPOT_DEMO_N8N_ORIGIN || 'http://127.0.0.1:5689');
assert.match(origin.origin, /^http:\/\/127\.0\.0\.1:\d+$/, 'Run this verifier against the loopback n8n instance.');
const webhookUrl = new URL('/webhook/scispot-crm-health', origin);
const token = required('SCISPOT_WEBHOOK_TOKEN');
const pipeline = required('SCISPOT_HUBSPOT_PIPELINE_ID');
const booked = required('SCISPOT_HUBSPOT_BOOKED_STAGE_ID');
const qualified = required('SCISPOT_HUBSPOT_QUALIFIED_STAGE_ID');
const expectedPortal = required('SCISPOT_HUBSPOT_TEST_PORTAL_ID');
const hub = new URL(process.env.SCISPOT_HUBSPOT_BASE_URL || 'https://api.hubapi.com');
assert.equal(hub.origin, 'https://api.hubapi.com', 'Use the real HubSpot API for this verification.');
const crm = createHubSpot();
const source = 'health_demo_' + randomBytes(6).toString('hex');
const proof = {
  mode: 'n8n and HubSpot developer test account',
  startedAt: new Date().toISOString(),
  checks: [],
  runs: {},
};

function note(what) {
  proof.checks.push(what);
  console.log(`PASS ${what}`);
}

async function health(mode, { authorized = true, requestedSource = source } = {}) {
  const response = await fetch(webhookUrl, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
    headers: { 'Content-Type': 'application/json', ...(authorized ? { 'x-scispot-demo-token': token } : {}) },
    body: JSON.stringify({ mode, source: requestedSource, staleAfterMinutes: 0 }),
  });
  const data = await response.json().catch(() => null);
  return { status: response.status, data };
}

async function seedCases() {
  const definitions = [
    ['stalled', 'pending', booked, null],
    ['missing', 'ready', qualified, null],
    ['conflicting', 'ready', booked, 'other'],
    ['healthy', 'ready', booked, 'own'],
  ];
  const results = {};
  for (const [name, status, stage, association] of definitions) {
    const suffix = `${name}-${source.slice(-12)}`;
    const email = `health-${suffix}@example.com`;
    const contact = await crm('/crm/v3/objects/contacts', {
      method: 'POST', body: { properties: { email, firstname: 'Health demo', lastname: name } },
    });
    const contactId = String(contact.id);
    const bookingId = `booking-${suffix}`;
    const deal = await crm('/crm/v3/objects/deals', {
      method: 'POST', body: { properties: {
        dealname: `Health demo | ${name} | ${source.slice(-12)}`,
        dealstage: stage,
        pipeline,
        scispot_booking_id: bookingId,
        scispot_booking_source: source,
        scispot_booking_email: email,
        scispot_intake_status: status,
        scispot_route: 'review',
      } },
    });
    const dealId = String(deal.id);
    let linkedId = null;
    if (association === 'other') {
      const wrong = await crm('/crm/v3/objects/contacts', {
        method: 'POST', body: { properties: {
          email: `health-distinct-${suffix}@example.com`, firstname: 'Health demo', lastname: 'distinct contact',
        } },
      });
      linkedId = String(wrong.id);
    } else if (association === 'own') {
      linkedId = contactId;
    }
    if (linkedId) await crm(`/crm/v4/objects/deals/${dealId}/associations/default/contacts/${linkedId}`, { method: 'PUT' });
    results[name] = { bookingId, dealId, contactId, linkedId };
  }
  return results;
}

async function snapshot(fixtures) {
  const fields = ['pipeline', 'dealstage', 'hubspot_owner_id', 'scispot_intake_status', 'scispot_booking_id', 'scispot_booking_source'];
  const records = await Promise.all(Object.entries(fixtures).map(async ([name, entry]) => {
    const [deal, associations] = await Promise.all([
      crm(`/crm/v3/objects/deals/${entry.dealId}?properties=${fields.join(',')}`),
      crm(`/crm/v4/objects/deals/${entry.dealId}/associations/contacts`),
    ]);
    assert.ok(!associations.paging?.next, 'The verifier requires a complete view of associations.');
    return [name, {
      properties: Object.fromEntries(fields.map(name => [name, deal.properties[name] ?? null])),
      contacts: associations.results.map(({ toObjectId }) => String(toObjectId)).sort(),
    }];
  }));
  return Object.fromEntries(records);
}

function findingsByCase(report, fixtures) {
  const cases = new Map(Object.entries(fixtures).map(([name, scenario]) => [scenario.dealId, name]));
  assert.equal(report.findings.length, cases.size);
  return Object.fromEntries(report.findings.map(({ dealId, state, action }) => {
    assert.ok(cases.has(dealId), 'The report addressed a deal outside this test run.');
    return [cases.get(dealId), { state, action }];
  }));
}

function recordRun(name, response, fixtures) {
  assert.equal(response.status, 200, `The n8n ${name} request failed.`);
  assert.equal(response.data.source, source);
  assert.equal(response.data.scanned, 4);
  assert.doesNotMatch(JSON.stringify(response.data), /@example\.com/);
  const cases = findingsByCase(response.data, fixtures);
  proof.runs[name] = { mode: response.data.mode, counts: response.data.counts, cases };
  return cases;
}

async function awaitAudit() {
  const stop = Date.now() + 45_000;
  while (Date.now() < stop) {
    const result = await health('audit');
    assert.equal(result.status, 200, 'The n8n audit could not run.');
    const counts = result.data.counts;
    if (result.data.scanned === 4 && counts.healthy === 1 && counts.repairable === 1 &&
        counts.manualReview === 1 && counts.stalledPending === 1) return result;
    await pause(1_000);
  }
  throw new Error('HubSpot search did not return the expected cases before the timeout.');
}

async function run() {
  assert.equal((await verifyTestPortal(crm)).portalId, expectedPortal);
  note('The HubSpot service key belongs to the expected Developer Test Account.');
  assert.equal((await health('repair', { authorized: false })).status, 401);
  assert.equal((await health('repair', { requestedSource: 'demo_page' })).status, 400);
  note('The webhook rejects an unauthenticated repair and a non-demo source.');

  const fixtures = await seedCases();
  proof.fixtures = fixtures;
  const before = await snapshot(fixtures);
  const audit = await awaitAudit();
  const cases = recordRun('audit', audit, fixtures);
  assert.deepEqual(cases, {
    stalled: { state: 'stalled_pending', action: 'manual_review' },
    missing: { state: 'missing_contact_link', action: 'eligible' },
    conflicting: { state: 'conflicting_contact_link', action: 'manual_review' },
    healthy: { state: 'healthy', action: 'none' },
  });
  assert.equal(audit.data.counts.applied, 0);
  assert.deepEqual(await snapshot(fixtures), before);
  note('The dry run finds one stalled booking, one repairable link, one conflict, and one healthy deal. The contact links and checked deal fields remain the same.');

  const repair = await health('repair');
  const repairedCases = recordRun('repair', repair, fixtures);
  assert.equal(repair.data.counts.applied, 1);
  assert.deepEqual(repairedCases.missing, { state: 'missing_contact_link', action: 'repaired' });
  const after = await snapshot(fixtures);
  assert.deepEqual(after, {
    ...before,
    missing: { ...before.missing, contacts: [fixtures.missing.contactId] },
  });
  note('The repair attaches the unique matching contact. The conflicting link, all deal stages and owners, and all intake statuses stay intact.');

  const replay = await health('repair');
  const replayedCases = recordRun('replay', replay, fixtures);
  assert.equal(replay.data.counts.applied, 0);
  assert.equal(replay.data.counts.repairable, 0);
  assert.equal(replay.data.counts.healthy, 2);
  assert.equal(replayedCases.conflicting.action, 'manual_review');
  assert.deepEqual(await snapshot(fixtures), after);
  note('The second repair applies zero changes. The stalled and conflicting records stay in review.');
}

const localPath = '.local/proof-health.json';
try {
  await run();
  proof.status = 'passed';
  if (args[1]) {
    const { fixtures, ...sanitized } = proof;
    await mkdir(dirname(args[1]), { recursive: true });
    await writeFile(args[1], JSON.stringify(sanitized, null, 2) + '\n');
  }
} catch (error) {
  proof.status = 'failed';
  proof.error = error.message;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await mkdir(dirname(localPath), { recursive: true });
  await writeFile(localPath, JSON.stringify(proof, null, 2) + '\n', { mode: 0o600 });
  console.log(`Evidence saved to ${localPath}`);
}
