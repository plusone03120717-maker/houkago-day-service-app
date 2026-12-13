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

## 切り替えのための準備（2026-12-10 に済ませたもの）

本番には触らず、移行ブランチの中だけで用意した。マージした時点で、Vercel 側は「古いアドレス → 新しいアドレスへの転送」だけになる。デバッグ担当（Opus）の点検の指摘も直した。

| もの | 中身 |
|---|---|
| 本番のアドレス | **houkago.plus-one-naruse.com**（12/7 の候補のまま）。名前を変えるときは `src/lib/production-url.ts`・`wrangler.jsonc` の routes・`vercel.json` の redirects・`scripts/cf.mjs` の PRODUCTION_APP_URL・`.env.cloudflare-production` をそろえる |
| `wrangler.jsonc` | 本番（houkago-app）に、そのアドレスを custom_domain で付けた。本番は workers.dev とプレビューのアドレスを出さない。試験環境は `routes: []`・workers.dev だけ（本番のアドレスを引き継がない） |
| セキュリティ用のヘッダー | 前は vercel.json だけで付けていた（ほかのサイトに枠で埋めこませない X-Frame-Options など5つ）。Workers は vercel.json を読まないので、画面には `next.config.ts` の headers()、静的なファイルには `public/_headers` で付けるようにした |
| 保護者ログインの回数制限 | Workers では送り元の IP を `cf-connecting-ip` から読む（x-forwarded-for は利用者が偽れるため） |
| 古いアドレスの書きこみ | 月初めの請求の知らせ（cron・手で動かすスクリプト）と FAX の点検スクリプトのリンクを、`src/lib/production-url.ts` の1か所から読むようにした |
| `vercel.json` | crons と headers を外し、古いアドレス（houkago-day-service-app-kotti.vercel.app）で開かれたら、同じパスのまま新しいアドレスへ一時的な転送（307）をするようにした。307 なので、戻すときにブラウザに残らない |
| `scripts/cf.mjs` | `secrets-production`（本番の Worker に秘密の値を入れる。値はファイルに書かず wrangler に直接わたす）と `deploy-production --cutover`（本番に出す）を足した。本番の DB でない・アドレスが違う・要る値が空・保存していない変更がある・GitHub と食い違う・ブランチが master（切り替えの日だけ feat/cloudflare-migration）でない、のどれかなら止まる。空の任意の値は名前を出して知らせる。`.env`・`.env.local` などがフォルダにあると、組み立てに値がまぎれこむので止まる |
| 本番の値の入れ物 | `.env.cloudflare-production`（Git に入れない）。名前だけ並べてあり、値はまだ空。`.env.production` という名前は Next.js と OpenNext が組み立てのときに自動で読むので使わない |

本番の値は 12/12 に Vercel から取り出して `.env.cloudflare-production` に写した。Vercel で「Sensitive」の値は取り出せないので、次のように埋めた：

| 名前 | どうしたか |
|---|---|
| NEXT_PUBLIC_LIFF_ID・NEXT_PUBLIC_LIFF_STAFF_ID | 本番の画面のプログラム（公開されている）から読んだ。保護者用 2010543259-9JWQ12z8・スタッフ用 2010803275-Sm20jNsR |
| LINE_CHANNEL_ID | 保護者用 LIFF の前半（2010543259）。手元の .env.local とも一致 |
| LINE_LIFF_STAFF_URL | `https://liff.line.me/` ＋スタッフ用 LIFF の ID（試験環境と同じ形） |
| JFAX_GMAIL_USER | `src/lib/fax/send-jfax.ts` に書いてあるアドレス |
| LINE_PARENT_CHANNEL_ACCESS_TOKEN | 12/12、LINE Developers の「ぷらすわん放課後デイ」（チャネル 2010543102・@427bkrak）の長期トークンを「コピー」で写した（再発行はしていない）。bot/info で有効を確かめた（何も送っていない） |
| JFAX_GMAIL_APP_PASSWORD | 12/12 に新しいアプリ パスワード「jFax Cloudflare」を作って入れた（Vercel が使う「jFax」は残してある。Vercel を止めたら「jFax」は消してよい）。Gmail へのログインだけ確かめた（送っていない） |
| Turnstile の2つ・LIFF_STAFF_CHANNEL_ID・SUPPORT_BOT_MODEL | 今の本番にも無い。空のままでよい |

