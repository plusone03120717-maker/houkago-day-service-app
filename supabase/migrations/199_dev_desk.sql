-- 開発窓口（3人専用の公式 LINE）の受付記録。
--
-- 依頼主・経営者2人の3人が、公式 LINE の Bot にアプリの要望・不具合・質問を送る。
-- 使い方の質問は Bot（Worker の Claude）がその場で答え、データを見ないとわからない質問や
-- 要望は「受付（R-001 など）」として残し、依頼主の PC の Claude Code が調べて答える。
--
-- どの表も、読み書きはサーバー（service role）と PC の Claude Code だけ。
-- ポリシーは作らないので、ブラウザ（ログインした職員・保護者）からはさわれない。
-- 提案の中身には児童名などの個人情報が入りうるため。

-- LINE で話しかけてくる人。3人以外は pending のまま返事をしない
CREATE TABLE IF NOT EXISTS dev_desk_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  line_user_id TEXT NOT NULL UNIQUE,
  -- LINE のプロフィールの名前（本人が変えられるので、だれかの判定には使わない）
  line_display_name TEXT,
  -- 登録するときに付ける呼び名（依頼主・成瀬佑一さん など）
  label TEXT,
  -- pending = 友だち追加されたが未登録（返事をしない）／active = 使える／blocked = 止めた
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'blocked')),
  -- アプリの書きかえを承認できる人（依頼主だけ）。提案の中身を見られるのもこの人だけ
  is_approver BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  activated_at TIMESTAMPTZ,
  last_message_at TIMESTAMPTZ
);

-- 受付番号（R-001 の数字の部分）
CREATE SEQUENCE IF NOT EXISTS dev_desk_item_no_seq;

-- 受け付けた件。使い方の質問に Bot がその場で答えたものは件にしない（会話だけ残す）
CREATE TABLE IF NOT EXISTS dev_desk_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_no INTEGER NOT NULL UNIQUE DEFAULT nextval('dev_desk_item_no_seq'),
  member_id UUID NOT NULL REFERENCES dev_desk_members(id),
  -- question      = マニュアルでは答えられなかった質問
  -- data_question = データを見ないとわからない質問
  -- data_change   = データの直し（承認なしで PC の Claude Code が直す）
  -- app_change    = アプリの追加・変更・不具合（依頼主の承認が要る）
  -- other         = それ以外
  kind TEXT NOT NULL CHECK (kind IN ('question', 'data_question', 'data_change', 'app_change', 'other')),
  -- received          = 受け付けた（PC の Claude Code がまだ見ていない）
  -- investigating     = PC の Claude Code が調べている
  -- waiting_requester = 要望を出した人の返事を待っている
  -- proposed          = 提案を出して、依頼主の承認を待っている
  -- approved / rejected = 依頼主が承認した／却下した
  -- in_progress       = 作っている
  -- done / cancelled  = 終わった／取りやめ
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN (
    'received', 'investigating', 'waiting_requester', 'proposed',
    'approved', 'rejected', 'in_progress', 'done', 'cancelled'
  )),
  -- 一覧で中身がわかる件名（個人情報を入れない）
  title TEXT NOT NULL,
  -- 送られた文に児童・保護者・スタッフの名前などが入っていたか（Muse に渡す前の目安）
  contains_personal_info BOOLEAN NOT NULL DEFAULT false,
  -- 提案の全文（個人情報が入りうる。見られるのは依頼主だけ）
  proposal TEXT,
  -- Muse に渡せる提案の要約（個人情報を入れない）
  proposal_public TEXT,
  decided_at TIMESTAMPTZ,
  decided_note TEXT,
  -- 終わったときの報告（何をしたか）
  result TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_dev_desk_items_status ON dev_desk_items (status, created_at);
CREATE INDEX IF NOT EXISTS idx_dev_desk_items_member ON dev_desk_items (member_id, updated_at DESC);

-- 送られたもの・返したもの（会話の記録）
CREATE TABLE IF NOT EXISTS dev_desk_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id UUID NOT NULL REFERENCES dev_desk_members(id),
  item_id UUID REFERENCES dev_desk_items(id) ON DELETE SET NULL,
  -- in = 3人から届いた／out = こちらから送った
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  kind TEXT NOT NULL CHECK (kind IN ('text', 'image', 'file', 'other')),
  text TEXT,
  -- 画像・ファイルの置き場所（Storage の dev-desk バケットの中のパス）
  storage_path TEXT,
  -- LINE のメッセージ ID（同じものが2回届いたときに重ねないため）
  line_message_id TEXT UNIQUE,
  -- out のとき、だれが書いたか：bot = Worker の Claude／claude_code = PC の Claude Code
  sender TEXT CHECK (sender IN ('bot', 'claude_code')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_dev_desk_messages_member ON dev_desk_messages (member_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dev_desk_messages_item ON dev_desk_messages (item_id, created_at);

ALTER TABLE dev_desk_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_desk_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_desk_messages ENABLE ROW LEVEL SECURITY;

-- 送られたスクリーンショットなどの置き場所（非公開）。読むのはサーバーと PC だけ
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('dev-desk', 'dev-desk', false, 20971520) -- 20MB
ON CONFLICT (id) DO NOTHING;
