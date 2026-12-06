'use client'

import { cancelReservationsKeepingApproved, cancelResultNotice } from '@/lib/reservation-cancel-guard'
import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Plus, Trash2, Power, CalendarRange, Clock, Pencil, X, Check, CalendarDays, Repeat, Car, ChevronDown, RotateCcw } from 'lucide-react'
import { formatDate, getTodayJST } from '@/lib/utils'
import { refreshFutureDropoffLocations, refreshFuturePickupLocations } from '@/app/actions/transport-location'
import { PickupReviewDialog } from '@/components/children/pickup-review-dialog'
import type { PickupReviewItem, PickupSyncScope } from '@/lib/pickup-review'
import { isSchoolOffDay } from '@/lib/pickup-location'

type Unit = { id: string; name: string; service_type: string }
/** お迎え場所の変更1つ（前・後の場所と、変えた計画・曜日・日付） */
type PickupChange = {
  before: string | null | undefined
  after: string | null | undefined
  scope: PickupSyncScope
}
type Plan = {
  id: string
  name: string | null
  child_id: string
  unit_id: string
  day_of_week: number[]
  start_date: string
  end_date: string | null
  is_active: boolean
  pickup_time: string | null
  dropoff_time: string | null
  service_start_time: string | null
  service_end_time: string | null
  transport_type: string
  pickup_location_type: string
  dropoff_location_type: string
  daytime_support: boolean
  daytime_support_start_time: string | null
  daytime_support_end_time: string | null
  units: { name: string } | null
}
type DaySetting = {
  id: string
  plan_id: string
  day_of_week: number
  transport_type: string
  pickup_location_type: string
  dropoff_location_type: string
  pickup_time: string | null
  dropoff_time: string | null
  service_start_time: string | null
  service_end_time: string | null
}

type DateOverride = {
  id: string
  plan_id: string
  date: string
  transport_type: string
  pickup_location_type: string
  dropoff_location_type: string
  pickup_time: string | null
  dropoff_time: string | null
  service_start_time: string | null
  service_end_time: string | null
  is_cancelled: boolean
}

const DAY_LABELS = ['日', '月', '火', '水', '木', '金', '土']
const DAY_COLORS: Record<number, string> = {
  0: 'bg-red-100 text-red-700 border-red-300',
  1: 'bg-indigo-100 text-indigo-700 border-indigo-300',
  2: 'bg-indigo-100 text-indigo-700 border-indigo-300',
  3: 'bg-indigo-100 text-indigo-700 border-indigo-300',
  4: 'bg-indigo-100 text-indigo-700 border-indigo-300',
  5: 'bg-indigo-100 text-indigo-700 border-indigo-300',
  6: 'bg-blue-100 text-blue-700 border-blue-300',
}

const TRANSPORT_OPTIONS = [
  { value: 'none',         label: '送迎なし',      color: 'bg-gray-100 text-gray-600' },
  { value: 'pickup_only',  label: '行きのみ',      color: 'bg-indigo-100 text-indigo-700' },
  { value: 'dropoff_only', label: '帰りのみ',      color: 'bg-teal-100 text-teal-700' },
  { value: 'both',         label: '行き・帰り両方', color: 'bg-purple-100 text-purple-700' },
] as const

function formatTime(time: string | null): string {
  if (!time) return ''
  return time.slice(0, 5)
}

function transportLabel(type: string) {
  return TRANSPORT_OPTIONS.find((o) => o.value === type) ?? TRANSPORT_OPTIONS[3]
}

function TimeInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <input
      type="time"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-indigo-500"
    />
  )
}

/** start_date === end_date なら日付指定の一回のみ */
function isOneTime(plan: Plan): boolean {
  return !!plan.end_date && plan.start_date === plan.end_date
}

interface EditState {
  name: string
  unit_id: string
  mode: 'repeat' | 'once'
  day_of_week: number[]
  once_date: string
  start_date: string
  end_date: string
  no_end_date: boolean
  pickup_time: string
  dropoff_time: string
  service_start_time: string
  service_end_time: string
  transport_type: string
  pickup_location_type: string
  dropoff_location_type: string
  daytime_support: boolean
  daytime_support_start_time: string
  daytime_support_end_time: string
}

interface DayEditState {
  transport_type: string
  pickup_location_type: string
  dropoff_location_type: string
  pickup_time: string
  dropoff_time: string
  service_start_time: string
  service_end_time: string
}

interface DateOverrideEditState {
  transport_type: string
  pickup_location_type: string
  dropoff_location_type: string
  pickup_time: string
  dropoff_time: string
  service_start_time: string
  service_end_time: string
}

const PLAN_SELECT = 'id, name, unit_id, day_of_week, start_date, end_date, is_active, pickup_time, dropoff_time, service_start_time, service_end_time, transport_type, pickup_location_type, dropoff_location_type, daytime_support, daytime_support_start_time, daytime_support_end_time, units(name)'
const DAY_SELECT = 'id, plan_id, day_of_week, transport_type, pickup_location_type, dropoff_location_type, pickup_time, dropoff_time, service_start_time, service_end_time'
const OVERRIDE_SELECT = 'id, plan_id, date, transport_type, pickup_location_type, dropoff_location_type, pickup_time, dropoff_time, service_start_time, service_end_time, is_cancelled'

interface Props {
  childId: string
  childName: string
  childAddress: string | null
  schoolName: string | null
  units: Unit[]
  /** 児童が所属するユニット。新規計画のユニット初期値に使う */
  childUnitIds?: string[]
  initialPlans: Plan[]
  initialDaySettings: DaySetting[]
  initialDateOverrides: DateOverride[]
  defaultTransportType: string
  defaultPickupLocationType: string
  defaultDropoffLocationType: string
  /** false のときは閲覧のみ（システム管理者・サービス管理者以外） */
  canEdit?: boolean
}

