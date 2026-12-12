/**
 * 利用者負担上限額管理結果票を jFax で送る先（2026-12-04 スタッフの要望）。
 * 表示中の児童が全員使っている他の事業所にだけ送れる。同じ事業所なら複数人まとめて送れる。
 * 1人でも使っていない事業所には、ほかの児童の結果票が届いてしまうので送らない。
 * 2人以上のときは、事業所番号（10桁）がそろっている行だけを共通とみなす。
 * 名前だけの行は、同じ名前の別の店舗かもしれないので、絞りこみの案内に回す。
 */
type OfficeLine = { officeNumber: string; officeName: string }

/** 事業所は事業所番号で見分ける（番号が空の行は名前で） */
const officeKey = (o: OfficeLine) => o.officeNumber || o.officeName

export function resultFaxTargets<L extends OfficeLine>(
  children: Array<{ offices: L[] }>,
  selfOfficeNumber: string,
): { common: L[]; partialNames: string[] } {
  const others = (c: { offices: L[] }) =>
    c.offices.filter((o) => officeKey(o) && o.officeNumber !== selfOfficeNumber)
  if (children.length === 0) return { common: [], partialNames: [] }
  const multi = children.length > 1
  const common = others(children[0]).filter((o, i, arr) =>
    (!multi || /^\d{10}$/.test(o.officeNumber)) &&
    arr.findIndex((x) => officeKey(x) === officeKey(o)) === i &&
    children.every((c) => others(c).some((x) => officeKey(x) === officeKey(o))))
  const partialNames = [...new Set(children.flatMap(others)
    .filter((o) => !common.some((x) => officeKey(x) === officeKey(o)))
    .map((o) => o.officeName || o.officeNumber))]
  return { common, partialNames }
}
