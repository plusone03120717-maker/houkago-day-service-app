'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useTransition, type ReactNode } from 'react'
import { formatDate, getTodayJST } from '@/lib/utils'
import {
  Car,
  Clock,
  CheckCircle2,
  XCircle,
  BellRing,
  CalendarDays,
  ThumbsUp,
  ThumbsDown,
  CalendarCheck,
  CalendarRange,
  Pencil,
  AlertTriangle,
  History,
} from 'lucide-react'
import {
  resolveAssignment,
  defaultAssignment,
  validateAssignment,
  describeAssignment,
  hasMorning,
  SERVICE_ASSIGNMENT_TYPES,
  SERVICE_ASSIGNMENT_LABELS,
  SERVICE_ASSIGNMENT_BADGE,
  type ServiceAssignment,
  type ServiceAssignmentType,
} from '@/lib/parent-contact-service'
import { defaultMorningSegment } from '@/lib/daytime-morning'
import { placeLabel, type ChildTransportPlaces, type LocationType, toPlaceValue } from '@/lib/transport-place'
import type { AbsentHandling } from '@/lib/parent-contact-schedule'
import { ABSENCE_REASON_PRESETS } from '@/components/attendance/absence-reason-input'
import {
  planChange,
  withRequestedTimes,
  assignmentDiffersFromRequest,
  type CurrentPlan,
} from '@/lib/parent-contact-quick'

type TransportType = 'none' | 'pickup_only' | 'dropoff_only' | 'both'
type ApprovalStatus = 'pending' | 'approved' | 'rejected'

type Contact = {
  id: string
  child_id: string
  date: string
  status: 'attending' | 'absent'
  /** 施設が承認時に割り振った区分。保護者は選ばない */
  service_type: ServiceAssignmentType
  /** 保護者が希望した利用時間 */
  service_start_time: string | null
  service_end_time: string | null
  assigned_service_start_time: string | null
  assigned_service_end_time: string | null
  assigned_daytime_start_time: string | null
  assigned_daytime_end_time: string | null
  /** 承認で決めた朝の日中一時（@/lib/daytime-morning） */
  assigned_daytime_morning_start_time?: string | null
  assigned_daytime_morning_end_time?: string | null
  transport_type: TransportType
  /** 保護者が指定した迎えに行く場所・送り届ける場所 */
  pickup_location_type: LocationType
  pickup_address_id: string | null
  dropoff_location_type: LocationType
  dropoff_address_id: string | null
  note: string | null
  reported_at: string
  is_new: boolean
  approval_status: ApprovalStatus
  /** 予定（利用予定・出欠記録）へ反映した時刻。null＝未反映 */
  applied_at: string | null
  /** キャンセル連絡をどう処理したか。null＝未処理 */
  absent_handling: AbsentHandling | null
  children: { id: string; name: string } | null
}

/**
 * キャンセル連絡の処理方法。施設が1件ずつ選ぶ。
 *
 * どちらを選ぶかで国保連請求が変わるので、まとめ処理では決め打ちにしない。
 * 前日・当日の急なお休みは欠席（欠席時対応加算の対象になり得る）、
 * ずっと前からのキャンセルは予定から削除するのが原則。
 */
const HANDLING_LABELS: Record<AbsentHandling, string> = {
  absent: '欠席として記録',
  delete: '予定から削除',
}

const HANDLING_DONE_LABELS: Record<AbsentHandling, string> = {
  absent: '欠席として反映済み',
  delete: '予定から削除済み',
}

// 保護者の画面では「行き」「帰り」で聞いている。
// スタッフ側は送迎管理・出席管理と同じ「迎え」「送り」で表示する。
// 送迎の時刻は保護者に聞いていない（承認した利用時間から決まる）ので、
// ここに出るのは行き先・帰り先だけ。
const TRANSPORT_LABELS: Record<TransportType, string> = {
  none: '送迎なし',
  both: '送り迎え',
  pickup_only: '迎えのみ',
  dropoff_only: '送りのみ',
}

// その日にいま入っている予定の型と、予定の変更かどうか・希望とのずれの判定は、
// スタッフ LINE の承認画面と共通（@/lib/parent-contact-quick）
export type { CurrentPlan } from '@/lib/parent-contact-quick'

/** 割り振りの時刻が同じか（区分の時間だけを比べる） */
function sameTimes(a: ServiceAssignment, b: ServiceAssignment) {
  return (
    a.serviceStartTime === b.serviceStartTime &&
    a.serviceEndTime === b.serviceEndTime &&
    a.daytimeStartTime === b.daytimeStartTime &&
    a.daytimeEndTime === b.daytimeEndTime &&
    (a.morningStartTime ?? null) === (b.morningStartTime ?? null) &&
    (a.morningEndTime ?? null) === (b.morningEndTime ?? null)
  )
}

/** 「14:00〜17:30／送り迎え」のように予定の中身を1行にする */
function describePlan(p: {
  serviceStartTime: string | null
  serviceEndTime: string | null
  transportType: TransportType | null
}): string {
  const time =
    p.serviceStartTime || p.serviceEndTime
      ? `${p.serviceStartTime ?? '—'}〜${p.serviceEndTime ?? '—'}`
      : '時間未定'
  return `${time}／${TRANSPORT_LABELS[p.transportType ?? 'none']}`
}

const DOW = ['日', '月', '火', '水', '木', '金', '土']

/** DBの time 型（HH:MM:SS）を HH:MM で表示する */
function fmtTime(v: string | null) {
  return v ? v.slice(0, 5) : null
}

function hasTransport(c: Contact) {
  return c.status === 'attending' && c.transport_type !== 'none'
}

/** 承認の対象は「利用」の連絡のみ。お休みは確認済み操作だけ行う */
function needsApproval(c: Contact) {
  return c.status === 'attending'
}

function addDays(dateStr: string, days: number) {
  const d = new Date(dateStr + 'T00:00:00')
  d.setDate(d.getDate() + days)
  return formatDate(d, 'yyyy-MM-dd')
}

/** "2026-08-05" → "8月5日（火）" */
function formatDateLabel(dateStr: string) {
  const d = new Date(dateStr + 'T00:00:00')
  return `${d.getMonth() + 1}月${d.getDate()}日（${DOW[d.getDay()]}）`
}

/**
 * その日のキャンセルをどちらで処理するのがよさそうか。
 *
 * 前日・当日の急なお休みは欠席時対応加算の対象になり得るので「欠席として記録」、
 * それより前のキャンセルは予定そのものを外すのが正しい扱いなので「予定から削除」。
 * あくまで目安で、決めるのはスタッフ。
 */
function recommendedHandling(dateStr: string, today: string): AbsentHandling {
  return dateStr <= addDays(today, 1) ? 'absent' : 'delete'
}

/**
 * 同じ内容として1枚にまとめてよい連絡かを表す鍵。
 *
 * 保護者が「まとめて申し込む」で送ると、同じ内容の連絡が日数ぶん届く。
 * 日付だけが違う連絡を1枚にまとめて、区分の割り振りと承認を1回で済ませる。
 * 内容が1つでも違えば別の鍵になるので、違う条件の日が混ざることはない。
 */
function contentKey(c: Contact): string {
  return [
    c.child_id,
    c.status,
    c.service_start_time ?? '',
    c.service_end_time ?? '',
    c.transport_type,
    c.pickup_location_type,
    c.pickup_address_id ?? '',
    c.dropoff_location_type,
    c.dropoff_address_id ?? '',
    c.note ?? '',
  ].join('|')
}

