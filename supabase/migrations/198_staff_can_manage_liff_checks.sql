-- スタッフ LINE の送迎チェックを、だれがどこまで押せるか（2026-12-09）
--
-- 管理の担当からの要望：予定の時刻の前に押して時刻がずれることがあるため、
-- 時刻の直しは管理の担当だけにし、ほかのスタッフは自分が運転する便の子だけ押せるようにする。
--   true ：全部の便・送迎なしの子・時刻の直し・だれの押したものでも取り消し・欠席と保護者送迎への変更
--   false：自分が運転する便の子の「乗った」「送った」と、その子の欠席・保護者送迎への変更だけ。
--          時刻は直せず、取り消せるのは自分が押したものだけ
-- 決まりは @/lib/liff-check-server（API）と @/app/liff/staff/schedule/transport-check（画面）。
-- だれを true にするかは、このマイグレーションでは決めない（本番では別に UPDATE する）。

ALTER TABLE staff_members
  ADD COLUMN IF NOT EXISTS can_manage_liff_checks boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN staff_members.can_manage_liff_checks IS
  'スタッフ LINE の送迎チェックの管理の担当（時刻の直し・全部の便・他人の押したものの取り消し）';

-- 管理の担当の列も、システム管理者（role=admin で施設長でない人）だけが変えられるようにする。
-- staff_members の RLS は admin・staff とも更新・追加できるため、守りがないとスタッフが
-- 自分を管理の担当にできてしまう（193 の守りに、この列と追加のときの確認を足す）。
-- サーバー（service role・auth.uid() が NULL）からは今までどおり通す。
CREATE OR REPLACE FUNCTION public.guard_staff_member_sensitive_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  touched boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    touched := NEW.receives_contact_notice
      OR NEW.can_manage_liff_checks
      OR NEW.line_user_id IS NOT NULL;
  ELSE
    touched := NEW.receives_contact_notice IS DISTINCT FROM OLD.receives_contact_notice
      OR NEW.can_manage_liff_checks IS DISTINCT FROM OLD.can_manage_liff_checks
      OR NEW.line_user_id IS DISTINCT FROM OLD.line_user_id;
  END IF;
  IF touched AND NOT EXISTS (
    SELECT 1 FROM users u
    WHERE u.id = auth.uid()
      AND u.role = 'admin'
      AND NOT ('facility_manager' = ANY (COALESCE(u.job_titles, ARRAY[]::text[])))
  ) THEN
    RAISE EXCEPTION 'この項目はシステム管理者だけが変えられます';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS guard_staff_member_sensitive_columns ON staff_members;
CREATE TRIGGER guard_staff_member_sensitive_columns
  BEFORE INSERT OR UPDATE ON staff_members
  FOR EACH ROW EXECUTE FUNCTION public.guard_staff_member_sensitive_columns();
