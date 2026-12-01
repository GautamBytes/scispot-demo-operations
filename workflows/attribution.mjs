export function parseAttribution(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Send a JSON attribution object.' };
  }
  const { bookingId, source, touches } = input;
  if (typeof bookingId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{7,79}$/.test(bookingId) ||
      typeof source !== 'string' || !/^attribution_demo_[a-f0-9]{12}$/.test(source)) {
    return { ok: false, error: 'Use a valid booking ID and attribution demo source.' };
  }
  if (!Array.isArray(touches) || touches.length < 2 || touches.length > 25) {
    return { ok: false, error: 'Send 2 to 25 visit and booking touches.' };
  }

  const pageSources = { '/': 'direct', '/all-integrations': 'integration_directory', '/demo-request': 'demo_page' };
  const availableSources = ['integration_directory', 'demo_page', 'direct'];
  let previousTime = -Infinity;
  for (const [index, touch] of touches.entries()) {
    const last = index === touches.length - 1;
    if (!touch || typeof touch.path !== 'string' || !Object.hasOwn(pageSources, touch.path) ||
        touch.kind !== (last ? 'booking' : 'visit') || (last && touch.path !== '/demo-request') ||
        (touch.utmSource !== undefined && !availableSources.includes(touch.utmSource))) {
      return { ok: false, error: 'Use known demo visits followed by one booking touch.' };
    }
    const timestamp = touch.at;
    const time = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
    if (!Number.isFinite(time) ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(timestamp) ||
        new Date(time).toISOString() !== timestamp.replace(/(?<=:\d{2})Z$/, '.000Z') ||
        time < previousTime) {
      return { ok: false, error: 'Use real UTC timestamps in chronological order.' };
    }
    previousTime = time;
  }

  const first = touches[0];
  const last = touches.at(-1);
  return {
    ok: true,
    attribution: {
      bookingId,
      source,
      firstTouchSource: first.utmSource ?? pageSources[first.path],
      bookingTouchSource: last.utmSource ?? 'direct',
    },
  };
}

export function planAttributionWrite(deal, attribution, pipelineId) {
  const properties = deal?.properties;
  if (!/^\d+$/.test(String(deal?.id)) || !pipelineId || properties?.pipeline !== pipelineId ||
      properties.scispot_booking_id !== attribution.bookingId || properties.scispot_booking_source !== attribution.source) {
    return { state: 'missing', statusCode: 404, error: 'No deal matched this attribution demo booking.' };
  }
  if (properties.scispot_intake_status !== 'ready') {
    return { state: 'not_ready', statusCode: 409, error: 'Complete booking intake before saving attribution.' };
  }

  const first = properties.scispot_first_touch_source;
  const last = properties.scispot_booking_touch_source;
  if (!first && !last) return { state: 'save', dealId: String(deal.id) };
  if (first === attribution.firstTouchSource && last === attribution.bookingTouchSource) {
    return { state: 'replayed', dealId: String(deal.id) };
  }
  return { state: 'conflict', statusCode: 409, error: 'This deal already has different or incomplete attribution.' };
}

export function summarizeCohort(deals, bookedStage, qualifiedStage) {
  const grouped = new Map();
  const seen = new Set();
  for (const { id, properties } of deals) {
    if (seen.has(String(id))) continue;
    seen.add(String(id));
    const firstTouchSource = properties.scispot_first_touch_source;
    if (!firstTouchSource || ![bookedStage, qualifiedStage].includes(properties.dealstage)) continue;
    const row = grouped.get(firstTouchSource) ?? { firstTouchSource, booked: 0, qualified: 0 };
    row.booked += 1;
    if (properties.dealstage === qualifiedStage) row.qualified += 1;
    grouped.set(firstTouchSource, row);
  }
  return [...grouped.values()]
    .sort((a, b) => a.firstTouchSource.localeCompare(b.firstTouchSource))
    .map(row => ({ ...row, conversionRate: row.qualified / row.booked }));
}
