import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
};
const fields = ['bookingId', 'firstName', 'lastName', 'email', 'labType', 'appointmentAt', 'source', 'notes'];

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

const upstreamErrors = {
  400: 'Check the booking details and try again.',
  401: 'The booking proxy could not authenticate with n8n. Check the webhook token.',
  403: 'n8n refused the booking proxy. Check the webhook settings.',
  404: 'The booking webhook is unavailable. Check that the n8n workflow is active.',
  409: 'This booking ID belongs to a different request. Load a new fictional booking.',
};

async function forwardBooking(request, response, webhookUrl, webhookToken) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
    return json(response, 415, { error: 'Send booking data as JSON.' });
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 16_384) {
      response.setHeader('Connection', 'close');
      return json(response, 413, { error: 'The booking is too large.' });
    }
    chunks.push(chunk);
  }

  let booking;
  try {
    booking = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!booking || typeof booking !== 'object' || Array.isArray(booking)) throw new Error();
  } catch {
    return json(response, 400, { error: 'Send a JSON object with the booking details.' });
  }

  let result;
  try {
    result = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-scispot-demo-token': webhookToken },
      body: JSON.stringify(Object.fromEntries(fields.map((field) => [field, booking[field]]))),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    const didTimeOut = error.name === 'TimeoutError';
    return json(response, didTimeOut ? 504 : 503, {
      error: didTimeOut
        ? 'The booking workflow took too long. Retry the same booking.'
        : 'Could not reach n8n. Start the workflow, then retry the same booking.',
    });
  }

  if (!result.ok) {
    await result.body?.cancel();
    return json(response, result.status, {
      error: upstreamErrors[result.status] ?? 'The booking workflow failed. Check n8n executions, then retry the same booking.',
    });
  }

  const receipt = await result.json().catch(() => null);
  if (!receipt || receipt.bookingId !== booking.bookingId || !receipt.contactId || !receipt.dealId ||
      !['ready', 'replayed'].includes(receipt.status) || !['cro', 'diagnostics', 'review'].includes(receipt.route)) {
    return json(response, 502, { error: 'n8n returned an incomplete booking receipt. Check the execution before retrying.' });
  }

  return json(response, result.status, {
    bookingId: receipt.bookingId,
    contactId: receipt.contactId,
    dealId: receipt.dealId,
    status: receipt.status,
    route: receipt.route,
  });
}

export function createBookingServer({
  webhookUrl = process.env.SCISPOT_N8N_WEBHOOK_URL || 'http://127.0.0.1:5679/webhook/scispot-demo-booking',
  webhookToken = process.env.SCISPOT_WEBHOOK_TOKEN,
} = {}) {
  if (!webhookToken?.trim()) throw new Error('Set SCISPOT_WEBHOOK_TOKEN before starting the form.');
  const target = new URL(webhookUrl);
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
    throw new Error('SCISPOT_N8N_WEBHOOK_URL must be an HTTP or HTTPS URL without credentials.');
  }

  return createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    const host = request.headers.host ?? '';
    if (!/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(host) ||
        (request.headers.origin && request.headers.origin !== 'http://' + host)) {
      return json(response, 403, { error: 'Open the booking form on localhost.' });
    }

    try {
      const path = request.url.split('?')[0];
      if (request.method === 'GET' && path === '/healthz') {
        return json(response, 200, { status: 'ready' });
      }
      if (request.method === 'POST' && path === '/api/bookings') {
        return await forwardBooking(request, response, target, webhookToken);
      }
      if (request.method === 'GET' && Object.hasOwn(assets, path)) {
        const [file, type] = assets[path];
        const bytes = await readFile(new URL(file, import.meta.url));
        response.writeHead(200, { 'Content-Type': type });
        return response.end(bytes);
      }

      return json(response, 404, { error: 'Page not found.' });
    } catch {
      return json(response, 500, { error: 'Could not process the booking. Check the local form server and retry.' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rawPort = process.env.SCISPOT_FORM_PORT || '8787';
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port < 1 || port > 65_535) throw new Error('SCISPOT_FORM_PORT must be a valid port.');
  createBookingServer().listen(port, '127.0.0.1', () => {
    console.log('Booking form at http://127.0.0.1:' + port);
  });
}
