import { parseAttribution, planAttributionWrite } from './attribution.mjs';
import { requireHubSpotStatus } from './booking.mjs';
import { code, condition, crm, expr, outputOf, response, stableId, workflow } from './builder.mjs';

export function makeAttributionWorkflow() {
  const graph = workflow('ScispotAttrib01', 'Scispot sample | Lead attribution');
  const attribution = outputOf('Validate touch trail') + '.attribution';
  const plan = outputOf('Plan attribution write');
  const fields = [
    'pipeline', 'scispot_booking_id', 'scispot_booking_source', 'scispot_intake_status',
    'scispot_first_touch_source', 'scispot_booking_touch_source',
  ].join(',');

  graph.add('Attribution webhook', 'webhook', 2.1, [0, 0], {
    httpMethod: 'POST',
    path: 'scispot-lead-attribution',
    responseMode: 'responseNode',
    options: {},
  }, { webhookId: stableId('scispot-lead-attribution') });
  condition(graph, 'Authorized?', [1, 0], "$env.SCISPOT_WEBHOOK_TOKEN && $json.headers['x-scispot-demo-token'] === $env.SCISPOT_WEBHOOK_TOKEN");
  response(graph, 'Unauthorized', [2, 1], 401, "{ error: 'Unauthorized.' }");
  code(graph, 'Validate touch trail', [2, 0], 'return [{ json: parseAttribution($input.first().json.body) }];', [parseAttribution]);
  condition(graph, 'Valid trail?', [3, 0], '$json.ok');
  response(graph, 'Invalid trail', [4, 1], 400, '{ error: $json.error }');
  crm(graph, 'Read booked deal', [4, 0], 'GET',
    `'/crm/v3/objects/deals/' + encodeURIComponent(${attribution}.bookingId) + '?idProperty=scispot_booking_id&properties=${fields}'`);
  condition(graph, 'In demo pipeline?', [5, 0],
    "$json.statusCode !== 200 || ($env.SCISPOT_HUBSPOT_PIPELINE_ID && $json.body?.properties?.pipeline === $env.SCISPOT_HUBSPOT_PIPELINE_ID)");
  response(graph, 'Outside demo pipeline', [6, -1], 404, "{ error: 'No deal matched this attribution demo booking.' }");
  code(graph, 'Plan attribution write', [6, 0], `
const request = ${attribution};
const result = $input.first().json;
const deal = requireHubSpotStatus(result, [200, 404], 'attribution lookup', request.bookingId);
return [{ json: planAttributionWrite(deal, request, deal?.properties?.pipeline) }];`.trim(), [requireHubSpotStatus, planAttributionWrite]);
  condition(graph, 'Needs first write?', [7, 0], "$json.state === 'save'");
  condition(graph, 'Serialized execution configured?', [8, -1],
    "String($env.N8N_CONCURRENCY_PRODUCTION_LIMIT) === '1'");
  response(graph, 'Attribution requires serialization', [9, -2], 503,
    "{ error: 'Set the local n8n production concurrency limit to 1 before recording attribution.' }");
  crm(graph, 'Write both touch sources', [9, -1], 'PATCH', `'/crm/v3/objects/deals/' + encodeURIComponent(${plan}.dealId)`,
    `{ properties: { scispot_first_touch_source: ${attribution}.firstTouchSource, scispot_booking_touch_source: ${attribution}.bookingTouchSource } }`);
  code(graph, 'Confirm stored attribution', [10, -1], `
const request = ${attribution};
const result = $input.first().json;
const deal = requireHubSpotStatus(result, [200], 'attribution write', request.bookingId);
if (deal?.properties?.scispot_first_touch_source !== request.firstTouchSource ||
    deal?.properties?.scispot_booking_touch_source !== request.bookingTouchSource) {
  throw new Error('HubSpot did not confirm both attribution values.');
}
return [{ json: { status: 'saved', dealId: String(deal.id), firstTouchSource: request.firstTouchSource, bookingTouchSource: request.bookingTouchSource } }];`.trim(), [requireHubSpotStatus]);
  response(graph, 'Attribution saved', [11, -1], 200, '$json');
  condition(graph, 'Identical replay?', [8, 0], "$json.state === 'replayed'");
  response(graph, 'Attribution unchanged', [9, 0], 200,
    `{ status: 'replayed', dealId: $json.dealId, firstTouchSource: ${attribution}.firstTouchSource, bookingTouchSource: ${attribution}.bookingTouchSource }`);
  response(graph, 'Attribution refused', [9, 1], expr('$json.statusCode'), '{ error: $json.error }');

  graph.link('Attribution webhook', 'Authorized?');
  graph.link('Authorized?', 'Validate touch trail', 'Unauthorized');
  graph.link('Validate touch trail', 'Valid trail?');
  graph.link('Valid trail?', 'Read booked deal', 'Invalid trail');
  graph.link('Read booked deal', 'In demo pipeline?');
  graph.link('In demo pipeline?', 'Plan attribution write', 'Outside demo pipeline');
  graph.link('Plan attribution write', 'Needs first write?');
  graph.link('Needs first write?', 'Serialized execution configured?', 'Identical replay?');
  graph.link('Serialized execution configured?', 'Write both touch sources', 'Attribution requires serialization');
  graph.link('Write both touch sources', 'Confirm stored attribution');
  graph.link('Confirm stored attribution', 'Attribution saved');
  graph.link('Identical replay?', 'Attribution unchanged', 'Attribution refused');
  return graph.export();
}
