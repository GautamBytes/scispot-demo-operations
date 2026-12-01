import assert from 'node:assert/strict';
import test from 'node:test';

import { assembleHealthAssociations, parseHealthRequest, planHealth, recheckHealthRepairs } from './health.mjs';

const source = 'health_demo_2890d1f400aa';
const now = Date.parse('2026-12-02T12:00:00Z');
const scoped = parse => ({
  id: parse.id,
  properties: {
    pipeline: '555', dealstage: '100', hubspot_owner_id: '200',
    scispot_booking_id: 'booking-' + parse.id,
    scispot_booking_source: source,
    scispot_booking_email: 'test-' + parse.id + '@example.com',
    scispot_intake_status: 'ready',
    createdate: '2026-12-02T11:40:00Z',
    ...parse.properties,
  },
});
const contacts = (pairs) => ({ results: pairs.map(([deal, contact]) => ({
  id: contact, properties: { email: 'test-' + deal + '@example.com' },
})) });
const linked = (pairs) => ({ results: pairs.map(([deal, contact]) => ({
  from: { id: deal }, to: [{ toObjectId: Number(contact) }],
})) });
const request = { mode: 'audit', source, staleAfterMinutes: 15 };

test('requires an explicit synthetic scope and accepts zero minutes as the test cutoff', () => {
  assert.deepEqual(parseHealthRequest({ mode: 'repair', source, staleAfterMinutes: 0 }), {
    valid: true, mode: 'repair', source, staleAfterMinutes: 0,
  });
  assert.equal(parseHealthRequest({ mode: 'audit', source: 'demo_page' }).valid, false);
  assert.equal(parseHealthRequest({ mode: 'repair', source, staleAfterMinutes: -1 }).valid, false);
});

test('separates stalled, repairable, conflicting, and healthy deals without exposing emails', () => {
  const plan = planHealth([
    scoped({ id: '101', properties: { scispot_intake_status: 'pending' } }),
    scoped({ id: '102' }), scoped({ id: '103' }), scoped({ id: '104' }),
  ], linked([['103', '99'], ['104', '44']]), contacts([['102', '22'], ['103', '33'], ['104', '44']]), request, now);
  assert.equal(plan.report.counts.stalledPending, 1);
  assert.equal(plan.report.counts.repairable, 1);
  assert.equal(plan.report.counts.manualReview, 1);
  assert.equal(plan.report.counts.healthy, 1);
  assert.equal(plan.report.counts.applied, 0);
  assert.deepEqual(plan.candidates.map(item => [item.dealId, item.contactId]), [['102', '22']]);
  assert.doesNotMatch(JSON.stringify(plan.report), /@example\.com/);
  assert.deepEqual(plan.report.findings.map(item => item.state),
    ['stalled_pending', 'missing_contact_link', 'conflicting_contact_link', 'healthy']);
});

test('does not propose a repair for ambiguous or non-synthetic contacts', () => {
  const plan = planHealth([
    scoped({ id: '102' }),
    scoped({ id: '103', properties: { scispot_booking_email: 'someone@real.test' } }),
  ], linked([]), contacts([['102', '22'], ['102', '23']]), request, now);
  assert.deepEqual(plan.candidates, []);
  assert.deepEqual(plan.report.findings.map(item => item.state), ['ambiguous_contact_match', 'unusable_booking_email']);
});

test('rechecks deal scope, exact contact binding, and existing associations before any repair', () => {
  const initial = [scoped({ id: '102' }), scoped({ id: '103' }), scoped({ id: '104' })];
  const candidateContacts = contacts([['102', '22'], ['103', '33'], ['104', '44']]);
  const plan = planHealth(initial, linked([]), candidateContacts, request, now);
  const recheck = recheckHealthRepairs(plan.candidates, {
    results: [initial[0], initial[1], scoped({ id: '104', properties: { scispot_booking_source: 'outside' } })],
  }, linked([['103', '99']]), candidateContacts);
  assert.deepEqual(recheck.eligible.map(item => item.dealId), ['102']);
  assert.deepEqual(recheck.skipped, ['103', '104']);
});

test('accepts a verified empty association page and rejects an ambiguous multi-status batch', () => {
  const read = (statusCode, results, item = 0) => ({
    json: { statusCode, body: { results } }, pairedItem: { item },
  });
  const links = assembleHealthAssociations([
    read(200, [{ toObjectId: 22 }], 1), read(200, [], 0),
  ], ['101', '102']);
  assert.deepEqual(links.results.map(({ from, to }) => [from.id, to.length]), [['102', 1], ['101', 0]]);
  assert.throws(() => assembleHealthAssociations([read(207, [])], ['101']), /association response/);
});
