// 国保連 障害児通所給付費 請求CSV（K112 請求書 / K122 明細書）のレコード生成。
// レイアウトはインタフェース仕様書 サービス事業所編（令和7年4月版）2.1.3.1 / 2.1.3.2 に基づく。

import {
  buildFile, num, dateCode, unitPriceCode, contractAmountCode, halfWidthKana, toShiftJis,
} from './format'

export type ChildBillingInput = {
  /** 児童ID。帳票の対象者絞り込みに使う（CSVには出力しない） */
  childId?: string | null
  childName: string
  /** 氏名カナ。明細書の保護者カナ・障害児カナに半角カナで出力する */
  childNameKana: string | null
  certificateNumber: string
  /** 受給者証記載の市町村番号（チェックデジット含む6桁） */
  municipalityCode: string
  /** 負担上限月額①（円） */
  copayLimit: number
  totalDays: number
  totalUnits: number
  /** 明細情報レコード用サービスコード（6桁）。内訳がある場合は基本報酬の代表コード */
  serviceCode: string
  /**
   * サービスコード別の内訳（出席実績から再集計したもの）。
   * 空・未指定の場合は 1日あたり単位数×日数 の概算で1行だけ出力する。
   */
  breakdown?: Array<{ code: string; name?: string; unitCount: number; count: number; units: number }>
  /** 契約情報レコード用 決定サービスコード（6桁） */
  decisionServiceCode: string
  /** 契約支給量（日数） */
  contractDays: number
  contractStartDate: string | null
  contractEndDate: string | null
  contractLineNumber: number
  /**
   * 当事業所を初めて利用した日（受給者証の service_start_date）。
   * 未設定のときのフォールバック用に、出席実績の最古日も受け取る。
   */
  serviceStartDate: string | null
  firstEverServiceDate: string | null
  /** 無償化・軽減等で利用者負担が生じない児童。上限月額調整・決定利用者負担額を0にする */
  copayExempt: boolean
  /** アプリ側で保存されている決定利用者負担額（円）。仕様計算値との差異検出用 */
  storedCopayAmount: number
  upperLimit: { officeNumber: string; result: string; resultAmount: number | null } | null
}

export type FacilityInput = {
  facilityNumber: string
  /** 地域区分コード（2桁） */
  regionCode: string
  /** 単位数単価（円） */
  unitPrice: number
}

export type BuildResult = {
  errors: string[]
  warnings: string[]
  fileName: string
  bytes: Uint8Array | null
}

export type ChildComputed = ChildBillingInput & {
  totalCost: number
  tenPercent: number
  /**
   * 利用者負担額②。ふつうは1割相当額と同じ。無償化対象（就学前の児童発達支援など）は0
   * （国保連の受給者台帳の「無償化対象区分」と合わないと EN29、上限月額調整と合わないと EN04 で返戻になる。
   * 2026年10月分の返戻で確認）
   */
  copayAmount2: number
  capAdjusted: number
  managedCopay: number | null
  decidedCopay: number
  benefitAmount: number
  startDate: string
}

export type ComputeResult = {
  errors: string[]
  warnings: string[]
  children: ChildComputed[]
}

/**
 * 請求CSVと請求書・明細書PDFの共通計算。
 * どちらも同じ数字になるよう、金額の算定はここに1本化する。
 */
