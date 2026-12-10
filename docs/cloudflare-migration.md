# Cloudflare への移行の手引き

放デイ管理アプリを、Vercel から Cloudflare Workers に移すための手引きです。データベース（Supabase）は移さず、アプリを動かす場所だけを変えます。

## 今の状態（2026-11-16）

- 作業ブランチ `feat/cloudflare-migration` で、Cloudflare でも動くように直した。本番は Vercel のまま。
- GitHub Actions（Cloudflare build check）で、Cloudflare 向けの組み立てが通る。圧縮後の大きさは約3.6MB なので、Workers の有料プラン（上限10MB）が要る。
- 同じブランチを Vercel で試しに組み立てても通る。Vercel ではこれまでどおり動く。
- 手元の Workers（workerd）で、ログイン画面と保護者の登録画面が開き、ログインしていないときはログイン画面へ戻されることを確かめた。

## 2026-12-07 の更新

- Cloudflare の Workers の有料プランに、plus One のアカウントで申しこんだ（依頼主）。手元の wrangler も plus One のアカウントでログイン済み。
- master の最新（51件）を取りこんだ。週の予定の決まった時刻の処理3つ（土曜0時の知らせ・日曜17時の安全網・日曜18時の催促）を Cloudflare 側にも足した。
- 試験用のデータベースに、抜けていた migration 193 を当てた（試験用だけ。本番には触っていない）。これで 195 までそろった。
- 試験環境のアドレスは `https://houkago-app-staging.plus-one-naruse.workers.dev` になる（アカウントの workers.dev の名前が plus-one-naruse）。
- このリポジトリは公開なので、試験用の値（公開用のキーも含む）は GitHub に置かない。組み立ては手元で行う。

## 試験環境（2026-11-16 に用意したもの）

- データベース： Supabase に試験用のプロジェクト「houkago-staging」を作り、本番と同じ表の手順をすべて当てた。見本の名前の児童6人・ユニット2つ・いつもの予定と、試験用のログイン（システム管理者とスタッフ）を `npm run seed:staging` で入れた。本番のデータは写していない。
- 値のファイル： 試験用の値は `.env.staging`（Git に入れない）にある。LINE・FAX・AI のキーは入れていないので、試験環境からは送らない。ログイン画面の Turnstile は、Cloudflare が公開している試験用のキーを使う。
- 手元で確かめたこと： `npm run dev:staging` で、試験用の値だけで手元の開発サーバー（localhost:3026）を動かせる。試験用の管理者でログインし、ダッシュボード・利用状況・児童の一覧・送迎管理が開くことを確かめた。
- まだのもの： Cloudflare への試験環境の公開（有料プランが要る）と、試験用の LIFF（行き先にする試験環境のアドレスが決まってから足す）。

## 直したところ

| 所 | 直し方 |
|---|---|
| 操作マニュアル（docs/manual.html） | Workers では実行中にファイルを読めないので、組み立ての前に `scripts/gen-docs-module.mjs` で文字列にして取りこむ |
| FAX のメール（jFax） | nodemailer は Workers から Gmail につながらない。Workers で動くときだけ worker-mailer で送る |
| 決まった時刻の処理（cron） | `cloudflare/worker.ts` が、今と同じ `/api/cron/...` を同じ認証で呼ぶ。時刻は `wrangler.jsonc` に書く。曜日は数字でなく名前（FRI・SUN）で書く（Cloudflare の数字の曜日は Vercel と数え方が違う）。vercel.json に cron を足したら、この2つにも足す |
| 組み立ての出力先 | OpenNext は `.next` しか読まないので、Cloudflare 向けのときだけ `.next` に出す（`scripts/cf.mjs` が `CF_BUILD=1` を付ける） |
| Next.js | OpenNext が 16.4.5 以上を求めるので、16.4.6 に上げた |

## 依頼主の操作が要るところ

1. ~~Cloudflare の Workers の有料プラン（月5ドル）に申しこむ。~~ 2026-12-07 済み（plus One のアカウント）
2. ~~試験用の Supabase のプロジェクトを作る。~~ 2026-11-16 済み（houkago-staging）
3. ~~試験用の LINE を用意する。~~ 2026-12-07 済み（下の「試験用の LINE」）
4. ~~手元で `npx wrangler login` を行う。~~ 済み（plus One のアカウント）

## 試験用の LINE（2026-12-07 に作ったもの）

保護者用の Business ID（ぷらすわん）の中に、本番とは別のプロバイダー「放デイ試験用」を作り、そこにまとめた（LINE のユーザー ID はプロバイダーごとに変わるため、同じプロバイダーにそろえる）。

| もの | 値 | 使いみち |
|---|---|---|
| 公式アカウント | 放デイ試験用（@522badct）・Messaging API のチャネル 2013038331 | スタッフ向け（LINE_CHANNEL_ACCESS_TOKEN）と保護者向け（LINE_PARENT_CHANNEL_ACCESS_TOKEN）の通知を1つで兼ねる。Webhook は `/api/line/webhook`（確認は成功） |
| LINE ログインのチャネル | 放デイ試験用 LIFF（2013038453・公開済み） | LIFF の土台。LINE_CHANNEL_ID |
| 保護者用 LIFF | 2013038453-sK8TPFtd → `/liff/register` | NEXT_PUBLIC_LIFF_ID（本番と同じく、プロフィールだけ・友だち追加オフ） |
| スタッフ用 LIFF | 2013038453-4cUtH6cK → `/liff/staff` | NEXT_PUBLIC_LIFF_STAFF_ID・LINE_LIFF_STAFF_URL |

