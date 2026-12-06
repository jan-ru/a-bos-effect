-- Made-up records for the Worker's database: no client data (finance-tools ADR-088).
--
-- TELCO's November wage-tax (LB) return, filed and paid on time on 4 December
-- 2026, with the hash of each piece of evidence; and a provisional VPB
-- assessment received on 2 December, payable by 29 January 2027. So the
-- dashboard says "yes" until December's LB return and Q4's VAT return fall
-- due unrecorded, and "no" after (try 2027-01-29).
--
-- Applied by Alchemy after the migrations, and again whenever this file
-- changes: `INSERT OR IGNORE` with fixed ids keeps a second import from
-- adding rows twice, since the tables refuse updates and deletes.

INSERT OR IGNORE INTO evaluation
  (id, event, entity, control, period, due_on, evaluated_on, result,
   evidence_path, evidence_sha256, performed_by, recorded_at)
VALUES
  (1, 'ControlEvaluated', 'TELCO', 'telco.tax-filing-check.lb', '2026-11', '2026-12-28', '2026-12-04', 'pass',
   'evidence/2026-11/lb-filing.pdf', 'e4e0dc3ac96088cea48a231f92d1c5d030eb4855984a29335d80d1365d7bee7c',
   'software-agent', '2026-12-04T09:00:00+00:00'),
  (2, 'ControlEvaluated', 'TELCO', 'telco.tax-payment-check.lb', '2026-11', '2026-12-28', '2026-12-04', 'pass',
   'evidence/2026-11/lb-payment.pdf', '781132e684981eac5e3b364e9fe48bb7034cac36ed99438d7cc4c97dd2d85dcd',
   'software-agent', '2026-12-04T09:05:00+00:00');

INSERT OR IGNORE INTO evidence (entity, path, sha256) VALUES
  ('TELCO', 'evidence/2026-11/lb-filing.pdf', 'e4e0dc3ac96088cea48a231f92d1c5d030eb4855984a29335d80d1365d7bee7c'),
  ('TELCO', 'evidence/2026-11/lb-payment.pdf', '781132e684981eac5e3b364e9fe48bb7034cac36ed99438d7cc4c97dd2d85dcd');

INSERT OR IGNORE INTO due_date
  (id, event, entity, control, assessment, instalment, due_on, received_on, recorded_at)
VALUES
  (1, 'AssessmentReceived', 'TELCO', 'telco.tax-payment-check.vpb', 'VPB-2026-P1', 1, '2027-01-29', '2026-12-02',
   '2026-12-02T10:00:00+00:00');