export function computeKokuhorenBilling(
  facility: FacilityInput,
  serviceYearMonth: string,
  childrenInput: ChildBillingInput[],
): ComputeResult {
  const errors: string[] = []
  const warnings: string[] = []

  if (!/^\d{10}$/.test(facility.facilityNumber)) {
    errors.push(`事業所番号が10桁の数字ではありません: 「${facility.facilityNumber}」（設定 > 施設・ユニット管理で修正）`)
  }
  if (!/^\d{2}$/.test(facility.regionCode)) {
    errors.push(`地域区分コードが2桁ではありません: 「${facility.regionCode}」`)
  }
  if (!(facility.unitPrice >= 10 && facility.unitPrice <= 11.2)) {
    errors.push(`単位数単価が10.000〜11.200円の範囲外です: ${facility.unitPrice}`)
  }
  if (!/^\d{6}$/.test(serviceYearMonth)) {
    errors.push(`サービス提供年月が不正です: ${serviceYearMonth}`)
  }
  if (childrenInput.length === 0) {
    errors.push('請求対象の児童がありません')
  }

  const monthFirstDay = `${serviceYearMonth.slice(0, 4)}-${serviceYearMonth.slice(4, 6)}-01`

  const children: ChildComputed[] = childrenInput.map((c) => {
    const label = c.childName || c.certificateNumber
    if (!/^\d{10}$/.test(c.certificateNumber)) {
      errors.push(`${label}: 受給者証番号が10桁の数字ではありません: 「${c.certificateNumber}」`)
    }
    if (!/^\d{6}$/.test(c.municipalityCode)) {
      errors.push(`${label}: 市町村番号（6桁）が未設定または不正です: 「${c.municipalityCode}」（受給者証編集画面で入力）`)
    }
    if (!/^[0-9A-Z]{6}$/.test(c.serviceCode)) {
      errors.push(
        `${label}: サービスコードが6桁の英数字ではありません: 「${c.serviceCode}」（請求明細画面の児童行の鉛筆アイコンから6桁のコードを入力してください）`,
      )
    }
    if (!/^[0-9A-Z]{6}$/.test(c.decisionServiceCode)) {
      errors.push(`${label}: 決定サービスコードが6桁の英数字ではありません: 「${c.decisionServiceCode}」（受給者証編集画面で入力）`)
    } else {
      // 決定サービスコードの先頭2桁（61=児発・63=放デイ）が、実際に請求するサービスと合わないと、
      // 国保連で「当該サービスの報酬に該当する事業所との契約情報が存在していません（EE26）」になる
      const usedTypes = new Set(
        [c.serviceCode, ...(c.breakdown ?? []).map((l) => l.code)]
          .filter((code) => /^\d{2}/.test(code))
          .map((code) => code.slice(0, 2)),
      )
      const decisionType = c.decisionServiceCode.slice(0, 2)
      if (usedTypes.size > 0 && !usedTypes.has(decisionType)) {
        const typeName = (t: string) => (t === '61' ? '児発' : t === '63' ? '放デイ' : t)
        const used = [...usedTypes].map(typeName).join('・')
        errors.push(
          `${label}: ${used}の利用なのに、決定サービスコードが${typeName(decisionType)}の「${c.decisionServiceCode}」です（受給者証編集画面で、児発は611000・放デイは631000などに直してください）`,
        )
      }
    }
    if (c.totalDays <= 0) {
      errors.push(`${label}: 利用日数が0日です`)
    }
    if (c.contractDays <= 0) {
      errors.push(`${label}: 契約支給量（日数）が未設定です（受給者証編集画面で入力）`)
    }

    // 開始年月日: 当事業所を初めて利用した日をそのまま出す。
    // 当月1日でも受給者証の契約開始日でもない（取込成功済みの実データで確認）。
    let startDate: string
    if (c.serviceStartDate) {
      startDate = c.serviceStartDate
    } else if (c.firstEverServiceDate) {
      startDate = c.firstEverServiceDate
      warnings.push(
        `${label}: サービス開始年月日が未設定のため、出席実績の最も古い日（${startDate}）を使いました（受給者証編集画面で入力してください）`,
      )
    } else if (c.contractStartDate) {
      startDate = c.contractStartDate
      warnings.push(
        `${label}: サービス開始年月日が未設定のため、契約開始日（${startDate}）を使いました（受給者証編集画面で入力してください）`,
      )
    } else {
      startDate = monthFirstDay
      warnings.push(`${label}: サービス開始年月日が特定できないため開始年月日を${monthFirstDay}としました`)
    }
    if (!c.contractStartDate) {
      warnings.push(`${label}: 契約開始日が未設定のため、契約情報レコードには開始年月日（${startDate}）を設定しました`)
    }

    // 仕様に基づく利用者負担額の算定（円未満切り捨て）
    const totalCost = Math.floor(c.totalUnits * facility.unitPrice)
    const tenPercent = Math.floor(totalCost / 10)
    // 無償化対象は利用者負担額②が0。上限月額調整は ①と② の少ないほうなので、これも0になる
    const copayAmount2 = c.copayExempt ? 0 : tenPercent
    const capAdjusted = Math.min(c.copayLimit, copayAmount2)
    // 上限額管理がある場合、決定利用者負担額は管理結果額そのもの。
    // 管理結果1（管理事業所が充当）・2（上限以下）・3（超過調整）のいずれでも同じ扱い。
    const managedCopay = c.upperLimit && c.upperLimit.resultAmount != null
      ? c.upperLimit.resultAmount
      : null
    if (c.upperLimit && c.upperLimit.resultAmount == null) {
      errors.push(
        `${label}: 上限額管理事業所が設定されていますが、管理結果額が未入力です（国保連請求 → 上限管理で入力してください）`,
      )
    }
    if (c.upperLimit && !/^\d{10}$/.test(c.upperLimit.officeNumber)) {
      errors.push(
        `${label}: 上限額管理事業所の事業所番号（10桁）が未入力です（国保連請求 → 上限管理で入力してください）`,
      )
    }
    const decidedCopay = managedCopay ?? capAdjusted
    const benefitAmount = totalCost - decidedCopay

    if (c.storedCopayAmount !== decidedCopay) {
      warnings.push(
        `${label}: アプリの利用者負担額(${c.storedCopayAmount}円)と仕様計算値(${decidedCopay}円 = min(1割相当額, 負担上限月額))が異なります。CSVには仕様計算値を出力しました`,
      )
    }
    const lines = c.breakdown ?? []
    if (lines.length > 0) {
      for (const line of lines) {
        if (!/^[0-9A-Z]{6}$/.test(line.code)) {
          errors.push(`${label}: 内訳のサービスコードが6桁の英数字ではありません: 「${line.code}」`)
        }
      }
      const sum = lines.reduce((s, l) => s + l.units, 0)
      if (sum !== c.totalUnits) {
        warnings.push(
          `${label}: サービスコード別内訳の合計(${sum})が単位数(${c.totalUnits})と一致しません。内訳の合計でCSVを作成しました`,
        )
      }
    } else {
      const perDay = c.totalDays > 0 ? Math.round(c.totalUnits / c.totalDays) : 0
      if (perDay * c.totalDays !== c.totalUnits) {
        warnings.push(
          `${label}: サービスコード別内訳が概算です（1日あたり単位数×日数がサービス単位数と一致しません）。「出席実績から再集計」を実行すると内訳どおりに出力されます`,
        )
      }
    }

    return { ...c, totalCost, tenPercent, copayAmount2, capAdjusted, managedCopay, decidedCopay, benefitAmount, startDate }
  })

  return { errors, warnings, children }
}

