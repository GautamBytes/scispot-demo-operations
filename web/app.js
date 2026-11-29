const form = document.querySelector('#booking-form');
const sample = document.querySelector('#load-sample');
const submit = document.querySelector('#submit-booking');
const progress = document.querySelector('#progress');
const errorMessage = document.querySelector('#booking-error');
const receipt = document.querySelector('#booking-receipt');
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
if (zone) document.querySelector('#timezone').textContent = 'Time zone: ' + zone;

const routeLabels = {
  cro: 'Bioanalytical CRO queue',
  diagnostics: 'Diagnostics queue',
  review: 'Manual review',
};

let previousRequest;

async function bookingIdFor(payload) {
  const serialized = JSON.stringify(payload);
  if (previousRequest?.serialized === serialized) return previousRequest.id;

  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(serialized));
  const storageKey = 'scispot-booking:' + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  let id = crypto.randomUUID();
  try {
    const stored = sessionStorage.getItem(storageKey);
    if (stored) id = stored;
    else sessionStorage.setItem(storageKey, id);
  } catch {
    // The in-memory ID still protects a retry when storage is disabled.
  }

  previousRequest = { serialized, id };
  return id;
}

sample.addEventListener('click', () => {
  form.elements.firstName.value = 'Mira';
  form.elements.lastName.value = 'Kim';
  form.elements.email.value = 'mira.kim+' + crypto.randomUUID().slice(0, 8) + '@example.com';
  form.elements.labType.value = 'Bioanalytical CRO labs';
  form.elements.notes.value = 'We want to migrate project records from spreadsheets. Can we keep the original import dates? A CSV export from our instrument needs to stay linked to each project.';

  const nextDay = new Date();
  nextDay.setDate(nextDay.getDate() + 1);
  nextDay.setHours(10, 0, 0, 0);
  const localClock = new Date(nextDay.getTime() - nextDay.getTimezoneOffset() * 60_000);
  form.elements.appointment.value = localClock.toISOString().slice(0, 16);

  receipt.hidden = true;
  errorMessage.hidden = true;
  form.elements.firstName.focus();
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  submit.disabled = true;
  sample.disabled = true;
  receipt.hidden = true;
  errorMessage.hidden = true;
  progress.textContent = 'Sending booking…';

  try {
    const data = new FormData(form);
    const payload = {
      firstName: data.get('firstName').trim(),
      lastName: data.get('lastName').trim(),
      email: data.get('email').trim().toLowerCase(),
      labType: data.get('labType'),
      appointmentAt: new Date(data.get('appointment')).toISOString(),
      source: 'demo_page',
      notes: data.get('notes').trim(),
    };
    const bookingId = await bookingIdFor(payload);

    const response = await fetch('/api/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookingId, ...payload }),
    });
    const result = await response.json();
    if (!response.ok) {
      errorMessage.textContent = result.error ?? 'Could not save the booking. Retry the same details.';
      errorMessage.hidden = false;
      return;
    }

    document.querySelector('#receipt-heading').textContent = result.status === 'replayed'
      ? 'Existing booking confirmed'
      : 'Test booking saved';
    document.querySelector('#receipt-route').textContent = routeLabels[result.route] ?? result.route;
    document.querySelector('#receipt-contact').textContent = result.contactId;
    document.querySelector('#receipt-deal').textContent = result.dealId;
    document.querySelector('#receipt-id').textContent = result.bookingId;
    document.querySelector('#receipt-help').textContent = 'Submit the same details again to confirm the same records.';
    receipt.hidden = false;
    receipt.focus();
  } catch {
    errorMessage.textContent = 'Could not read the result. Check that the demo is running, then retry the same booking.';
    errorMessage.hidden = false;
  } finally {
    progress.textContent = '';
    submit.disabled = false;
    sample.disabled = false;
  }
});
