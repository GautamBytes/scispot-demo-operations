export function parseHealthRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { valid: false, error: 'Expected a JSON request object.' };
  }
  const { mode, source, staleAfterMinutes = 15 } = body;
  if (!['audit', 'repair'].includes(mode)) return { valid: false, error: 'Mode must be audit or repair.' };
  if (typeof source !== 'string' || !/^health_demo_[a-f0-9]{12}$/.test(source)) {
    return { valid: false, error: 'Use a synthetic health demo source.' };
  }
  if (!Number.isInteger(staleAfterMinutes) || staleAfterMinutes < 0 || staleAfterMinutes > 10080) {
    return { valid: false, error: 'The stale cutoff must be an integer from 0 to 10080 minutes.' };
  }
  return { valid: true, mode, source, staleAfterMinutes };
}

export function healthEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@example\.com$/.test(email) ? email : null;
}

export function readHealthPage(response, label, limit) {
  const { statusCode, body } = response;
  if (statusCode !== 200 || !Array.isArray(body?.results) ||
      !Number.isInteger(body.total) || body.total < body.results.length) {
    throw new Error(`HubSpot could not read the ${label} search page.`);
  }
  return { rows: body.results, overflow: Boolean(body.paging?.next) || body.total > limit || body.results.length < body.total };
}

export function readHealthBatch(response, label) {
  const { statusCode, body } = response;
  if (statusCode !== 200 || !Array.isArray(body?.results) ||
      (body.status != null && body.status !== 'COMPLETE') || body.numErrors > 0 || body.errors?.length) {
    throw new Error(`HubSpot could not read the complete ${label} batch.`);
  }
  return body;
}

export function healthLinks(body) {
  const links = new Map();
  for (const row of body.results) {
    const id = String(row.from?.id ?? '');
    if (!/^\d+$/.test(id) || !Array.isArray(row.to) || links.has(id)) throw new Error('Invalid HubSpot association response.');
    const contacts = row.to.map((item) => String(item.toObjectId ?? ''));
    if (contacts.some((id) => !/^\d+$/.test(id))) throw new Error('Invalid HubSpot contact association.');
    links.set(id, { contacts: new Set(contacts), complete: !row.paging?.next });
  }
  return links;
}

export function healthContactMatches(body) {
  const matched = new Map();
  for (const { id, properties, archived } of body.results) {
    const email = healthEmail(properties?.email);
    if (!email || archived || !/^\d+$/.test(String(id ?? ''))) continue;
    if (!matched.has(email)) matched.set(email, new Set());
    matched.get(email).add(String(id));
  }
  return matched;
}

export function planHealth(deals, links, contacts, { mode, source, staleAfterMinutes }, now = Date.now()) {
  const cutoff = now - staleAfterMinutes * 60_000;
  const linksByDeal = healthLinks(links);
  const matchesByEmail = healthContactMatches(contacts);
  const counts = { healthy: 0, pending: 0, stalledPending: 0, repairable: 0, manualReview: 0, applied: 0 };
  const findings = [];
  const candidates = [];
  for (const { id, properties } of deals) {
    const dealId = String(id ?? '');
    if (!/^\d+$/.test(dealId) || properties?.scispot_booking_source !== source || !/^\d+$/.test(properties?.pipeline ?? '')) {
      throw new Error('HubSpot search returned a deal outside the requested demo scope.');
    }

    const rawBookingId = properties.scispot_booking_id;
    const bookingId = /^[a-zA-Z0-9_-]{8,80}$/.test(rawBookingId ?? '') ? rawBookingId : null;
    const finding = { dealId, bookingId, state: null, action: 'none' };
    findings.push(finding);
    function review(state) {
      finding.state = state;
      finding.action = 'manual_review';
      counts.manualReview += 1;
    }

    if (!bookingId) {
      review('unusable_booking_id');
      continue;
    }
    const status = properties.scispot_intake_status;
    if (status === 'pending') {
      const value = properties.createdate ?? '';
      const created = /^\d+$/.test(value) ? Number(value) : Date.parse(value);
      if (!Number.isFinite(created) || created > now) {
        review('unusable_pending_timestamp');
      } else if (created <= cutoff) {
        finding.state = 'stalled_pending';
        finding.action = 'manual_review';
        counts.stalledPending += 1;
      } else {
        finding.state = 'pending';
        counts.pending += 1;
      }
      continue;
    }
    if (status !== 'ready') {
      review('unknown_intake_status');
      continue;
    }

    const email = healthEmail(properties.scispot_booking_email);
    const association = linksByDeal.get(dealId);
    if (!email || association?.complete === false) {
      review(email ? 'incomplete_contact_links' : 'unusable_booking_email');
      continue;
    }
    const matches = matchesByEmail.get(email);
    if (matches?.size !== 1) {
      review(matches?.size > 1 ? 'ambiguous_contact_match' : 'no_exact_contact_match');
      continue;
    }
    const [contactId] = matches;
    const associated = association?.contacts;
    if (!associated?.size) {
      finding.state = 'missing_contact_link';
      finding.action = 'eligible';
      counts.repairable += 1;
      candidates.push({ dealId, contactId, bookingId, email, source, pipeline: properties.pipeline });
    } else if (associated.size === 1 && associated.has(contactId)) {
      finding.state = 'healthy';
      counts.healthy += 1;
    } else {
      review('conflicting_contact_link');
    }
  }
  return { report: { mode, source, scanned: findings.length, counts, findings }, candidates };
}

