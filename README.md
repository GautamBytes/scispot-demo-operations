# Demo operations in n8n and HubSpot

These independent work samples use synthetic records in a HubSpot Developer Test Account.

## Watch the demos

| Demo | What to look for | Verification |
| --- | --- | --- |
| [Booking to onboarding](https://gautambytes.github.io/scispot-demo-operations/#booking) | Recover a failed booking, route the deal, and hand it off after Closed won. | [Live HubSpot replay](evidence/live-hubspot-replay.json) and [prep deadline](evidence/live-prep-deadline.json) |
| [CRM health check](https://gautambytes.github.io/scispot-demo-operations/#crm-health) | Audit stalled deals and repair an unambiguous missing contact link. Replay the repair and check for extra writes. | [Live test evidence](evidence/live-crm-health.json) and [`scripts/verify-health.mjs`](scripts/verify-health.mjs) |
| [Lead attribution](https://gautambytes.github.io/scispot-demo-operations/#lead-attribution) | Preserve the original source through a later direct booking. Verify the Qualified count by source. | [Live test evidence](evidence/live-lead-attribution.json) and [`scripts/verify-attribution.mjs`](scripts/verify-attribution.mjs) |

To run the CRM health and lead attribution workflows, use the [setup and verification guide](docs/extended-demos.md).

The booking demo uses Scispot’s public consultation flow as a reference. A synthetic demo booking enters n8n, becomes a linked contact and deal in HubSpot, and gives Sales and Customer Success a task at the right stage. The routing and deadlines are proposed for this sample. [Scispot booking flow](https://www.scispot.com/demo-request) · [Walkthrough and rollout](https://www.scispot.com/demo-request-new)

## Run the local rehearsal

Use Node.js 24 and n8n 2.49.8. The rehearsal starts n8n and the provider fixture on loopback, imports and publishes the workflows in an isolated n8n profile, and shuts its processes down after the checks.

```sh
npm exec --yes --package=n8n@2.49.8 -- sh scripts/rehearse-local.sh
```

The script runs the real n8n webhook and error workflow. A local fixture stands in for the HubSpot, Slack, and model APIs. Read the result in `.local/proof-local.json`. The [recorded rehearsal](evidence/local-rehearsal.json) uses the published n8n workflows and the local provider fixture. The [local model rehearsal](evidence/local-model-rehearsal.json) also runs Qwen locally and checks the extracted text against the booking notes. The [live HubSpot replay](evidence/live-hubspot-replay.json) checks the same contacts, deals, and native task IDs after replay. The [live deadline check](evidence/live-prep-deadline.json) covers overdue, completed, and closed bookings. HubSpot delivered an in-app overdue notification. The Slack webhook was exercised against a loopback fixture.

Run `npm test` for the booking, form proxy, and CRM provisioning checks. To repeat the local model run, start llama.cpp with the Qwen GGUF and use the same alias in the rehearsal.

```sh
llama-server --model /path/to/qwen2.5-1.5b-instruct-q4_k_m.gguf \
  --host 127.0.0.1 --port 11439 --alias qwen2.5-1.5b-instruct

# In a second shell
SCISPOT_REHEARSAL_MODEL_URL=http://127.0.0.1:11439/v1/chat/completions \
  SCISPOT_REHEARSAL_MODEL_NAME=qwen2.5-1.5b-instruct \
  npm exec --yes --package=n8n@2.49.8 -- sh scripts/rehearse-local.sh
```

## Run against a HubSpot developer test account

1. Copy `.env.example` to `.env` with permissions `600`. Set a long random `SCISPOT_WEBHOOK_TOKEN`.
2. Follow the [HubSpot setup](docs/hubspot.md) to verify the test portal, provision the pipeline and properties, and publish the native routing, handoff, and prep deadline workflows. Create the active review segment and dashboard in the same portal.
3. To receive failure alerts in Slack, set `SCISPOT_SLACK_WEBHOOK_URL` to the app webhook for a private test channel. For live context extraction, set `SCISPOT_MODEL_URL` to an OpenAI-compatible chat-completions endpoint and supply its model name and token. You can use a local server with the [Qwen 1.5B model](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF). For example, llama.cpp can serve the model at `http://127.0.0.1:11439/v1/chat/completions`. Use its model alias as `SCISPOT_MODEL_NAME`. The extraction step takes only the synthetic booking notes.
4. From a shell with `n8n` 2.49.8 on `PATH`, run the following. Keep the n8n process running for the remaining steps.

   ```sh
   set -a
   . ./.env
   set +a
   node scripts/hubspot.mjs doctor
   sh scripts/n8n-local.sh setup
   SCISPOT_ENABLE_TEST_FAULTS=1 sh scripts/n8n-local.sh start
   ```

5. In a second shell run the form and open [the local booking form](http://127.0.0.1:8787). Select **Load sample** to fill in a synthetic booking.

   ```sh
   node --env-file=.env web/server.mjs
   ```

6. In a third shell, replay the complete CRM journey. This command writes synthetic records and moves one synthetic deal to Closed won. It requires a matching Developer Test Account ID. Inspect the HubSpot action logs and the test Slack channel beside the saved proof.

   ```sh
   node --env-file=.env scripts/verify-replay.mjs hubspot
   ```

Run `node --env-file=.env scripts/verify-deadline.mjs` to exercise the published two-minute deadline with three new synthetic bookings. Read the [demo walkthrough](docs/demo.md) for the recording sequence. Keep credentials in the ignored `.env` file, use only synthetic records, and keep the n8n editor and webhook on loopback.

## How it works

- The **web form** reuses a booking ID when a visitor retries the same payload. Its server adds the local webhook token.
- The **n8n intake workflow** authenticates and validates the request. An existing contact keeps its CRM-edited fields. A unique booking ID identifies the deal. The workflow verifies the email bound to that ID, repairs any missing contact association, and sets the deal to Ready only after the association exists. A ready deal returns its existing IDs on replay. This preserves later pipeline changes.
- The **native HubSpot workflows** route ready deals, open handoffs on Closed won, and notify the sandbox owner when prep is overdue. Re-enrollment is off. The deadline follows the deal's prep status and stops when the deal closes. The CRM owns tasks, stage changes, the review segment, and reporting.
- The **n8n error workflow** sends the run reference and the failed node to the configured test Slack channel. The model can supply exact excerpts from the booking notes. The workflow stores the excerpts in the same order as the notes and keeps the original text on the deal. A missing model or invalid output marks the context for review.

## Recover a failed booking

1. Open the n8n execution from the alert. Find the first failed node.
2. For the deliberate test failure, use the original booking JSON and omit the `x-scispot-test-fault` header on replay. For a provider error, restore access before replaying.
3. Run `node --env-file=.env scripts/hubspot.mjs inspect YOUR_BOOKING_ID`. Verify the deal, the linked contact, and the linked tasks. In the workflow action log, check the booking enrolled once.
4. After testing, restart n8n with `SCISPOT_ENABLE_TEST_FAULTS` unset.

To regenerate the exports, run `node workflows/build.mjs`. Use `node workflows/build.mjs --check` to check that the exports match their source.
