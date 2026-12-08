/**
 * ユニットの並び順（2026-12-08 スタッフの要望）。
 *
 * 出席管理・国保連請求・利用者負担額では、ユニットを
 * 「プラスワン1 → プラスワン2 → 児童発達支援」の順に並べる。
 * それ以外のユニット（プログラミング・英会話など、請求しないユニット）はそのあとに名前順。
 *
 * これまでは名前順（order('name')）だったため、児童発達支援がプログラミングのあとに来ていた。
 * ユニットの名前を変えたときは、ここの UNIT_ORDER も直す。
 * 画面（クライアント）とサーバーの両方から使うので、依存の無い関数だけを置く。
 */

/** 先に並べるユニットの名前（この順） */
export const UNIT_ORDER = ['プラスワン1', 'プラスワン2', '児童発達支援'] as const

/** 全角の数字・空白をそろえてから比べる（「プラスワン１」「プラスワン 1」も同じに扱う） */
function normalize(name: string): string {
  return name
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\s　]/g, '')
}

/** 並び順の番号。UNIT_ORDER にないユニットは後ろ */
export function unitRank(name: string | null | undefined): number {
  if (!name) return UNIT_ORDER.length
  const i = (UNIT_ORDER as readonly string[]).indexOf(normalize(name))
  return i === -1 ? UNIT_ORDER.length : i
}

/** ユニットどうしを比べる（UNIT_ORDER の順 → 名前順） */
export function compareUnitNames(a: string | null | undefined, b: string | null | undefined): number {
  // ユニットが分からないもの（名前が無い）は、いちばん後ろ
  if (!a !== !b) return a ? -1 : 1
  return unitRank(a) - unitRank(b) || (a ?? '').localeCompare(b ?? '', 'ja')
}

/** ユニットの一覧を並べかえた新しい配列を返す（元の配列は変えない） */
export function sortUnits<T extends { name: string }>(units: readonly T[]): T[] {
  return [...units].sort((a, b) => compareUnitNames(a.name, b.name))
}
