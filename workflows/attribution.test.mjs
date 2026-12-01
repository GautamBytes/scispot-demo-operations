import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAttribution, planAttributionWrite, summarizeCohort } from './attribution.mjs';

const source = 'attribution_demo_123456abcdef';
const bookingId = 'booking-123';
const visit = { kind: 'visit', path: '/all-integrations', at: '2026-12-02T06:00:00.000Z' };
const booking = { kind: 'booking', path: '/demo-request', at: '2026-12-02T08:15:00.000Z' };
const input = { bookingId, source, touches: [visit, booking] };
const expected = { bookingId, source, firstTouchSource: 'integration_directory', bookingTouchSource: 'direct' };
const fields = {
  pipeline: '111',
  scispot_intake_status: 'ready',
  scispot_booking_id: bookingId,
  scispot_booking_source: source,
};

test('holds on to the integrations landing page through a later untagged booking', () => {
  assert.deepEqual(parseAttribution(input), { ok: true, attribution: expected });
});

test('a tagged booking records its own source without replacing the original entry', () => {
  const third = { ...booking, utmSource: 'demo_page' };
  const result = parseAttribution({ ...input, touches: [visit, { ...visit, path: '/demo-request' }, third] });
  assert.deepEqual(result.attribution, { ...expected, bookingTouchSource: 'demo_page' });
});

test('rejects invalid scope, time order, entry path, and unsupported campaign tags', () => {
  for (const request of [
    { ...input, source: 'website' },
    { ...input, touches: [{ ...visit, at: '2026-02-31T06:00:00Z' }, booking] },
    { ...input, touches: [{ ...visit, at: '2026-12-03T06:00:00Z' }, booking] },
    { ...input, touches: [{ ...visit, path: '/admin' }, booking] },
    { ...input, touches: [visit, { ...booking, utmSource: 'unsupported' }] },
  ]) {
    assert.equal(parseAttribution(request).ok, false);
  }
});

test('writes only empty attribution fields and refuses a contradictory replay', () => {
  assert.equal(planAttributionWrite({ id: '42', properties: fields }, expected, '111').state, 'save');
  const attributed = { ...fields, scispot_first_touch_source: 'integration_directory', scispot_booking_touch_source: 'direct' };
  assert.equal(planAttributionWrite({ id: '42', properties: attributed }, expected, '111').state, 'replayed');
  assert.equal(planAttributionWrite({ id: '42', properties: attributed }, { ...expected, firstTouchSource: 'demo_page' }, '111').state, 'conflict');
  assert.equal(planAttributionWrite({ id: '42', properties: { ...fields, scispot_first_touch_source: 'integration_directory' } }, expected, '111').state, 'conflict');
});

test('protects other pipelines, other cohorts, and pending intake records', () => {
  for (const change of [{ pipeline: '222' }, { scispot_booking_source: 'attribution_demo_abc123abc123' }]) {
    assert.equal(planAttributionWrite({ id: '42', properties: { ...fields, ...change } }, expected, '111').state, 'missing');
  }
  assert.equal(planAttributionWrite({ id: '42', properties: { ...fields, scispot_intake_status: 'pending' } }, expected, '111').state, 'not_ready');
});

test('counts unique deals and includes qualified deals in the original booked denominator', () => {
  const deal = (id, first, stage) => ({ id, properties: { dealstage: stage, scispot_first_touch_source: first } });
  const qualifiedDeal = deal('1', 'integration_directory', 'qualified');
  const deals = [qualifiedDeal, deal('2', 'integration_directory', 'booked'), qualifiedDeal, deal('3', 'demo_page', 'booked')];
  assert.deepEqual(summarizeCohort(deals, 'booked', 'qualified'), [
    { firstTouchSource: 'demo_page', booked: 1, qualified: 0, conversionRate: 0 },
    { firstTouchSource: 'integration_directory', booked: 2, qualified: 1, conversionRate: 0.5 },
  ]);
});
