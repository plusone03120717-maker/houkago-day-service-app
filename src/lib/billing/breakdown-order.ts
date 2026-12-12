/**
 * 請求明細のサービスコード別内訳の並び順（2026-12-04 スタッフの要望で「単位数の多い順」から変更）。
 *
 * 国保連に出す明細書と同じ並びにしてほしい、という要望。手元に国保連の明細書の見本がないため、
 * 依頼主の決定で「基本報酬を先頭に、そのあとはサービスコードの順」にした。
 * サービスコードは英字を含むもの（63H574 など）が数字だけのものより後ろに来るので、
 * 単純なコード順だと基本報酬が最後になる。そのため基本報酬だけ先に出す。
 * コードのない行（設定もれ）は最後。同じコードは名前の順。
 *
 * この並びは、請求明細の画面・国保連取込用 CSV の明細情報レコード・明細書の印刷でそのまま使われる。
 */
export function sortBreakdownForStatement<T extends { code: string | null; name: string }>(
  lines: T[],
  isBasic: (line: T) => boolean,
): T[] {
  return [...lines].sort((a, b) => {
    const basicA = isBasic(a) ? 0 : 1
    const basicB = isBasic(b) ? 0 : 1
    if (basicA !== basicB) return basicA - basicB
    if (a.code === null && b.code !== null) return 1
    if (a.code !== null && b.code === null) return -1
    if (a.code !== null && b.code !== null && a.code !== b.code) return a.code < b.code ? -1 : 1
    return a.name.localeCompare(b.name, 'ja')
  })
}

/**
 * 保存済みの内訳（billing_details.service_breakdown）を並べ直す。
 * 12/4 より前に作った明細は単位数の多い順で保存されているので、画面・CSV・明細書の印刷で読むときに並べ直す
 * （再集計すると手で直した額も作り直されるため、並びのためだけに再集計させない）。
 * 基本報酬かどうかは、代表のサービスコード（billing_details.service_code）と同じコードか、名前に「基本報酬」を含むかで見る
 */
export function sortStoredBreakdown<T extends { code: string | null; name?: string }>(
  lines: T[],
  serviceCode: string | null | undefined,
): T[] {
  const named = lines.map((l) => ({ ...l, name: l.name ?? '' }))
  return sortBreakdownForStatement(
    named,
    (l) => (!!serviceCode && l.code === serviceCode) || l.name.includes('基本報酬'),
  ) as unknown as T[]
}

/**
 * 国保連取込用 CSV の明細情報レコード（K122-03）と明細書の印刷に出す行。
 * 並びは sortStoredBreakdown と同じ。コードのない行（設定もれ）と 0 単位の行だけ外す。
 * 減算の行（単位数がマイナス）は外さない。外すと明細情報レコードの合計が
 * 集計情報レコードの給付単位数と合わなくなり、返戻のおそれがある（2026-12-04 修正）。
 */
export function statementLines<T extends { code: string | null; name?: string; units: number }>(
  lines: T[],
  serviceCode: string | null | undefined,
): Array<T & { code: string }> {
  return sortStoredBreakdown(lines, serviceCode)
    .filter((l): l is T & { code: string } => l.code != null && l.units !== 0)
}