- 値は手元の `.env.staging` と試験環境の secret に入れた。
- LINE ログインのチャネルは、12/7 に依頼主の了承を得て「公開済み」にした（開発中のままだと保護者用 LIFF が「channel is now developing status」で開かない。公開は取り消せない）。
- 本番の保護者用の公式アカウントには Webhook が無い。Webhook を使うのはスタッフ用の公式アカウント（別の Business ID）。

## 試験環境に出す流れ（2026-12-07 に初めて出した）

1. 手元の `.env.staging`（Git に入れない）に試験用の値を入れておく。
2. `npm run cf:deploy:staging` で、組み立てて試験環境（houkago-app-staging）に出す。公開用の値（NEXT_PUBLIC_...）は `.env.staging` から自動で読み、アドレスは試験環境のものにする。Windows でも動く（ショートカットを作れないときは `scripts/symlink-copy-win.mjs` が中身を写す）。
3. 秘密の値を入れ直すときは、`.env.staging` から要るものだけ（サーバー用のキー・Turnstile の秘密のキー・CRON_SECRET など）を別のファイルに抜き出し、`npx wrangler secret bulk <ファイル> --env staging` で入れる。DB のパスワードや試験用ログインのパスワードは入れない。
4. 試験環境で、全画面・LINE から開く画面（LIFF）・FAX・決まった時刻の処理を確かめる。決まった時刻の処理は試験環境では自動で動かないので、`Authorization: Bearer <CRON_SECRET>` を付けて手で呼ぶ（`?dry=1` で送らずに確かめられるものが多い。anomaly-check は dry が無く、試験用の DB に点検の結果を書く）。

### 2026-12-07 に試験環境で確かめたこと

- ログイン画面が開く。ログインしていないと、ダッシュボード・マニュアル・保護者の画面はログイン画面へ戻される。
- 画面に組みこまれた Supabase の宛先が試験用（rzspybadxbnjbkyzmsyl）で、本番の宛先は入っていない。
- 決まった時刻の処理：合言葉なしは 401。合言葉つきで anomaly-check・schedule-week-remind（dry）・schedule-week-auto-notify（dry）・schedule-week-weekly-notify（dry）が動く。
- ログインしてから（依頼主の指示で Claude が試験用のログインで確認）：
  - 管理者：左の一覧の27画面すべてがエラーなしで開く。出席管理・利用状況・児童管理・送迎管理・国保連請求・操作マニュアルは、見本のデータまで正しく出る。
  - 書きこみ：出席管理で見本の児童に「出席」をつけると保存され、別のログインの画面にも出る。
  - 請求の CSV（Shift_JIS）は書き出せる。国保連の CSV とサービス提供実績記録票は、見本の児童に受給者証の番号などが無いため、アプリの入力チェックで止まる（アプリの不具合ではない）。
  - スタッフ・施設長：ログインでき、役割どおりのメニューが出る。スタッフに見せない画面（タイムカード）はダッシュボードへ戻される。
- スマホ（依頼主の Pixel・ADB で操作）の LINE で：
  - 試験用の公式アカウント @522badct に友だち追加すると、Webhook が受けて返事が届く。
  - 保護者用 LIFF（/liff/register）が開き、LINE の名前が出る。
  - スタッフ用 LIFF（/liff/staff）は、試験用 DB の 佐藤 ドライバー の line_user_id に依頼主の LINE（試験用プロバイダーの ID）を入れると、カレンダーまで開く。入れる前は「スタッフ登録が必要です」と出る（正しい動き）。
  - 通知：試験用のチャネルのキーで依頼主の LINE へ1通送り、スマホの通知に「放デイ試験用」から届いた。punch-reminder は試験用 DB に打刻もれが無く 0 件（送る相手は line_user_id のあるスタッフだけで、試験用 DB では 佐藤 ドライバー だけ）。
- 試験用 DB に残ったもの：anomaly-check の点検の結果5件・見本の児童 青木はな の出席1件・佐藤 ドライバー の line_user_id。
- まだ：国保連の CSV を本物に近い見本のデータで書き出すこと。
- 依頼主の決定（12/7）：
  - AI の相談窓口は使う回数が少ないので、試験環境では確かめず、本番に切り替えたあとに本番で確かめる。
  - FAX は 12/10 の締めのあとに確かめる。

## 2026-12-10 国保連請求の試験

master の最新（#97〜#106・Next.js 16.5.1・前の月の訂正・無償化の負担額0）を取りこんで試験環境に出し直し、国保連請求を通しで試した。

