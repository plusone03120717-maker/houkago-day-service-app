-- スタッフ LINE の送迎画面で押した「乗った・送った・来た・帰った」と、
-- 当日の「欠席にする」「保護者の送り迎えに変える」の記録（2026-12-09）。
--
-- 押すと、その子のその日の記録（daily_attendance）に予定の時刻で出席の実績が入る。
-- この表には「だれが・いつ押したか」と、取り消しで戻すための押す前の値（before）を残す。
-- daily_attendance の変更履歴（record_change_logs）は service role で書くため changed_by が空になるが、
-- だれが押したかはこの表でわかる。
--
-- 書き込みはスタッフ LINE の API（service role）だけ。パソコンの出席管理は「LINE ✓」「未チェック」の
-- 印を出すために読むので、ログインした職員（admin・staff）が読めるポリシーだけを付ける
-- （175_staff_only_policies と同じ形）。

CREATE TABLE IF NOT EXISTS liff_attendance_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  child_id uuid NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  unit_id uuid NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  date date NOT NULL,
  -- pickup＝乗った / dropoff＝送った / arrive＝来た / leave＝帰った
  -- absent＝欠席にした / to_parent_pickup＝保護者が連れてくる / to_parent_dropoff＝保護者が迎えに来る
  kind text NOT NULL CHECK (kind IN (
    'pickup', 'dropoff', 'arrive', 'leave', 'absent', 'to_parent_pickup', 'to_parent_dropoff'
  )),
  -- 書いた欄。basic＝放デイの欄 / daytime＝日中一時の欄
  slot text CHECK (slot IN ('basic', 'daytime')),
  -- 緑の印に出す時刻（乗った＝お迎え出発、送った＝お送り到着、来た／帰った＝利用開始／終了）
  shown_time time,
  -- 押したときの予定の時刻（直したかどうか・「予定は 14:30 です」に使う）。予定がなかったときは空
  planned_time time,
  adjusted boolean NOT NULL DEFAULT false,
  -- 欠席の理由など（欠席にしたときだけ）
  note text,
  -- 押した人。スタッフ・ユーザーを消しても記録は残す（空にする）。消す前の確かめは retire.ts の STAFF_REFS
  staff_member_id uuid REFERENCES staff_members(id) ON DELETE SET NULL,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  -- 変えた列の押す前の値。押したときに記録の行を新しく作ったときは
  -- {"_created": true, "_columns": [...]}（取り消しでは行を消さず、予定に戻して書いた列を空にする）
  before jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz,
  -- 取り消した人。記録と食い違って自動で閉じたときは null
  undone_by uuid REFERENCES staff_members(id) ON DELETE SET NULL
);

-- 同じ子・同じ日・同じ押し方で、取り消されていないものは1つだけ（二重押しを止める）
CREATE UNIQUE INDEX IF NOT EXISTS liff_attendance_checks_active_uniq
  ON liff_attendance_checks (child_id, unit_id, date, kind)
  WHERE undone_at IS NULL;

CREATE INDEX IF NOT EXISTS liff_attendance_checks_date_idx
  ON liff_attendance_checks (date, unit_id);

ALTER TABLE liff_attendance_checks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "staff_read_liff_attendance_checks" ON liff_attendance_checks;
CREATE POLICY "staff_read_liff_attendance_checks" ON liff_attendance_checks
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM users WHERE users.id = auth.uid() AND users.role IN ('admin','staff')));