export function ChildSchedulePlanner({
  childId, units, childUnitIds = [], initialPlans, initialDaySettings, initialDateOverrides,
  childAddress, schoolName,
  defaultTransportType, defaultPickupLocationType, defaultDropoffLocationType,
  canEdit = true,
}: Props) {
  const router = useRouter()
  const supabase = createClient()
  const [, startTransition] = useTransition()

  const [plans, setPlans] = useState<Plan[]>(initialPlans)
  const [daySettings, setDaySettings] = useState<DaySetting[]>(initialDaySettings)
  const [dateOverrides, setDateOverrides] = useState<DateOverride[]>(initialDateOverrides)

  const [openDateOverridePlanId, setOpenDateOverridePlanId] = useState<string | null>(null)
  const [editingDateOverrideId, setEditingDateOverrideId] = useState<string | null>(null)
  const [dateOverrideDate, setDateOverrideDate] = useState('')
  const [dateOverrideEditState, setDateOverrideEditState] = useState<DateOverrideEditState | null>(null)
  const [dateOverrideSaving, setDateOverrideSaving] = useState(false)

  const [showForm, setShowForm] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editState, setEditState] = useState<EditState | null>(null)
  const [editSaving, setEditSaving] = useState(false)

  const [openDayKey, setOpenDayKey] = useState<string | null>(null)
  const [dayEditState, setDayEditState] = useState<DayEditState | null>(null)
  const [daySaving, setDaySaving] = useState(false)

  // お迎え場所を変えたあと、変えるかどうかを選んでもらう送迎の日
  const [pickupReview, setPickupReview] = useState<PickupReviewItem[]>([])
  const [pickupNote, setPickupNote] = useState<string | null>(null)

  /**
   * お迎え場所を変えたら、作成ずみの先の日の送迎（送迎管理の行）もそろえる。
   * 送迎の行は作ったときの場所を持つため、そのままだと前の場所が残る。
   * 送迎管理で選んだ場所・保護者の利用連絡・特定日の上書き・土日祝の日は、
   * 一覧を出して変えるかどうかを選んでもらう。
   *
   * scope は変えた計画・曜日・日付。その範囲で場所が決まる日の行だけをそろえ、一覧に出す
   * （関係のない曜日に送迎管理で選び直した日を上書きしないため）。
   * 特定日の上書き（scope.date）だけを直したときは、ほかの日の指定・土日祝はたずねない。
   * 失敗しても利用スケジュールの保存は済んでいるので、ここでは止めない。
   */
  const syncPickupRows = async (changes: PickupChange[]) => {
    const todo = changes.filter((c) => c.before !== c.after)
    if (todo.length === 0) return
    try {
      let updated = 0
      const review = new Map<string, PickupReviewItem>()
      for (const c of todo) {
        const res = await refreshFuturePickupLocations(childId, {
          baseChanged: c.scope.date === undefined,
          from: c.before,
          scope: c.scope,
        })
        updated += res.updated
        for (const item of res.review) review.set(item.id, item)
      }
      if (updated > 0) {
        setPickupNote((prev) => `${prev ? `${prev} ` : ''}作成ずみの送迎 ${updated} 件のお迎え場所もそろえました。`)
      }
      if (review.size > 0) {
        setPickupReview([...review.values()].sort((a, b) => a.date.localeCompare(b.date)))
      }
    } catch {
      setPickupNote('送迎管理への反映に失敗しました。送迎管理の場所の選択から直してください。')
    }
  }

  /**
   * 送り先を変えたら、作成ずみの先の日の送りの行もそろえる（前の送り先のままの行だけ。
   * 確認の一覧は出さない）。2026-11-14 依頼主：利用スケジュールの「送り：学校」を送迎管理に効かせる。
   */
  const syncDropoffRows = async (changes: PickupChange[]) => {
    const todo = changes.filter((c) => c.before !== c.after)
    if (todo.length === 0) return
    try {
      let updated = 0
      for (const c of todo) {
        const res = await refreshFutureDropoffLocations(childId, { from: c.before, scope: c.scope })
        updated += res.updated
      }
      if (updated > 0) {
        setPickupNote((prev) => `${prev ? `${prev} ` : ''}作成ずみの送迎 ${updated} 件の送り先もそろえました。`)
      }
    } catch {
      setPickupNote('送迎管理の送り先への反映に失敗しました。送迎管理の場所の選択から直してください。')
    }
  }

  /** 特定日の上書きがないときの、その日の送り先（曜日別設定 → 計画）。土日・祝日の学校は自宅 */
  const baseDropoffOn = (plan: Plan | undefined, date: string) => {
    const dow = new Date(`${date}T00:00:00`).getDay()
    const type = (plan ? getDaySetting(plan.id, dow)?.dropoff_location_type : undefined) ?? plan?.dropoff_location_type
    return type === 'school' && isSchoolOffDay(date) ? 'home' : type
  }

  /**
   * 特定日の上書きがないときの、その日のお迎え場所（曜日別設定 → 計画）。
   * 土日・祝日は学校が休みなので、学校でも自宅（送迎を作るときの決め方と同じ）
   */
  const basePickupOn = (plan: Plan | undefined, date: string) => {
    const dow = new Date(`${date}T00:00:00`).getDay()
    const type = (plan ? getDaySetting(plan.id, dow)?.pickup_location_type : undefined) ?? plan?.pickup_location_type
    return type === 'school' && isSchoolOffDay(date) ? 'home' : type
  }

  const closePickupReview = (changed: number) => {
    setPickupReview([])
    if (changed > 0) {
      setPickupNote((prev) => `${prev ? `${prev} ` : ''}確認した日のうち ${changed} 件も変えました。`)
    }
  }

  // 新規追加フォーム状態
  const [planName, setPlanName] = useState('')
  const [addMode, setAddMode] = useState<'repeat' | 'once'>('repeat')
  const [selectedUnit, setSelectedUnit] = useState(
    // 一覧の先頭ではなく児童の所属ユニットを初期値にする（先頭固定だとプラスワン2の児童の計画がプラスワン1で作られる）
    () => (units.find((u) => childUnitIds.includes(u.id)) ?? units[0])?.id ?? '',
  )
  const [selectedDays, setSelectedDays] = useState<number[]>([1, 2, 3, 4, 5])
  const [onceDate, setOnceDate] = useState(() => getTodayJST())
  const [startDate, setStartDate] = useState(() => getTodayJST())
  const [endDate, setEndDate] = useState('')
  const [noEndDate, setNoEndDate] = useState(true)
  const [pickupTime, setPickupTime] = useState('')
  const [dropoffTime, setDropoffTime] = useState('')
  const [serviceStartTime, setServiceStartTime] = useState('')
  const [serviceEndTime, setServiceEndTime] = useState('')
  const [daytimeSupport, setDaytimeSupport] = useState(false)
  const [daytimeSupportStartTime, setDaytimeSupportStartTime] = useState('')
  const [daytimeSupportEndTime, setDaytimeSupportEndTime] = useState('')
  const [transportType, setTransportType] = useState(defaultTransportType)
  const [pickupLocationType, setPickupLocationType] = useState(defaultPickupLocationType)
  const [dropoffLocationType, setDropoffLocationType] = useState(defaultDropoffLocationType)

  const toggleDay = (d: number) =>
    setSelectedDays((prev) => prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort())

  const toggleEditDay = (d: number) => {
    setEditState((prev) => {
      if (!prev) return prev
      const days = prev.day_of_week.includes(d)
        ? prev.day_of_week.filter((x) => x !== d)
        : [...prev.day_of_week, d].sort()
      return { ...prev, day_of_week: days }
    })
  }

  const getDaySetting = (planId: string, dow: number): DaySetting | null =>
    daySettings.find((ds) => ds.plan_id === planId && ds.day_of_week === dow) ?? null

  const openDayEdit = (plan: Plan, dow: number) => {
    const key = `${plan.id}-${dow}`
    if (openDayKey === key) {
      setOpenDayKey(null)
      setDayEditState(null)
      return
    }
    const existing = getDaySetting(plan.id, dow)
    setOpenDayKey(key)
    setDayEditState({
      transport_type: existing?.transport_type ?? plan.transport_type,
      pickup_location_type: existing?.pickup_location_type ?? plan.pickup_location_type,
      dropoff_location_type: existing?.dropoff_location_type ?? plan.dropoff_location_type,
      pickup_time: formatTime(existing?.pickup_time ?? plan.pickup_time),
      dropoff_time: formatTime(existing?.dropoff_time ?? plan.dropoff_time),
      service_start_time: formatTime(existing?.service_start_time ?? plan.service_start_time),
      service_end_time: formatTime(existing?.service_end_time ?? plan.service_end_time),
    })
  }

  const handleSaveDaySetting = async (plan: Plan, dow: number) => {
    if (!dayEditState) return
    setDaySaving(true)
    const existing = getDaySetting(plan.id, dow)
    const pickupBefore = existing?.pickup_location_type ?? plan.pickup_location_type
    const dropoffBefore = existing?.dropoff_location_type ?? plan.dropoff_location_type
    const payload = {
      transport_type: dayEditState.transport_type,
      pickup_location_type: dayEditState.pickup_location_type,
      dropoff_location_type: dayEditState.dropoff_location_type,
      pickup_time: dayEditState.pickup_time || null,
      dropoff_time: dayEditState.dropoff_time || null,
      service_start_time: dayEditState.service_start_time || null,
      service_end_time: dayEditState.service_end_time || null,
    }

    if (existing) {
      const { data, error } = await supabase
        .from('usage_plan_day_settings')
        .update(payload)
        .eq('id', existing.id)
        .select(DAY_SELECT)
        .single()
      setDaySaving(false)
      if (!error && data) {
        void syncPickupRows([{ before: pickupBefore, after: payload.pickup_location_type, scope: { planId: plan.id, dayOfWeek: dow } }])
        void syncDropoffRows([{ before: dropoffBefore, after: payload.dropoff_location_type, scope: { planId: plan.id, dayOfWeek: dow } }])
        setDaySettings((prev) => prev.map((ds) => ds.id === existing.id ? data as unknown as DaySetting : ds))
        setOpenDayKey(null)
        setDayEditState(null)
      }
    } else {
      const { data, error } = await supabase
        .from('usage_plan_day_settings')
        .insert({ plan_id: plan.id, day_of_week: dow, ...payload })
        .select(DAY_SELECT)
        .single()
      setDaySaving(false)
      if (!error && data) {
        void syncPickupRows([{ before: pickupBefore, after: payload.pickup_location_type, scope: { planId: plan.id, dayOfWeek: dow } }])
        void syncDropoffRows([{ before: dropoffBefore, after: payload.dropoff_location_type, scope: { planId: plan.id, dayOfWeek: dow } }])
        setDaySettings((prev) => [...prev, data as unknown as DaySetting])
        setOpenDayKey(null)
        setDayEditState(null)
      }
    }
  }

  const handleResetDaySetting = async (plan: Plan, dow: number) => {
    const existing = getDaySetting(plan.id, dow)
    if (!existing) return
    const { error } = await supabase.from('usage_plan_day_settings').delete().eq('id', existing.id)
    if (!error) {
      void syncPickupRows([{
        before: existing.pickup_location_type ?? plan.pickup_location_type,
        after: plan.pickup_location_type,
        scope: { planId: plan.id, dayOfWeek: dow },
      }])
      void syncDropoffRows([{
        before: existing.dropoff_location_type ?? plan.dropoff_location_type,
        after: plan.dropoff_location_type,
        scope: { planId: plan.id, dayOfWeek: dow },
      }])
    }
    setDaySettings((prev) => prev.filter((ds) => ds.id !== existing.id))
    setOpenDayKey(null)
    setDayEditState(null)
  }

  const openDateOverrideForm = (plan: Plan, override?: DateOverride) => {
    if (openDateOverridePlanId === plan.id && editingDateOverrideId === (override?.id ?? null)) {
      setOpenDateOverridePlanId(null)
      setEditingDateOverrideId(null)
      setDateOverrideEditState(null)
      return
    }
    setOpenDateOverridePlanId(plan.id)
    setEditingDateOverrideId(override?.id ?? null)
    setDateOverrideDate(override?.date ?? '')
    // 新しく作るときの初期値は、その日に効いている値（曜日別設定 → 計画）。
    // 計画の値を写すと、時刻だけ変えたいのに曜日別の場所（例：火曜は送り：学校）を上書きして固めてしまう
    const ds = override?.date ? getDaySetting(plan.id, new Date(`${override.date}T00:00:00`).getDay()) : null
    setDateOverrideEditState({
      transport_type: override?.transport_type ?? ds?.transport_type ?? plan.transport_type,
      pickup_location_type: override?.pickup_location_type ?? ds?.pickup_location_type ?? plan.pickup_location_type,
      dropoff_location_type: override?.dropoff_location_type ?? ds?.dropoff_location_type ?? plan.dropoff_location_type,
      pickup_time: formatTime(override?.pickup_time ?? ds?.pickup_time ?? plan.pickup_time),
      dropoff_time: formatTime(override?.dropoff_time ?? ds?.dropoff_time ?? plan.dropoff_time),
      service_start_time: formatTime(override?.service_start_time ?? ds?.service_start_time ?? plan.service_start_time),
      service_end_time: formatTime(override?.service_end_time ?? ds?.service_end_time ?? plan.service_end_time),
    })
    setOpenDayKey(null)
    setDayEditState(null)
  }

  const closeDateOverrideForm = () => {
    setOpenDateOverridePlanId(null)
    setEditingDateOverrideId(null)
    setDateOverrideDate('')
    setDateOverrideEditState(null)
  }

  const handleSaveDateOverride = async (planId: string) => {
    if (!dateOverrideEditState || !dateOverrideDate) return
    setDateOverrideSaving(true)
    const plan = plans.find((p) => p.id === planId)
    const editingOverride = editingDateOverrideId
      ? dateOverrides.find((o) => o.id === editingDateOverrideId)
      : undefined
    const payload = {
      date: dateOverrideDate,
      transport_type: dateOverrideEditState.transport_type,
      pickup_location_type: dateOverrideEditState.pickup_location_type,
      dropoff_location_type: dateOverrideEditState.dropoff_location_type,
      pickup_time: dateOverrideEditState.pickup_time || null,
      dropoff_time: dateOverrideEditState.dropoff_time || null,
      service_start_time: dateOverrideEditState.service_start_time || null,
      service_end_time: dateOverrideEditState.service_end_time || null,
      is_cancelled: false,
    }

    if (editingDateOverrideId) {
      const { data, error } = await supabase
        .from('usage_plan_date_overrides')
        .update(payload)
        .eq('id', editingDateOverrideId)
        .select(OVERRIDE_SELECT)
        .single()
      setDateOverrideSaving(false)
      if (!error && data && editingOverride) {
        // 日付を変えたときは、前の日（上書きがなくなる）と新しい日の両方をそろえる
        void syncPickupRows(editingOverride.date !== payload.date
          ? [
              {
                before: editingOverride.pickup_location_type ?? basePickupOn(plan, editingOverride.date),
                after: basePickupOn(plan, editingOverride.date),
                scope: { planId, date: editingOverride.date },
              },
              { before: basePickupOn(plan, payload.date), after: payload.pickup_location_type, scope: { planId, date: payload.date } },
            ]
          : [{
              before: editingOverride.pickup_location_type ?? basePickupOn(plan, payload.date),
              after: payload.pickup_location_type,
              scope: { planId, date: payload.date },
            }])
        void syncDropoffRows(editingOverride.date !== payload.date
          ? [
              {
                before: editingOverride.dropoff_location_type ?? baseDropoffOn(plan, editingOverride.date),
                after: baseDropoffOn(plan, editingOverride.date),
                scope: { planId, date: editingOverride.date },
              },
              { before: baseDropoffOn(plan, payload.date), after: payload.dropoff_location_type, scope: { planId, date: payload.date } },
            ]
          : [{
              before: editingOverride.dropoff_location_type ?? baseDropoffOn(plan, payload.date),
              after: payload.dropoff_location_type,
              scope: { planId, date: payload.date },
            }])
      }
      if (!error && data) {
        setDateOverrides((prev) => prev.map((o) => o.id === editingDateOverrideId ? data as unknown as DateOverride : o))
        closeDateOverrideForm()
      }
    } else {
      const { data, error } = await supabase
        .from('usage_plan_date_overrides')
        .insert({ plan_id: planId, ...payload })
        .select(OVERRIDE_SELECT)
        .single()
      setDateOverrideSaving(false)
      if (!error && data) {
        void syncPickupRows([{ before: basePickupOn(plan, payload.date), after: payload.pickup_location_type, scope: { planId, date: payload.date } }])
        void syncDropoffRows([{ before: baseDropoffOn(plan, payload.date), after: payload.dropoff_location_type, scope: { planId, date: payload.date } }])
        setDateOverrides((prev) => [...prev, data as unknown as DateOverride])
        closeDateOverrideForm()
      }
    }
  }

  const handleDeleteDateOverride = async (overrideId: string) => {
    const removed = dateOverrides.find((o) => o.id === overrideId)
    const { error } = await supabase.from('usage_plan_date_overrides').delete().eq('id', overrideId)
    if (!error && removed) {
      const plan = plans.find((p) => p.id === removed.plan_id)
      void syncPickupRows([{
        before: removed.pickup_location_type,
        after: basePickupOn(plan, removed.date) ?? removed.pickup_location_type,
        scope: { planId: removed.plan_id, date: removed.date },
      }])
      void syncDropoffRows([{
        before: removed.dropoff_location_type,
        after: baseDropoffOn(plan, removed.date) ?? removed.dropoff_location_type,
        scope: { planId: removed.plan_id, date: removed.date },
      }])
    }
    setDateOverrides((prev) => prev.filter((o) => o.id !== overrideId))
    if (editingDateOverrideId === overrideId) closeDateOverrideForm()
  }

  const startEdit = (plan: Plan) => {
    const once = isOneTime(plan)
    setEditingId(plan.id)
    setEditState({
      name: plan.name ?? '',
      unit_id: plan.unit_id,
      mode: once ? 'once' : 'repeat',
      day_of_week: once ? [1, 2, 3, 4, 5] : [...plan.day_of_week],
      once_date: once ? plan.start_date : getTodayJST(),
      start_date: plan.start_date,
      end_date: plan.end_date ?? '',
      no_end_date: !plan.end_date,
      pickup_time: formatTime(plan.pickup_time),
      dropoff_time: formatTime(plan.dropoff_time),
      service_start_time: formatTime(plan.service_start_time),
      service_end_time: formatTime(plan.service_end_time),
      transport_type: plan.transport_type,
      pickup_location_type: plan.pickup_location_type,
      dropoff_location_type: plan.dropoff_location_type,
      daytime_support: plan.daytime_support,
      daytime_support_start_time: formatTime(plan.daytime_support_start_time),
      daytime_support_end_time: formatTime(plan.daytime_support_end_time),
    })
    setOpenDayKey(null)
    setDayEditState(null)
  }

  const cancelEdit = () => { setEditingId(null); setEditState(null) }

  const handleSaveEdit = async (planId: string) => {
    if (!editState) return
    if (editState.mode === 'repeat' && editState.day_of_week.length === 0) return
    setEditSaving(true)
    const isOnce = editState.mode === 'once'
    const oldPlan = plans.find((p) => p.id === planId)
    const newUnitId = editState.unit_id
    const newDays = isOnce ? [0, 1, 2, 3, 4, 5, 6] : editState.day_of_week
    const newEndDate = isOnce ? editState.once_date : (editState.no_end_date ? null : (editState.end_date || null))

    const { data, error } = await supabase
      .from('usage_plans')
      .update({
        name: editState.name || null,
        unit_id: newUnitId,
        day_of_week: newDays,
        start_date: isOnce ? editState.once_date : editState.start_date,
        end_date: newEndDate,
        pickup_time: editState.pickup_time || null,
        dropoff_time: editState.dropoff_time || null,
        service_start_time: editState.service_start_time || null,
        service_end_time: editState.service_end_time || null,
        transport_type: editState.transport_type,
        pickup_location_type: editState.pickup_location_type,
        dropoff_location_type: editState.dropoff_location_type,
        daytime_support: editState.daytime_support,
        daytime_support_start_time: editState.daytime_support ? (editState.daytime_support_start_time || null) : null,
        daytime_support_end_time:   editState.daytime_support ? (editState.daytime_support_end_time   || null) : null,
      })
      .eq('id', planId)
      .select(PLAN_SELECT)
      .single()

    // ユニット変更・曜日縮小・終了日繰り上げ時に古い予約をキャンセル。
    // ただし保護者の利用連絡で承認ずみ（来る）の日の予約は残す（2026-12-06：前は承認ずみの日まで消していた）
    let keptNotice: string | null = null
    if (oldPlan && !error) {
      const today = getTodayJST()
      const unitChanged = oldPlan.unit_id !== newUnitId
      const daysRemoved = (oldPlan.day_of_week ?? []).filter((d) => !newDays.includes(d))
      const endDateEarlier = newEndDate != null && (oldPlan.end_date == null || newEndDate < oldPlan.end_date)

      let res = null
      if (unitChanged) {
        // ユニット変更: 旧ユニットの将来予約をキャンセル
        res = await cancelReservationsKeepingApproved(supabase, {
          childId, unitId: oldPlan.unit_id, fromDate: today, statuses: ['confirmed', 'reserved', 'cancel_waiting'],
        })
      } else if (daysRemoved.length > 0) {
        // 曜日が削除された: 削除された曜日に該当する将来予約のみキャンセル
        res = await cancelReservationsKeepingApproved(supabase, {
          childId, unitId: oldPlan.unit_id, fromDate: today, statuses: ['confirmed', 'reserved'], weekdays: daysRemoved,
        })
      } else if (endDateEarlier) {
        // 終了日が前倒し: 新終了日より後の予約をキャンセル
        res = await cancelReservationsKeepingApproved(supabase, {
          childId, unitId: oldPlan.unit_id, afterDate: newEndDate, statuses: ['confirmed', 'reserved'],
        })
      }
      // 編集は先にスケジュールを保存しているので、失敗しても知らせるだけ（予約は残ったまま）
      keptNotice = cancelResultNotice(res)
    }

    setEditSaving(false)
    if (error) return
    if (data) {
      await syncPickupRows([{
        before: oldPlan?.pickup_location_type,
        after: editState.pickup_location_type,
        scope: { planId },
      }])
      await syncDropoffRows([{
        before: oldPlan?.dropoff_location_type,
        after: editState.dropoff_location_type,
        scope: { planId },
      }])
      setPlans((prev) => prev.map((p) => p.id === planId ? data as unknown as Plan : p))
      setEditingId(null)
      setEditState(null)
      if (keptNotice) alert(keptNotice)
      startTransition(() => router.refresh())
    }
  }

  const autoGenerateReservations = async (planId: string) => {
    const now = new Date()
    const months = [0, 1, 2].map((offset) => {
      const d = new Date(now.getFullYear(), now.getMonth() + offset, 1)
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    })
    await Promise.all(months.map((month) =>
      fetch('/api/usage-plans/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planId, month }),
      })
    ))
  }

  const handleAdd = async () => {
    if (!selectedUnit) return
    if (addMode === 'repeat' && selectedDays.length === 0) return
    setSaving(true)
    setSaveError(null)
    const isOnce = addMode === 'once'
    const autoName = planName.trim() || `スケジュール${plans.length + 1}`
    const { data, error } = await supabase
      .from('usage_plans')
      .insert({
        child_id: childId,
        name: autoName,
        unit_id: selectedUnit,
        day_of_week: isOnce ? [0, 1, 2, 3, 4, 5, 6] : selectedDays,
        start_date: isOnce ? onceDate : startDate,
        end_date: isOnce ? onceDate : (noEndDate ? null : (endDate || null)),
        is_active: true,
        pickup_time: pickupTime || null,
        dropoff_time: dropoffTime || null,
        service_start_time: serviceStartTime || null,
        service_end_time: serviceEndTime || null,
        transport_type: transportType,
        pickup_location_type: pickupLocationType,
        dropoff_location_type: dropoffLocationType,
        daytime_support: daytimeSupport,
        daytime_support_start_time: daytimeSupport ? (daytimeSupportStartTime || null) : null,
        daytime_support_end_time:   daytimeSupport ? (daytimeSupportEndTime   || null) : null,
      })
      .select(PLAN_SELECT)
      .single()
    if (error) { setSaving(false); setSaveError(error.message); return }
    if (data) {
      await autoGenerateReservations(data.id)
      setSaving(false)
      setPlans((prev) => [data as unknown as Plan, ...prev])
      setShowForm(false)
      setPlanName('')
      setAddMode('repeat'); setSelectedDays([1, 2, 3, 4, 5])
      setOnceDate(getTodayJST())
      setStartDate(getTodayJST())
      setEndDate(''); setNoEndDate(true)
      setPickupTime(''); setDropoffTime('')
      setServiceStartTime(''); setServiceEndTime('')
      setDaytimeSupport(false); setDaytimeSupportStartTime(''); setDaytimeSupportEndTime('')
      setTransportType(defaultTransportType)
      setPickupLocationType(defaultPickupLocationType)
      setDropoffLocationType(defaultDropoffLocationType)
      startTransition(() => router.refresh())
    }
  }

  const handleToggleActive = async (plan: Plan) => {
    let keptNotice: string | null = null
    if (plan.is_active) {
      // 承認ずみの保護者の連絡がある日の予約は残す（2026-12-06）
      const res = await cancelReservationsKeepingApproved(supabase, {
        childId: plan.child_id, unitId: plan.unit_id, fromDate: getTodayJST(), statuses: ['confirmed', 'reserved'],
      })
      if (res.error) {
        // 予約が読めない・キャンセルできないときは、スケジュールも止めない（あとでやり直せるように）
        alert(`${cancelResultNotice(res)}\n\nスケジュールは止めていません。もう一度押してください。`)
        return
      }
      keptNotice = cancelResultNotice(res)
    }
    await supabase.from('usage_plans').update({ is_active: !plan.is_active }).eq('id', plan.id)
    setPlans((prev) => prev.map((p) => p.id === plan.id ? { ...p, is_active: !p.is_active } : p))
    if (keptNotice) alert(keptNotice)
  }

  const handleDelete = async (planId: string) => {
    if (!confirm('このスケジュールを削除しますか？')) return
    const plan = plans.find((p) => p.id === planId)
    let keptNotice: string | null = null
    if (plan) {
      // 承認ずみの保護者の連絡がある日の予約は残す（2026-12-06：前は承認ずみの日まで消していた）
      const res = await cancelReservationsKeepingApproved(supabase, {
        childId, unitId: plan.unit_id, fromDate: getTodayJST(), statuses: ['confirmed', 'reserved', 'cancel_waiting'],
      })
      if (res.error) {
        // 予約が読めない・キャンセルできないときは、スケジュールも消さない（あとでやり直せるように）
        alert(`${cancelResultNotice(res)}\n\nスケジュールは消していません。もう一度押してください。`)
        return
      }
      keptNotice = cancelResultNotice(res)
    }
    await supabase.from('usage_plans').delete().eq('id', planId)
    setPlans((prev) => prev.filter((p) => p.id !== planId))
    setDaySettings((prev) => prev.filter((ds) => ds.plan_id !== planId))
    if (keptNotice) alert(keptNotice)
  }

  /** 場所選択ボタン共通 */
  const LocationButtons = ({
    label, value, onChange, childAddress, schoolName,
  }: {
    label: string
    value: string
    onChange: (v: string) => void
    childAddress: string | null
    schoolName: string | null
  }) => (
    <div>
      <label className="text-xs font-medium text-gray-700 mb-2 block">{label}</label>
      <div className="flex gap-2">
        <button type="button" onClick={() => onChange('home')}
          className={`flex-1 py-2 px-3 rounded-lg border text-xs font-medium transition-colors ${
            value === 'home'
              ? 'bg-indigo-600 text-white border-indigo-600'
              : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
          }`}>
          自宅{childAddress ? `（${childAddress.slice(0, 10)}…）` : ''}
        </button>
        {schoolName && (
          <button type="button" onClick={() => onChange('school')}
            className={`flex-1 py-2 px-3 rounded-lg border text-xs font-medium transition-colors ${
              value === 'school'
                ? 'bg-indigo-600 text-white border-indigo-600'
                : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
            }`}>
            学校（{schoolName}）
          </button>
        )}
      </div>
    </div>
  )

  /** 送迎区分・場所・時間 UI */
  const transportInputs = (
    tt: string, setTt: (v: string) => void,
    plt: string, setPlt: (v: string) => void,
    dlt: string, setDlt: (v: string) => void,
    pt: string, setPt: (v: string) => void,
    dt: string, setDt: (v: string) => void,
  ) => (
    <div className="space-y-3">
      <div>
        <label className="text-xs font-medium text-gray-700 mb-2 block">送迎</label>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {TRANSPORT_OPTIONS.map(({ value, label }) => (
            <button key={value} type="button" onClick={() => setTt(value)}
              className={`py-2 px-2 rounded-lg border text-xs font-medium transition-colors ${
                tt === value
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
              }`}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {(tt === 'pickup_only' || tt === 'both') && (
        <div className="space-y-2">
          <LocationButtons
            label="お迎え場所"
            value={plt}
            onChange={setPlt}
            childAddress={childAddress}
            schoolName={schoolName}
          />
          <div>
            <label className="text-xs text-gray-500 mb-1 block">
              お迎え時間
              <span className="ml-1 text-gray-400">（1時間単位でお迎え便が自動的に分かれます）</span>
            </label>
            <TimeInput value={pt} onChange={setPt} />
          </div>
        </div>
      )}
      {(tt === 'dropoff_only' || tt === 'both') && (
        <div className="space-y-2">
          <LocationButtons
            label="送る場所"
            value={dlt}
            onChange={setDlt}
            childAddress={childAddress}
            schoolName={schoolName}
          />
          <div>
            <label className="text-xs text-gray-500 mb-1 block">送り時間</label>
            <TimeInput value={dt} onChange={setDt} />
          </div>
        </div>
      )}
    </div>
  )

  /** 利用時間（開始・終了） UI */
  const serviceTimeInputs = (
    ss: string, setSs: (v: string) => void,
    se: string, setSe: (v: string) => void,
  ) => (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5">
        <Clock className="h-3.5 w-3.5 text-indigo-500" />
        <label className="text-xs font-medium text-gray-700">利用時間</label>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="text-xs text-gray-500 mb-1 block">開始時間</label>
          <TimeInput value={ss} onChange={setSs} />
        </div>
        <div>
          <label className="text-xs text-gray-500 mb-1 block">終了時間</label>
          <TimeInput value={se} onChange={setSe} />
        </div>
      </div>
    </div>
  )

  const daytimeInputs = (
    enabled: boolean, setEnabled: (v: boolean) => void,
    start: string, setStart: (v: string) => void,
    end: string,   setEnd:   (v: string) => void,
  ) => (
    <div className="space-y-2">
      <label className="flex items-center gap-2 cursor-pointer text-sm">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          className="rounded border-gray-300 text-teal-600 focus:ring-teal-500"
        />
        <span className="font-medium text-gray-700">日中一時支援を利用</span>
      </label>
      {enabled && (
        <div className="grid grid-cols-2 gap-3 pl-6">
          <div>
            <label className="text-xs text-gray-500 mb-1 block">開始時間</label>
            <TimeInput value={start} onChange={setStart} />
          </div>
          <div>
            <label className="text-xs text-gray-500 mb-1 block">終了時間</label>
            <TimeInput value={end} onChange={setEnd} />
          </div>
        </div>
      )}
    </div>
  )

  const locationLabel = (type: string) => type === 'school' ? '学校' : '自宅'

  return (
    <div className="space-y-4">
      {pickupReview.length > 0 && (
        <PickupReviewDialog
          key={pickupReview.map((i) => i.id).join(',')}
          childId={childId}
          items={pickupReview}
          onClose={closePickupReview}
        />
      )}
      {pickupNote && (
        <p className="text-xs text-indigo-800 bg-indigo-50 border border-indigo-200 rounded-lg px-3 py-2">
          {pickupNote}
        </p>
      )}
      {!canEdit && (
        <p className="text-xs text-gray-500 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
          利用スケジュールの編集はシステム管理者・サービス管理者のみ行えます（閲覧のみ）。
        </p>
      )}

      {/* 既存プラン一覧 */}
      {plans.length > 0 && (
        <div className="space-y-3">
          {plans.map((plan) =>
            editingId === plan.id && editState ? (
              /* 編集フォーム */
              <Card key={plan.id}>
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm flex items-center justify-between">
                    スケジュールを編集
                    <button onClick={cancelEdit} className="p-1 rounded hover:bg-gray-100 text-gray-400">
                      <X className="h-4 w-4" />
                    </button>
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div>
                    <label className="text-xs font-medium text-gray-700 mb-1 block">スケジュール名</label>
                    <input type="text" value={editState.name}
                      onChange={(e) => setEditState((p) => p ? { ...p, name: e.target.value } : p)}
                      placeholder="例: 平日スケジュール"
                      className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-indigo-500" />
                  </div>

                  <div>
                    <label className="text-xs font-medium text-gray-700 mb-1 block">ユニット</label>
                    <select value={editState.unit_id}
                      onChange={(e) => setEditState((p) => p ? { ...p, unit_id: e.target.value } : p)}
                      className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-indigo-500">
                      {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </select>
                  </div>

                  <div className="flex gap-2">
                    {([['repeat', '繰り返し', Repeat], ['once', '日付指定', CalendarDays]] as const).map(([m, label, Icon]) => (
                      <button key={m} type="button"
                        onClick={() => setEditState((p) => p ? { ...p, mode: m } : p)}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors ${
                          editState.mode === m ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                        }`}>
                        <Icon className="h-3.5 w-3.5" />{label}
                      </button>
                    ))}
                  </div>

                  {editState.mode === 'once' ? (
                    <div>
                      <label className="text-xs font-medium text-gray-700 mb-1 block">日付</label>
                      <input type="date" value={editState.once_date}
                        onChange={(e) => setEditState((p) => p ? { ...p, once_date: e.target.value } : p)}
                        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-indigo-500" />
                    </div>
                  ) : (
                    <>
                      <div>
                        <label className="text-xs font-medium text-gray-700 mb-2 block">繰り返す曜日</label>
                        <div className="flex gap-2">
                          {DAY_LABELS.map((label, d) => (
                            <button key={d} type="button" onClick={() => toggleEditDay(d)}
                              className={`w-10 h-10 rounded-full text-sm font-bold border-2 transition-colors ${
                                editState.day_of_week.includes(d) ? DAY_COLORS[d] + ' border-current' : 'bg-white text-gray-400 border-gray-200 hover:border-gray-300'
                              }`}>
                              {label}
                            </button>
                          ))}
                        </div>
                        {editState.day_of_week.length === 0 && <p className="text-xs text-red-500 mt-1">曜日を1つ以上選択してください</p>}
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="text-xs font-medium text-gray-700 mb-1 block">開始日</label>
                          <input type="date" value={editState.start_date}
                            onChange={(e) => setEditState((p) => p ? { ...p, start_date: e.target.value } : p)}
                            className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-indigo-500" />
                        </div>
                        <div>
                          <label className="text-xs font-medium text-gray-700 mb-1 block">終了日</label>
                          <div className="space-y-1.5">
                            <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
                              <input type="checkbox" checked={editState.no_end_date}
                                onChange={(e) => setEditState((p) => p ? { ...p, no_end_date: e.target.checked } : p)}
                                className="rounded" />
                              終了日を設定しない
                            </label>
                            {!editState.no_end_date && (
                              <input type="date" value={editState.end_date} min={editState.start_date}
                                onChange={(e) => setEditState((p) => p ? { ...p, end_date: e.target.value } : p)}
                                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-indigo-500" />
                            )}
                          </div>
                        </div>
                      </div>
                    </>
                  )}

                  {transportInputs(
                    editState.transport_type,
                    (v) => setEditState((p) => p ? { ...p, transport_type: v } : p),
                    editState.pickup_location_type,
                    (v) => setEditState((p) => p ? { ...p, pickup_location_type: v } : p),
                    editState.dropoff_location_type,
                    (v) => setEditState((p) => p ? { ...p, dropoff_location_type: v } : p),
                    editState.pickup_time,
                    (v: string) => setEditState((p) => p ? { ...p, pickup_time: v } : p),
                    editState.dropoff_time,
                    (v: string) => setEditState((p) => p ? { ...p, dropoff_time: v } : p),
                  )}

                  {serviceTimeInputs(
                    editState.service_start_time,
                    (v) => setEditState((p) => p ? { ...p, service_start_time: v } : p),
                    editState.service_end_time,
                    (v) => setEditState((p) => p ? { ...p, service_end_time: v } : p),
                  )}

                  {daytimeInputs(
                    editState.daytime_support,
                    (v) => setEditState((p) => p ? { ...p, daytime_support: v } : p),
                    editState.daytime_support_start_time,
                    (v) => setEditState((p) => p ? { ...p, daytime_support_start_time: v } : p),
                    editState.daytime_support_end_time,
                    (v) => setEditState((p) => p ? { ...p, daytime_support_end_time: v } : p),
                  )}

                  <div className="flex gap-2 pt-1">
                    <Button variant="outline" size="sm" onClick={cancelEdit}>キャンセル</Button>
                    <Button size="sm" onClick={() => handleSaveEdit(plan.id)}
                      disabled={editSaving || (editState.mode === 'repeat' && editState.day_of_week.length === 0)}>
                      <Check className="h-3.5 w-3.5" />
                      {editSaving ? '保存中...' : '保存する'}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ) : (
              /* 表示カード */
              <Card key={plan.id} className={plan.is_active ? '' : 'opacity-60'}>
                <CardContent className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-2 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-gray-900">{plan.name ?? `スケジュール`}</span>
                        <span className="text-xs text-gray-400">{plan.units?.name ?? '—'}</span>
                        {isOneTime(plan) && (
                          <span className="flex items-center gap-1 text-xs text-amber-600 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
                            <CalendarDays className="h-3 w-3" />日付指定
                          </span>
                        )}
                        <Badge variant={plan.is_active ? 'success' : 'secondary'} className="text-xs">
                          {plan.is_active ? '有効' : '無効'}
                        </Badge>
                      </div>

                      {isOneTime(plan) ? (
                        <p className="text-sm font-medium text-gray-700">{formatDate(plan.start_date)}</p>
                      ) : (
                        <div className="flex gap-1.5 flex-wrap">
                          {[0, 1, 2, 3, 4, 5, 6].map((d) => {
                            const active = plan.day_of_week.includes(d)
                            const hasOverride = active && !!getDaySetting(plan.id, d)
                            return (
                              <div key={d} className="relative">
                                <button
                                  type="button"
                                  onClick={() => active && canEdit ? openDayEdit(plan, d) : undefined}
                                  className={`inline-flex flex-col items-center justify-center w-9 h-9 rounded-full text-xs font-bold border transition-colors ${
                                    active
                                      ? `${DAY_COLORS[d]}${canEdit ? ' hover:opacity-80 cursor-pointer' : ' cursor-default'}`
                                      : 'bg-gray-100 text-gray-300 border-gray-200 cursor-default'
                                  }`}
                                  title={active && canEdit ? `${DAY_LABELS[d]}曜日の設定を編集` : undefined}
                                >
                                  {DAY_LABELS[d]}
                                </button>
                                {hasOverride && (
                                  <span className="absolute -bottom-0.5 left-1/2 -translate-x-1/2 w-1.5 h-1.5 rounded-full bg-orange-400" title="個別設定あり" />
                                )}
                              </div>
                            )
                          })}
                        </div>
                      )}

                      {/* 送迎バッジ（全体デフォルト） */}
                      <div className="flex gap-2 flex-wrap items-center">
                        <span className="text-xs text-gray-400">デフォルト:</span>
                        <span className={`flex items-center gap-1 text-xs px-2 py-0.5 rounded-full font-medium ${transportLabel(plan.transport_type).color}`}>
                          <Car className="h-3 w-3" />
                          {transportLabel(plan.transport_type).label}
                        </span>
                        {(plan.transport_type === 'pickup_only' || plan.transport_type === 'both') && (
                          <span className="text-xs text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded-full">
                            お迎え: {locationLabel(plan.pickup_location_type)}
                          </span>
                        )}
                        {(plan.transport_type === 'dropoff_only' || plan.transport_type === 'both') && (
                          <span className="text-xs text-teal-600 bg-teal-50 px-2 py-0.5 rounded-full">
                            送り: {locationLabel(plan.dropoff_location_type)}
                          </span>
                        )}
                        {plan.pickup_time && (
                          <span className="flex items-center gap-1 text-xs text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded-full">
                            <Clock className="h-3 w-3" />開始 {formatTime(plan.pickup_time)}
                          </span>
                        )}
                        {plan.dropoff_time && (
                          <span className="flex items-center gap-1 text-xs text-teal-600 bg-teal-50 px-2 py-0.5 rounded-full">
                            <Clock className="h-3 w-3" />終了 {formatTime(plan.dropoff_time)}
                          </span>
                        )}
                        {plan.service_start_time && (
                          <span className="flex items-center gap-1 text-xs text-purple-600 bg-purple-50 px-2 py-0.5 rounded-full">
                            <Clock className="h-3 w-3" />利用 {formatTime(plan.service_start_time)}{plan.service_end_time ? `〜${formatTime(plan.service_end_time)}` : '〜'}
                          </span>
                        )}
                        {plan.daytime_support && (
                          <span className="flex items-center gap-1 text-xs text-teal-700 bg-teal-50 px-2 py-0.5 rounded-full">
                            <Clock className="h-3 w-3" />日中一時{plan.daytime_support_start_time ? ` ${formatTime(plan.daytime_support_start_time)}〜${formatTime(plan.daytime_support_end_time)}` : ''}
                          </span>
                        )}
                      </div>

                      {!isOneTime(plan) && (
                        <p className="text-xs text-gray-500 flex items-center gap-1">
                          <CalendarRange className="h-3.5 w-3.5" />
                          {formatDate(plan.start_date)} 〜 {plan.end_date ? formatDate(plan.end_date) : '終了日なし'}
                        </p>
                      )}
                    </div>

                    {canEdit && (
                      <div className="flex items-center gap-1.5">
                        <button onClick={() => startEdit(plan)} title="編集"
                          className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-400 hover:text-gray-600">
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button onClick={() => handleToggleActive(plan)}
                          title={plan.is_active ? '無効にする' : '有効にする'}
                          className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-400 hover:text-gray-600">
                          <Power className="h-4 w-4" />
                        </button>
                        <button onClick={() => handleDelete(plan.id)} title="削除"
                          className="p-1.5 rounded-lg hover:bg-red-50 text-gray-400 hover:text-red-500">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* 曜日別設定パネル */}
                  {!isOneTime(plan) && plan.day_of_week.map((dow) => {
                    const key = `${plan.id}-${dow}`
                    const isOpen = openDayKey === key
                    if (!isOpen) return null
                    const existing = getDaySetting(plan.id, dow)
                    return (
                      <div key={key} className="border border-indigo-200 rounded-xl bg-indigo-50 p-4 space-y-3">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <span className={`inline-flex items-center justify-center w-7 h-7 rounded-full text-xs font-bold border ${DAY_COLORS[dow]}`}>
                              {DAY_LABELS[dow]}
                            </span>
                            <span className="text-sm font-medium text-gray-700">曜日の設定</span>
                            {existing && (
                              <span className="text-xs bg-orange-100 text-orange-600 px-2 py-0.5 rounded-full">個別設定中</span>
                            )}
                          </div>
                          <button onClick={() => { setOpenDayKey(null); setDayEditState(null) }}
                            className="p-1 rounded hover:bg-indigo-100 text-gray-400">
                            <X className="h-4 w-4" />
                          </button>
                        </div>

                        {dayEditState && (
                          <>
                            {transportInputs(
                              dayEditState.transport_type,
                              (v) => setDayEditState((p) => p ? { ...p, transport_type: v } : p),
                              dayEditState.pickup_location_type,
                              (v) => setDayEditState((p) => p ? { ...p, pickup_location_type: v } : p),
                              dayEditState.dropoff_location_type,
                              (v) => setDayEditState((p) => p ? { ...p, dropoff_location_type: v } : p),
                              dayEditState.pickup_time,
                              (v: string) => setDayEditState((p) => p ? { ...p, pickup_time: v } : p),
                              dayEditState.dropoff_time,
                              (v: string) => setDayEditState((p) => p ? { ...p, dropoff_time: v } : p),
                            )}
                            {serviceTimeInputs(
                              dayEditState.service_start_time,
                              (v) => setDayEditState((p) => p ? { ...p, service_start_time: v } : p),
                              dayEditState.service_end_time,
                              (v) => setDayEditState((p) => p ? { ...p, service_end_time: v } : p),
                            )}
                            <div className="flex gap-2 pt-1">
                              {existing && (
                                <Button variant="outline" size="sm"
                                  onClick={() => handleResetDaySetting(plan, dow)}
                                  className="text-gray-500">
                                  <RotateCcw className="h-3.5 w-3.5" />
                                  デフォルトに戻す
                                </Button>
                              )}
                              <Button size="sm" onClick={() => handleSaveDaySetting(plan, dow)} disabled={daySaving}>
                                <Check className="h-3.5 w-3.5" />
                                {daySaving ? '保存中...' : '保存する'}
                              </Button>
                            </div>
                          </>
                        )}
                      </div>
                    )
                  })}

                  {/* 曜日別設定の概要 */}
                  {!isOneTime(plan) && daySettings.some((ds) => ds.plan_id === plan.id) && (
                    <div className="pt-1 border-t border-gray-100">
                      <p className="text-xs text-gray-400 mb-1.5">曜日別の個別設定</p>
                      <div className="flex flex-wrap gap-2">
                        {daySettings
                          .filter((ds) => ds.plan_id === plan.id)
                          .sort((a, b) => a.day_of_week - b.day_of_week)
                          .map((ds) => (
                            <button key={ds.id} type="button" disabled={!canEdit}
                              onClick={() => openDayEdit(plan, ds.day_of_week)}
                              className="flex items-center gap-1.5 text-xs bg-white border border-orange-200 rounded-lg px-2 py-1 enabled:hover:bg-orange-50 disabled:cursor-default transition-colors">
                              <span className={`inline-flex items-center justify-center w-5 h-5 rounded-full text-xs font-bold ${DAY_COLORS[ds.day_of_week]}`}>
                                {DAY_LABELS[ds.day_of_week]}
                              </span>
                              <span className="text-orange-700">{transportLabel(ds.transport_type).label}</span>
                              {ds.pickup_time && <span className="text-gray-500">{formatTime(ds.pickup_time)}</span>}
                              {ds.service_start_time && <span className="text-purple-600">{formatTime(ds.service_start_time)}〜</span>}
                              {canEdit && <ChevronDown className="h-3 w-3 text-gray-400" />}
                            </button>
                          ))}
                      </div>
                    </div>
                  )}

                  {/* 特定日上書き設定 */}
                  {!isOneTime(plan) && (
                    <div className="pt-1 border-t border-gray-100">
                      <div className="flex items-center justify-between mb-1.5">
                        <p className="text-xs text-gray-400">特定日の変更</p>
                        {canEdit && (
                          <button type="button"
                            onClick={() => openDateOverrideForm(plan)}
                            className="flex items-center gap-1 text-xs text-indigo-600 hover:text-indigo-800 px-2 py-0.5 rounded hover:bg-indigo-50 transition-colors">
                            <Plus className="h-3 w-3" />追加
                          </button>
                        )}
                      </div>

                      {dateOverrides.filter((o) => o.plan_id === plan.id && !o.is_cancelled).length > 0 && (
                        <div className="flex flex-wrap gap-2 mb-2">
                          {dateOverrides
                            .filter((o) => o.plan_id === plan.id && !o.is_cancelled)
                            .sort((a, b) => a.date.localeCompare(b.date))
                            .map((override) => (
                              <button key={override.id} type="button" disabled={!canEdit}
                                onClick={() => openDateOverrideForm(plan, override)}
                                className="flex items-center gap-1.5 text-xs bg-white border border-purple-200 rounded-lg px-2 py-1 enabled:hover:bg-purple-50 disabled:cursor-default transition-colors">
                                <CalendarDays className="h-3 w-3 text-purple-500" />
                                <span className="text-purple-700 font-medium">{override.date}</span>
                                <span className="text-gray-500">{transportLabel(override.transport_type).label}</span>
                                {canEdit && <ChevronDown className="h-3 w-3 text-gray-400" />}
                              </button>
                            ))}
                        </div>
                      )}

                      {openDateOverridePlanId === plan.id && dateOverrideEditState && (
                        <div className="border border-purple-200 rounded-xl bg-purple-50 p-4 space-y-3">
                          <div className="flex items-center justify-between">
                            <span className="text-sm font-medium text-gray-700">
                              {editingDateOverrideId ? '特定日の変更を編集' : '特定日の変更を追加'}
                            </span>
                            <button onClick={closeDateOverrideForm}
                              className="p-1 rounded hover:bg-purple-100 text-gray-400">
                              <X className="h-4 w-4" />
                            </button>
                          </div>

                          <div>
                            <label className="text-xs font-medium text-gray-700 mb-1 block">対象日</label>
                            <input type="date" value={dateOverrideDate}
                              onChange={(e) => {
                                const v = e.target.value
                                setDateOverrideDate(v)
                                // 新しく作るときは、選んだ日に効いている値（曜日別設定 → 計画）を初期値にする
                                if (!editingDateOverrideId && v) {
                                  const ds = getDaySetting(plan.id, new Date(`${v}T00:00:00`).getDay())
                                  setDateOverrideEditState((p) => p ? {
                                    ...p,
                                    transport_type: ds?.transport_type ?? plan.transport_type,
                                    // 場所は土日・祝日なら自宅（送迎を作るときの決め方と同じ）
                                    pickup_location_type: basePickupOn(plan, v) ?? plan.pickup_location_type,
                                    dropoff_location_type: baseDropoffOn(plan, v) ?? plan.dropoff_location_type,
                                    pickup_time: formatTime(ds?.pickup_time ?? plan.pickup_time),
                                    dropoff_time: formatTime(ds?.dropoff_time ?? plan.dropoff_time),
                                    service_start_time: formatTime(ds?.service_start_time ?? plan.service_start_time),
                                    service_end_time: formatTime(ds?.service_end_time ?? plan.service_end_time),
                                  } : p)
                                }
                              }}
                              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-purple-500" />
                          </div>

                          {transportInputs(
                            dateOverrideEditState.transport_type,
                            (v) => setDateOverrideEditState((p) => p ? { ...p, transport_type: v } : p),
                            dateOverrideEditState.pickup_location_type,
                            (v) => setDateOverrideEditState((p) => p ? { ...p, pickup_location_type: v } : p),
                            dateOverrideEditState.dropoff_location_type,
                            (v) => setDateOverrideEditState((p) => p ? { ...p, dropoff_location_type: v } : p),
                            dateOverrideEditState.pickup_time,
                            (v: string) => setDateOverrideEditState((p) => p ? { ...p, pickup_time: v } : p),
                            dateOverrideEditState.dropoff_time,
                            (v: string) => setDateOverrideEditState((p) => p ? { ...p, dropoff_time: v } : p),
                          )}

                          {serviceTimeInputs(
                            dateOverrideEditState.service_start_time,
                            (v) => setDateOverrideEditState((p) => p ? { ...p, service_start_time: v } : p),
                            dateOverrideEditState.service_end_time,
                            (v) => setDateOverrideEditState((p) => p ? { ...p, service_end_time: v } : p),
                          )}

                          <div className="flex gap-2 pt-1">
                            {editingDateOverrideId && (
                              <Button variant="outline" size="sm"
                                onClick={() => handleDeleteDateOverride(editingDateOverrideId)}
                                className="text-red-500 hover:text-red-700">
                                <Trash2 className="h-3.5 w-3.5" />削除
                              </Button>
                            )}
                            <Button size="sm"
                              onClick={() => handleSaveDateOverride(plan.id)}
                              disabled={dateOverrideSaving || !dateOverrideDate}>
                              <Check className="h-3.5 w-3.5" />
                              {dateOverrideSaving ? '保存中...' : '保存する'}
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>
            )
          )}
        </div>
      )}

      {plans.length === 0 && (!showForm || !canEdit) && (
        <div className="text-center py-10 text-gray-400 text-sm border border-dashed border-gray-200 rounded-xl">
          スケジュールが登録されていません
        </div>
      )}

      {/* 新規追加フォーム */}
      {!canEdit ? null : showForm ? (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">新しいスケジュールを追加</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <label className="text-xs font-medium text-gray-700 mb-1 block">スケジュール名</label>
              <input type="text" value={planName} onChange={(e) => setPlanName(e.target.value)}
                placeholder={`スケジュール${plans.length + 1}`}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-indigo-500" />
            </div>

            <div>
              <label className="text-xs font-medium text-gray-700 mb-1 block">ユニット</label>
              <select value={selectedUnit} onChange={(e) => setSelectedUnit(e.target.value)}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-indigo-500">
                {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </div>

            <div>
              <label className="text-xs font-medium text-gray-700 mb-2 block">追加方法</label>
              <div className="flex gap-2">
                {([['repeat', '繰り返し', Repeat], ['once', '日付指定', CalendarDays]] as const).map(([m, label, Icon]) => (
                  <button key={m} type="button" onClick={() => setAddMode(m)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors ${
                      addMode === m ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                    }`}>
                    <Icon className="h-3.5 w-3.5" />{label}
                  </button>
                ))}
              </div>
            </div>

            {addMode === 'once' ? (
              <div>
                <label className="text-xs font-medium text-gray-700 mb-1 block">日付</label>
                <input type="date" value={onceDate} onChange={(e) => setOnceDate(e.target.value)}
                  className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-indigo-500" />
              </div>
            ) : (
              <>
                <div>
                  <label className="text-xs font-medium text-gray-700 mb-2 block">繰り返す曜日</label>
                  <div className="flex gap-2">
                    {DAY_LABELS.map((label, d) => (
                      <button key={d} type="button" onClick={() => toggleDay(d)}
                        className={`w-10 h-10 rounded-full text-sm font-bold border-2 transition-colors ${
                          selectedDays.includes(d) ? DAY_COLORS[d] + ' border-current' : 'bg-white text-gray-400 border-gray-200 hover:border-gray-300'
                        }`}>
                        {label}
                      </button>
                    ))}
                  </div>
                  {selectedDays.length === 0 && <p className="text-xs text-red-500 mt-1">曜日を1つ以上選択してください</p>}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-medium text-gray-700 mb-1 block">開始日</label>
                    <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)}
                      className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-indigo-500" />
                  </div>
                  <div>
                    <label className="text-xs font-medium text-gray-700 mb-1 block">終了日</label>
                    <div className="space-y-1.5">
                      <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
                        <input type="checkbox" checked={noEndDate} onChange={(e) => setNoEndDate(e.target.checked)} className="rounded" />
                        終了日を設定しない
                      </label>
                      {!noEndDate && (
                        <input type="date" value={endDate} min={startDate} onChange={(e) => setEndDate(e.target.value)}
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-indigo-500" />
                      )}
                    </div>
                  </div>
                </div>
              </>
            )}

            {transportInputs(transportType, setTransportType, pickupLocationType, setPickupLocationType, dropoffLocationType, setDropoffLocationType, pickupTime, setPickupTime, dropoffTime, setDropoffTime)}

            {serviceTimeInputs(serviceStartTime, setServiceStartTime, serviceEndTime, setServiceEndTime)}

            {daytimeInputs(daytimeSupport, setDaytimeSupport, daytimeSupportStartTime, setDaytimeSupportStartTime, daytimeSupportEndTime, setDaytimeSupportEndTime)}

            {saveError && (
              <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                エラー: {saveError}
              </p>
            )}

            <div className="flex gap-2 pt-1">
              <Button variant="outline" size="sm" onClick={() => setShowForm(false)}>キャンセル</Button>
              <Button size="sm" onClick={handleAdd}
                disabled={saving || !selectedUnit || (addMode === 'repeat' && selectedDays.length === 0)}>
                {saving ? '保存中...' : '保存する'}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <Button variant="outline" className="w-full border-dashed" onClick={() => setShowForm(true)}>
          <Plus className="h-4 w-4 mr-2" />
          スケジュールを追加
        </Button>
      )}
    </div>
  )
}
