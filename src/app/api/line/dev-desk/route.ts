import { NextRequest, NextResponse, after } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/support/bot'
import { loadManualText } from '@/lib/support/manual'
import { loadInternalManualText } from '@/lib/internal-manual/knowledge'
import {
  devDeskSecret,
  getDisplayName,
  getMessageContent,
  replyText,
  verifyLineSignature,
} from '@/lib/dev-desk/line'
import { triageMessage, type DevDeskKind, type TriageResult } from '@/lib/dev-desk/triage'
import { receivedMessage } from '@/lib/dev-desk/messages'
import { handleCheckPostback, parseCheckPostback } from '@/lib/dev-desk/check-actions'
import {
  bumpItem,
  createItem,
  findOrCreateMember,
  findQuotedMessage,
  linkMessages,
  listOpenItems,
  parseItemCode,
  recentHistory,
  recentOpenItem,
  saveIncoming,
  saveOutgoing,
  touchMember,
  unassignedAttachments,
  type DevDeskMember,
} from '@/lib/dev-desk/store'

/**
 * 開発窓口（3人専用の公式 LINE）の Webhook。
 *
 * LINE には先に「受け取った」と返し、Claude での仕分けと返事は after() で続ける。
 * Claude の返事に数秒かかっても、LINE 側で時間切れにならないようにするため。
 *
 * 登録した3人（dev_desk_members.status = active）以外には返事をしない。
 * 友だち追加されたときだけ「登録された方だけが使えます」と1回返す。
 */

type LineEvent = {
  type: string
  webhookEventId?: string
  replyToken?: string
  /** 毎朝の点検のお知らせのボタン（chk|<id>|y／n） */
  postback?: { data?: string }
  source?: { type?: string; userId?: string }
  /** quotedMessageId：LINE の「リプライ」で引用した文の ID（文のときだけ） */
  message?: { id: string; type: string; text?: string; fileName?: string; quotedMessageId?: string }
}

const NOT_REGISTERED =
  'このアカウントは、登録された方だけが使えます。登録が済むまでお待ちください。'

const WELCOME =
  '開発窓口です。管理アプリの使い方の質問・データの確認や直し・アプリの要望を、ここに送ってください。\n' +
  '使い方の質問にはすぐお答えします。調べものや直しは受付番号（R-001 など）をお知らせし、パソコンの Claude が対応します。\n' +
  'スクリーンショットも送れます。'

export async function POST(req: NextRequest) {
  const secret = devDeskSecret()
  if (!secret) {
    // チャネルの鍵をまだ入れていないとき
    return NextResponse.json({ error: 'not configured' }, { status: 503 })
  }

  const rawBody = await req.text()
  if (!verifyLineSignature(rawBody, req.headers.get('x-line-signature') ?? '', secret)) {
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 })
  }

  let events: LineEvent[] = []
  try {
    events = (JSON.parse(rawBody).events ?? []) as LineEvent[]
  } catch {
    return NextResponse.json({ error: 'bad request' }, { status: 400 })
  }

  after(async () => {
    const admin = createAdminClient()
    for (const event of events) {
      try {
        await handleEvent(admin, event)
      } catch (error) {
        console.error('dev-desk: 処理に失敗', error)
      }
    }
  })

  return NextResponse.json({ ok: true })
}

async function handleEvent(admin: SupabaseClient, event: LineEvent) {
  const lineUserId = event.source?.userId
  // 1対1だけ受ける（グループに入れられても反応しない）
  if (!lineUserId || event.source?.type !== 'user') return
  if (event.type !== 'follow' && event.type !== 'message' && event.type !== 'postback') return

  const member = await findOrCreateMember(admin, lineUserId, () => getDisplayName(lineUserId))
  if (!member) return

  if (event.type === 'follow') {
    if (event.replyToken) {
      await replyText(event.replyToken, member.status === 'active' ? WELCOME : NOT_REGISTERED)
    }
    return
  }

  await touchMember(admin, member.id)
  if (event.type === 'postback') return handlePostback(admin, member, event)
  // 登録していない人・止めた人には返事をしない。届いた中身も残さない
  if (member.status !== 'active' || !event.message || !event.replyToken) return

  const reply = async (text: string, itemId: string | null = null) => {
    const sent = await replyText(event.replyToken!, text)
    await saveOutgoing(admin, {
      member_id: member.id,
      item_id: itemId,
      text,
      sender: 'bot',
      line_message_id: sent || null,
    })
  }

  switch (event.message.type) {
    case 'text':
      return handleText(admin, member, event.message, reply)
    case 'image':
    case 'file':
      return handleAttachment(admin, member, event.message, reply)
    case 'sticker':
      return
    default:
      return reply('ここでは、文章と画像・ファイルを受け取れます。動画や音声は、文章か画像で送ってください。')
  }
}

type Reply = (text: string, itemId?: string | null) => Promise<void>

/**
 * 毎朝の点検のお知らせの「変更する／変更しない」ボタン（@/lib/dev-desk/check-actions）。
 * 押したことと返事を、やり取りの記録にも残す。
 */
