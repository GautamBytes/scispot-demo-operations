export function normalizeBooking(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Send a JSON booking object.' };
  }

  const limits = { bookingId: 80, firstName: 80, lastName: 80, email: 254,
    labType: 100, appointmentAt: 35, source: 80, notes: 2000 };
  const booking = {};
  for (const [field, limit] of Object.entries(limits)) {
    const value = input[field] ?? (field === 'notes' ? '' : null);
    if (typeof value !== 'string' || value.trim().length > limit ||
        (!value.trim() && field !== 'notes')) {
      return { ok: false, error: `${field} must be an allowed text value.` };
    }
    booking[field] = value.trim();
  }

  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{7,79}$/.test(booking.bookingId)) {
    return { ok: false, error: 'bookingId must contain 8 to 80 letters, numbers, hyphens, or underscores.' };
  }
  booking.email = booking.email.toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(booking.email)) {
    return { ok: false, error: 'email must be a valid work email address.' };
  }
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(booking.source)) {
    return { ok: false, error: 'source must be a short identifier.' };
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(booking.appointmentAt);
  const time = Date.parse(booking.appointmentAt);
  const [, year, month, day, hour, minute, second = '0', offsetHour = '0', offsetMinute = '0'] = match ?? [];
  if (!match || !Number.isFinite(time) ||
      +month < 1 || +month > 12 || +day < 1 || +day > new Date(Date.UTC(+year, +month, 0)).getUTCDate() ||
      +hour > 23 || +minute > 59 || +second > 59 || +offsetHour > 23 || +offsetMinute > 59) {
    return { ok: false, error: 'appointmentAt must be a real ISO timestamp with a time zone.' };
  }
  booking.appointmentAt = new Date(time).toISOString();
  booking.appointmentAtMs = String(time);

  const routes = new Map([
    ['bioanalytical cro labs', 'cro'],
    ['clinical molecular diagnostic labs', 'diagnostics'],
  ]);
  booking.route = routes.get(booking.labType.toLowerCase()) ?? 'review';
  return { ok: true, booking };
}

export function requireHubSpotStatus(result, allowed, operation, bookingId) {
  if (!allowed.includes(result.statusCode)) {
    const status = Number.isInteger(result.statusCode) ? result.statusCode : 'unavailable';
    throw new Error(`[booking ${bookingId}] HubSpot ${operation} returned ${status}.`);
  }
  return result.body;
}

export function inspectDeal(result, booking) {
  const deal = requireHubSpotStatus(result, [200, 404], 'deal lookup', booking.bookingId);
  if (result.statusCode === 404) return { state: 'missing' };
  if (!deal?.id || !deal.properties) {
    throw new Error(`[booking ${booking.bookingId}] HubSpot deal lookup omitted the record or its properties.`);
  }
  const properties = deal.properties;
  if (properties.scispot_booking_email !== booking.email) return { state: 'conflict' };
  const dealId = String(deal.id);
  const state = properties.scispot_intake_status;
  const route = properties.scispot_route;
  if (!['pending', 'ready'].includes(state) || !['cro', 'diagnostics', 'review'].includes(route)) {
    throw new Error(`[booking ${booking.bookingId}] HubSpot deal has invalid intake state or routing.`);
  }
  if (state === 'pending') return { state, dealId, route };

  const contactId = deal.associations?.contacts?.results?.[0]?.id;
  if (!contactId) {
    throw new Error(`[booking ${booking.bookingId}] Ready deal has no associated contact.`);
  }
  return { state, bookingId: booking.bookingId, status: 'replayed', dealId, contactId: String(contactId), route };
}

export function readHandoff(result, notes) {
  const review = { status: 'review', summary: '' };
  if (result.statusCode !== 200) return review;
  try {
    const content = result.body?.choices?.[0]?.message?.content ?? '';
    const data = JSON.parse(content);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return review;

    const fields = ['goal', 'integration', 'migration', 'openQuestions'];
    if (Object.keys(data).some((key) => !fields.includes(key))) return review;
    const excerpts = new Set();
    for (const key of fields) {
      const excerpt = data[key];
      if (excerpt === undefined || excerpt === null || excerpt === '') continue;
      if (typeof excerpt !== 'string' || excerpt.length > 240 || !excerpt.trim() ||
          /[\r\n]/.test(excerpt) || !notes.includes(excerpt)) return review;
      excerpts.add(excerpt);
    }
    if (excerpts.size === 0) return review;
    const lines = [...excerpts].sort((a, b) => notes.indexOf(a) - notes.indexOf(b));
    return { status: 'extracted', summary: lines.map((excerpt) => `• ${excerpt}`).join('\n') };
  } catch {
    return review;
  }
}