## 切り替えの手順表

### 前日まで

1. **本番の値をそろえる**（依頼主の操作が1つ要る）
   - 依頼主：`npx vercel login`（plus One のアカウント）。
   - Claude：Vercel につないである元のリポジトリ（`F:\放課後デイサービス管理アプリ`。`.vercel` がある）で `npx vercel env pull <scratchpad>/vercel-production.env --environment=production` を動かして取り出す。C:\houkago-cloudflare には `.vercel` が無いので、そこでは動かさない（別のプロジェクトを作ってしまうおそれ）。取り出した値を `.env.cloudflare-production` に写し、取り出したファイルは消す。NEXT_PUBLIC_APP_URL は新しいアドレスのまま。Vercel で「Sensitive」の値は取り出せないので、LINE Developers・Turnstile の画面から写す。
2. **LINE の Webhook を2つとも見る**：スタッフ用・保護者用の公式アカウントの Messaging API の Webhook URL を、いま何が登録されているかを控える（アプリには `/api/line/webhook` と `/api/line-webhook` の2つがあり、中身が違う。操作マニュアルは `/api/line-webhook` を案内している）。当日は**パスは今のまま、ホスト名だけ**変える。
3. **Turnstile**：今の本番（Vercel）には Turnstile の値が入っていない（12/12 に取り出して確認）。保護者ログインは Turnstile なしで動いているので、切り替えでも入れない（入れるなら別の件として、サイトキーを作ってから）。
4. master の最新を移行ブランチに取りこみ、試験環境に出して、ログイン・出席・国保連 CSV を確かめる。vercel.json に新しい cron が増えていたら、`wrangler.jsonc` と `cloudflare/worker.ts` に写し、vercel.json からは外す。移行ブランチの Vercel のプレビュー版の組み立てが通っていることも見る（マージのあとの Vercel の組み立てが失敗しないように）。
5. デバッグ担当に点検させる。
6. **前日から当日のマージまで、master へのマージを止める**（PR の自動マージも止める）。あいだに入ると、本番に出す版からその分が抜ける。

Supabase の URL の設定は変えなくてよい（アプリはメールのリンクを使っていない。12/10 確認）。

### 当日（平日の 10:00〜14:00 に行う）

決まった時刻の処理は日本時間で 6:00・7:00（月末）・20:30・土曜0:00・日曜17:00/18:00。

1. **Vercel の Cron を止める**：Vercel の画面の Settings → Cron Jobs で「Disable Cron Jobs」。これで、作業が長引いても LINE が二重に送られない（この設定は、新しいデプロイや Instant Rollback のあとも止まったまま残る）。
2. `node scripts/cf.mjs secrets-production`（本番の Worker に値を入れる。空の任意の値が出たら、その機能が要るかを見て直す）
3. `node scripts/cf.mjs deploy-production --cutover`（feat/cloudflare-migration から、組み立てて本番に出す。新しいアドレスの DNS と証明書が自動で作られる。ここから本番の cron は Cloudflare だけ）
4. 新しいアドレスで確かめる：ログイン（スタッフ）・ダッシュボード・出席管理・国保連請求。国保連 CSV は、Vercel と Cloudflare の両方から11月分を出してハッシュを比べる（どちらも DB は本番。出すと「CSV出力済」の印がつくので、締めで出し終わった月で行う）。
5. LINE Developers（依頼主に画面を開いてもらう）：
   - 保護者用 LIFF とスタッフ用 LIFF のエンドポイント URL のホスト名を houkago.plus-one-naruse.com に変える（パスは今と同じ）。
   - Webhook が登録されている公式アカウントの Webhook URL も、ホスト名だけ変える（パスは前日に控えたもの）。「検証」で成功を見る。
   - スマホで保護者 LIFF・スタッフ LIFF が開くことを見る。
