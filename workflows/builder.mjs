import { createHash } from 'node:crypto';

const expr = (javascript) => `={{ ${javascript} }}`;
const outputOf = (name) => `$(${JSON.stringify(name)}).first().json`;

function stableId(name) {
  const hash = createHash('sha256').update(name).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function workflow(id, name, settings = {}) {
  const nodes = [];
  const connections = {};
  return {
    add(name, type, version, position, parameters, options = {}) {
      nodes.push({
        parameters,
        type: `n8n-nodes-base.${type}`,
        typeVersion: version,
        position: position.map((value, i) => value * (i === 0 ? 248 : 180)),
        id: stableId(id + name),
        name,
        ...options,
      });
      return name;
    },
    link(from, ...branches) {
      connections[from] = {
        main: branches.map((targets) => (
          [targets].flat().filter(Boolean).map((node) => ({ node, type: 'main', index: 0 }))
        )),
      };
    },
    export() {
      return {
        id, name, nodes, connections, active: false, pinData: {},
        settings: {
          executionOrder: 'v1',
          saveDataErrorExecution: 'all',
          saveDataSuccessExecution: 'all',
          saveManualExecutions: true,
          ...settings,
        },
      };
    },
  };
}

function condition(graph, name, position, expression) {
  return graph.add(name, 'if', 2.2, position, {
    conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
      conditions: [{
        id: stableId(name), leftValue: expr(`Boolean(${expression})`), rightValue: '',
        operator: { type: 'boolean', operation: 'true', singleValue: true },
      }],
      combinator: 'and',
    },
    options: {},
  });
}

function code(graph, name, position, source, helpers = []) {
  return graph.add(name, 'code', 2, position, {
    jsCode: [...helpers.map((fn) => fn.toString()), source].join('\n\n'),
  });
}

function httpRequest(graph, name, position, {
  method = 'GET', url, headers = [], body, continueOnError, responseFormat = 'autodetect',
}) {
  return graph.add(name, 'httpRequest', 4.2, position, {
    method,
    url: expr(url),
    ...(headers.length ? {
      sendHeaders: true,
      headerParameters: {
        parameters: headers.map(([name, value]) => ({ name, value: expr(value) })),
      },
    } : {}),
    ...(body ? { sendBody: true, specifyBody: 'json', jsonBody: expr(`JSON.stringify(${body})`) } : {}),
    options: {
      timeout: 12000,
      redirect: { redirect: { followRedirects: false } },
      response: { response: { fullResponse: true, neverError: true, responseFormat } },
    },
  }, continueOnError ? { onError: 'continueRegularOutput' } : {});
}

const hubSpotUrl = "($env.SCISPOT_HUBSPOT_BASE_URL || 'https://api.hubapi.com').replace(/\\/$/, '')";
const crm = (graph, name, position, method, path, body) => httpRequest(graph, name, position, {
  method,
  url: hubSpotUrl + ' + ' + path,
  headers: [['Authorization', "'Bearer ' + $env.SCISPOT_HUBSPOT_TOKEN"]],
  body,
});

function response(graph, name, position, status, body) {
  return graph.add(name, 'respondToWebhook', 1.4, position, {
    respondWith: 'json',
    responseBody: expr(body),
    options: {
      responseCode: status,
      responseHeaders: { entries: [{ name: 'Cache-Control', value: 'no-store' }] },
    },
  });
}

export { code, condition, crm, expr, httpRequest, outputOf, response, stableId, workflow };