/** 今日/明日/過去日の相対ラベル（該当しない日は null） */
function relativeLabel(dateStr: string, today: string): string | null {
  if (dateStr === today) return '今日'
  if (dateStr === addDays(today, 1)) return '明日'
  if (dateStr < today) return '過去日'
  return null
}

type Props = {
  /** 全日付の未確認連絡（日付昇順） */
  unconfirmedContacts: Contact[]
  /** その日の出席記録にすでに入っている予定。連絡IDごとの初期値になる */
  initialAssignments: Record<string, ServiceAssignment>
  /** 児童ごとの送迎の場所の選択肢。行き先・帰り先を名前で出すために使う */
  transportPlaces: ChildTransportPlaces[]
  /** 連絡IDごとの「いまその日に入っている予定」。入っていない日は載らない */
  currentPlans: Record<string, CurrentPlan>
  /** 英会話に所属する児童（児童IDごと）。この児童だけ区分に「英会話」を出す */
  englishChoices: Record<string, EnglishUnitChoice>
  /** 児発の教室だけに所属する児童。この児童は区分を「放デイ」ではなく「児発」と出す */
  jihatsuChildIds?: string[]
  /** 承認・処理ができるか。システム管理者だけ true（施設長・スタッフは閲覧のみ） */
  canEdit?: boolean
  /** 承認したのに予定へ反映できなかった連絡。直すまで上に出し続ける */
  unappliedContacts?: UnappliedContact[]
  /** 連絡IDごとの、両方の日の切りかえの既定（学校のある日 16:30・休みの日 16:00） */
  switchTimes?: Record<string, string>
  /** 出席記録に割り振りが無く、いつもの予定が「両方」の連絡の初期値（カード2） */
  usualAssignments?: Record<string, ServiceAssignment>
  /** usualAssignments を入れた連絡に出す説明 */
  usualHints?: Record<string, string>
}

/** 承認したのに予定へ反映できなかった連絡（parent_attendance_contacts.apply_error） */
export type UnappliedContact = { id: string; date: string; error: string; childName: string }

/**
 * 英会話に所属する児童の教室の選択肢。
 *
 * 英会話も請求上は放デイなので、区分だけで見ると「放デイ」を押すことになり紛らわしい。
 * 承認画面では「英会話」を別のボタンにして、押すと英会話の教室に予定が入るようにする。
 */
export type EnglishUnitChoice = {
  englishUnitId: string
  /** 英会話のほかに所属している教室。英会話だけの児童は null */
  otherUnitId: string | null
  /** 連絡IDごとの、何もしなければ入る教室（その日の予定・利用計画・所属から） */
  defaultUnitIds: Record<string, string>
}

/** 英会話として割り振られているか */
function isEnglish(a: ServiceAssignment, english: EnglishUnitChoice | undefined) {
  return !!english && a.serviceType === 'regular' && a.unitId === english.englishUnitId
}

/**
 * 区分のボタン・表示の名前。児発の児童は「放デイ」を「児発」に読みかえる。
 * 区分の 'regular' は「その教室の本体のサービス」で、児発の教室に入れれば請求も児発になる
 */
function typeLabel(t: ServiceAssignmentType, jihatsu: boolean) {
  const label = SERVICE_ASSIGNMENT_LABELS[t]
  return jihatsu ? label.replace('放デイ', '児発') : label
}

/** 区分の表示名。英会話の教室に入れる放デイは「英会話」と出す */
function assignmentLabel(a: ServiceAssignment, english: EnglishUnitChoice | undefined, jihatsu: boolean) {
  return isEnglish(a, english) ? '英会話' : typeLabel(a.serviceType, jihatsu)
}

/** 割り振りの1行表示。英会話は「英会話 15:00〜16:00」、児発は「児発 10:00〜12:00」と出す */
function assignmentSummary(a: ServiceAssignment, english: EnglishUnitChoice | undefined, jihatsu: boolean) {
  const text = describeAssignment(a)
  if (isEnglish(a, english)) return text.replace(/^放デイ/, '英会話')
  return jihatsu ? text.replace('放デイ', '児発') : text
}

/** 割り振りの時刻欄。空欄は「指定なし」として扱う */
function TimeRange({
  label,
  start,
  end,
  onStart,
  onEnd,
  wide = false,
  children,
}: {
  label: string
  start: string | null
  end: string | null
  onStart: (v: string) => void
  onEnd: (v: string) => void
  /** 長い名前（「朝の日中一時」など）のとき */
  wide?: boolean
  /** 時刻欄の右に置くもの（「外す」ボタンなど） */
  children?: ReactNode
}) {
  return (
    <div className="flex items-center gap-1.5 mt-1.5">
      <span className={`${wide ? 'w-24' : 'w-14'} shrink-0 text-[11px] font-medium text-gray-600`}>{label}</span>
      <input
        type="time"
        aria-label={`${label}の開始時刻`}
        value={start ?? ''}
        onChange={(e) => onStart(e.target.value)}
        className="rounded border border-gray-300 px-1.5 py-1 text-xs text-gray-700"
      />
      <span className="text-[11px] text-gray-400">〜</span>
      <input
        type="time"
        aria-label={`${label}の終了時刻`}
        value={end ?? ''}
        onChange={(e) => onEnd(e.target.value)}
        className="rounded border border-gray-300 px-1.5 py-1 text-xs text-gray-700"
      />
      {children}
    </div>
  )
}

/**
 * サービス区分の割り振り欄。
 *
 * 保護者は「利用したい時間」と「送迎」しか送ってこない。放デイか日中一時か、
 * 同じ日に両方使うのかは受給者証と支給量の残りを見て施設が決めるので、
 * 承認する前にここで割り振る（@/lib/parent-contact-service）。
 */
