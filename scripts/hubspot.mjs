import { pathToFileURL } from 'node:url';

const apiOrigin = 'https://api.hubapi.com';
const pipelinesPath = '/crm/v3/pipelines/deals';
const propertiesPath = '/crm/v3/properties/deals';
const accountPath = '/account-info/v3/details';
const pipelineLabel = 'Demo Operations';

const stages = [
  ['Demo booked', '0.2', 'SCISPOT_HUBSPOT_BOOKED_STAGE_ID'],
  ['Qualified', '0.6', 'SCISPOT_HUBSPOT_QUALIFIED_STAGE_ID'],
  ['Closed won', '1.0', 'SCISPOT_HUBSPOT_WON_STAGE_ID'],
  ['Closed lost', '0.0', 'SCISPOT_HUBSPOT_LOST_STAGE_ID'],
];

function property(name, label, type = 'string', fieldType = 'text', options = {}) {
  return { name: `scispot_${name}`, label, type, fieldType, groupName: 'dealinformation', ...options };
}

function dropdown(name, label, choices) {
  return property(name, label, 'enumeration', 'select', {
    options: choices.map(([value, optionLabel], displayOrder) => ({ value, label: optionLabel, displayOrder })),
  });
}

const dealProperties = [
  property('booking_id', 'Demo booking ID', 'string', 'text', { hasUniqueValue: true }),
  property('booking_email', 'Demo booking email'),
  property('booking_source', 'Demo booking source'),
  property('lab_type', 'Demo lab type'),
  dropdown('route', 'Demo route', [['cro', 'Bioanalytical CRO'], ['diagnostics', 'Clinical diagnostics'], ['review', 'Manual review']]),
  dropdown('intake_status', 'Demo intake status', [['pending', 'Pending'], ['ready', 'Ready']]),
  property('appointment_at', 'Demo appointment time', 'datetime', 'date'),
  property('booking_notes', 'Demo booking notes', 'string', 'textarea'),
  property('handoff_summary', 'Demo handoff summary', 'string', 'textarea'),
  dropdown('context_status', 'Demo context status', [['extracted', 'Extracted'], ['review', 'Needs review']]),
  dropdown('prep_status', 'Demo prep status', [['pending', 'Pending'], ['complete', 'Complete'], ['overdue', 'Overdue']]),
  dropdown('handoff_status', 'Demo handoff status', [['open', 'Open'], ['complete', 'Complete']]),
  dropdown('first_touch_source', 'Demo first touch source', [
    ['integration_directory', 'Integration directory'], ['demo_page', 'Demo page'], ['direct', 'Direct'],
  ]),
  dropdown('booking_touch_source', 'Demo booking touch source', [
    ['integration_directory', 'Integration directory'], ['demo_page', 'Demo page'], ['direct', 'Direct'],
  ]),
];

function getOrigin(raw) {
  const origin = raw ? new URL(raw) : new URL(apiOrigin);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname);
  if (
    (origin.origin !== apiOrigin && !(loopback && origin.protocol === 'http:')) ||
    origin.pathname !== '/' || origin.search || origin.hash || origin.username || origin.password
  ) {
    throw new Error('Use https://api.hubapi.com or a local HTTP fixture origin for SCISPOT_HUBSPOT_BASE_URL.');
  }
  return origin.origin;
}

export function createHubSpot(env = process.env) {
  const token = env.SCISPOT_HUBSPOT_TOKEN;
  if (!token?.trim()) throw new Error('Set SCISPOT_HUBSPOT_TOKEN to the Developer Test Account service key.');
  const origin = getOrigin(env.SCISPOT_HUBSPOT_BASE_URL);

  return async (path, { method = 'GET', body, allowMissing = false } = {}) => {
    const requestURL = new URL(path, origin);
    if (requestURL.origin !== origin) throw new Error('Refusing an API request outside the configured HubSpot origin.');
    let response;
    try {
      response = await fetch(requestURL, {
        method,
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${token.trim()}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new Error(`${method} ${requestURL.pathname} could not reach HubSpot.`);
    }
    if (response.status === 404 && allowMissing) return null;
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
      const details = [data?.category, data?.correlationId]
        .filter(value => typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value));
      throw new Error(`${method} ${requestURL.pathname} returned HTTP ${response.status}${details.length ? ` (${details.join(', ')})` : ''}.`);
    }
    return data;
  };
}

export async function verifyTestPortal(request, env = process.env) {
  const account = await request(accountPath);
  const portalId = String(account.portalId ?? '');
  if (String(account.accountType).toUpperCase() !== 'DEVELOPER_TEST' || !/^\d+$/.test(portalId)) {
    throw new Error('HubSpot did not identify this token as belonging to a Developer Test Account. Stopped before CRM access.');
  }
  const expected = env.SCISPOT_HUBSPOT_TEST_PORTAL_ID?.trim();
  if (expected && portalId !== expected) throw new Error('The service key is for a different Developer Test Account.');
  return { portalId, accountType: 'DEVELOPER_TEST' };
}

function checkProperty(expected, actual) {
  const optionValues = new Set((actual.options ?? []).filter(item => !item.hidden).map(item => item.value));
  if (
    expected.type !== actual.type || expected.fieldType !== actual.fieldType ||
    Boolean(expected.hasUniqueValue) !== Boolean(actual.hasUniqueValue) ||
    expected.options?.some(item => !optionValues.has(item.value))
  ) {
    throw new Error(`Existing HubSpot property ${expected.name} differs from the demo schema. Reconcile it in the test portal before continuing.`);
  }
}

