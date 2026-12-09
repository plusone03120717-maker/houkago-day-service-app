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