/** 市町村（請求先）ごとに束ねる。請求書は1市町村につき1枚 */
export function groupByMunicipality(children: ChildComputed[]): Map<string, ChildComputed[]> {
  const byMunicipality = new Map<string, ChildComputed[]>()
  for (const c of children) {
    const list = byMunicipality.get(c.municipalityCode) ?? []
    list.push(c)
    byMunicipality.set(c.municipalityCode, list)
  }
  return byMunicipality
}

/** サービス種類（61=児発 / 63=放デイ）ごとに束ねる。請求書の明細情報レコード用 */
export function groupByServiceKind(children: ChildComputed[]): Map<string, ChildComputed[]> {
  const byKind = new Map<string, ChildComputed[]>()
  for (const c of children) {
    const kind = c.serviceCode.slice(0, 2)
    const list = byKind.get(kind) ?? []
    list.push(c)
    byKind.set(kind, list)
  }
  return new Map([...byKind].sort((a, b) => a[0].localeCompare(b[0])))
}

/**
 * 前の月の請求の訂正（過誤のあとの再請求・返戻の出し直し・月遅れ）を、後の月のCSVに一緒に載せる分。
 * レコードのサービス提供年月はその月のまま出し、ファイルの処理対象年月は本体の月に合わせる。
 */
export type KokuhorenSection = {
  serviceYearMonth: string
  children: ChildBillingInput[]
}

