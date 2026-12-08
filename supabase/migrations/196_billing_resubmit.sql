-- 前の月の請求の訂正（過誤のあとの再請求・返戻の出し直し・月遅れ）を、
-- 後の月の国保連取込CSVに一緒に載せるための印（2026-12-08 スタッフの要望）。
-- 値は「一緒に載せるCSVのサービス提供年月（YYYYMM）」。例：10月分の訂正を11月分のCSVに載せる → '202611'。
-- 空（null）なら載せない。
ALTER TABLE billing_details
  ADD COLUMN IF NOT EXISTS resubmit_year_month text;

ALTER TABLE billing_details
  DROP CONSTRAINT IF EXISTS billing_details_resubmit_year_month_format;
ALTER TABLE billing_details
  ADD CONSTRAINT billing_details_resubmit_year_month_format
  CHECK (resubmit_year_month IS NULL OR resubmit_year_month ~ '^\d{6}$');

CREATE INDEX IF NOT EXISTS billing_details_resubmit_year_month_idx
  ON billing_details (resubmit_year_month)
  WHERE resubmit_year_month IS NOT NULL;

-- その訂正分を載せたCSVを最後に出した日時（出したかどうかを児童のページに出すため）
ALTER TABLE billing_details
  ADD COLUMN IF NOT EXISTS resubmit_exported_at timestamptz;
