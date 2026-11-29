# Set up the HubSpot developer test account

Use an isolated **Developer Test Account** and synthetic records throughout this guide. The booking form calls n8n. n8n creates the contact and deal, links them, and sets **Demo intake status** to **Ready**. HubSpot then routes the booking, tracks the prep deadline, and opens the handoff. Scispot's public booking page informed the test inputs. The queues and deadlines are proposed for this demo.

## Connect the test account

1. In your HubSpot account, open **Development**, then **Testing > Test Accounts**. Create and open a Developer Test Account with the Enterprise trial options. Check the test-account banner and copy the account ID from the account picker. [Developer test accounts](https://developers.hubspot.com/docs/getting-started/account-types)
2. In the test account, open **Settings > Integrations > Service Keys**. Create a key called **Demo Operations**. Choose the permissions for reading and writing CRM contacts and deals, and reading and writing deal schema. The corresponding API scopes are `crm.objects.contacts.read`, `crm.objects.contacts.write`, `crm.objects.deals.read`, `crm.objects.deals.write`, `crm.schemas.deals.read`, and `crm.schemas.deals.write`. The replay check also reads CRM task records and their deal associations. [Service Keys](https://developers.hubspot.com/blog/hubspot-service-keys-the-right-api-credential-for-data-integrations) · [Create a pipeline](https://developers.hubspot.com/docs/api-reference/legacy/crm/pipelines/create-pipeline) · [Create a property](https://developers.hubspot.com/docs/api-reference/legacy/crm/properties/create-property) · [Tasks API](https://developers.hubspot.com/docs/api-reference/legacy/crm/activities/tasks/guide)
3. Put the key in your untracked local environment file as `SCISPOT_HUBSPOT_TOKEN`. Set `SCISPOT_HUBSPOT_TEST_PORTAL_ID` to the test account ID. Keep the key out of exported workflows, terminal history, screenshots, and recordings.
4. In the project directory, run the read-only check, then provision the deal schema.

   ```sh
   node --env-file=.env scripts/hubspot.mjs doctor
   node --env-file=.env scripts/hubspot.mjs provision
   ```

5. Check that `doctor` returns `DEVELOPER_TEST` and the account ID you chose. Copy the printed stage and pipeline assignments into `.env`. **Demo Operations** has **Demo booked**, **Qualified**, **Closed won**, and **Closed lost**. Run `provision` again to check that it returns the same IDs. The script preserves existing schema and stops if it finds conflicting definitions.

## Create four task queues

Open **CRM > Tasks > Actions > Manage queues**. Create these queues in the test account. Choose Shared and select the sandbox owner when you have one test user. The native Create task action requires a shared queue. [Task queues](https://knowledge.hubspot.com/tasks/use-task-queues)

- CRO demo prep
- Diagnostics demo prep
- Demo manual review
- Customer success handoff

## Publish the demo routing workflow

1. Open **Automation > Workflows**. Click **Create workflow > From scratch**. Name it **Demo Operations | Route booking** and choose **Deal** as the workflow object.
2. Use **When filter criteria is met**. Require **Pipeline** is **Demo Operations** AND **Demo intake status** is **Ready**. Keep re-enrollment off. The final condition keeps a partially written deal out of the workflow.
3. Add a **Branch** based on the **Demo route** deal property. Configure these paths.

   | Branch | Create task title | Add to task queue |
   | --- | --- | --- |
   | Bioanalytical CRO | CRO demo prep | CRO demo prep |
   | Clinical diagnostics | Diagnostics demo prep | Diagnostics demo prep |
   | Manual review or missing route | Review demo booking | Demo manual review |

4. Assign each task to the test user or designated team member. Verify that the task is associated with the enrolled deal. Use the notes field to tell the assignee where to find the appointment and booking notes on the deal.
5. Review and turn on the workflow. Select **No, only enroll records which meet the trigger criteria after turning the workflow on**. [Create a workflow](https://knowledge.hubspot.com/workflows/create-workflows) · [Use branches](https://knowledge.hubspot.com/workflows/use-if-then-branches-in-workflows)

## Publish the customer-success workflow

1. Create another **Deal** workflow called **Demo Operations | Start handoff**.
2. Require **Demo intake status** is **Ready** and **Deal stage** is **Closed won (Demo Operations)**. Keep re-enrollment off.
3. Add **Create task**. Set the title to **Customer success handoff**, add it to the **Customer success handoff** queue, and assign the customer-success test user or your own test user. Verify the task is associated with the enrolled deal.
4. In the task description, tell the assignee to open the associated deal and review **Demo handoff summary**. Ask them to check **Demo booking notes** when **Demo context status** is **Needs review**.
5. Use **Edit record** to set **Demo handoff status** to **Open** after task creation. When the owner finishes the onboarding task, they mark the task complete and set **Demo handoff status** to **Complete** on the deal.
6. Review and turn on the workflow for future matches. After a successful demonstration, look for one task in the deal activity timeline and its creation in the workflow action log. [Workflow actions](https://knowledge.hubspot.com/workflows/choose-your-workflow-actions) · [Test and troubleshoot workflow enrollment](https://knowledge.hubspot.com/workflows/test-your-workflow)

## Publish the prep deadline workflow

1. Create a **Deal** workflow named **Demo Operations | Check prep deadline**. Require the **Demo Operations** pipeline, **Ready** intake, and a **Bioanalytical CRO** or **Clinical diagnostics** route. Keep re-enrollment off.
2. Use **Edit record** to set **Demo prep status** to **Pending**.
3. Add **Delay > Event occurs** on **Deal in this workflow**. Choose **Property value changed** for **Demo prep status**, with new value **Complete**. Set a two-minute test limit and add the event outcome branch.
4. On the unmet branch, set **Demo prep status** to **Overdue** and add a **Send in-app notification** action for the sandbox owner.
5. In workflow review, set the **Unenroll if** filter to **Closed won** or **Closed lost** in **Demo Operations**. Publish for future deals. When sales finishes prep, they complete the task and set the deal's prep status to **Complete**. Run the three deadline scenarios with `node --env-file=.env scripts/verify-deadline.mjs`. [Delay until an event occurs](https://knowledge.hubspot.com/workflows/delay-workflow-until-an-event-happens)

## Add the active segment and dashboard

1. Open **CRM > Segments**. Create an active **Deals** segment named **Demo bookings for review**. Require **Pipeline** is **Demo Operations**, **Demo intake status** is **Ready**, and **Demo route** is **Manual review**. [Create a segment](https://knowledge.hubspot.com/segments/create-active-or-static-lists)
2. Under **Reporting > Dashboards**, create a blank private dashboard named **Demo Operations**.
3. Under **Reporting > Reports**, select the single-object report builder and choose **Deals**. Use **Demo booking source** as the bar-chart dimension and **(Count) Deals** as the measure. Add **Pipeline** is **Demo Operations** and **Demo intake status** is **Ready** as filters in each report. Save all three reports to the dashboard.

   | Report | Display | Additional fields or filters |
   | --- | --- | --- |
   | Bookings by source | Bar | Group by **Demo booking source** |
   | Overdue demo prep | Bar | **Demo prep status** is **Overdue** |
   | Open customer-success handoffs | Bar | **Demo handoff status** is **Open** |

4. Compare the displayed counts with the test deals. Check the date range and refresh the reports if the newest records are missing. [Single-object report builder](https://knowledge.hubspot.com/reports/create-custom-single-object-reports) · [Manage dashboards](https://knowledge.hubspot.com/dashboards/manage-your-dashboards)

## Inspect one booking from the command line

   ```sh
   node --env-file=.env scripts/hubspot.mjs inspect YOUR_BOOKING_ID
   ```

Run this after recovery and again after replaying a closed deal. It returns the record stage, linked contact IDs, and linked task IDs and statuses. Use the two HubSpot workflow action logs to confirm that HubSpot created those tasks. A missing deal returns `found: false`; unreadable task data makes the command fail.

The public HubSpot workflow API is in beta. This work sample uses the native editor for routing and onboarding so reviewers can inspect actual actions, enrollment rules, and execution history. [Workflow API](https://developers.hubspot.com/docs/api-reference/2027-03-beta/automation/workflows/guide)
