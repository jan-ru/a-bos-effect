# Tax processes (BPMN 2.0)

Telco B.V.'s three tax processes, derived from `fixtures/register.toml` (finance-tools
`a-bos/policies/register.toml`) and the two procedures it indexes in finance-tools:
`a-bos/docs/processes/telco-tax-portal-check.md` and `telco-tax-yearend-check.md`. The register
is the source: where a model and the register disagree, the model is wrong.

| Model | Pools | Controls |
|---|---|---|
| [`lb-monthly.bpmn`](lb-monthly.bpmn) | LB wage tax, monthly; LB year-end check | `telco.tax-filing-check.lb`, `telco.tax-payment-check.lb`, `telco.tax-return-yearend-check.lb` |
| [`vat-quarterly.bpmn`](vat-quarterly.bpmn) | VAT, quarterly; VAT year-end check | `telco.tax-filing-check.vat`, `telco.tax-payment-check.vat`, `telco.tax-return-yearend-check.vat` |
| [`vpb-annual.bpmn`](vpb-annual.bpmn) | VPB return, annual; VPB assessment payment, per instalment | `telco.tax-filing-check.vpb`, `telco.tax-payment-check.vpb` |

Each opens in [bpmn.io](https://demo.bpmn.io/) or Camunda Modeler. The PNG beside each is a
bpmn-js render of it.

![LB](lb-monthly.png)
![VAT](vat-quarterly.png)
![VPB](vpb-annual.png)

## Ids: the join key for status

- **A control's task has the control's id** (`telco.tax-filing-check.lb`), and carries
  `abos:kind="control"`, `abos:control` and `abos:period` (`month`, `quarter`, `year`, or
  `assessment` for a VPB instalment). A run's status is the `evaluation` row for that control and
  period, so a viewer colours the task straight from `GET /api/status` or D1 with no mapping table.
- **Every other activity** has a semantic id `<process>.<verb-object>` (finance-tools ADR-0008 §3)
  and `abos:kind="activity"`, with `abos:source` naming the register entry or procedure step it
  comes from. These have no status source yet.
- **The KCI** (`telco.tax-checks-on-time`) is on the boundary timer of each portal login and on the
  escalate and resolve tasks, as `abos:indicator`; a breach and its resolution are keyed by
  indicator, control and period in the `resolution` table.
- Lane, flow and diagram ids are regenerated freely and never quoted outside the file (ADR-0008 §4).

`test/Processes.test.ts` checks that every register control has exactly one task under its id,
that every `abos:kind="control"` is a register control, and that every indicator named exists.

## What is inferred

The register and the procedures describe the **checks** in detail and the **work they check**
hardly at all. Elements marked `abos:inferred="true"` are not in either:

- **Who files and pays, and in what order.** The register names each control's `preparer`
  (payroll service provider for the LB return, the managing director for the rest). The tasks
  "prepare and file" then "approve and pay", and the order between them, are inferred.
- **Who escalates a failed check.** The procedure says "escalate the same day" without naming
  who; it is drawn as the controller, who owns the checks.
- **When a VPB instalment is paid.** The register says the managing director pays; the position
  before the run date is inferred.

And what the model simplifies:

- The filing and payment checks run in one portal visit, shown in sequence; the procedure does
  not order them.
- A re-check after a fail goes back to the login, and is recorded with `--supersedes`.
- The breach branch ends at "resolve"; that resolve must wait for the late evaluation (ADR-119 §4)
  is in the task's documentation, not drawn as a join.
- VPB has no year-end correctness check: risk `telco.tax-return-wrong.vpb` has no control (noted
  on the diagram, as in the register).
- A replaced or withdrawn VPB assessment (finance-tools #2029) is not modelled.

The data is made up: Telco B.V. is the register's synthetic entity.
