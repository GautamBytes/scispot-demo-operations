import { code, condition, crm, outputOf, response, stableId, workflow } from './builder.mjs';
import {
  assembleHealthAssociations, finalizeHealthReport, healthContactMatches, healthEmail, healthLinks, parseHealthRequest,
  planHealth, readHealthBatch, readHealthPage, recheckHealthRepairs,
} from './health.mjs';

function associationReads(graph, label, [left, row], dealIds) {
  const prepare = `List ${label} deal IDs`;
  const read = `Get ${label} associations in HubSpot`;
  const collect = `Collect ${label} association results`;
  code(graph, prepare, [left, row],
    `return [...new Set(${dealIds})].map((dealId) => ({ json: { dealId } }));`);
  crm(graph, read, [left + 1, row], 'GET',
    "'/crm/v4/objects/deals/' + encodeURIComponent($json.dealId) + '/associations/contacts'");
  code(graph, collect, [left + 2, row],
    `return [{ json: assembleHealthAssociations($input.all(), $(${JSON.stringify(prepare)}).all().map((item) => item.json.dealId)) }];`,
    [assembleHealthAssociations]);
  graph.link(prepare, read);
  graph.link(read, collect);
  return { prepare, collect };
}

export function makeHealthWorkflow() {
  const graph = workflow('ScispotHealth01', 'Scispot sample | CRM health check and repair');
  const request = outputOf('Validate health request');
  const scope = outputOf('Prepare scoped records');
  const plan = outputOf('Classify CRM records');
  const recheck = outputOf('Recheck planned repairs');
  const searchFields = JSON.stringify([
    'pipeline', 'scispot_booking_source', 'scispot_booking_id', 'scispot_booking_email', 'scispot_intake_status', 'createdate',
  ]);

  graph.add('Health webhook', 'webhook', 2.1, [0, 0], {
    httpMethod: 'POST',
    path: 'scispot-crm-health',
    responseMode: 'responseNode',
    options: {},
  }, { webhookId: stableId('scispot-crm-health') });
  condition(graph, 'Authorized?', [1, 0],
    "$env.SCISPOT_WEBHOOK_TOKEN && $json.headers['x-scispot-demo-token'] === $env.SCISPOT_WEBHOOK_TOKEN");
  response(graph, 'Unauthorized', [2, 1], 401, "{ error: 'Unauthorized.' }");
  code(graph, 'Validate health request', [2, 0],
    'return [{ json: parseHealthRequest($input.first().json.body) }];', [parseHealthRequest]);
  condition(graph, 'Valid request?', [3, 0], '$json.valid');
  response(graph, 'Invalid request', [4, 1], 400, '{ error: $json.error }');
  crm(graph, 'Read HubSpot account identity', [4, 0], 'GET', "'/account-info/v3/details'");
  condition(graph, 'Expected test account?', [5, 0],
    "$json.statusCode === 200 && String($json.body?.accountType).toUpperCase() === 'DEVELOPER_TEST' && /^\\d+$/.test(String($env.SCISPOT_HUBSPOT_TEST_PORTAL_ID || '')) && String($json.body?.portalId) === String($env.SCISPOT_HUBSPOT_TEST_PORTAL_ID) && /^\\d+$/.test(String($env.SCISPOT_HUBSPOT_PIPELINE_ID || ''))");
  response(graph, 'Sandbox configuration refused', [6, 1], 403,
    "{ error: 'Configure the expected HubSpot developer test account and demo pipeline.' }");
  crm(graph, 'Find scoped deals', [6, 0], 'POST', "'/crm/v3/objects/deals/search'", `({
    limit: 25, properties: ${searchFields}, filterGroups: [{ filters: [
      { propertyName: 'pipeline', operator: 'EQ', value: String($env.SCISPOT_HUBSPOT_PIPELINE_ID) },
      { propertyName: 'scispot_booking_source', operator: 'EQ', value: ${request}.source }
    ] }]
  })`);
  code(graph, 'Prepare scoped records', [7, 0], `
const { rows, overflow } = readHealthPage($input.first().json, 'deal', 25);
const emails = [...new Set(rows.filter((row) => row.properties?.scispot_intake_status === 'ready')
  .map((row) => healthEmail(row.properties.scispot_booking_email)).filter(Boolean))];
return [{ json: { deals: rows, emails, overflow } }];`, [readHealthPage, healthEmail]);
  condition(graph, 'Scope complete?', [8, 0], '!$json.overflow');
  response(graph, 'Scope exceeds limit', [9, 2], 422,
    "{ error: 'This demo scans at most 25 deals per source. No repair ran.' }");
  condition(graph, 'Any deals?', [9, 0], '$json.deals.length > 0');
  const existing = associationReads(graph, 'existing', [10, 0], `${scope}.deals.map(({ id }) => id)`);
  condition(graph, 'Any matchable emails?', [13, 0], `${scope}.emails.length > 0`);
  crm(graph, 'Find exact contact matches', [14, 0], 'POST', "'/crm/v3/objects/contacts/search'",
    `({ limit: 100, properties: ['email'], filterGroups: [{
      filters: [{ propertyName: 'email', operator: 'IN', values: ${scope}.emails }]
    }] })`);
  code(graph, 'Classify CRM records', [15, 0], `
const { deals, emails } = ${scope};
const links = deals.length ? ${outputOf(existing.collect)} : { results: [] };
const contacts = emails.length ? readHealthPage($input.first().json, 'contact', 100) : { rows: [] };
if (contacts.overflow) throw new Error('Contact search returned an incomplete page.');
return [{ json: planHealth(deals, links, { results: contacts.rows }, ${request}) }];`,
    [readHealthPage, healthEmail, healthContactMatches, healthLinks, planHealth]);
  condition(graph, 'Repair requested and eligible?', [16, 0], "$json.report.mode === 'repair' && $json.candidates.length > 0");
  crm(graph, 'Reread candidate deals', [17, 0], 'POST', "'/crm/v3/objects/deals/batch/read'",
    `({ properties: ${searchFields}, inputs: ${plan}.candidates.map(({ dealId }) => ({ id: dealId })) })`);
  crm(graph, 'Reread bound contact records', [18, 0], 'POST', "'/crm/v3/objects/contacts/batch/read'",
    `({ properties: ['email'], inputs: [...new Set(${plan}.candidates.map(({ contactId }) => contactId))].map((id) => ({ id })) })`);
  const live = associationReads(graph, 'current', [19, 0], `${plan}.candidates.map(({ dealId }) => dealId)`);
  code(graph, 'Recheck planned repairs', [22, 0], `
return [{ json: recheckHealthRepairs(
  ${plan}.candidates,
  readHealthBatch(${outputOf('Reread candidate deals')}, 'deal'),
  $input.first().json,
  readHealthBatch(${outputOf('Reread bound contact records')}, 'contact')
) }];`, [readHealthBatch, healthEmail, healthContactMatches, healthLinks, recheckHealthRepairs]);
  condition(graph, 'Still safe to repair?', [23, 0], '$json.eligible.length > 0');
  code(graph, 'Report changed records', [24, 1],
    `return [{ json: { report: finalizeHealthReport(${plan}.report, $input.first().json) } }];`,
    [healthLinks, finalizeHealthReport]);
  crm(graph, 'Add only missing contact links', [24, 0], 'POST',
    "'/crm/v4/associations/deals/contacts/batch/associate/default'",
    `({ inputs: ${recheck}.eligible.map(({ dealId, contactId }) => ({
      from: { id: dealId }, to: { id: contactId }
    })) })`);
  code(graph, 'Check repair API response', [26, 0], `
const { statusCode } = $input.first().json;
if (![200, 201, 207].includes(statusCode)) {
  throw new Error('HubSpot did not accept the association repair.');
}
return [{ json: { accepted: true } }];`);
  const verified = associationReads(graph, 'repaired', [27, 0], `${recheck}.eligible.map(({ dealId }) => dealId)`);
  code(graph, 'Report verified repairs', [30, 0], `
const links = $input.first().json;
return [{ json: { report: finalizeHealthReport(${plan}.report, ${recheck}, links) } }];`,
    [healthLinks, finalizeHealthReport]);
  response(graph, 'Return health report', [31, 1], 200, '$json.report');

  graph.link('Health webhook', 'Authorized?');
  graph.link('Authorized?', 'Validate health request', 'Unauthorized');
  graph.link('Validate health request', 'Valid request?');
  graph.link('Valid request?', 'Read HubSpot account identity', 'Invalid request');
  graph.link('Read HubSpot account identity', 'Expected test account?');
  graph.link('Expected test account?', 'Find scoped deals', 'Sandbox configuration refused');
  graph.link('Find scoped deals', 'Prepare scoped records');
  graph.link('Prepare scoped records', 'Scope complete?');
  graph.link('Scope complete?', 'Any deals?', 'Scope exceeds limit');
  graph.link('Any deals?', existing.prepare, 'Classify CRM records');
  graph.link(existing.collect, 'Any matchable emails?');
  graph.link('Any matchable emails?', 'Find exact contact matches', 'Classify CRM records');
  graph.link('Find exact contact matches', 'Classify CRM records');
  graph.link('Classify CRM records', 'Repair requested and eligible?');
  graph.link('Repair requested and eligible?', 'Reread candidate deals', 'Return health report');
  graph.link('Reread candidate deals', 'Reread bound contact records');
  graph.link('Reread bound contact records', live.prepare);
  graph.link(live.collect, 'Recheck planned repairs');
  graph.link('Recheck planned repairs', 'Still safe to repair?');
  graph.link('Still safe to repair?', 'Add only missing contact links', 'Report changed records');
  graph.link('Report changed records', 'Return health report');
  graph.link('Add only missing contact links', 'Check repair API response');
  graph.link('Check repair API response', verified.prepare);
  graph.link(verified.collect, 'Report verified repairs');
  graph.link('Report verified repairs', 'Return health report');
  return graph.export();
}