async function handlePostback(admin: SupabaseClient, member: DevDeskMember, event: LineEvent) {
  if (member.status !== 'active' || !event.replyToken) return
  const parsed = parseCheckPostback(event.postback?.data ?? '')
  if (!parsed) return
  await saveIncoming(admin, {
    member_id: member.id,
    kind: 'text',
    text: `（ボタン：${parsed.yes ? '変更する' : '変更しない'}）`,
    line_message_id: `postback:${event.webhookEventId ?? `${parsed.id}:${Date.now()}`}`,
  })
  const text = await handleCheckPostback(admin, {
    id: parsed.id,
    yes: parsed.yes,
    memberId: member.id,
    isApprover: member.is_approver,
    memberLabel: member.label,
  })
  const sent = await replyText(event.replyToken, text)
  await saveOutgoing(admin, { member_id: member.id, text, sender: 'bot', line_message_id: sent || null })
}

async function handleText(
  admin: SupabaseClient,
  member: DevDeskMember,
  message: NonNullable<LineEvent['message']>,
  reply: Reply
) {
  const text = message.text ?? ''
  // 「これを画像にして」のように、LINE のリプライで前の文を引用して頼まれたとき
  const quoted = await findQuotedMessage(admin, member.id, message.quotedMessageId)
  const messageId = await saveIncoming(admin, {
    member_id: member.id,
    kind: 'text',
    text,
    line_message_id: message.id,
    quoted_message_id: quoted?.id ?? null,
  })
  if (!messageId) return // 送り直しで2回目に届いたもの

  const openItems = await listOpenItems(admin, member.id)

  const result: TriageResult = await (async () => {
    try {
      const [manual, internalManual, history] = await Promise.all([
        loadManualText(),
        loadInternalManualText(admin),
        recentHistory(admin, member.id, messageId),
      ])
      return await triageMessage({
        text,
        memberLabel: member.label ?? '登録ずみの人',
        openItems,
        history,
        quoted,
        manual,
        internalManual,
      })
    } catch (error) {
      // 仕分けに失敗しても取りこぼさないよう、受付にしておく（PC の Claude Code が読む）
      console.error('dev-desk: 仕分けに失敗', error)
      return {
        action: 'new_item',
        kind: 'other',
        title: '（自動の仕分けに失敗した文）',
        containsPersonalInfo: true,
      } satisfies TriageResult
    }
  })()

  if (result.action === 'answer' || result.action === 'chat') {
    await reply(result.reply)
    return
  }

  if (result.action === 'add_to_item') {
    const itemNo = parseItemCode(result.itemCode)
    const { data } = await admin
      .from('dev_desk_items')
      .select('id')
      .eq('member_id', member.id)
      .eq('item_no', itemNo ?? -1)
      .maybeSingle()
    const itemId = (data as { id: string } | null)?.id
    if (itemId) {
      await linkMessages(admin, [messageId], itemId)
      await bumpItem(admin, itemId, { containsPersonalInfo: result.containsPersonalInfo })
      await reply(`${result.itemCode} に付け足しました。`, itemId)
      return
    }
  }

  // 付け足し先が見つからなかったときも、新しい受付にする
  const newItem: { kind: DevDeskKind; title: string; containsPersonalInfo: boolean } =
    result.action === 'new_item'
      ? result
      : { kind: 'other', title: '（付け足し先が見つからなかった文）', containsPersonalInfo: result.containsPersonalInfo }

  const item = await createItem(admin, {
    member_id: member.id,
    kind: newItem.kind,
    title: newItem.title,
    contains_personal_info: newItem.containsPersonalInfo,
  })
  // 文より先に送られていた画像も、この件に付ける
  const attachments = await unassignedAttachments(admin, member.id)
  await linkMessages(admin, [messageId, ...attachments], item.id)
  await reply(receivedMessage(item.code, newItem.kind, attachments.length), item.id)
}

async function handleAttachment(
  admin: SupabaseClient,
  member: DevDeskMember,
  message: NonNullable<LineEvent['message']>,
  reply: Reply
) {
  const kind = message.type === 'image' ? 'image' : 'file'
  const content = await getMessageContent(message.id)
  let storagePath: string | null = null
  if (content) {
    const month = new Date().toISOString().slice(0, 7)
    const ext = kind === 'image' ? extFromType(content.contentType) : safeExt(message.fileName)
    storagePath = `${member.id}/${month}/${message.id}${ext}`
    const { error } = await admin.storage
      .from('dev-desk')
      .upload(storagePath, content.data, { contentType: content.contentType, upsert: true })
    if (error) {
      console.error('dev-desk: 画像・ファイルの保存に失敗', error)
      storagePath = null
    }
  }

  const messageId = await saveIncoming(admin, {
    member_id: member.id,
    kind,
    text: message.fileName ?? null,
    storage_path: storagePath,
    line_message_id: message.id,
  })
  if (!messageId) return

  if (!storagePath) {
    await reply('画像・ファイルを保存できませんでした。もう一度送ってください。')
    return
  }

  const item = await recentOpenItem(admin, member.id)
  if (item) {
    await linkMessages(admin, [messageId], item.id)
    await bumpItem(admin, item.id)
    await reply(`${kind === 'image' ? '画像' : 'ファイル'}を ${item.code} に付けました。`, item.id)
    return
  }
  await reply('受け取りました。続けて、何についてのものかを文章で送ってください。')
}

function extFromType(contentType: string): string {
  if (contentType.includes('png')) return '.png'
  if (contentType.includes('gif')) return '.gif'
  if (contentType.includes('webp')) return '.webp'
  return '.jpg'
}

function safeExt(fileName: string | undefined): string {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(fileName ?? '')
  return m ? `.${m[1].toLowerCase()}` : ''
}