6. 移行ブランチを master にマージする（PR）。Vercel が出し直され、古いアドレスは新しいアドレスへ転送になる。`curl -sI "https://houkago-day-service-app-kotti.vercel.app/login?x=1"` で、Location が新しいアドレスの `/login?x=1` になることを見る。
7. Cloudflare の Workers Builds を GitHub の master につなぐ（下の「切り替えのあと」）。つなぎ終わったら master へのマージを再開する。
8. スタッフに新しいアドレスを伝える（文面は Claude が書いて yomiyasu で推敲）。あわせて「保護者から『ログインし直しになった』『パスワードを忘れた』という問い合わせが来るかもしれない」と伝える（ログインの状態と、ブラウザに保存したパスワードはアドレスごとなので、ブラウザで開く保護者は1回ログインし直しになる。LINE から開く保護者は影響なし）。
9. Cloudflare の記録（Observability）でエラーを見張る。翌朝 6:00 の anomaly-check と夜 20:30 の punch-reminder が1回ずつ動いたことを見る。
10. 切り替えたあとで確かめる（12/7 の決定）：FAX の送信・AI の相談窓口。

### 戻し方（不具合が出たら・この順番で）

1. Cloudflare の画面で houkago-app の cron（Triggers）を外す（先に外さないと、次の手順で Vercel の cron と二重になる）。
2. Vercel の画面で、マージの前のデプロイに Instant Rollback し、Cron Jobs を「Enable」に戻す（転送が無くなり、cron が Vercel に戻る）。Hobby のプランでは1つ前のデプロイにしか戻せないので、切り替えのマージのあと、戻すかどうかが決まるまでは master に別のマージを入れない。
3. LINE Developers の LIFF 2つと Webhook の URL のホスト名を、Vercel のアドレスに戻す（Vercel が転送をやめてから。転送中の Vercel に Webhook を向けると、LINE は 307 をたどらないので受け取りに失敗する）。
4. 新しいアドレスは残しておいてよい。

### 切り替えのあと

- **更新の出し方**：今は master にマージすると Vercel が自動で出し直している。切り替えのあとは Cloudflare に出す必要がある。Cloudflare の Workers Builds を GitHub につなぎ、master へのマージで自動で出るようにする（公開用の値は Cloudflare の画面に置くので、公開リポジトリの GitHub には出ない）。つなぐまでは、PR の自動マージを止め、マージのたびに master で `node scripts/cf.mjs deploy-production --cutover` を動かす。
- 1〜2週間問題がなければ、Vercel の放デイのプロジェクトを止める（転送が無くなるので、その前にスタッフのブックマークが新しいアドレスになっているか確かめる）。Vercel の別名のアドレス（チームの別名など）では、止めるまで古いアプリが本番の DB のまま開ける。気になるなら Vercel の画面で別名を外す。
- **2026-12-13 19:02 に Vercel のプロジェクトを一時停止した**（依頼主が 12/12 に「1日たったら止めてよい」と決めたため、1〜2週間を待たずに止めた）。止め方と戻し方は、下の「2026-12-13 Vercel を一時停止した」。

## 2026-12-12 本番を切り替えた

予定の14時を早め、9時台に切り替えた（土曜で、次の自動の知らせが20:30だったため）。

1. Vercel の Cron Jobs を画面で Disable にした（6つ）。
2. `secrets-production` で値を15個入れ、`deploy-production --cutover` で feat/cloudflare-migration（9b68d25）を出した。
3. 新しいアドレスで、画面・LIFF の画面・API の認証・ヘッダーを確かめた。組みこまれた値は本番の DB と本番の LIFF だけだった。
4. LINE：スタッフ用の公式アカウントの Webhook を API で変え、検証が通った。保護者用 LIFF 2つ（利用連絡・アカウント登録、どちらも `/liff/register`）とスタッフ用 LIFF（`/liff/staff`）の行き先を画面で変えた。保護者用の公式アカウントには Webhook がない。リッチメニューは2つとも `liff.line.me` のリンクなので変えていない。
5. PR #107 をマージした。古いアドレスはパスとクエリを保ったまま新しいアドレスへ 307 で転送される（`/` だけはアプリの `/login` を経由する）。
6. スタッフでログインし、メニューの27ページがすべて開くこと、ダッシュボード・国保連請求・出席・送迎の中身が出ることを確かめた。