/** 「10月分の訂正」のような、エラー・警告の頭につける見出し */
export function sectionLabel(serviceYearMonth: string): string {
  return `（${serviceYearMonth.slice(0, 4)}年${Number(serviceYearMonth.slice(4, 6))}月分の訂正）`
}

export function buildKokuhorenCsv(
  facility: FacilityInput,
  serviceYearMonth: string,
  childrenInput: ChildBillingInput[],
  /** 一緒に載せる前の月の訂正分（2026-12-08 スタッフの要望） */
  extraSections: KokuhorenSection[] = [],
): BuildResult {
  const fileName = `K112${serviceYearMonth.slice(2, 6)}.CSV`
  const errors: string[] = []
  const warnings: string[] = []
  const rows: string[][] = []

  // 古い月から順に、最後に本体の月を並べる
  const sections = [...extraSections].sort((a, b) => a.serviceYearMonth.localeCompare(b.serviceYearMonth))
  for (const sec of sections) {
    const label = sectionLabel(sec.serviceYearMonth)
    if (!(sec.serviceYearMonth < serviceYearMonth)) {
      errors.push(`${label}このCSVの月（${serviceYearMonth}）より前の月ではありません`)
      continue
    }
    const r = buildKokuhorenRows(facility, sec.serviceYearMonth, sec.children)
    errors.push(...r.errors.map((e) => `${label}${e}`))
    warnings.push(...r.warnings.map((w) => `${label}${w}`))
    rows.push(...r.rows)
  }
  // 「訂正分だけ」を出すとき（今月の分はもう送ってある）は、今月の分を空にして渡す
  if (childrenInput.length > 0 || sections.length === 0) {
    const main = buildKokuhorenRows(facility, serviceYearMonth, childrenInput)
    errors.push(...main.errors)
    warnings.push(...main.warnings)
    rows.push(...main.rows)
  }

  if (errors.length > 0) {
    return { errors, warnings, fileName, bytes: null }
  }

  // 処理対象年月 = サービス提供月の翌月（国保連で電算処理を実行する年月）
  const y = parseInt(serviceYearMonth.slice(0, 4))
  const m = parseInt(serviceYearMonth.slice(4, 6))
  const processYearMonth = m === 12 ? `${y + 1}01` : `${y}${String(m + 1).padStart(2, '0')}`

  const content = buildFile(rows, {
    dataKind: 'K11',
    facilityNumber: facility.facilityNumber,
    processYearMonth,
  })

  return { errors, warnings, fileName, bytes: toShiftJis(content) }
}

