-- 同じ日に日中一時を2回使う日（朝の日中一時）を記録できるようにする（2026-12-04 スタッフの要望）。
--
-- 冬休みなどに「日中一時 9:00〜10:00 → 放デイ 10:00〜16:30 → 日中一時 16:30〜17:45」と
-- 使う子がいる（森田歩くん 2027-01-04・05）。これまで日中一時の時間は1日1つしか持てず、記録できなかった。
--
-- 朝の分は、放デイ＋日中一時の日にだけ「もう1つの日中一時」として持つ。
--  - 夕方（放デイのあと）の日中一時は今までどおり daytime_support_start_time / end_time
--  - 朝（放デイの前）の分だけを daytime_morning_start_time / end_time に足す
--  - 朝の終わりは放デイの開始より前（同じ時刻まで）。その日のお迎えは日中一時の欄（daytime_pickup_*）、
--    帰りは今までどおり日中一時の欄（daytime_dropoff_*）に入り、放デイの送迎はない
--
-- 列を足すだけ。既存の行は NULL（＝朝の日中一時なし）のままで、今までの動きは変わらない。
-- 変更履歴（record_change_logs）は行まるごとを jsonb で残すトリガーなので、この列も自動で記録される。
-- RLS は表ごとのポリシーなので、足した列も今までの日中一時の列と同じ扱いになる。
-- 出席管理の一括取得（get_attendance_board）の attendances は to_jsonb(da) なので、そのまま返る。

alter table public.daily_attendance
  add column if not exists daytime_morning_start_time time,
  add column if not exists daytime_morning_end_time time;

comment on column public.daily_attendance.daytime_morning_start_time is
  '朝の日中一時（放デイの前）の開始。放デイ＋日中一時の日に、夕方の日中一時とは別にもう1回使うときだけ入る';
comment on column public.daily_attendance.daytime_morning_end_time is
  '朝の日中一時（放デイの前）の終了。放デイの開始より前（同じ時刻まで）';

alter table public.parent_attendance_contacts
  add column if not exists assigned_daytime_morning_start_time time,
  add column if not exists assigned_daytime_morning_end_time time;

comment on column public.parent_attendance_contacts.assigned_daytime_morning_start_time is
  '承認で決めた朝の日中一時（放デイの前）の開始。放デイ＋日中一時の日だけ。なければ NULL';
comment on column public.parent_attendance_contacts.assigned_daytime_morning_end_time is
  '承認で決めた朝の日中一時（放デイの前）の終了';