### 更新の出し方（Workers Builds）

同じ日に、Cloudflare の Workers Builds を GitHub の放デイのリポジトリにつないだ。master に push すると、Cloudflare が組み立てて本番に出す。

| 設定 | 値 |
|---|---|
| 本番ブランチ | master（ほかのブランチの組み立てはしない） |
| 組み立ての命令 | `npm run cf:build` |
| 出す命令 | `npx opennextjs-cloudflare deploy` |
| 組み立て用の値 | NEXT_PUBLIC_SUPABASE_URL・NEXT_PUBLIC_SUPABASE_ANON_KEY・NEXT_PUBLIC_APP_URL・NEXT_PUBLIC_LIFF_ID・NEXT_PUBLIC_LIFF_STAFF_ID、SUPABASE_SERVICE_ROLE_KEY（組み立て用の見本の値 build-placeholder） |

- GitHub の Cloudflare のアプリは、放デイのリポジトリ1つだけに入れた。
- 秘密の値（Worker の secret）は組み立てでは変わらない。足すときは `secrets-production` か Cloudflare の画面で入れる。
- 公開用の値を変えたときは、Cloudflare の画面の「ビルド」→「変数とシークレット」も直す（組み立てに組みこまれるため）。
- 組み立てが失敗しても、本番は前のバージョンのまま動く。

## 2026-12-13 Vercel を一時停止した

切り替えの翌日（日曜）19時に、動きを確かめてから Vercel のプロジェクト houkago-day-service-app-kotti を一時停止した。プロジェクトは消していない。

### 止める前に確かめたこと

- PR #107（切り替え）と #108（記録）は master にマージ済み。
- 新しいアドレスの `/login` は 200。古いアドレスは `/login?x=1` を新しいアドレスの `/login?x=1` へ 307 で転送していた。
- Cloudflare の Observability（houkago-app・この24時間）：成功 5,071 件、エラー 2 件。エラーは 12/13 1:49 の「Network connection lost」と 8:45 の「応答しないまま止められた」1件ずつで、続いてはいない。
- cron は4回ともエラーなし：12/12 20:30（打刻の知らせ）・12/13 6:00（異常の点検）・17:00 と 18:00（日曜の週の予定の知らせ）。
- 不具合の連絡は記録になかった。

### 止め方

- Vercel の REST API の「プロジェクトの一時停止」（`POST /v1/projects/{プロジェクト}/pause`、チームの ID を付ける）を使った。トークンは Vercel CLI のログインのもの（期限が切れていたので `vercel whoami` で更新した）。
- 止めたあと、古いアドレスは 503（`DEPLOYMENT_PAUSED`）を返し、転送もしない。新しいアドレスは 200 のまま。
- Vercel の Cron Jobs は 12/12 から Disable のまま。

### 戻し方

- Vercel の画面でプロジェクトを開き、一時停止を解除する（Resume）。または REST API の `POST /v1/projects/{プロジェクト}/unpause`（チームの ID を付ける）。
- 解除すると、古いアドレスは元どおり新しいアドレスへの 307 転送に戻る。アプリとして Vercel に戻すときは、上の「戻し方（不具合が出たら・この順番で）」に従う。

### まだのこと

- Google の古いアプリ パスワード「jFax」（Vercel 用）は、自動の作業では Google の画面を開けなかったので、まだ消していない。依頼主が https://myaccount.google.com/apppasswords で「jFax」だけを消す（「jFax Cloudflare」は本番の FAX が使っているので消さない）。
