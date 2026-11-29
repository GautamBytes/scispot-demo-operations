import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {setTimeout as pause} from 'node:timers/promises';
import {createHubSpot, verifyTestPortal} from './hubspot.mjs';

if (process.argv.includes('--help')) {
  console.log('Usage: node --env-file=.env scripts/verify-deadline.mjs');
  console.log('Creates three synthetic bookings in the configured HubSpot Developer Test Account.');
  process.exit(0);
}

const env = process.env;
const webhook = env.SCISPOT_N8N_WEBHOOK_URL || 'http://127.0.0.1:5679/webhook/scispot-demo-booking';
const token = env.SCISPOT_WEBHOOK_TOKEN;
const wonStage = env.SCISPOT_HUBSPOT_WON_STAGE_ID;
if (!token || !wonStage || !env.SCISPOT_HUBSPOT_TEST_PORTAL_ID) {
  throw new Error('Configure the webhook token, Closed won stage, and expected test portal.');
}

const crm = createHubSpot();
const proof = {
  mode: 'n8n and HubSpot developer test account',
  startedAt: new Date().toISOString(),
  checks: [],
  bookings: {},
};

async function until(run, deadline, message) {
  while (Date.now() < deadline) {
    const result = await run();
    if (result) return result;
    await pause(1_500);
  }
  throw new Error(message);
}

function note(message) {
  proof.checks.push(message);
  console.log('PASS ' + message);
}

function deal(id) {
  return crm(`/crm/v3/objects/deals/${id}?properties=scispot_prep_status,dealstage`);
}

async function editDeal(id, properties) {
  return crm(`/crm/v3/objects/deals/${id}`, {method: 'PATCH', body: {properties}});
}

async function prepTask(id) {
  const associations = await crm(`/crm/v4/objects/deals/${id}/associations/tasks`);
  for (const {toObjectId} of associations.results) {
    const task = await crm(`/crm/v3/objects/tasks/${toObjectId}?properties=hs_task_subject`);
    if (/demo prep/i.test(task.properties.hs_task_subject)) return String(toObjectId);
  }
  return null;
}

async function book(caseName, lastName) {
  const base = JSON.parse(await readFile(new URL('../fixtures/diagnostics-booking.json',import.meta.url)));
  const booking = {
    ...base, firstName: 'Deadline', lastName, bookingId: randomUUID(),
    email: `deadline.${caseName}.${randomUUID()}@example.com`, source: 'deadline_demo',
  };
  const response = await fetch(webhook, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: {'Content-Type': 'application/json', 'x-scispot-demo-token': token},
    body: JSON.stringify(booking),
  });
  assert.equal(response.status, 200, 'The intake workflow did not accept the deadline booking.');
  const receipt = await response.json();
  assert.equal(receipt.status, 'ready');
  proof.bookings[caseName] = {bookingId: booking.bookingId, dealId: receipt.dealId};
  return receipt.dealId;
}

async function run() {
  await verifyTestPortal(crm);
  const [late, complete, closed] = await Promise.all([
    book('late', 'Pending'), book('complete', 'Completed'), book('closed', 'Closed'),
  ]);
  const pendingBy = Date.now() + 35_000;
  await Promise.all([late, complete, closed].map(id => until(async () => {
    return (await deal(id)).properties.scispot_prep_status === 'pending' && await prepTask(id);
  }, pendingBy, 'Native workflows did not initialize prep and create a task.')));
  note('All three live bookings received a prep task and started in Pending.');

  const taskId = await prepTask(complete);
  await crm(`/crm/v3/objects/tasks/${taskId}`, {method: 'PATCH', body: {properties: {hs_task_status: 'COMPLETED'}}});
  await Promise.all([
    editDeal(complete, {scispot_prep_status: 'complete'}),
    editDeal(closed, {dealstage: wonStage}),
  ]);
  await until(async () => (await deal(late)).properties.scispot_prep_status === 'overdue',
    Date.now() + 165_000, 'The two-minute overdue update did not occur.');

  const [lateDeal, completeDeal, closedDeal] = await Promise.all([late, complete, closed].map(deal));
  assert.equal(lateDeal.properties.scispot_prep_status, 'overdue');
  assert.equal(completeDeal.properties.scispot_prep_status, 'complete');
  assert.equal(closedDeal.properties.dealstage, wonStage);
  assert.notEqual(closedDeal.properties.scispot_prep_status, 'overdue');
  note('HubSpot marked the unfinished booking Overdue after the deadline.');
  note('The completed booking stayed Complete after the deadline.');
  note('The booking moved to Closed Won left the timer without becoming Overdue.');
}

try {
  await run();
  proof.status = 'passed';
} catch (error) {
  proof.status = 'failed';
  proof.error = error.message;
  process.exitCode = 1;
  console.error(error.message);
} finally {
  await mkdir('.local',{recursive: true});
  await writeFile('.local/proof-deadline.json',JSON.stringify(proof,null,2)+'\n');
  console.log('Evidence saved to .local/proof-deadline.json');
}
