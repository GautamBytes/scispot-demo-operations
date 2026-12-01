# Run the CRM health and attribution demos

Both demos operate on synthetic bookings in a HubSpot Developer Test Account. They use the same contact and deal API scopes as the booking demo. The local launcher executes one production webhook at a time so first-touch writes in this demo cannot race.

## Start the test workflows

1. Follow the [HubSpot setup](hubspot.md) to configure `.env` in the repo root.
2. Run the provisioning command again to create the deal properties for attribution.

   ```sh
   node --env-file=.env scripts/hubspot.mjs doctor
   node --env-file=.env scripts/hubspot.mjs provision
   ```

3. Start n8n on port 5689. Run the same commands in the terminal you use to start the original booking demo.

   ```sh
   set -a
   . ./.env
   set +a
   export N8N_PORT=5689
   sh scripts/n8n-local.sh setup
   sh scripts/n8n-local.sh start
   ```

4. Run the two verification scripts from another terminal. Set `SCISPOT_DEMO_N8N_ORIGIN` if you start n8n on a different port.

   ```sh
   node --env-file=.env scripts/verify-health.mjs
   node --env-file=.env scripts/verify-attribution.mjs
   ```

Each script creates a separate batch of synthetic records. The verifier reads HubSpot after the n8n calls and records the results under `.local/`.

## Audit or repair CRM records

The CRM health workflow uses the booking source to scope the scan to one test batch. It reports stalled intake and checks for missing or conflicting contact links. Audit mode runs only reads.

Repair mode can add a missing association if the booking email identifies exactly one contact. It reads the deal and association again before the write. The verification run checks that the repair preserves the deal stage and owner, leaves conflicts for review, and has nothing to repair on a second run.

## Attribute a lead and check conversion

The attribution workflow uses an ordered touch trail for an existing deal. An earlier visit to the integrations directory can remain the first touch when a prospect books directly later. Each deal stores its first touch and booking touch separately. The verifier replays the attribution and reads back both fields before checking conversion by first touch.

The demo uses visits and bookings from a synthetic fixture. The HubSpot deal is the unit counted in the report. A deal in the Qualified stage counts once for its original source, even if the same booking or attribution request was replayed.

[CRM Search API](https://developers.hubspot.com/docs/api-reference/latest/crm/search-the-crm) · [HubSpot Developer Test Accounts](https://developers.hubspot.com/docs/getting-started/account-types)
