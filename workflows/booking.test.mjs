import assert from 'node:assert/strict';
import test from 'node:test';
import {
  inspectDeal,
  normalizeBooking,
  readHandoff,
} from './booking.mjs';

const booking = {
  bookingId: 'demo-abc123',
  firstName: ' Jamie ',
  lastName: ' Patel ',
  email: ' JAMIE@EXAMPLE.COM ',
  labType: 'Bioanalytical CRO labs',
  appointmentAt: '2026-12-08T10:00:00-05:00',
  source: 'integrations-directory',
  notes: 'We want to migrate old records and connect our instrument export.',
};

test('normalizes a booking and routes an unseen lab type to review', () => {
  const saved = normalizeBooking(booking).booking;
  assert.equal(saved.email, 'jamie@example.com');
  assert.equal(saved.firstName, 'Jamie');
  assert.equal(saved.appointmentAt, '2026-12-08T15:00:00.000Z');
  assert.equal(saved.route, 'cro');
  assert.equal(normalizeBooking({ ...booking, labType: 'Different lab' }).booking.route, 'review');
});

test('rejects missing body, invalid dates, ambiguous timezone and invalid booking key', () => {
  assert.equal(normalizeBooking(null).ok, false);
  for (const [field, value] of [
    ['bookingId', '../wrong'],
    ['email', 'no @ example.com'],
    ['appointmentAt', '2026-02-30T12:00:00-05:00'],
    ['appointmentAt', '2026-12-08T10:00:00'],
  ]) {
    assert.equal(normalizeBooking({ ...booking, [field]: value }).ok, false, field);
  }
});

test('rejects a reused booking ID with a different email and protects a ready deal', () => {
  const response = {
    statusCode: 200,
    body: {
      id: '500',
      properties: {
        scispot_booking_email: 'jamie@example.com',
        scispot_intake_status: 'ready',
        scispot_route: 'cro',
        dealstage: 'closedwon',
      },
      associations: { contacts: { results: [{ id: '300' }] } },
    },
  };
  const saved = normalizeBooking(booking).booking;
  assert.equal(inspectDeal(response, { ...saved, email: 'another@example.com' }).state, 'conflict');
  assert.deepEqual(inspectDeal(response, saved), {
    state: 'ready',
    status: 'replayed',
    route: 'cro',
    bookingId: saved.bookingId,
    contactId: '300',
    dealId: '500',
  });
  assert.throws(() => inspectDeal({ statusCode: 429 }, saved), /HubSpot.*429/);
});

test('uses only model output quoted from the booking notes', () => {
  const content = JSON.stringify({ migration: 'migrate old records', integration: 'connect our instrument export' });
  assert.deepEqual(readHandoff({ statusCode: 200, body: { choices: [{ message: { content } }] } }, booking.notes), {
    status: 'extracted',
    summary: 'Integration: connect our instrument export\nMigration: migrate old records',
  });
  const fabricated = JSON.stringify({ migration: 'delete all records' });
  assert.equal(readHandoff({ statusCode: 200, body: { choices: [{ message: { content: fabricated } }] } }, booking.notes).status, 'review');
  assert.equal(readHandoff({ statusCode: 503 }, booking.notes).status, 'review');
});