function pipelineVariables(pipeline) {
  const vars = { SCISPOT_HUBSPOT_PIPELINE_ID: pipeline.id };
  for (const [label, probability, envVar] of stages) {
    const matching = pipeline.stages.filter(stage => stage.label.toLowerCase() === label.toLowerCase());
    if (
      matching.length !== 1 || !matching[0].id || matching[0].metadata?.probability == null ||
      Number(matching[0].metadata.probability) !== Number(probability)
    ) {
      throw new Error(`Check the "${label}" stage and its probability in the "${pipelineLabel}" pipeline.`);
    }
    vars[envVar] = matching[0].id;
  }
  if (Object.values(vars).some(value => !/^[A-Za-z0-9_-]+$/.test(String(value ?? '')))) {
    throw new Error('HubSpot returned an invalid pipeline or stage ID.');
  }
  return vars;
}

export async function provision(request, env = process.env) {
  const account = await verifyTestPortal(request, env);
  const [propertyListing, pipelineListing] = await Promise.all([request(propertiesPath), request(pipelinesPath)]);
  const existingProperties = new Map(propertyListing.results.map(item => [item.name, item]));
  const existingPipelines = pipelineListing.results.filter(item => item.label === pipelineLabel);
  if (existingPipelines.length > 1) {
    throw new Error(`Select one "${pipelineLabel}" pipeline in the Developer Test Account before provisioning.`);
  }
  let pipeline = existingPipelines[0];
  if (pipeline) pipelineVariables(pipeline);
  for (const property of dealProperties) {
    const existing = existingProperties.get(property.name);
    if (existing) checkProperty(property, existing);
  }
  for (const property of dealProperties) {
    if (!existingProperties.has(property.name)) {
      checkProperty(property, await request(propertiesPath, { method: 'POST', body: property }));
    }
  }
  if (!pipeline) {
    pipeline = await request(pipelinesPath, {
      method: 'POST',
      body: {
        label: pipelineLabel,
        displayOrder: pipelineListing.results.length,
        stages: stages.map(([label, probability], displayOrder) => ({
          label, displayOrder, metadata: { probability },
        })),
      },
    });
  }
  return { account, vars: pipelineVariables(pipeline) };
}

async function readAssociations(request, dealId, objectType) {
  const path = `/crm/v4/objects/deals/${encodeURIComponent(dealId)}/associations/${objectType}`;
  const ids = [];
  let after;
  do {
    const query = new URLSearchParams({ limit: '100' });
    if (after != null) query.set('after', after);
    const { results, paging } = await request(`${path}?${query}`);
    ids.push(...results.map(item => String(item.toObjectId)));
    after = paging?.next?.after;
  } while (after != null);
  return [...new Set(ids)];
}

export async function inspect(request, bookingId, env = process.env) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(bookingId)) throw new Error('Enter a valid demo booking ID.');
  const account = await verifyTestPortal(request, env);
  const fields = [
    'pipeline', 'dealstage', 'hubspot_owner_id', 'scispot_booking_id', 'scispot_appointment_at',
    'scispot_booking_source', 'scispot_route', 'scispot_intake_status', 'scispot_context_status',
    'scispot_prep_status', 'scispot_handoff_status',
  ];
  const query = new URLSearchParams({ idProperty: 'scispot_booking_id', properties: fields.join(',') });
  const deal = await request(`/crm/v3/objects/deals/${encodeURIComponent(bookingId)}?${query}`, { allowMissing: true });
  if (!deal) return { ...account, bookingId, found: false };
  const [contacts, taskIds] = await Promise.all([
    readAssociations(request, deal.id, 'contacts'),
    readAssociations(request, deal.id, 'tasks'),
  ]);
  const tasks = await Promise.all(taskIds.map(async id => {
    const task = await request(`/crm/v3/objects/tasks/${encodeURIComponent(id)}?properties=hs_task_subject,hs_task_status`);
    return { id, title: task.properties.hs_task_subject, status: task.properties.hs_task_status };
  }));
  return {
    ...account, bookingId, found: true, dealId: deal.id, properties: deal.properties,
    contactCount: contacts.length, contactIds: contacts, taskCount: tasks.length, tasks,
  };
}

async function main([command, bookingId, ...unexpected]) {
  if (command === '--help' || !command) {
    console.log('Usage: node scripts/hubspot.mjs doctor | provision | inspect BOOKING_ID');
    return;
  }
  if (!['doctor', 'provision', 'inspect'].includes(command) || unexpected.length || Boolean(bookingId) !== (command === 'inspect')) {
    throw new Error('Run node scripts/hubspot.mjs --help for usage.');
  }
  const request = createHubSpot();
  if (command === 'doctor') {
    console.log(JSON.stringify(await verifyTestPortal(request), null, 2));
  } else if (command === 'provision') {
    const { account, vars } = await provision(request);
    console.error(`Demo Operations schema is ready in Developer Test Account ${account.portalId}.`);
    for (const [name, value] of Object.entries(vars)) console.log(`${name}=${value}`);
  } else {
    console.log(JSON.stringify(await inspect(request, bookingId), null, 2));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