- 見本のデータ：`scripts/seed-staging-billing.sql`（試験用の DB だけ。本番の DB なら止まる）。単位数・サービスコードは試験用の値で、本番の設定は写していない。受給者証8人（放デイ6・児発2）と、10〜11月の出席を入れる。ふつう・上限0円・上限37,200円・別の市町村・祝日（休業日 区分4＋延長）・平日の延長・欠席時対応・保護者の送り・児発・無償化・上限管理（ほかの事業所が管理／当事業所が管理）・前の月の訂正を混ぜた。
- Cloudflare の画面で行ったこと：11月の「出席実績から再集計」（見本ユニットA・B・児童発達支援）、10月の再集計、児童のページで「10月分の訂正を11月分の CSV に載せる」。どれも保存でき、エラーは試験用の設定の抜けだけ（アプリの不具合ではない）。
- 計算の確かめ：上限37,200円の児童は1割の12,942円、上限0円・無償化の児童は0円、上限管理（結果3）の児童は1,600円で、手で計算した値と合った。
- **Cloudflare と Node（Vercel と同じ動き）の突き合わせ：** 同じ試験用の DB・同じログインで、両方から同じ出力を取り、中身のハッシュを比べた。国保連取込用 CSV・サービス提供実績記録票 CSV・訂正分だけの CSV・上限額管理結果票 CSV・参考の CSV 2種・止まるときのエラーの返事の計20本が、**1バイトも違わずに一致**。
- CSV の形の点検：K112・K122・K411 の項目数が仕様（検証スクリプトの値）どおり。通し番号・コントロールレコードの件数・最後の改行（CRLF）・請求書と明細書の合計（月・市町村ごと）も合う。文字は Shift_JIS。
- 印刷用の請求書・明細書・実績記録票・上限管理の画面も Cloudflare で開ける。
- master の検証スクリプト（verify:kokuhoren・kokuhoren-resubmit・service-record・billing・breakdown-order・absent-limit・daytime-add・上限管理2本・児発）はすべて合格。
- 試験用 DB に残したもの：10〜11月の請求データ（CSV 出力済みの印つき）と上限管理の見本。

## 本番に切り替える前に用意するもの

- 本番の値（Vercel の本番の環境変数と同じもの）を `.env.production`（Git に入れない）にまとめ、`wrangler secret bulk` で houkago-app に入れる。
- **本番の Worker（houkago-app）は、切り替えの日まで出さない。** 出した時点で決まった時刻の処理が動き始め、Vercel の cron と二重に LINE が送られるため。切り替えの日に、Cloudflare に出すのと同時に vercel.json の crons を外して Vercel を出し直す（または Vercel の画面で Cron を止める）。
- 本番のアドレスは **plus-one-naruse.com のサブドメイン** にする（12/7 依頼主の決定・作業は 12/10 のあと）。名前は切り替えの準備のときに決める（候補：houkago.plus-one-naruse.com）。
  - plus-one-naruse.com は登録はエックスサーバーだが、DNS はすでに Cloudflare（houkago-app と同じ plus One のアカウント 9612750a…）。エックスサーバーは触らずに済み、費用も増えない。
  - 足し方：wrangler.jsonc の本番に `"routes": [{ "pattern": "<名前>.plus-one-naruse.com", "custom_domain": true }]` を書いて出す（または Cloudflare の画面の Worker の「ドメインとルート」で足す）。DNS のレコードは自動で作られる。
  - 今は `*.plus-one-naruse.com` のワイルドカードがエックスサーバーの「無効なURLです」の画面に向いている（12/7 確認）。Worker のアドレスを足すと、その名前だけ Worker が優先される。
  - NEXT_PUBLIC_APP_URL をそのアドレスにして組み立てる。`src/app/api/cron/billing-month-start/route.ts`・`scripts/fax-check.ts`・`scripts/run-billing-month-start.ts` に書いてある vercel.app のアドレスも直す。
- 古いアドレス（houkago-day-service-app-kotti.vercel.app）を開いた人は、新しいアドレスへ自動で移す（Vercel 側に転送を入れる）。ブラウザでログインする保護者のブックマークやホーム画面のアイコンがそのまま使えるので、保護者へのお知らせは要らない。LINE から開く人は liff.line.me のリンクが変わらないので影響なし。スタッフには新しいアドレスを1回伝える。戻すときは転送を外す。
- Turnstile（ログイン画面）の本番のサイトキーの「使ってよいホスト名」に、新しいアドレスを足す。
- Supabase（本番）の Authentication の URL の設定（Site URL・Redirect URLs）に新しいアドレスを足す（メールのリンクなどを使っている場合）。
- LINE Developers：保護者・スタッフの LIFF のエンドポイント URL と、Messaging API の Webhook URL を新しいアドレスに変える（切り替えの日に。戻すときは Vercel のアドレスに戻す）。

## 本番に切り替える日

- 12/10 の国保連の締めのあと、利用の少ない日に切り替える。
- Vercel は消さずに残す。不具合が出たら、LIFF のアドレスと LINE の Webhook の URL を Vercel のアドレスに戻すだけで元に戻せる。
- 切り替えた日は Cloudflare の記録（Observability）でエラーを見張る。
- 1〜2週間問題がなければ、Vercel の放デイのプロジェクトを止める。
