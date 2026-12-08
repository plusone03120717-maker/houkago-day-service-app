// 国保連 サービス提供実績記録票（交換情報識別番号 K611）のレコード生成。
// レイアウトはインタフェース仕様書 サービス事業所編（令和7年4月版）2.1.3.6 に基づく。
//   基本情報レコード（レコード種別01）: 172項目
//   明細情報レコード（レコード種別02）: 113項目
// 障害児通所支援の様式種別番号: 0301=児童発達支援 / 0501=放課後等デイサービス
//
// 「設定しない」項目は空欄のまま送る。放課後等デイサービス／児童発達支援で
// 設定する項目のみを埋める（同仕様 2.1.3.6（5）（6）入力必須項目と様式の対応表）。

import { buildFile, dayCode, decimalCode, num, toShiftJis } from './format'

/** 基本情報レコードの項目数（仕様 2.1.3.6（2）） */
export const BASIC_FIELD_COUNT = 172
/** 明細情報レコードの項目数（仕様 2.1.3.6（3）） */
export const DETAIL_FIELD_COUNT = 113

export const EXCHANGE_ID = 'K611'
/** コントロールレコードのデータ種別 = 交換情報識別番号の上3桁（共通編 1.6） */
export const DATA_KIND = 'K61'

export type FormTypeCode = '0301' | '0501'

export type ServiceRecordDay = {
  /** YYYY-MM-DD */
  date: string
  /** 1=授業の終了後に行う場合 2=休業日に行う場合 */
  serviceFormType: 1 | 2
  /** 'HH:MM'。欠席日は null */
  startTime: string | null
  endTime: string | null
  /** 算定時間数（時間） */
  hours: number
  transportPickup: boolean
  transportDropoff: boolean
  /** 欠席時対応加算を算定する欠席日 */
  absent: boolean
  /** 延長支援加算 0=なし 2=1時間以上2時間未満 3=2時間以上（1は1時間未満のため算定しない） */
  extensionLevel: 0 | 1 | 2 | 3
  /** 専門的支援実施加算を算定する日（月の回数から利用日の早い順に割り当てる） */
  specializedSupport: boolean
}

export type ServiceRecordChild = {
  childName: string
  certificateNumber: string
  /** 受給者証記載の市町村番号（チェックデジット含む6桁） */
  municipalityCode: string
  /** 様式種別番号。同じ事業所番号でも児発(0301)と放デイ(0501)で分かれる */
  formTypeCode: FormTypeCode
  days: ServiceRecordDay[]
}

export type ServiceRecordResult = {
  errors: string[]
  warnings: string[]
  fileName: string
  bytes: Uint8Array | null
}

/**
 * 時間数 → 整数部＋小数部2桁のゼロ埋め表現。
 * 明細情報の算定時間数は整数2桁（2.5時間 → "0250"）、
 * 基本情報の算定時間数計は整数3桁（12.5時間 → "01250"）。
 */
export function hoursCode(hours: number, intDigits: number): string {
  return decimalCode(hours, intDigits, 2)
}

/** 'HH:MM' → "HHMM"（例: 10:00 → "1000"） */
export function timeCode(time: string): string {
  return time.replace(':', '')
}

function emptyRecord(size: number): string[] {
  return new Array(size).fill('')
}

/** 前の月の訂正分として一緒に載せる実績記録票（build.ts の KokuhorenSection と同じ考え方） */
export type ServiceRecordSection = {
  serviceYearMonth: string
  children: ServiceRecordChild[]
}

export function buildServiceRecordCsv(
  facility: { facilityNumber: string },
  serviceYearMonth: string,
  children: ServiceRecordChild[],
  /** 一緒に載せる前の月の訂正分（2026-12-08 スタッフの要望） */
  extraSections: ServiceRecordSection[] = [],
): ServiceRecordResult {
  const fileName = `${EXCHANGE_ID}${serviceYearMonth.slice(2, 6)}.CSV`
  const errors: string[] = []
  const warnings: string[] = []
  const rows: string[][] = []

  const sections = [...extraSections].sort((a, b) => a.serviceYearMonth.localeCompare(b.serviceYearMonth))
  for (const sec of sections) {
    const label = `（${sec.serviceYearMonth.slice(0, 4)}年${Number(sec.serviceYearMonth.slice(4, 6))}月分の訂正）`
    if (!(sec.serviceYearMonth < serviceYearMonth)) {
      errors.push(`${label}このCSVの月（${serviceYearMonth}）より前の月ではありません`)
      continue
    }
    const r = buildServiceRecordRows(facility, sec.serviceYearMonth, sec.children)
    errors.push(...r.errors.map((e) => `${label}${e}`))
    warnings.push(...r.warnings.map((w) => `${label}${w}`))
    rows.push(...r.rows)
  }
  // 「訂正分だけ」を出すときは、今月の分を空にして渡す
  if (children.length > 0 || sections.length === 0) {
    const main = buildServiceRecordRows(facility, serviceYearMonth, children)
    errors.push(...main.errors)
    warnings.push(...main.warnings)
    rows.push(...main.rows)
  }

  if (errors.length > 0) {
    return { errors, warnings, fileName, bytes: null }
  }
  if (rows.length === 0) {
    return { errors: ['出力できる実績がありません'], warnings, fileName, bytes: null }
  }

  // 処理対象年月 = サービス提供月の翌月
  const y = parseInt(serviceYearMonth.slice(0, 4))
  const m = parseInt(serviceYearMonth.slice(4, 6))
  const processYearMonth = m === 12 ? `${y + 1}01` : `${y}${String(m + 1).padStart(2, '0')}`

  const content = buildFile(rows, {
    dataKind: DATA_KIND,
    facilityNumber: facility.facilityNumber,
    processYearMonth,
  })

  return { errors, warnings, fileName, bytes: toShiftJis(content) }
}

