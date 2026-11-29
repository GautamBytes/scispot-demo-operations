# Record the work sample

Use a HubSpot Developer Test Account populated with synthetic data. Keep secret settings, unrelated browser tabs, and account details outside the capture. Claim each result after seeing it in the live test.

## Four-minute walkthrough

| Time | Show | Say |
| --- | --- | --- |
| 0:00 to 0:25 | The booking form with a synthetic CRO appointment | “This books a test demo, records it in HubSpot, and gives Sales and Customer Success a task at the right stage.” |
| 0:25 to 1:10 | The n8n execution stops after writing the contact. Show the linked alert in the private test channel if configured. | “I forced a failure after the contact write. The alert identifies the failed execution, and HubSpot hasn't routed a prep task for this booking.” |
| 1:10 to 1:55 | Replay the original booking twice. Show the one contact, one deal, and one demo prep task in HubSpot. | “The booking ID identifies the deal. Replaying the request resumes the partial write and preserves the records already created.” |
| 1:55 to 2:45 | Move the deal to **Closed won**. Open the handoff task and show its context. Replay the booking once more. | “HubSpot starts the handoff when the deal closes. Replaying the booking preserves Closed won and both task IDs.” |
| 2:45 to 3:25 | An unknown lab type appears in the review segment. Show the source, overdue, and handoff reports. | “An unrecognized category goes to manual review. The reports show where bookings came from and which tasks need attention.” |
| 3:25 to 4:00 | The repo README and replay verification result | “The repo includes the workflow exports, test payloads, and setup instructions so you can repeat this run in a developer test account.” |

If model output is live, point to one detail supported by the original test notes. When the model is unavailable or the output cannot be validated, show **Needs review** on the deal. If you capture a local fixture run, label it as a fixture and reserve native HubSpot or Slack claims for the corresponding live results.
