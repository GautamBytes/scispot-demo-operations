import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHubSpot, inspect, provision } from './hubspot.mjs';

const expectedPortal = { SCISPOT_HUBSPOT_TEST_PORTAL_ID: '900001' };

function schemaFixture() {
  const properties = [];
  const pipelines = [];
  const writes = [];
  const request = async (path, options = {}) => {
    if (path === '/account-info/v3/details') return { accountType: 'DEVELOPER_TEST', portalId: 900001 };
    if (options.method === 'POST') writes.push(options.body.name ?? options.body.label);
    if (path === '/crm/v3/properties/deals') {
      if (options.method !== 'POST') return { results: properties.slice() };
      properties.push(options.body);
      return options.body;
    }
    if (path === '/crm/v3/pipelines/deals') {
      if (options.method !== 'POST') return { results: pipelines.slice() };
      const pipeline = {
        ...options.body,
        id: 'test-pipeline',
        stages: options.body.stages.map((stage, index) => ({ ...stage, id: String(20 + index) })),
      };
      pipelines.push(pipeline);
      return pipeline;
    }
    throw new Error(`Unexpected endpoint ${path}`);
  };
  return { request, properties, pipelines, writes };
}

test('provision reuses the same stages and unique booking property on a second run', async () => {
  const fixture = schemaFixture();
  const first = await provision(fixture.request, expectedPortal);
  const second = await provision(fixture.request, expectedPortal);

  assert.deepEqual(first, second);
  assert.equal(first.vars.SCISPOT_HUBSPOT_WON_STAGE_ID, '22');
  assert.equal(fixture.pipelines.length, 1);
  assert.equal(fixture.properties.find(item => item.name === 'scispot_booking_id').hasUniqueValue, true);
  assert.equal(fixture.properties.find(item => item.name === 'scispot_booking_email').type, 'string');
  assert.equal(new Set(fixture.writes).size, fixture.writes.length);
});

test('provision resumes after a property write fails without recreating the preceding properties', async () => {
  const fixture = schemaFixture();
  const interrupt = (path, options) => {
    if (options?.body?.name === 'scispot_lab_type') throw new Error('Injected temporary failure');
    return fixture.request(path, options);
  };
  await assert.rejects(provision(interrupt, expectedPortal), /Injected temporary failure/);
  assert.equal(fixture.properties.length, 3);
  assert.equal(fixture.pipelines.length, 0);
  await provision(fixture.request, expectedPortal);
  assert.equal(fixture.pipelines.length, 1);
  assert.equal(new Set(fixture.writes).size, fixture.writes.length);
});

test('provision checks the Developer Test Account type and ID before it reads CRM data', async () => {
  for (const [account, message] of [
    [{ accountType: 'STANDARD', portalId: 900001 }, /Developer Test Account/],
    [{ accountType: 'DEVELOPER_TEST', portalId: 123 }, /different Developer Test Account/],
  ]) {
    let calls = 0;
    const request = async path => {
      calls += 1;
      assert.equal(path, '/account-info/v3/details');
      return account;
    };
    await assert.rejects(provision(request, expectedPortal), message);
    assert.equal(calls, 1);
  }
});

test('inspect reads associated native tasks and exposes missing or unreadable deals distinctly', async () => {
  const getBooking = path => {
    if (path === '/account-info/v3/details') return { accountType: 'DEVELOPER_TEST', portalId: 900001 };
    if (path.startsWith('/crm/v3/objects/deals/test-booking?')) return { id: '42', properties: { dealstage: '22' } };
    if (path.startsWith('/crm/v4/objects/deals/42/associations/contacts?')) return { results: [{ toObjectId: 11 }] };
    if (path.startsWith('/crm/v4/objects/deals/42/associations/tasks?')) return { results: [{ toObjectId: 222 }] };
    if (path.startsWith('/crm/v3/objects/tasks/222?')) {
      return { properties: { hs_task_subject: 'Customer success handoff', hs_task_status: 'NOT_STARTED' } };
    }
    if (path.startsWith('/crm/v3/objects/deals/unknown?')) return null;
    throw new Error(`Unexpected endpoint ${path}`);
  };

  const proof = await inspect(getBooking, 'test-booking', expectedPortal);
  assert.equal(proof.properties.dealstage, '22');
  assert.deepEqual(proof.contactIds, ['11']);
  assert.deepEqual(proof.tasks, [{ id: '222', title: 'Customer success handoff', status: 'NOT_STARTED' }]);
  assert.equal((await inspect(getBooking, 'unknown', expectedPortal)).found, false);

  const denied = path => {
    if (path.startsWith('/crm/v3/objects/tasks/')) throw new Error('403 task access denied');
    return getBooking(path);
  };
  await assert.rejects(inspect(denied, 'test-booking', expectedPortal), /task access denied/);
});

test('client refuses any remote origin except the official HubSpot API', () => {
  assert.throws(
    () => createHubSpot({ SCISPOT_HUBSPOT_TOKEN: 'fixture-token', SCISPOT_HUBSPOT_BASE_URL: 'https://example.com' }),
    /local HTTP fixture origin/,
  );
});