/** 1か月分（サービス提供年月1つ）の請求書・明細書のレコードを作る */
function buildKokuhorenRows(
  facility: FacilityInput,
  serviceYearMonth: string,
  childrenInput: ChildBillingInput[],
): { errors: string[]; warnings: string[]; rows: string[][] } {
  const { errors, warnings, children } = computeKokuhorenBilling(
    facility, serviceYearMonth, childrenInput,
  )

  if (errors.length > 0) {
    return { errors, warnings, rows: [] }
  }

  const byMunicipality = groupByMunicipality(children)

  const rows: string[][] = []
  const ym = serviceYearMonth
  const fac = facility.facilityNumber

  for (const [muni, group] of byMunicipality) {
    const count = group.length
    const sumUnits = group.reduce((s, c) => s + c.totalUnits, 0)
    const sumCost = group.reduce((s, c) => s + c.totalCost, 0)
    const sumBenefit = group.reduce((s, c) => s + c.benefitAmount, 0)
    const sumCopay = group.reduce((s, c) => s + c.decidedCopay, 0)

    // K112 請求書 基本情報レコード（レコード種別01）
    rows.push([
      'K112', '01', ym, muni, fac,
      num(sumBenefit),                                  // 請求金額
      num(count), num(sumUnits), num(sumCost), num(sumBenefit), // 小計（障害児給付費）
      '',                                               // 特別対策費請求額
      num(sumCopay),                                    // 小計 利用者負担額
      '0',                                              // 自治体助成額
      '0', '0', '0',                                    // 特定入所障害児食費等・高額
      num(count), num(sumUnits), num(sumCost), num(sumBenefit), // 合計
      '0',                                              // 合計 特別対策費請求額
      num(sumCopay),                                    // 合計 利用者負担額
      '0',                                              // 合計 自治体助成額
    ])

    // K112 請求書 明細情報レコード（レコード種別02）: 給付種別1・サービス種類ごと。
    // 同じ事業所番号で児童発達支援(61)と放課後等デイサービス(63)の両方を行う場合、
    // 請求書は1枚のまま明細情報レコードだけサービス種類ごとに分かれる。
    for (const [kind, kindGroup] of groupByServiceKind(group)) {
      rows.push([
        'K112', '02', ym, muni, fac,
        '1',
        kind,
        num(kindGroup.length),
        num(kindGroup.reduce((s, c) => s + c.totalUnits, 0)),
        num(kindGroup.reduce((s, c) => s + c.totalCost, 0)),
        num(kindGroup.reduce((s, c) => s + c.benefitAmount, 0)),
        '0',                                            // 特別対策費請求額
        num(kindGroup.reduce((s, c) => s + c.decidedCopay, 0)),
        '0',                                            // 自治体助成額
      ])
    }

    for (const c of group) {
      const serviceKind = c.serviceCode.slice(0, 2)

      // K122 明細書 基本情報レコード（01）
      rows.push([
        'K122', '01', ym, muni, fac, c.certificateNumber,
        '',                                             // 助成自治体番号
        halfWidthKana(c.childNameKana),                 // 給付決定保護者カナ
        halfWidthKana(c.childNameKana),                 // 障害児カナ
        facility.regionCode,
        '',                                             // 就労継続支援A型減免（設定しない）
        num(c.copayLimit),                              // 利用者負担上限月額①
        '', '',                                         // A型減免対象・障害支援区分（設定しない）
        c.upperLimit?.officeNumber ?? '',
        c.upperLimit?.result ?? '',
        c.upperLimit?.resultAmount != null ? num(c.upperLimit.resultAmount) : '',
        '', '',                                         // 日中支援加算欄（設定しない）
        num(c.totalUnits),                              // 合計 給付単位数
        num(c.totalCost),                               // 合計 総費用額
        num(c.capAdjusted),                             // 合計 上限月額調整
        '', '',                                         // A型減免（設定しない）
        '',                                             // 調整後利用者負担額
        c.managedCopay != null ? num(c.managedCopay) : '', // 上限額管理後利用者負担額
        num(c.decidedCopay),                            // 決定利用者負担額
        num(c.benefitAmount),                           // 請求額 給付費
        '0', '0',                                       // 高額障害児通所給付費・特別対策費
        '',                                             // 自治体助成分請求額
        '0', '0', '0', '0',                             // 特定入所障害児食費等・実費算定額
      ])

      // K122 明細書 日数情報レコード（02）
      rows.push([
        'K122', '02', ym, muni, fac, c.certificateNumber,
        serviceKind,
        dateCode(c.startDate),                          // 開始年月日（当事業所の初回利用日）
        '',                                             // 終了年月日（月末在籍中は省略）
        num(c.totalDays),
        '', '',                                         // 入院日数・外泊日数
      ])

      // K122 明細書 明細情報レコード（03）: サービスコードごとに1行（明細書の印刷と同じ行）
      for (const line of statementDetailLines(c)) {
        rows.push([
          'K122', '03', ym, muni, fac, c.certificateNumber,
          line.code,
          num(line.unitCount),                          // 単位数（サービスコード1回あたり）
          num(line.count),                              // 回数
          num(line.units),                              // サービス単位数
          '',                                           // 摘要
        ])
      }

      // K122 明細書 集計情報レコード（04）
      rows.push([
        'K122', '04', ym, muni, fac, c.certificateNumber,
        serviceKind,
        '1',                                            // 集計欄分類番号
        num(c.totalDays),                               // サービス利用日数
        num(c.totalUnits),                              // 給付単位数
        unitPriceCode(facility.unitPrice),              // 単位数単価
        '0',                                            // 給付率
        num(c.totalCost),                               // 総費用額
        num(c.tenPercent),                              // 1割相当額
        num(c.copayAmount2),                            // 利用者負担額②（無償化対象は0）
        num(c.capAdjusted),                             // 上限月額調整
        '', '',                                         // A型減免（設定しない）
        '',                                             // 調整後利用者負担額
        c.managedCopay != null ? num(c.managedCopay) : '', // 上限額管理後利用者負担額
        num(c.decidedCopay),                            // 決定利用者負担額
        num(c.benefitAmount),                           // 請求額 給付費
        '0',                                            // 高額障害児通所給付費
        '', '',                                         // 特別対策費・自治体助成分請求額
        '0', '0', '0', '0',                             // 特定入所障害児食費等・実費算定額
        '', '', '', '',                                 // 利用日数管理票（設定しない）
      ])

      // K122 明細書 契約情報レコード（05）
      rows.push([
        'K122', '05', ym, muni, fac, c.certificateNumber,
        c.decisionServiceCode,
        contractAmountCode(c.contractDays),
        dateCode(c.contractStartDate ?? c.startDate),
        c.contractEndDate ? dateCode(c.contractEndDate) : '',
        num(c.contractLineNumber),
      ])
    }
  }

  return { errors, warnings, rows }
}

