-- 保護者の利用連絡を、スタッフ LINE で受け取るスタッフ（2026-12-03 スタッフの要望・依頼主の決定）。
--
-- 保護者が時間の変更などを送ると、ここで選んだスタッフのスタッフ LINE にお知らせが届き、
-- スマホのまま中身を見て承認できる。誰に送るかは「設定 → 利用連絡の LINE お知らせ」で選ぶ
-- （LINE 連携済みのスタッフだけ受け取れる）。
--
-- 利用連絡の承認はふだんシステム管理者だけだが、ここで選んだスタッフは
-- スタッフ LINE の画面からに限って承認できる（依頼主の決定）。パソコンの承認画面の権限は変えない。
ALTER TABLE staff_members
  ADD COLUMN IF NOT EXISTS receives_contact_notice BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN staff_members.receives_contact_notice IS
  '保護者の利用連絡をスタッフ LINE で受け取り、スタッフ LINE の画面から承認できるか';

-- 同じ連絡に何度もお知らせを送らないための目印（30分以内の出し直しは送り直さない）。
-- スタッフ用公式アカウントの月200通は、打刻のお知らせなどと共有なので節約する。
ALTER TABLE parent_attendance_contacts
  ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ;

COMMENT ON COLUMN parent_attendance_contacts.notified_at IS
  'スタッフ LINE に利用連絡のお知らせを送った時刻。30分以内の出し直しは送り直さない';

-- 承認できる人を決める列（receives_contact_notice）と、LINE の紐づけ（line_user_id）は、
-- システム管理者（role=admin で施設長でない人）だけが変えられるようにする。
-- staff_members の RLS は admin・staff とも更新できるため、そのままだとスタッフが
-- 自分に承認の権限を付けたり、管理者の LINE をすり替えたりできてしまう。
-- サーバー（service role・auth.uid() が NULL）からの更新は今までどおり通す（LINE 連携の書き戻しなど）。
CREATE OR REPLACE FUNCTION public.guard_staff_member_sensitive_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.receives_contact_notice IS DISTINCT FROM OLD.receives_contact_notice
     OR NEW.line_user_id IS DISTINCT FROM OLD.line_user_id THEN
    IF NOT EXISTS (
      SELECT 1 FROM users u
      WHERE u.id = auth.uid()
        AND u.role = 'admin'
        AND NOT ('facility_manager' = ANY (COALESCE(u.job_titles, ARRAY[]::text[])))
    ) THEN
      RAISE EXCEPTION 'この項目はシステム管理者だけが変えられます';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS guard_staff_member_sensitive_columns ON staff_members;
CREATE TRIGGER guard_staff_member_sensitive_columns
  BEFORE UPDATE ON staff_members
  FOR EACH ROW EXECUTE FUNCTION public.guard_staff_member_sensitive_columns();
