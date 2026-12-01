# Record the work sample

Use a HubSpot Developer Test Account populated with synthetic data. Keep secret settings, unrelated browser tabs, and account details outside the capture. Claim each result after seeing it in the live test.

## Four-minute walkthrough

| Time | Show | Say |
| --- | --- | --- |
| 0:00 to 0:25 | The booking form with a synthetic CRO appointment | "I filled in a test booking. You can see the contact and deal IDs come back from HubSpot." |
| 0:25 to 1:10 | The n8n execution stops after writing the contact. Show the linked alert in the private test channel if configured. | "I triggered an error just after n8n saved the contact. At that point, HubSpot had the contact and no deal." |
| 1:10 to 1:55 | Replay the original booking twice. Show the one contact, one deal, and one demo prep task in HubSpot. | "I sent the same booking twice. Both retries came back with the same deal ID and the contact I already had." |
| 1:55 to 2:45 | Move the deal to **Closed won**. Open the handoff task and show its context. Replay the booking once more. | "When I moved the deal to Closed won, HubSpot made the handoff task. I tried one more replay and checked both task IDs. They stayed the same." |
| 2:45 to 3:25 | An unknown lab type appears in the review segment. Show the source, overdue, and handoff reports. | "If the lab type doesn't match a sales queue, it goes to a list someone can review. The dashboard shows booking sources, late prep, and open handoffs." |
| 3:25 to 4:00 | The repo README and replay verification result | "You can repeat the run with the workflow exports and test bookings in the repo." |

If model output is live, point to one detail supported by the original test notes. When the model is unavailable or the output cannot be validated, show **Needs review** on the deal. If you capture a local fixture run, label it as a fixture and reserve native HubSpot or Slack claims for the corresponding live results.
