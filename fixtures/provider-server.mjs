import {createServer} from 'node:http';

const port = Number(process.env.SCISPOT_FIXTURE_PORT || 8788);
const token = process.env.SCISPOT_HUBSPOT_TOKEN;
if (!token) throw new Error('Set a fixture-only SCISPOT_HUBSPOT_TOKEN.');

let sequence = 1000;
const contacts = new Map();
const deals = new Map();
const associations = new Map();
const slack = [];

function send(response, status, data) {
  response.writeHead(status, {'Content-Type': 'application/json'});
  response.end(data === undefined ? undefined : JSON.stringify(data));
}

async function read(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString());
}

function dealView(deal) {
  const ids = associations.get(deal.id) || new Set();
  return {...deal, associations: {contacts: {results: [...ids].map(id => ({id}))}}};
}

const server = createServer(async (request, response) => {
  const {pathname, searchParams} = new URL(request.url, 'http://localhost');
  const method = request.method;

  try {
    if (pathname === '/__state' && method === 'GET') {
      send(response, 200, {
        contacts: [...contacts.values()],
        deals: [...deals.values()].map(dealView),
        slack,
      });
      return;
    }
    if (pathname === '/hooks/slack' && method === 'POST') {
      slack.push(await read(request));
      response.writeHead(200, {'Content-Type': 'text/plain'});
      response.end('ok');
      return;
    }
    if (pathname === '/v1/chat/completions' && method === 'POST') {
      const requestBody = await read(request);
      if (JSON.stringify(requestBody).includes('Unverified context sentinel')) {
        send(response, 503, {error: {message: 'Model fixture unavailable'}});
      } else {
        send(response, 200, {
          choices: [{message: {content: JSON.stringify({
            goal: null,
            integration: 'import instrument exports',
            migration: 'migrate historical records from a spreadsheet',
            openQuestions: 'confirm who owns the migration',
          })}}],
        });
      }
      return;
    }

    if (request.headers.authorization !== `Bearer ${token}`) {
      send(response, 401, {message: 'Use the local provider fixture token'});
      return;
    }

    const recordPath = pathname.match(/^\/crm\/v3\/objects\/(contacts|deals)(?:\/([^/]+))?$/);
    const associationPath = pathname.match(/^\/crm\/v4\/objects\/deals\/(\d+)\/associations\/default\/contacts\/(\d+)$/);
    if (associationPath && method === 'PUT') {
      const [, dealId, contactId] = associationPath;
      if (!deals.has(dealId) || !contacts.has(contactId)) return send(response, 404, {});
      const ids = associations.get(dealId) || new Set();
      ids.add(contactId);
      associations.set(dealId, ids);
      send(response, 200, [{fromObjectId: dealId, toObjectId: contactId}]);
      return;
    }
    if (!recordPath) return send(response, 404, {message: `Unexpected fixture request: ${method} ${pathname}`});

    const [, objectType, encoded] = recordPath;
    const isDeal = objectType === 'deals';
    const records = isDeal ? deals : contacts;
    const uniqueProperty = isDeal ? 'scispot_booking_id' : 'email';
    const identifier = encoded && decodeURIComponent(encoded);
    const view = record => isDeal ? dealView(record) : record;
    if (method === 'GET' && identifier) {
      if (searchParams.has('idProperty') && searchParams.get('idProperty') !== uniqueProperty) {
        return send(response, 404, {message: 'Record identifier property not found'});
      }
      const record = searchParams.get('idProperty') === uniqueProperty
        ? [...records.values()].find(item => item.properties[uniqueProperty] === identifier)
        : records.get(identifier);
      return send(response, record ? 200 : 404, record ? view(record) : {message: 'Record not found'});
    }
    if (method === 'POST' && !identifier) {
      const {properties} = await read(request);
      if ([...records.values()].some(item => item.properties[uniqueProperty] === properties[uniqueProperty])) {
        return send(response, 409, {message: 'Duplicate unique property value'});
      }
      const record = {id: String(++sequence), properties};
      records.set(record.id, record);
      return send(response, 201, view(record));
    }
    if (method === 'PATCH' && identifier && isDeal) {
      const record = records.get(identifier);
      if (!record) return send(response, 404, {message: 'Record not found'});
      const {properties} = await read(request);
      Object.assign(record.properties, properties);
      return send(response, 200, view(record));
    }
    send(response, 405, {message: `Unexpected fixture method: ${method}`});
  } catch (error) {
    send(response, 500, {message: error.message});
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Local provider fixture is listening at http://127.0.0.1:${port}`);
});
