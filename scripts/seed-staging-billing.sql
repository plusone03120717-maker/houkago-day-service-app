-- 試験環境（houkago-staging）に、国保連請求を通しで試すための見本のデータを入れる。
--
--   npx --yes supabase@latest db query --remote=rzspybadxbnjbkyzmsyl --yes -f scripts/seed-staging-billing.sql
--
-- seed-staging.mjs のあとに流す。何度流しても同じ状態になる。
-- 単位数・サービスコードは「試験用の値」で、本番の設定とは別物（本番の設定は写していない）。
-- 名前・受給者証番号・市町村番号はすべて見本。
--
-- 入れるもの
--   ・料金の設定：見本ユニットA・B（放デイ）と児童発達支援の基本報酬・延長・送迎・欠席時・加算
--   ・受給者証：見本の児童6人（放デイ）＋2人（児発・うち1人は無償化）
--   ・出席：2026年11月（月水金・祝日・欠席・延長・送迎なしを混ぜる）と、10月の一部（前月の訂正の試し用）

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM facilities
    WHERE id = 'b0000000-0000-0000-0000-000000000001' AND name = '試験用事業所'
  ) THEN
    RAISE EXCEPTION '試験用の DB ではないので止めます';
  END IF;
END $$;

-- ── 児発の見本の児童2人 ───────────────────────────────
INSERT INTO children (id, name, name_kana, gender, birth_date, grade, school_name, service_type, is_active) VALUES
  ('d0000000-0000-0000-0000-000000000007', '森 さくら', 'もり さくら', 'female', '2022-06-15', NULL, NULL, 'development_support', true),
  ('d0000000-0000-0000-0000-000000000008', '山田 けん', 'やまだ けん', 'male', '2021-09-02', NULL, NULL, 'development_support', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO children_units (child_id, unit_id) VALUES
  ('d0000000-0000-0000-0000-000000000007', 'e33657ae-b267-4888-9193-80e01a56fd63'),
  ('d0000000-0000-0000-0000-000000000008', 'e33657ae-b267-4888-9193-80e01a56fd63')
ON CONFLICT (child_id, unit_id) DO NOTHING;

-- ── 料金の設定（試験用の値） ───────────────────────────
-- 基本報酬：放デイ（A・B）
INSERT INTO billing_basic_rates (unit_id, service_form_type, billing_category, unit_count, billing_code)
SELECT u.id, v.form, v.category, v.units, v.code
FROM (VALUES ('c0000000-0000-0000-0000-000000000001'::uuid), ('c0000000-0000-0000-0000-000000000002'::uuid)) AS u(id)
CROSS JOIN (VALUES
  (1, 1, 574, '63H574'),
  (1, 2, 609, '63H592'),
  (1, 3, 609, '63H592'),
  (2, 1, 574, '63H574'),
  (2, 2, 609, '63H592'),
  (2, 3, 666, '63H610'),
  (2, 4, 721, '63H5A4')
) AS v(form, category, units, code)
ON CONFLICT (unit_id, service_form_type, billing_category) DO UPDATE
  SET unit_count = EXCLUDED.unit_count, billing_code = EXCLUDED.billing_code;

-- 基本報酬：児童発達支援（提供形態は1だけ・区分3まで）
INSERT INTO billing_basic_rates (unit_id, service_form_type, billing_category, unit_count, billing_code)
SELECT 'e33657ae-b267-4888-9193-80e01a56fd63', 1, v.category, v.units, v.code
FROM (VALUES (1, 568, '61H568'), (2, 611, '61H611'), (3, 661, '61H661')) AS v(category, units, code)
ON CONFLICT (unit_id, service_form_type, billing_category) DO UPDATE
  SET unit_count = EXCLUDED.unit_count, billing_code = EXCLUDED.billing_code;

-- 延長支援加算
INSERT INTO billing_extension_rates (unit_id, extension_level, unit_count, billing_code)
SELECT u.id, v.level, v.units, u.prefix || v.suffix
FROM (VALUES
  ('c0000000-0000-0000-0000-000000000001'::uuid, '6363'),
  ('c0000000-0000-0000-0000-000000000002'::uuid, '6363'),
  ('e33657ae-b267-4888-9193-80e01a56fd63'::uuid, '6163')
) AS u(id, prefix)
CROSS JOIN (VALUES (1, 61, '01'), (2, 92, '02'), (3, 123, '03')) AS v(level, units, suffix)
ON CONFLICT (unit_id, extension_level) DO UPDATE
  SET unit_count = EXCLUDED.unit_count, billing_code = EXCLUDED.billing_code;

-- サービス項目：見本ユニットA には項目が無いので、B と同じ並びで作る
INSERT INTO billing_service_items (unit_id, name, category, trigger_field, billing_code, unit_count, is_active, sort_order)
SELECT 'c0000000-0000-0000-0000-000000000001', b.name, b.category, b.trigger_field, b.billing_code, b.unit_count, b.is_active, b.sort_order
FROM billing_service_items b
WHERE b.unit_id = 'c0000000-0000-0000-0000-000000000002'
  AND NOT EXISTS (
    SELECT 1 FROM billing_service_items a
    WHERE a.unit_id = 'c0000000-0000-0000-0000-000000000001' AND a.name = b.name
  );

-- 送迎・欠席時対応の単位数とコード（放デイ 63・児発 61）
UPDATE billing_service_items i
SET unit_count = v.units,
    billing_code = CASE WHEN i.unit_id = 'e33657ae-b267-4888-9193-80e01a56fd63' THEN '61' ELSE '63' END || v.code
FROM (VALUES
  ('transport_pickup', 54, '6240'),
  ('transport_dropoff', 54, '6240'),
  ('absent', 94, '6350')
) AS v(trigger_field, units, code)
WHERE i.trigger_field = v.trigger_field
  AND i.unit_id IN (
    'c0000000-0000-0000-0000-000000000001',
    'c0000000-0000-0000-0000-000000000002',
    'e33657ae-b267-4888-9193-80e01a56fd63'
  );

-- 専門的支援実施加算は見本ユニットA・B では使わない（単位数を決めていないため）
UPDATE billing_service_items SET is_active = false
WHERE trigger_field = 'specialized_support'
  AND unit_id IN ('c0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000002');

-- 前の試験で残った、単位数の無い加算の設定を外す
DELETE FROM unit_addition_settings
WHERE unit_id IN (
    'c0000000-0000-0000-0000-000000000001',
    'c0000000-0000-0000-0000-000000000002',
    'e33657ae-b267-4888-9193-80e01a56fd63'
  )
  AND addition_key NOT IN ('child_instructor_extra', 'treatment_improvement');

-- 事業所につく加算：児童指導員等加配加算（利用日ごと）と処遇改善加算（率）
INSERT INTO unit_addition_settings (unit_id, addition_key, option_value, unit_count, rate, billing_code)
SELECT u.id, v.addition_key, v.option_value, v.units, v.rate, u.prefix || v.code
FROM (VALUES
  ('c0000000-0000-0000-0000-000000000001'::uuid, '63'),
  ('c0000000-0000-0000-0000-000000000002'::uuid, '63'),
  ('e33657ae-b267-4888-9193-80e01a56fd63'::uuid, '61')
) AS u(id, prefix)
CROSS JOIN (VALUES
  ('child_instructor_extra', 'fulltime_under5y', 155, NULL::numeric, '6793'),
  ('treatment_improvement', 'I', 0, 13.4, '6710')
) AS v(addition_key, option_value, units, rate, code)
ON CONFLICT (unit_id, addition_key) DO UPDATE
  SET option_value = EXCLUDED.option_value, unit_count = EXCLUDED.unit_count,
      rate = EXCLUDED.rate, billing_code = EXCLUDED.billing_code;

-- ── 受給者証（見本の番号） ─────────────────────────────
DELETE FROM benefit_certificates
WHERE child_id::text LIKE 'd0000000-0000-0000-0000-00000000000%';

INSERT INTO benefit_certificates (
  child_id, certificate_number, service_type, start_date, end_date, max_days_per_month,
  copay_limit, copay_category, municipality, decision_service_code, contract_amount,
  contract_start_date, contract_line_number, service_start_date, copay_exempt
) VALUES
  -- 放デイ：ふつう（上限4,600円）
  ('d0000000-0000-0000-0000-000000000001', '9900000001', 'afterschool', '2026-04-01', '2027-03-31', 23, 4600, '一般1', '199991', '631000', 23, '2026-04-01', 1, '2025-04-01', false),
  -- 放デイ：上限0円（欠席あり）
  ('d0000000-0000-0000-0000-000000000002', '9900000002', 'afterschool', '2026-04-01', '2027-03-31', 23, 0, '低所得', '199991', '631000', 23, '2026-04-01', 1, '2026-04-01', false),
  -- 放デイ：延長あり（上限額管理はほかの事業所。画面から入れる）
  ('d0000000-0000-0000-0000-000000000003', '9900000003', 'afterschool', '2026-04-01', '2027-03-31', 23, 4600, '一般1', '199991', '631000', 15, '2026-04-01', 2, '2024-10-01', false),
  -- 放デイ：上限37,200円・別の市町村
  ('d0000000-0000-0000-0000-000000000004', '9900000004', 'afterschool', '2026-04-01', '2027-03-31', 23, 37200, '一般2', '199992', '631000', 23, '2026-04-01', 1, '2026-06-01', false),
  -- 放デイ：祝日も利用
  ('d0000000-0000-0000-0000-000000000005', '9900000005', 'afterschool', '2026-04-01', '2027-03-31', 23, 4600, '一般1', '199991', '631000', 23, '2026-04-01', 1, '2025-09-01', false),
  -- 放デイ：保護者の送迎の日がある
  ('d0000000-0000-0000-0000-000000000006', '9900000006', 'afterschool', '2026-04-01', '2027-03-31', 23, 4600, '一般1', '199991', '631000', 23, '2026-04-01', 1, '2025-04-01', false),
  -- 児発：ふつう
  ('d0000000-0000-0000-0000-000000000007', '9900000007', 'development_support', '2026-04-01', '2027-03-31', 23, 4600, '一般1', '199991', '611000', 10, '2026-04-01', 1, '2026-04-01', false),
  -- 児発：無償化
  ('d0000000-0000-0000-0000-000000000008', '9900000008', 'development_support', '2026-04-01', '2027-03-31', 23, 4600, '一般1', '199991', '611000', 10, '2026-04-01', 1, '2025-04-01', true);

-- ── 出席 ───────────────────────────────────────────
-- 前に入れた見本の出席（10月・11月）を消してから入れ直す
DELETE FROM daily_attendance
WHERE child_id::text LIKE 'd0000000-0000-0000-0000-00000000000%'
  AND date BETWEEN '2026-10-01' AND '2026-11-30';

-- 放デイ6人：11月の月・水・金。11/23（祝日・月）は学校休業日として 10:00〜15:30
WITH days AS (
  SELECT d::date AS date
  FROM generate_series('2026-11-01'::date, '2026-11-30'::date, interval '1 day') AS d
  WHERE extract(isodow FROM d) IN (1, 3, 5)
),
kids AS (
  SELECT * FROM (VALUES
    ('d0000000-0000-0000-0000-000000000001'::uuid, 'c0000000-0000-0000-0000-000000000001'::uuid, 1),
    ('d0000000-0000-0000-0000-000000000002'::uuid, 'c0000000-0000-0000-0000-000000000002'::uuid, 2),
    ('d0000000-0000-0000-0000-000000000003'::uuid, 'c0000000-0000-0000-0000-000000000001'::uuid, 3),
    ('d0000000-0000-0000-0000-000000000004'::uuid, 'c0000000-0000-0000-0000-000000000002'::uuid, 4),
    ('d0000000-0000-0000-0000-000000000005'::uuid, 'c0000000-0000-0000-0000-000000000001'::uuid, 5),
    ('d0000000-0000-0000-0000-000000000006'::uuid, 'c0000000-0000-0000-0000-000000000002'::uuid, 6)
  ) AS k(child_id, unit_id, no)
),
plan AS (
  SELECT k.child_id, k.unit_id, k.no, d.date,
    (d.date = '2026-11-23') AS holiday,
    -- 井上（2）は 11/11・11/25 が欠席
    (k.no = 2 AND d.date IN ('2026-11-11', '2026-11-25')) AS absent,
    -- 上野（3）は 水曜が 19:00 まで（平日の3時間を90分こえる → 延長 区分2）
    (k.no = 3 AND extract(isodow FROM d.date) = 3) AS long_day,
    -- 加藤（6）は 金曜の送りが保護者
    (k.no = 6 AND extract(isodow FROM d.date) = 5) AS parent_dropoff,
    -- 江口（4）は 11/30 が 15:30〜16:30 の1時間（区分1）
    (k.no = 4 AND d.date = '2026-11-30') AS short_day
  FROM kids k CROSS JOIN days d
)
INSERT INTO daily_attendance (
  child_id, unit_id, date, status, absence_reason, check_in_time, check_out_time,
  service_start_time, service_end_time, pickup_type,
  pickup_departure_time, pickup_arrival_time, dropoff_departure_time, dropoff_arrival_time
)
SELECT child_id, unit_id, date,
  CASE WHEN absent THEN 'absent' ELSE 'attended' END,
  CASE WHEN absent THEN '体調不良（発熱）のため。保護者から電話で連絡があり、様子を聞き取った' END,
  (CASE WHEN absent THEN NULL WHEN holiday THEN '10:00' WHEN short_day THEN '15:30' ELSE '14:30' END)::time,
  (CASE WHEN absent THEN NULL WHEN holiday THEN '15:30' WHEN short_day THEN '16:30' WHEN long_day THEN '19:00' ELSE '17:30' END)::time,
  (CASE WHEN absent THEN NULL WHEN holiday THEN '10:00' WHEN short_day THEN '15:30' ELSE '14:30' END)::time,
  (CASE WHEN absent THEN NULL WHEN holiday THEN '15:30' WHEN short_day THEN '16:30' WHEN long_day THEN '19:00' ELSE '17:30' END)::time,
  CASE WHEN absent THEN 'none' ELSE 'both' END,
  (CASE WHEN absent THEN NULL WHEN holiday THEN '09:40' ELSE '14:10' END)::time,
  (CASE WHEN absent THEN NULL WHEN holiday THEN '10:00' ELSE '14:30' END)::time,
  (CASE WHEN absent OR parent_dropoff THEN NULL WHEN holiday THEN '15:30' WHEN long_day THEN '19:00' ELSE '17:30' END)::time,
  (CASE WHEN absent OR parent_dropoff THEN NULL WHEN holiday THEN '15:50' WHEN long_day THEN '19:20' ELSE '17:50' END)::time
FROM plan;

-- 小川（5）は 11/3（祝日・火）も 9:30〜16:30（休業日の5時間を2時間こえる → 区分4＋延長 区分3）
INSERT INTO daily_attendance (
  child_id, unit_id, date, status, check_in_time, check_out_time, service_start_time, service_end_time,
  pickup_type, pickup_arrival_time, dropoff_arrival_time
) VALUES (
  'd0000000-0000-0000-0000-000000000005', 'c0000000-0000-0000-0000-000000000001', '2026-11-03', 'attended',
  '09:30', '16:30', '09:30', '16:30', 'both', '09:30', '16:50'
);

-- 児発2人：11月の火・木 10:00〜13:00（11/3 は祝日なので休み）。送迎は迎えだけ
INSERT INTO daily_attendance (
  child_id, unit_id, date, status, check_in_time, check_out_time, service_start_time, service_end_time,
  pickup_type, pickup_arrival_time
)
SELECT k.child_id, 'e33657ae-b267-4888-9193-80e01a56fd63', d::date, 'attended',
  '10:00', k.end_time, '10:00', k.end_time, 'pickup_only', '10:00'
FROM generate_series('2026-11-01'::date, '2026-11-30'::date, interval '1 day') AS d
CROSS JOIN (VALUES
  ('d0000000-0000-0000-0000-000000000007'::uuid, '13:00'::time),
  ('d0000000-0000-0000-0000-000000000008'::uuid, '11:30'::time)
) AS k(child_id, end_time)
WHERE extract(isodow FROM d) IN (2, 4) AND d::date <> '2026-11-03';

-- 前月の訂正の試し用：青木（1）の10月（月・水・金の前半だけ）
INSERT INTO daily_attendance (
  child_id, unit_id, date, status, check_in_time, check_out_time, service_start_time, service_end_time,
  pickup_type, pickup_arrival_time, dropoff_arrival_time
)
SELECT 'd0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001', d::date, 'attended',
  '14:30', '17:30', '14:30', '17:30', 'both', '14:30', '17:50'
FROM generate_series('2026-10-01'::date, '2026-10-16'::date, interval '1 day') AS d
WHERE extract(isodow FROM d) IN (1, 3, 5) AND d::date <> '2026-10-12';

SELECT
  (SELECT count(*) FROM benefit_certificates WHERE child_id::text LIKE 'd0000000-0000-0000-0000-00000000000%') AS certificates,
  (SELECT count(*) FROM daily_attendance WHERE child_id::text LIKE 'd0000000-0000-0000-0000-00000000000%' AND date >= '2026-10-01') AS attendance,
  (SELECT count(*) FROM billing_basic_rates) AS basic_rates;

-- ── 上限額管理（11月） ─────────────────────────────────
-- 上野（3）：ほかの事業所が上限管理。2か所の合計が上限をこえたので調整（結果3）。
-- 当事業所の負担は 1,600円（管理事業所 3,000円＋当事業所 1,600円＝4,600円）
DELETE FROM upper_limit_managements
WHERE child_id::text LIKE 'd0000000-0000-0000-0000-00000000000%' AND year_month = '202611';

WITH m AS (
  INSERT INTO upper_limit_managements (child_id, year_month, manager_office_number, is_self_managed, result, copay_limit)
  VALUES ('d0000000-0000-0000-0000-000000000003', '202611', '9900000099', false, '3', 4600)
  RETURNING id
)
INSERT INTO upper_limit_management_offices (management_id, line_no, office_number, office_name, total_cost, copay_amount, managed_copay_amount)
SELECT m.id, v.line_no, v.office_number, v.office_name, v.total_cost, v.copay_amount, v.managed
FROM m CROSS JOIN (VALUES
  (1, '9900000099', '見本の管理事業所', 80000, 4600, 3000),
  (2, '0000000000', '試験用事業所', 133990, 4600, 1600)
) AS v(line_no, office_number, office_name, total_cost, copay_amount, managed);

-- 江口（4）：当事業所が上限管理。ほかの事業所と2か所で、合計が上限 37,200円の内（結果1）
WITH m AS (
  INSERT INTO upper_limit_managements (child_id, year_month, manager_office_number, is_self_managed, result, copay_limit)
  VALUES ('d0000000-0000-0000-0000-000000000004', '202611', '0000000000', true, '1', 37200)
  RETURNING id
)
INSERT INTO upper_limit_management_offices (management_id, line_no, office_number, office_name, total_cost, copay_amount, managed_copay_amount)
SELECT m.id, v.line_no, v.office_number, v.office_name, v.total_cost, v.copay_amount, v.managed
FROM m CROSS JOIN (VALUES
  (1, '0000000000', '試験用事業所', 129420, 12942, 12942),
  (2, '9900000098', '見本のほかの事業所', 50000, 5000, 5000)
) AS v(line_no, office_number, office_name, total_cost, copay_amount, managed);
