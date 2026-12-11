-- Preserve non-display loan review classification across import row edits,
-- exclusions, and rebuilds without relying on mutable display error text.
ALTER TABLE tally_import_rows
  ADD COLUMN IF NOT EXISTS review_reason text;

UPDATE tally_import_rows
SET review_reason = 'loan_payment'
WHERE review_reason IS NULL
  AND (
    kind = 'loan_payment'
    OR error LIKE 'Loan allocation unresolved:%'
    OR import_id IN (SELECT id FROM tally_imports WHERE kind = 'loan')
  );
