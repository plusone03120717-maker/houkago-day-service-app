import type { DevDeskKind } from './triage'

/** 受付したときの返事（どの種類かで、このあと何が起きるかを伝える） */
export function receivedMessage(code: string, kind: DevDeskKind, attachmentCount: number): string {
  const next: Record<DevDeskKind, string> = {
    question: 'パソコンの Claude が調べてお返事します。',
    data_question: 'パソコンの Claude がデータを調べてお返事します。',
    data_change: 'パソコンの Claude が確かめて直し、何をどう変えたかをお知らせします。',
    app_change: 'パソコンの Claude が直し方の案を作ります。大石彰人さんの承認を受けてから作ります。',
    other: 'パソコンの Claude が確かめてお返事します。',
  }
  const lines = [`受け付けました（${code}）。`, next[kind]]
  if (attachmentCount > 0) lines.push(`先に送られた画像・ファイル ${attachmentCount} 件も、この件に付けました。`)
  return lines.join('\n')
}