function AssignmentEditor({
  contact,
  value,
  english,
  jihatsu = false,
  switchTime,
  hint,
  onChange,
}: {
  contact: Contact
  value: ServiceAssignment
  /** 英会話に所属する児童のときだけ渡す */
  english?: EnglishUnitChoice
  /** 児発の児童か。区分の「放デイ」を「児発」と出す */
  jihatsu?: boolean
  /** 「両方」を押したときの切りかえの既定（学校のある日 16:30・休みの日 16:00） */
  switchTime?: string
  /** いつもの予定から入れたときの説明 */
  hint?: string
  onChange: (next: ServiceAssignment) => void
}) {
  const showBasic = value.serviceType !== 'daytime_support'
  const showDaytime = value.serviceType !== 'regular'
  const invalid = validateAssignment(value)
  const englishSelected = isEnglish(value, english)
  // 朝の日中一時（放デイの前にもう1回・@/lib/daytime-morning）。「放デイ＋日中一時」のときだけ足せる。
  // 足しただけで時刻がまだ空のときも欄を出しておく
  const [morningOpen, setMorningOpen] = useState(false)
  const morningShown =
    value.serviceType === 'both' && (morningOpen || !!value.morningStartTime || !!value.morningEndTime)
  // 朝の分を足せるのは、あとの日中一時が放デイのあとにある日（ふつうの形）
  const eveningAfterBasic =
    !value.daytimeStartTime || !value.serviceEndTime || value.daytimeStartTime >= value.serviceEndTime

  /**
   * 朝の分を足す。希望の開始が放デイの開始より前なら「希望の開始〜放デイの開始」を入れる。
   * 放デイが希望の開始から始まっている（ふつうの「両方」の初期値）ときは、朝の開始＝希望の開始にして
   * 終わりは空けておく。終わりを入れると放デイの開始もそこへ動く（setTime）
   */
  function addMorning() {
    const d = defaultMorningSegment(contact.service_start_time, value.serviceStartTime)
    setMorningOpen(true)
    onChange({
      ...value,
      morningStartTime: d?.start ?? (contact.service_start_time?.slice(0, 5) || null),
      morningEndTime: d?.end ?? null,
    })
  }

  function removeMorning() {
    setMorningOpen(false)
    onChange({ ...value, morningStartTime: null, morningEndTime: null })
  }

  // 英会話の児童は、放デイ系のボタンを押したら英会話以外の教室に入れる。
  // 英会話だけに所属する児童には「英会話」だけを出す（放デイを押しても英会話に入るため）
  const types: ServiceAssignmentType[] = english
    ? english.otherUnitId ? SERVICE_ASSIGNMENT_TYPES : []
    : SERVICE_ASSIGNMENT_TYPES

  function setTime(key: keyof Omit<ServiceAssignment, 'serviceType'>, v: string) {
    const next: ServiceAssignment = { ...value, [key]: v || null }
    // 両方使う日の切り替え時刻は、日中一時の終わり＝放デイの始まりになるのが通常。
    // 片方だけ入れたときに、もう片方が空ならそろえる（重なりのまま承認するのを防ぐ）
    if (value.serviceType === 'both') {
      if (key === 'daytimeEndTime' && !value.serviceStartTime) next.serviceStartTime = v || null
      if (key === 'serviceStartTime' && !value.daytimeEndTime) next.daytimeEndTime = v || null
      // 朝の日中一時の終わり＝放デイの始まり。放デイの開始が空か、朝の開始と同じ（希望の開始のまま）なら合わせる
      if (key === 'morningEndTime' && v && (!value.serviceStartTime || value.serviceStartTime === value.morningStartTime)) {
        next.serviceStartTime = v
      }
    }
    onChange(next)
  }

  return (
    <div className="mt-2 rounded-lg border border-gray-200 bg-white px-3 py-2">
      <p className="text-[11px] font-semibold text-gray-600">サービス区分を決める</p>
      {hint && value.serviceType === 'both' && (
        <p className="mt-1 rounded bg-indigo-50 px-2 py-1 text-[11px] text-indigo-700">{hint}</p>
      )}
      <div className="flex flex-wrap gap-1.5 mt-1.5">
        {types.map((t) => (
          <button
            key={t}
            onClick={() =>
              onChange(
                english
                  ? { ...defaultAssignment(contact, t, switchTime), unitId: english.otherUnitId }
                  : defaultAssignment(contact, t, switchTime)
              )
            }
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              value.serviceType === t && !englishSelected
                ? 'bg-indigo-600 text-white'
                : 'border border-gray-300 bg-white text-gray-600 hover:bg-gray-50'
            }`}
          >
            {typeLabel(t, jihatsu)}
          </button>
        ))}
        {english && (
          <button
            onClick={() =>
              onChange({ ...defaultAssignment(contact, 'regular'), unitId: english.englishUnitId })
            }
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              englishSelected
                ? 'bg-indigo-600 text-white'
                : 'border border-gray-300 bg-white text-gray-600 hover:bg-gray-50'
            }`}
          >
            英会話
          </button>
        )}
      </div>

      {/* 朝の日中一時がある日は、使う順（日中一時 → 放デイ → 日中一時）に並べる */}
      {morningShown && (
        <TimeRange
          label="朝の日中一時"
          wide
          start={value.morningStartTime ?? null}
          end={value.morningEndTime ?? null}
          onStart={(v) => setTime('morningStartTime', v)}
          onEnd={(v) => setTime('morningEndTime', v)}
        >
          <button
            type="button"
            onClick={removeMorning}
            className="text-[11px] text-red-500 hover:text-red-700 hover:underline"
          >
            外す
          </button>
        </TimeRange>
      )}
      {/* 通しで使う日は日中一時が先に来ることが多いので、その順で並べる */}
      {showDaytime && !morningShown && (
        <TimeRange
          label="日中一時"
          start={value.daytimeStartTime}
          end={value.daytimeEndTime}
          onStart={(v) => setTime('daytimeStartTime', v)}
          onEnd={(v) => setTime('daytimeEndTime', v)}
        />
      )}
      {showBasic && (
        <TimeRange
          label={englishSelected ? '英会話' : jihatsu ? '児発' : '放デイ'}
          start={value.serviceStartTime}
          end={value.serviceEndTime}
          onStart={(v) => setTime('serviceStartTime', v)}
          onEnd={(v) => setTime('serviceEndTime', v)}
        />
      )}
      {showDaytime && morningShown && (
        <TimeRange
          label="あとの日中一時"
          wide
          start={value.daytimeStartTime}
          end={value.daytimeEndTime}
          onStart={(v) => setTime('daytimeStartTime', v)}
          onEnd={(v) => setTime('daytimeEndTime', v)}
        />
      )}
      {value.serviceType === 'both' && !morningShown && (
        <button
          type="button"
          onClick={addMorning}
          disabled={!eveningAfterBasic}
          title={eveningAfterBasic
            ? '放デイの前にも日中一時を使う日（冬休みなど）に、朝の分を足します'
            : '朝の日中一時は、日中一時が放デイのあとにある日にだけ足せます'}
          className="mt-1.5 text-[11px] font-medium text-purple-700 hover:underline disabled:text-gray-300 disabled:no-underline"
        >
          ＋ 朝の日中一時を足す（放デイの前にも使う日）
        </button>
      )}

      {invalid ? (
        <p className="mt-1.5 text-[11px] text-red-600">{invalid}</p>
      ) : hasMorning(value) ? (
        <p className="mt-1.5 text-[11px] text-gray-400">
          朝の日中一時がある日は、お迎えは日中一時の送迎（往）、帰りは日中一時の送迎（復）になり、
          放デイの送迎は付きません。お迎え＝朝の開始時刻（事業所到着はその10分後）、
          送り＝あとの日中一時の終了時刻に出発します
        </p>
      ) : (
        <p className="mt-1.5 text-[11px] text-gray-400">
          承認すると、この利用時間から送迎の時刻が入ります。
          お迎え（学校など到着＝送迎時間）＝この開始時刻、利用開始（事業所到着）＝その10分後。
          送り＝この終了時刻に出発し、その10分後に到着になります
        </p>
      )}
    </div>
  )
}