/** 1か月分（サービス提供年月1つ）の実績記録票のレコードを作る */
function buildServiceRecordRows(
  facility: { facilityNumber: string },
  serviceYearMonth: string,
  children: ServiceRecordChild[],
): { errors: string[]; warnings: string[]; rows: string[][] } {
  const errors: string[] = []
  const warnings: string[] = []

  if (!/^\d{10}$/.test(facility.facilityNumber)) {
    errors.push(`事業所番号が10桁の数字ではありません: 「${facility.facilityNumber}」（設定 > 施設・ユニット管理で修正）`)
  }
  if (!/^\d{6}$/.test(serviceYearMonth)) {
    errors.push(`サービス提供年月が不正です: ${serviceYearMonth}`)
  }
  if (children.length === 0) {
    errors.push('実績のある児童がありません')
  }

  for (const c of children) {
    const label = c.childName || c.certificateNumber
    if (!/^\d{10}$/.test(c.certificateNumber)) {
      errors.push(`${label}: 受給者証番号が10桁の数字ではありません: 「${c.certificateNumber}」`)
    }
    if (!/^\d{6}$/.test(c.municipalityCode)) {
      errors.push(`${label}: 市町村番号（6桁）が未設定または不正です: 「${c.municipalityCode}」（受給者証編集画面で入力）`)
    }
    if (c.days.length === 0) {
      warnings.push(`${label}: この月の実績がないため、実績記録票を作成しませんでした`)
    }
    const missingTimes = c.days.filter((d) => !d.absent && (!d.startTime || !d.endTime))
    if (missingTimes.length > 0) {
      warnings.push(
        `${label}: 提供時間が未入力の日が${missingTimes.length}日あります（開始・終了時間と算定時間数は空欄で出力）`,
      )
    }
  }

  if (errors.length > 0) {
    return { errors, warnings, rows: [] }
  }

  const ym = serviceYearMonth
  const fac = facility.facilityNumber
  const rows: string[][] = []

  for (const c of children) {
    if (c.days.length === 0) continue
    const muni = c.municipalityCode
    const form = c.formTypeCode

    // ── 基本情報レコード（レコード種別01） ──
    const basic = emptyRecord(BASIC_FIELD_COUNT)
    basic[0] = EXCHANGE_ID          // 1 交換情報識別番号
    basic[1] = '01'                 // 2 レコード種別コード
    basic[2] = ym                   // 3 サービス提供年月
    basic[3] = muni                 // 4 都道府県等番号
    basic[4] = fac                  // 5 事業所番号
    basic[5] = c.certificateNumber  // 6 受給者証番号
    basic[6] = form                 // 7 様式種別番号

    // 19 合計 算定時間数計（整数3桁＋小数2桁）
    const totalHours = c.days.reduce((s, d) => s + d.hours, 0)
    basic[18] = hoursCode(totalHours, 3)

    // 34 実績 送迎加算（回）: 片道単位
    const transportCount = c.days.reduce(
      (s, d) => s + (d.transportPickup ? 1 : 0) + (d.transportDropoff ? 1 : 0),
      0,
    )
    basic[33] = num(transportCount)

    // 161 専門的支援実施加算（回）
    basic[160] = num(c.days.filter((d) => d.specializedSupport).length)

    // 170 延長支援加算（回）
    basic[169] = num(c.days.filter((d) => d.extensionLevel > 0).length)

    // 算定していない加算の回数欄は空欄ではなく 0 を送る（取込成功済みの実データに合わせる）。
    // 45 は児童発達支援のみに存在する欄で、放課後等デイサービスでは空欄のまま。
    for (const i of [34, 35, 116, 120, 158, 161, 162, 166, 171]) basic[i] = '0'
    if (form === '0301') basic[44] = '0'

    rows.push(basic)

    // ── 明細情報レコード（レコード種別02）: 日ごと ──
    for (const d of [...c.days].sort((a, b) => a.date.localeCompare(b.date))) {
      const detail = emptyRecord(DETAIL_FIELD_COUNT)
      detail[0] = EXCHANGE_ID           // 1 交換情報識別番号
      detail[1] = '02'                  // 2 レコード種別コード
      detail[2] = ym                    // 3 サービス提供年月
      detail[3] = muni                  // 4 都道府県等番号
      detail[4] = fac                   // 5 事業所番号
      detail[5] = c.certificateNumber   // 6 受給者証番号
      detail[6] = form                  // 7 様式種別番号
      detail[8] = dayCode(d.date)                             // 9 日付（日・2桁）

      if (!d.absent) {
        if (d.startTime) detail[13] = timeCode(d.startTime)   // 14 開始時間
        if (d.endTime) detail[14] = timeCode(d.endTime)       // 15 終了時間
        if (d.hours > 0) detail[15] = hoursCode(d.hours, 2)   // 16 算定時間数
        detail[33] = String(d.serviceFormType)                // 34 提供形態
      } else {
        detail[35] = '8'                                      // 36 サービス提供の状況: 8=欠席
      }

      if (d.transportPickup) detail[20] = '1'                 // 21 送迎加算 往
      if (d.transportDropoff) detail[21] = '1'                // 22 送迎加算 復
      if (d.specializedSupport) detail[100] = '1'             // 101 専門的支援加算（支援実施時）
      if (d.extensionLevel > 0) detail[110] = String(d.extensionLevel) // 111 延長支援加算

      rows.push(detail)
    }
  }

  return { errors, warnings, rows }
}