export function recheckHealthRepairs(candidates, deals, links, contacts) {
  const dealsById = new Map(deals.results.map((record) => [String(record.id), record]));
  const linksByDeal = healthLinks(links);
  const matchesByEmail = healthContactMatches(contacts);
  const eligible = [];
  const skipped = [];
  for (const candidate of candidates) {
    const deal = dealsById.get(candidate.dealId);
    const props = deal?.properties;
    const association = linksByDeal.get(candidate.dealId);
    const matches = matchesByEmail.get(candidate.email);
    if (deal && !deal.archived && props?.scispot_intake_status === 'ready' &&
        props.pipeline === candidate.pipeline && props.scispot_booking_source === candidate.source &&
        props.scispot_booking_id === candidate.bookingId && healthEmail(props.scispot_booking_email) === candidate.email &&
        matches?.size === 1 && matches.has(candidate.contactId) &&
        association?.complete !== false && !association?.contacts.size) {
      eligible.push(candidate);
    } else {
      skipped.push(candidate.dealId);
    }
  }
  return { eligible, skipped };
}

export function finalizeHealthReport(report, recheck, verifiedLinks) {
  const applied = new Set();
  const unresolved = new Set();
  if (verifiedLinks) {
    const verifiedByDeal = healthLinks(verifiedLinks);
    for (const { dealId, contactId } of recheck.eligible) {
      const actual = verifiedByDeal.get(dealId);
      if (actual?.complete && actual.contacts.size === 1 && actual.contacts.has(contactId)) {
        applied.add(dealId);
      } else {
        unresolved.add(dealId);
      }
    }
  }
  const skipped = new Set(recheck.skipped);
  return {
    ...report,
    counts: { ...report.counts, applied: applied.size },
    findings: report.findings.map((finding) => ({
      ...finding,
      action: applied.has(finding.dealId) ? 'repaired'
        : skipped.has(finding.dealId) ? 'skipped_changed'
          : unresolved.has(finding.dealId) ? 'unconfirmed' : finding.action,
    })),
  };
}

export function assembleHealthAssociations(replies, dealIds) {
  if (replies.length !== dealIds.length) throw new Error('HubSpot association responses do not match the requested deals.');
  const seen = new Set();
  const results = replies.map((reply, index) => {
    const paired = Array.isArray(reply.pairedItem) ? reply.pairedItem[0] : reply.pairedItem;
    const id = dealIds[paired?.item ?? index];
    const { statusCode, body } = reply.json;
    if (!id || seen.has(id) || statusCode !== 200 || !Array.isArray(body?.results)) {
      throw new Error('HubSpot could not confirm a complete association response for a requested deal.');
    }
    seen.add(id);
    return { from: { id }, to: body.results, paging: body.paging };
  });
  return { results };
}