export type StatementDetailLine = { code: string; name?: string; unitCount: number; count: number; units: number }

/**
 * 明細書の給付費明細欄（＝ CSV の明細情報レコード K122-03）に出す行。
 * 国保連取込用 CSV と明細書の印刷の両方がこれを使い、同じ行を出す。
 *
 * 送迎加算の迎え・送りのように同じコード・同じ単位数の内訳は1行にまとめる
 * （国保連の明細書も「送迎加算1 54単位 × 往復の合計回数」の1行になっている）。
 * 内訳がないときは 1日あたり単位数×日数 の概算で1行だけ出す。
 */
export function statementDetailLines(
  c: Pick<ChildBillingInput, 'breakdown' | 'serviceCode' | 'totalDays' | 'totalUnits'>,
): StatementDetailLine[] {
  if (c.breakdown && c.breakdown.length > 0) return mergeSameCode(c.breakdown)
  return [{
    code: c.serviceCode,
    unitCount: c.totalDays > 0 ? Math.round(c.totalUnits / c.totalDays) : c.totalUnits,
    count: c.totalDays,
    units: c.totalUnits,
  }]
}

/**
 * 同じサービスコード・同じ1回あたり単位数の内訳を1行にまとめる（並び順は最初に出てきた順）。
 * 名前が違うとき（「送迎加算（迎え）」と「送迎加算（送り）」）は、末尾の（ ）を外してそろえば
 * その名前（「送迎加算」）に、そろわなければ「・」でつなぐ。
 */
export function mergeSameCode(lines: StatementDetailLine[]): StatementDetailLine[] {
  const merged = new Map<string, StatementDetailLine & { names: string[] }>()
  for (const l of lines) {
    const key = `${l.code}|${l.unitCount}`
    const prev = merged.get(key)
    if (prev) {
      prev.count += l.count
      prev.units += l.units
      if (l.name && !prev.names.includes(l.name)) prev.names.push(l.name)
    } else {
      merged.set(key, {
        code: l.code, unitCount: l.unitCount, count: l.count, units: l.units,
        names: l.name ? [l.name] : [],
      })
    }
  }
  return [...merged.values()].map(({ names, ...l }) => ({ ...l, name: mergedName(names) }))
}

function mergedName(names: string[]): string | undefined {
  if (names.length <= 1) return names[0]
  const stripped = [...new Set(names.map((n) => n.replace(/[（(][^（）()]*[）)]\s*$/, '').trim()))]
  if (stripped.length === 1 && stripped[0]) return stripped[0]
  return names.join('・')
}
