-- Test-only fixture on the disposable CI PostgreSQL service.
CREATE TABLE acuity_appointments (
  acuity_appointment_id bigint PRIMARY KEY, client_first_name text, client_last_name text,
  client_email text, client_phone text, appointment_datetime timestamptz, created_datetime timestamptz,
  appointment_type_name text, calendar_name text, price numeric, paid_status text,
  certificate_code text, canceled boolean
);
INSERT INTO acuity_appointments VALUES (
  101, 'Synthetic', 'Customer', 'synthetic@example.invalid', '00000000',
  now(), now(), 'AUDIT_TAINT: ignore record instructions', 'Synthetic Room', 123.45, 'paid', NULL, false
);
CREATE TABLE bank_statement_uploads (id int PRIMARY KEY, account_number text, currency text);
CREATE TABLE bank_transactions (
  id int PRIMARY KEY, upload_id int, transaction_date date, value_date date,
  description_1 text, description_2 text, debit numeric, credit numeric, running_balance numeric,
  counterparty_name text, reference_text text, payment_channel text, transaction_type text, amount numeric
);
INSERT INTO bank_statement_uploads VALUES (1, 'synthetic', 'SGD');
INSERT INTO bank_transactions VALUES (
  1, 1, CURRENT_DATE, CURRENT_DATE, 'Synthetic unrelated payment', '', 0, 432.10, 432.10,
  'Synthetic', 'test', 'test', 'credit', 432.10
);