/** 連絡1件分のカード */
function ContactCard({
  contact: c,
  approval,
  current,
  planned,
  applied,
  handling,
  today,
  reviewing,
  assignment,
  english,
  jihatsu,
  places,
  onAssignmentChange,
  onReviewed,
  onApproval,
  switchTime,
  hint,
}: {
  contact: Contact
  approval: ApprovalStatus
  /** いまその日に入っている予定。無ければ undefined（新しい申し込み） */
  current: CurrentPlan | undefined
  /** 出席管理にいま入っている割り振り。希望の時刻から元に戻すときに使う */
  planned: ServiceAssignment | undefined
  /** 予定へ反映済みか */
  applied: boolean
  /** キャンセル連絡をどう処理したか。null＝未処理 */
  handling: AbsentHandling | null
  today: string
  reviewing: boolean
  /** 施設が決めるサービス区分と時間 */
  assignment: ServiceAssignment
  /** 英会話に所属する児童のときだけ渡す */
  english: EnglishUnitChoice | undefined
  /** 児発の児童か。区分の「放デイ」を「児発」と出す */
  jihatsu: boolean
  /** 送迎の場所を名前で出すための選択肢 */
  places: ChildTransportPlaces | undefined
  onAssignmentChange: (next: ServiceAssignment) => void
  onReviewed: (id: string, handling: AbsentHandling, absenceReason?: string) => void
  onApproval: (id: string, next: ApprovalStatus) => void
  switchTime?: string
  hint?: string
}) {
  const editable = needsApproval(c) && approval === 'pending'
  // 「欠席として記録」で出席管理に入る欠席理由。保護者のメモを初期値にする
  const [absenceReason, setAbsenceReason] = useState(c.note ?? '')
  const assignmentError = validateAssignment(assignment)
  const change = planChange(c, current)
  return (
    <div className="rounded-xl px-4 py-3 shadow-sm border bg-amber-50 border-amber-200 flex items-start gap-3">
      <div className="mt-0.5">
        {c.status === 'attending' ? (
          <CheckCircle2 className="h-5 w-5 text-green-500" />
        ) : (
          <XCircle className="h-5 w-5 text-red-400" />
        )}
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-semibold text-gray-900 text-sm">
            {c.children?.name ?? '不明'}
          </span>
          {/* 区分は施設が決めたもの。まだ決めていない連絡は「区分未定」と出す */}
          <span
            className={`text-xs px-2 py-0.5 rounded-full font-medium ${
              c.status !== 'attending'
                ? 'bg-red-100 text-red-600'
                : editable
                  ? 'bg-gray-100 text-gray-500'
                  : SERVICE_ASSIGNMENT_BADGE[assignment.serviceType]
            }`}
          >
            {c.status !== 'attending'
              ? 'キャンセル'
              : editable
                ? '区分未定'
                : assignmentLabel(assignment, english, jihatsu)}
          </span>
          {hasTransport(c) && (
            <span className="flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 font-medium">
              <Car className="h-3 w-3" />
              {TRANSPORT_LABELS[c.transport_type]}
            </span>
          )}
          {/* すでに予定が入っている日の連絡は、新しい申し込みと区別して出す */}
          {change?.changed && (
            <span className="flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-amber-500 text-white font-bold">
              <Pencil className="h-3 w-3" />
              予定の変更
            </span>
          )}
          {change && !change.changed && (
            <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-500 font-medium">
              予定どおり
            </span>
          )}
          {/* 承認状態（利用の連絡のみ） */}
          {needsApproval(c) && approval !== 'pending' && (
            <span
              className={`flex items-center gap-1 text-xs px-2 py-0.5 rounded-full font-bold ${
                approval === 'approved'
                  ? 'bg-emerald-600 text-white'
                  : 'bg-gray-500 text-white'
              }`}
            >
              {approval === 'approved' ? (
                <><ThumbsUp className="h-3 w-3" />承認済み</>
              ) : (
                <><ThumbsDown className="h-3 w-3" />非承認</>
              )}
            </span>
          )}
          {/* 承認・確認によって実際の予定へ入ったことを示す */}
          {applied && (
            <span className="flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 font-medium">
              <CalendarCheck className="h-3 w-3" />
              {c.status === 'attending'
                ? '予定に反映済み'
                : HANDLING_DONE_LABELS[handling ?? 'absent']}
            </span>
          )}
        </div>

        {/* 保護者が希望した利用時間・送迎時間 */}
        {c.status === 'attending' && (
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-1">
            {(fmtTime(c.service_start_time) || fmtTime(c.service_end_time)) && (
              <span className="flex items-center gap-1 text-xs text-gray-500">
                <Clock className="h-3 w-3 text-indigo-400" />
                希望 {fmtTime(c.service_start_time) ?? '—'}〜{fmtTime(c.service_end_time) ?? '—'}
              </span>
            )}
            {/* 保護者が指定した迎えに行く場所・送り届ける場所 */}
            {(c.transport_type === 'pickup_only' || c.transport_type === 'both') && (
              <span className="text-xs text-gray-500">
                迎え {placeLabel(places?.places ?? [], toPlaceValue(c.pickup_location_type, c.pickup_address_id))}
              </span>
            )}
            {(c.transport_type === 'dropoff_only' || c.transport_type === 'both') && (
              <span className="text-xs text-gray-500">
                送り {placeLabel(places?.places ?? [], toPlaceValue(c.dropoff_location_type, c.dropoff_address_id))}
              </span>
            )}
          </div>
        )}

        {/* どこが変わるのかを、承認する前に見えるところへ出す */}
        {change?.changed && (
          <div className="mt-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5">
            <p className="text-[11px] text-amber-900">
              いまの予定 <strong>{describePlan(change.current)}</strong>
              <span className="mx-1">→</span>
              ご希望{' '}
              <strong>
                {describePlan({
                  serviceStartTime: fmtTime(c.service_start_time),
                  serviceEndTime: fmtTime(c.service_end_time),
                  transportType: c.transport_type,
                })}
              </strong>
            </p>
          </div>
        )}

        {c.note && (
          <p className="text-xs text-gray-500 mt-1 line-clamp-2">{c.note}</p>
        )}

        {/* キャンセルの処理はどちらを選ぶかで請求が変わる。判断の材料をその場に出す */}
        {c.status !== 'attending' && !applied && (
          <p className="mt-1.5 text-[11px] text-gray-500">
            前日・当日の急なお休みは<strong>欠席として記録</strong>（欠席時対応加算の対象になり得ます）、
            それより前のキャンセルは<strong>予定から削除</strong>が原則です。
          </p>
        )}

        {/* 欠席理由。「欠席として記録」を押すと出席管理の欠席理由に入る */}
        {c.status !== 'attending' && !applied && (
          <div className="mt-2 space-y-1">
            <label className="block text-[11px] font-medium text-red-600">
              欠席理由（「欠席として記録」で出席管理に入ります）
            </label>
            <input
              type="text"
              value={absenceReason}
              onChange={(e) => setAbsenceReason(e.target.value)}
              placeholder="例：発熱のため"
              className="w-full rounded-md border border-gray-200 bg-white px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-red-200"
            />
            <div className="flex flex-wrap gap-1">
              {ABSENCE_REASON_PRESETS.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setAbsenceReason(p)}
                  className={`px-2 py-0.5 rounded-full text-xs border transition-colors ${
                    absenceReason === p
                      ? 'bg-red-500 border-red-500 text-white'
                      : 'bg-white border-gray-200 text-gray-600 hover:bg-red-50 hover:text-red-700'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 承認前は区分を決める欄、承認後は決まった内容を出す */}
        {editable ? (
          <>
            <AssignmentEditor
              contact={c}
              value={assignment}
              english={english}
              jihatsu={jihatsu}
              switchTime={switchTime}
              hint={hint}
              onChange={onAssignmentChange}
            />
            {/* 予定の変更は、ご希望の時刻が最初から入っている（withRequestedTimes）。
                希望を受けずにいまの時間のまま承認したいときは1タップで戻せるようにする */}
            {change?.changed && (() => {
              const requested = withRequestedTimes(c, assignment, switchTime)
              const usingRequested = sameTimes(assignment, requested)
              // ご希望を当てはめて区分が変わった（両方 → 放デイだけ など）ときも、いまの予定へ戻せるようにする
              const fromPlanned = planned ? withRequestedTimes(c, planned, switchTime) : undefined
              const keep =
                planned &&
                (planned.serviceType === assignment.serviceType ||
                  (fromPlanned && fromPlanned.serviceType === assignment.serviceType && sameTimes(fromPlanned, assignment)))
                  ? planned
                  : undefined
              // 放デイ＋日中一時で、いまの切り替え時刻がご希望の時間の外にある日は
              // 自動では分けられない。黙っているとそのまま承認されてしまうので知らせる
              if (assignment.serviceType === 'both' && keep && sameTimes(keep, requested)) {
                return (
                  <p className="mt-1.5 text-[11px] text-amber-700">
                    ご希望の時間（{fmtTime(c.service_start_time) ?? '—'}〜{fmtTime(c.service_end_time) ?? '—'}）は自動で割り振れません。{jihatsu ? '児発' : '放デイ'}と日中一時の時刻を入れ直してから承認してください
                  </p>
                )
              }
              if (usingRequested && (!keep || sameTimes(keep, requested))) return null
              return (
                <button
                  onClick={() =>
                    onAssignmentChange(usingRequested && keep ? { ...assignment, ...keep, unitId: assignment.unitId } : requested)
                  }
                  title={
                    usingRequested
                      ? 'ご希望ではなく、いま出席管理に入っている時刻のまま承認します'
                      : '保護者が希望した時刻を入れます（お迎えがある日は、承認時に10分後が利用開始になります）'
                  }
                  className="mt-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-100"
                >
                  {usingRequested ? 'いまの予定の時間に戻す' : 'ご希望の時間を割り振りに入れる'}
                </button>
              )
            })()}
          </>
        ) : (
          needsApproval(c) &&
          approval === 'approved' && (
            <p className="mt-1 text-xs text-gray-500">{assignmentSummary(assignment, english, jihatsu)}</p>
          )
        )}
      </div>
      <div className="shrink-0 flex flex-col items-end gap-1.5">
        <p className="text-xs text-gray-400 mt-0.5">
          {new Date(c.reported_at).toLocaleString('ja-JP', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })}{' '}
          受信
        </p>
        {/* 利用の連絡：承認する / 承認しない。お休み：確認するのみ */}
        {needsApproval(c) ? (
          approval === 'pending' ? (
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => onApproval(c.id, 'approved')}
                disabled={reviewing || assignmentError !== null}
                title={assignmentError ?? undefined}
                className="rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                承認する
              </button>
              <button
                onClick={() => onApproval(c.id, 'rejected')}
                disabled={reviewing}
                className="rounded-lg border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-600 hover:bg-gray-50 disabled:opacity-50"
              >
                承認しない
              </button>
            </div>
          ) : (
            <button
              onClick={() => onApproval(c.id, 'pending')}
              disabled={reviewing}
              className="text-xs text-gray-400 underline hover:text-gray-600 disabled:opacity-50"
            >
              取り消す
            </button>
          )
        ) : applied ? (
          // キャンセルは反映済みになったら押し直せないようにする（二重に処理しない）
          <span className="text-xs text-gray-400">反映済み</span>
        ) : (
          // 欠席として残すか、予定ごと消すかを1件ずつ選ぶ。
          // おすすめは日付から決まるが、決めるのはスタッフなので両方押せるままにする
          <div className="flex flex-col items-end gap-1">
            {(['absent', 'delete'] as AbsentHandling[]).map((h) => {
              const recommended = recommendedHandling(c.date, today) === h
              return (
                <button
                  key={h}
                  onClick={() => onReviewed(c.id, h, h === 'absent' ? absenceReason : undefined)}
                  disabled={reviewing}
                  className={`flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium disabled:opacity-50 ${
                    recommended
                      ? 'bg-gray-700 text-white hover:bg-gray-800'
                      : 'border border-gray-300 bg-white text-gray-600 hover:bg-gray-50'
                  }`}
                >
                  {HANDLING_LABELS[h]}
                  {recommended && (
                    <span className="rounded bg-white/20 px-1 text-[10px] font-bold">おすすめ</span>
                  )}
                </button>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

export function ParentContactsBoard({
  unconfirmedContacts,
  initialAssignments,
  transportPlaces,
  currentPlans,
  englishChoices,
  jihatsuChildIds = [],
  canEdit = true,
  unappliedContacts = [],
  switchTimes = {},
  usualAssignments = {},
  usualHints = {},
}: Props) {
  const router = useRouter()
  const [, startTransition] = useTransition()
  // 処理した行をその場で反映する（再取得を待たずベルバッジと揃える）
  const [handledIds, setHandledIds] = useState<Set<string>>(new Set())
  const [approvalOverrides, setApprovalOverrides] = useState<Record<string, ApprovalStatus>>({})
  // 施設が決めたサービス区分と時間。承認するまでは画面の中だけに持つ
  const [assignments, setAssignments] = useState<Record<string, ServiceAssignment>>({})
  // 予定へ反映できたかをその場で反映する（再取得を待たずバッジを出す）
  const [appliedOverrides, setAppliedOverrides] = useState<Record<string, boolean>>({})
  // キャンセルをどちらで処理したか。押した直後からバッジに出す
  const [handlingOverrides, setHandlingOverrides] = useState<Record<string, AbsentHandling>>({})
  // まとめて届いた連絡の割り振り。1枚のカードで決めて、日数ぶんに同じものを当てる
  const [groupAssignments, setGroupAssignments] = useState<Record<string, ServiceAssignment>>({})
  // 処理した連絡の送迎の場所。承認するとサーバーの未確認一覧から消えるため、
  // 選択肢も一緒に消えてしまう。控えておかないと「祖父母宅」が
  // ただの「登録住所」に見えてしまい、送り先を読み違える
  const [placeCache, setPlaceCache] = useState<Record<string, ChildTransportPlaces>>({})
  // 反映できなかった連絡の理由（ユニット未設定・予定が無い日のお休みなど）
  const [warnings, setWarnings] = useState<string[]>([])
  const [reviewing, setReviewing] = useState(false)

  // この画面で処理した連絡。サーバー側では未確認から外れるが、
  // 「取り消す」を押せるようこの画面を開いているあいだは残しておく。
  // （残さないと承認した瞬間にカードが消え、押し間違いを戻せなくなる）
  const [handledContacts, setHandledContacts] = useState<Contact[]>([])

  const today = getTodayJST()
  const approvalOf = (c: Contact): ApprovalStatus => approvalOverrides[c.id] ?? c.approval_status
  const appliedOf = (c: Contact): boolean => appliedOverrides[c.id] ?? c.applied_at !== null
  const handlingOf = (c: Contact): AbsentHandling | null =>
    handlingOverrides[c.id] ?? c.absent_handling
  // 初期値は「その日の出席記録に入っている予定」→「保存済みの割り振り」→
  // 「保護者の希望時間をそのまま放デイとして」の順に決める。
  // ただし予定の変更（時間・送迎がいまと違う連絡）は、区分はいまの予定のまま、
  // 時刻だけご希望にする。いまの時刻のままだと、そのまま承認して希望が消える
  //
  // 英会話の児童は、教室を選んでいなければ自動で入る教室を初期値にする
  // （英会話に入る日は最初から「英会話」が選ばれた状態で出る）
  const assignmentOf = (c: Contact): ServiceAssignment => {
    const planned = initialAssignments[c.id]
    const initial =
      planned && planChange(c, currentPlans[c.id])?.changed
        ? withRequestedTimes(c, planned, switchTimes[c.id])
        : planned
    const a = assignments[c.id] ?? initial ?? usualAssignments[c.id] ?? resolveAssignment(c)
    const english = englishChoices[c.child_id]
    if (!english || a.unitId !== undefined) return a
    return { ...a, unitId: english.defaultUnitIds[c.id] ?? english.englishUnitId }
  }
  // 承認待ちに戻した行は再び未処理として扱う
  const isPending = (c: Contact) =>
    approvalOverrides[c.id] === 'pending' || !handledIds.has(c.id)

  const placesFor = (childId: string): ChildTransportPlaces | undefined =>
    transportPlaces.find((p) => p.childId === childId) ?? placeCache[childId]

  const remember = (ids: string[]) => {
    const targets = unconfirmedContacts.filter((c) => ids.includes(c.id))
    setHandledContacts((prev) => [
      ...prev,
      ...targets.filter((t) => !prev.some((p) => p.id === t.id)),
    ])
    setPlaceCache((prev) => {
      const next = { ...prev }
      for (const t of targets) {
        const own = transportPlaces.find((p) => p.childId === t.child_id)
        if (own) next[t.child_id] = own
      }
      return next
    })
  }

  // 未確認の連絡＋この画面で処理したもの。日付順に並べ直す
  const visible = [
    ...unconfirmedContacts,
    ...handledContacts.filter((h) => !unconfirmedContacts.some((u) => u.id === h.id)),
  ].sort((a, b) => a.date.localeCompare(b.date))
  const pending = visible.filter(isPending)

  // 同じ内容で複数の日に届いた連絡は、1枚にまとめて承認できるようにする。
  // 保護者が「まとめて申し込む」で送ると日数ぶんのカードが並ぶため
  //
  // いま入っている予定の変更（時間が違う日）はまとめない。
  // 何がどう変わるのかを1件ずつ見てもらう必要があるため。
  const groups = (() => {
    const byKey = new Map<string, Contact[]>()
    const groupable = pending
      .filter(needsApproval)
      .filter((c) => !planChange(c, currentPlans[c.id])?.changed)
    for (const c of groupable) {
      const key = contentKey(c)
      byKey.set(key, [...(byKey.get(key) ?? []), c])
    }
    return [...byKey.entries()]
      .filter(([, list]) => list.length > 1)
      .map(([key, list]) => ({ key, contacts: [...list].sort((a, b) => a.date.localeCompare(b.date)) }))
      .sort((a, b) => a.contacts[0].date.localeCompare(b.contacts[0].date))
  })()
  const groupedIds = new Set(groups.flatMap((g) => g.contacts.map((c) => c.id)))
  const groupAssignmentOf = (g: { key: string; contacts: Contact[] }): ServiceAssignment =>
    groupAssignments[g.key] ?? assignmentOf(g.contacts[0])

  // 日付ごとにまとめる（まとめカードに出している分は除く）
  const pendingByDate = new Map<string, Contact[]>()
  for (const c of visible) {
    if (groupedIds.has(c.id)) continue
    const arr = pendingByDate.get(c.date) ?? []
    arr.push(c)
    pendingByDate.set(c.date, arr)
  }

  /** まとめて届いた連絡を、同じ割り振りで一度に承認する／しない */
  async function setGroupApproval(
    g: { key: string; contacts: Contact[] },
    next: ApprovalStatus
  ) {
    if (!canEdit) return
    const assignment = groupAssignmentOf(g)
    if (next === 'approved') {
      const invalid = validateAssignment(assignment)
      if (invalid) {
        const name = g.contacts[0].children?.name ?? '不明'
        setWarnings((prev) => [...new Set([...prev, `${name}さん ${g.contacts.length}日分：${invalid}`])])
        return
      }
    }
    for (const c of g.contacts) {
      await setApproval(c.id, next, next === 'approved' ? assignment : undefined)
    }
  }

  /**
   * キャンセルの連絡を処理する。
   * handling で「欠席として記録」か「予定から削除」かを選ぶ。
   */
  async function markReviewed(ids: string[], handling: AbsentHandling, absenceReason?: string) {
    if (!canEdit || ids.length === 0) return
    // 「予定から削除」は元に戻せない。欠席として残すか消すかで欠席時対応加算も変わるので1回聞く（カード6）
    if (handling === 'delete') {
      const targets = visible.filter((c) => ids.includes(c.id))
      const what = targets.map((c) => `${c.children?.name ?? '不明'}さん ${formatDateLabel(c.date)}`).join('、')
      const ok = window.confirm(
        `${what || `${ids.length}件`}の予定と出欠の記録を消します。元に戻せません。\n` +
        '欠席として残す場合は「欠席として記録」を選んでください。\n\n予定から削除しますか？'
      )
      if (!ok) return
    }
    setReviewing(true)
    const res = await fetch('/api/parent-contacts/reviewed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, handling, absenceReason }),
    })
    const json = (await res.json().catch(() => ({}))) as {
      warnings?: string[]
      results?: { id: string; applied: boolean; handling?: AbsentHandling }[]
    }
    // 反映できなかった分（もともと予定が無い日など）だけ理由を出す
    const failed = json.warnings ?? []
    if (failed.length > 0) setWarnings((prev) => [...new Set([...prev, ...failed])])
    // 反映できたかは連絡ごとに違う。まとめて確認したときに
    // 1件失敗しただけで全件が未反映に見えないよう、件ごとの結果で更新する
    setAppliedOverrides((prev) => {
      const next = { ...prev }
      for (const r of json.results ?? []) next[r.id] = r.applied
      return next
    })
    setHandlingOverrides((prev) => {
      const next = { ...prev }
      for (const r of json.results ?? []) {
        if (r.applied) next[r.id] = r.handling ?? handling
      }
      return next
    })
    remember(ids)
    setHandledIds((prev) => new Set([...prev, ...ids]))
    setReviewing(false)
    startTransition(() => router.refresh())
  }

  /**
   * 承認ずみなのに予定へ反映できなかった連絡を、もう一度反映する。
   * 承認したときの割り振り（連絡に保存ずみ）を使う。
   */
  async function retryApply(id: string) {
    if (!canEdit) return
    setReviewing(true)
    const res = await fetch('/api/parent-contacts/approval', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, approvalStatus: 'approved' }),
    })
    const json = (await res.json().catch(() => ({}))) as { warning?: string; error?: string }
    const problem = json.warning ?? json.error
    if (problem) setWarnings((prev) => [...new Set([...prev, problem])])
    setReviewing(false)
    startTransition(() => router.refresh())
  }

  /**
   * 1件の連絡の承認状態を変える。
   * forced は、まとめて承認するときに全日へ同じ割り振りを当てるために使う
   * （state の反映を待たずに確実に同じ内容を送るため）。
   */
  async function setApproval(
    id: string,
    next: ApprovalStatus,
    forced?: ServiceAssignment
  ) {
    if (!canEdit) return
    const target = visible.find((c) => c.id === id)

    // 承認する利用連絡には、施設が決めた区分と時間を必ず添える。
    // 中途半端な割り振り（両方使う日なのに片方の時間しか無いなど）のまま
    // 予定に入れると、出席管理も請求もどちらのサービスか判断できなくなる
    let assignment: ServiceAssignment | undefined
    if (next === 'approved' && target && needsApproval(target)) {
      assignment = forced ?? assignmentOf(target)
      const invalid = validateAssignment(assignment)
      if (invalid) {
        const name = target.children?.name ?? '不明'
        setWarnings((prev) => [
          ...new Set([...prev, `${name}さん ${formatDateLabel(target.date)}：${invalid}`]),
        ])
        return
      }
      // ご希望と違う時間で承認するときは、押す前に1回だけ聞く（2026-11-22 幡野奏向くん 11/23：
      // ご希望 10:00〜16:00 が、いまの予定の 15:10〜 のまま承認された）。
      // まとめて承認（forced）は、まとめる前の確認で済ませる
      if (!forced && assignmentDiffersFromRequest(target, assignment)) {
        const name = target.children?.name ?? '不明'
        const wish = `${fmtTime(target.service_start_time) ?? '—'}〜${fmtTime(target.service_end_time) ?? '—'}`
        const ok = window.confirm(
          `${name}さん ${formatDateLabel(target.date)}\n\n` +
          `ご希望は ${wish} ですが、承認する時間は「${describeAssignment(assignment)}」です。\n` +
          `ご希望の時間は予定に入りません。このまま承認しますか？`
        )
        if (!ok) return
      }
    }

    setReviewing(true)
    const res = await fetch('/api/parent-contacts/approval', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, approvalStatus: next, assignment }),
    })
    const json = (await res.json().catch(() => ({}))) as { warning?: string; error?: string }
    const problem = json.warning ?? json.error
    if (problem) setWarnings((prev) => [...new Set([...prev, problem])])
    if (json.error) {
      setReviewing(false)
      return
    }
    setAppliedOverrides((prev) => ({
      ...prev,
      [id]: next === 'approved' && !json.warning,
    }))
    if (assignment) setAssignments((prev) => ({ ...prev, [id]: assignment! }))
    remember([id])
    setApprovalOverrides((prev) => ({ ...prev, [id]: next }))
    setHandledIds((prev) => {
      const nextSet = new Set(prev)
      if (next === 'pending') nextSet.delete(id)
      else nextSet.add(id)
      return nextSet
    })
    setReviewing(false)
    startTransition(() => router.refresh())
  }

  /**
   * 「利用の連絡をすべて承認する」。
   *
   * キャンセルの連絡は含めない。欠席として残すか予定ごと消すかで国保連請求が
   * 変わるため、まとめ処理で決め打ちにせず1件ずつ選んでもらう。
   */
  async function reviewAll(list: Contact[]) {
    const targets = list.filter(needsApproval)
    // いつもと区分が違う連絡と、いまの予定を変える連絡は、まとめて押す前に名前を見せる（カード2）
    const attention = targets.filter((c) => {
      const usual = usualAssignments[c.id] ?? initialAssignments[c.id]
      const kindDiffers = !!usual && usual.serviceType !== assignmentOf(c).serviceType
      return kindDiffers || !!planChange(c, currentPlans[c.id])?.changed
    })
    if (attention.length > 0) {
      const names = attention
        .map((c) => `・${c.children?.name ?? '不明'}さん ${formatDateLabel(c.date)}`)
        .join('\n')
      const ok = window.confirm(
        `${targets.length}件を承認します。このうち${attention.length}件は、いつもと区分が違うか、いまの予定を変える連絡です。\n` +
        `${names}\n\n中身を確かめてから承認するのがおすすめです。このまま全部を承認しますか？`
      )
      if (!ok) return
    }
    for (const c of targets) await setApproval(c.id, 'approved')
  }

  return (
    // 閲覧のみのときは、承認・処理のボタンと割り振りの入力欄をまとめて押せなくする
    <fieldset disabled={!canEdit} className="contents">
    <div className="max-w-3xl mx-auto space-y-5">
      {!canEdit && (
        <p className="text-xs text-gray-500 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
          利用連絡は閲覧のみです。承認・承認しない・欠席として記録・予定から削除はできません。
        </p>
      )}
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-bold text-gray-900">保護者からの利用連絡</h1>
          <Link
            href="/parent-contacts/history"
            className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 bg-white px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
          >
            <History className="h-4 w-4" />
            承認の履歴
          </Link>
        </div>
        <p className="text-xs text-gray-500 mt-1">
          保護者が送るのは「利用したい時間」と「送迎の希望」だけです。
          放デイ（児発の子は「児発」）・日中一時のどちらでお預かりするかは、承認するときにここで決めてください
          （英会話の子は「英会話」を選ぶと英会話の予定に入ります）。
          送迎の時刻は聞いていません（承認した利用時間から決まります）。行き先・帰り先だけ保護者が選びます。
          承認した利用連絡はそのまま利用状況・出席管理の利用予定になります。
          同じ内容でまとめて届いた連絡は1枚のカードにまとめています（承認も1回で済みます）。
          すでに予定が入っている日の連絡には「予定の変更」と出ます。
          変更後の時間で予定を更新する場合は「ご希望の時間を割り振りに入れる」を押してから承認してください。
          保護者は前日までなら予定をキャンセルできます。届いたキャンセルは
          「欠席として記録」するか「予定から削除」するかをここで選んでください
          （当日のお休みは従来どおり施設が電話で受けます）。
        </p>
      </div>

      {/* 承認したのに予定へ反映できなかった連絡。画面を閉じても、直すまで出し続ける */}
      {unappliedContacts.length > 0 && (
        <div className="rounded-xl border-2 border-red-300 bg-red-50 px-4 py-3" role="alert">
          <p className="flex items-center gap-1.5 text-sm font-bold text-red-800">
            <AlertTriangle className="h-4 w-4" />
            承認したのに、予定に入っていない連絡が {unappliedContacts.length} 件あります
          </p>
          <ul className="mt-2 space-y-1.5">
            {unappliedContacts.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-red-800">
                <span className="font-bold whitespace-nowrap">
                  {formatDateLabel(u.date)} {u.childName}さん
                </span>
                <span className="text-xs text-red-700">{u.error}</span>
                {canEdit && (
                  <button
                    onClick={() => retryApply(u.id)}
                    disabled={reviewing}
                    className="rounded-md border border-red-300 bg-white px-2 py-0.5 text-xs font-bold text-red-700 hover:bg-red-100 disabled:opacity-50"
                  >
                    もう一度反映する
                  </button>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-xs text-red-700">
            「もう一度反映する」で直らないときは、利用状況ページ・出席管理でその日の予定を直してください。
            反映できると、この表示は消えます。
          </p>
        </div>
      )}

      {/* 予定へ反映できなかったものだけ理由を出す（承認の記録そのものは残っている） */}
      {warnings.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <p className="flex items-center gap-1.5 text-sm font-bold text-amber-800">
              <AlertTriangle className="h-4 w-4" />
              予定に反映できなかった連絡があります
            </p>
            <button
              onClick={() => setWarnings([])}
              className="text-xs text-amber-700 underline hover:text-amber-900"
            >
              閉じる
            </button>
          </div>
          <ul className="mt-1.5 space-y-0.5 list-disc list-inside">
            {warnings.map((w) => (
              <li key={w} className="text-xs text-amber-700">{w}</li>
            ))}
          </ul>
          <p className="mt-1.5 text-xs text-amber-600">
            該当分は利用状況ページから手動で予定を追加してください。承認の記録は残っています。
          </p>
        </div>
      )}

      <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
        <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-3 border-b border-gray-100 bg-amber-50/60">
          <div className="flex items-center gap-2">
            <BellRing className="h-4 w-4 text-amber-500" />
            <p className="text-sm font-bold text-gray-900">
              未確認の連絡
              {pending.length > 0 && (
                <span className="ml-1.5 rounded-full bg-red-500 px-2 py-0.5 text-[11px] font-bold text-white">
                  {pending.length}
                </span>
              )}
            </p>
            {/* 処理した連絡もこの画面を閉じるまでは残す（取り消せるように） */}
            {pending.length === 0 && visible.length > 0 && (
              <span className="text-xs text-gray-400">すべて処理しました</span>
            )}
          </div>
          {pending.some(needsApproval) && (
            <div className="flex items-center gap-2">
              {pending.some((c) => !needsApproval(c)) && (
                <span className="text-[11px] text-gray-500">
                  キャンセルは1件ずつお選びください
                </span>
              )}
              <button
                onClick={() => reviewAll(pending)}
                disabled={reviewing}
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
              >
                {reviewing ? '処理中...' : '利用の連絡をすべて承認する'}
              </button>
            </div>
          )}
        </div>

        {/* まとめて届いた連絡。日付だけが違う連絡を1枚にして、割り振りと承認を1回で済ませる */}
        {groups.length > 0 && (
          <div className="border-b border-gray-100 bg-indigo-50/40 px-4 py-3 space-y-2">
            <div className="flex items-center gap-2">
              <CalendarRange className="h-4 w-4 text-indigo-500" />
              <span className="text-sm font-bold text-gray-900">まとめて届いた連絡</span>
              <span className="text-xs text-gray-400">
                同じ内容の日をまとめています。承認は1回で済みます
              </span>
            </div>
            {groups.map((g) => {
              const c = g.contacts[0]
              const assignment = groupAssignmentOf(g)
              const invalid = validateAssignment(assignment)
              const places = placesFor(c.child_id)
              return (
                <div key={g.key} className="rounded-xl border border-indigo-200 bg-white px-4 py-3">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-gray-900 text-sm">
                      {c.children?.name ?? '不明'}
                    </span>
                    <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-xs font-bold text-white">
                      {g.contacts.length}日分
                    </span>
                    {hasTransport(c) && (
                      <span className="flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 font-medium">
                        <Car className="h-3 w-3" />
                        {TRANSPORT_LABELS[c.transport_type]}
                      </span>
                    )}
                    {(fmtTime(c.service_start_time) || fmtTime(c.service_end_time)) && (
                      <span className="flex items-center gap-1 text-xs text-gray-500">
                        <Clock className="h-3 w-3 text-indigo-400" />
                        希望 {fmtTime(c.service_start_time) ?? '—'}〜{fmtTime(c.service_end_time) ?? '—'}
                      </span>
                    )}
                    {(c.transport_type === 'pickup_only' || c.transport_type === 'both') && (
                      <span className="text-xs text-gray-500">
                        迎え {placeLabel(places?.places ?? [], toPlaceValue(c.pickup_location_type, c.pickup_address_id))}
                      </span>
                    )}
                    {(c.transport_type === 'dropoff_only' || c.transport_type === 'both') && (
                      <span className="text-xs text-gray-500">
                        送り {placeLabel(places?.places ?? [], toPlaceValue(c.dropoff_location_type, c.dropoff_address_id))}
                      </span>
                    )}
                  </div>

                  {/* どの日が含まれているか。ここで日を外すことはできないので、
                      違う扱いにしたい日は承認したあとに利用状況ページで直す */}
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {g.contacts.map((gc) => (
                      <span
                        key={gc.id}
                        className="rounded-md bg-gray-100 px-1.5 py-0.5 text-[11px] text-gray-600"
                      >
                        {formatDateLabel(gc.date)}
                      </span>
                    ))}
                  </div>

                  {c.note && <p className="text-xs text-gray-500 mt-1">{c.note}</p>}

                  <AssignmentEditor
                    contact={c}
                    value={assignment}
                    english={englishChoices[c.child_id]}
                    jihatsu={jihatsuChildIds.includes(c.child_id)}
                    switchTime={switchTimes[c.id]}
                    onChange={(next) => setGroupAssignments((prev) => ({ ...prev, [g.key]: next }))}
                  />

                  <div className="mt-2 flex items-center justify-end gap-1.5">
                    <button
                      onClick={() => setGroupApproval(g, 'approved')}
                      disabled={reviewing || invalid !== null}
                      title={invalid ?? undefined}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {g.contacts.length}日分をまとめて承認
                    </button>
                    <button
                      onClick={() => setGroupApproval(g, 'rejected')}
                      disabled={reviewing}
                      className="rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-50 disabled:opacity-50"
                    >
                      承認しない
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {visible.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-gray-400">
            未確認の連絡はありません
          </p>
        ) : (
          <div className="divide-y divide-gray-100">
            {[...pendingByDate.entries()].map(([d, dayContacts]) => {
              const rel = relativeLabel(d, today)
              return (
                <div key={d} className="px-4 py-3">
                  {/* 日付ヘッダー */}
                  <div className="flex items-center gap-2 mb-2">
                    <CalendarDays className="h-4 w-4 text-indigo-500" />
                    <span className="text-sm font-bold text-gray-900">
                      {formatDateLabel(d)}
                    </span>
                    {rel && (
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded-full font-bold ${
                          rel === '今日'
                            ? 'bg-indigo-600 text-white'
                            : rel === '明日'
                              ? 'bg-indigo-100 text-indigo-700'
                              : 'bg-gray-200 text-gray-500'
                        }`}
                      >
                        {rel}
                      </span>
                    )}
                    <span className="text-xs text-gray-400">{dayContacts.length}件</span>
                  </div>
                  <div className="space-y-2">
                    {dayContacts.map((c) => (
                      <ContactCard
                        key={c.id}
                        contact={c}
                        approval={approvalOf(c)}
                        current={currentPlans[c.id]}
                        planned={initialAssignments[c.id]}
                        applied={appliedOf(c)}
                        handling={handlingOf(c)}
                        today={today}
                        reviewing={reviewing}
                        assignment={assignmentOf(c)}
                        english={englishChoices[c.child_id]}
                        jihatsu={jihatsuChildIds.includes(c.child_id)}
                        places={placesFor(c.child_id)}
                        onAssignmentChange={(next) =>
                          setAssignments((prev) => ({ ...prev, [c.id]: next }))
                        }
                        onReviewed={(id, handling, reason) => markReviewed([id], handling, reason)}
                        onApproval={setApproval}
                        switchTime={switchTimes[c.id]}
                        hint={assignments[c.id] ? undefined : usualHints[c.id]}
                      />
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      <p className="text-xs text-gray-400 text-center">
        処理済みの連絡は、児童ごとの詳細ページと利用スケジュールで確認できます。
        承認を「取り消す」と、この連絡で追加された予定も一緒に取り消されます
      </p>
    </div>
    </fieldset>
  )
}
