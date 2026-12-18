-- 開発窓口：毎朝の「明らかな入れ間違い」の点検を、開発窓口の LINE で成瀬友美さんへ知らせる（2026-12-18 依頼主）。
--
-- 知らせた1件ずつを残し、直し方が1つに決まる件には「変更する／変更しない」のボタンを付ける。
-- ボタンを押したら、Webhook（Cloudflare）がアプリと同じ処理で DB を書き換える。
-- 押すこと自体を承認とみなす（同日 依頼主「そのまま承認で大丈夫です」）。
-- 書き換える前の値は backup に残す。
CREATE TABLE IF NOT EXISTS dev_desk_check_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 知らせた日（日本時間）と、その日のお知らせの中の番号（「3番を〜にして」と返事できるように）
  notice_date DATE NOT NULL,
  no INTEGER NOT NULL,
  member_id UUID NOT NULL REFERENCES dev_desk_members(id),
  -- 点検の項目の ID（hk-time-missing-xxxxxxxx など）と条件の名前
  check_id TEXT NOT NULL,
  rule TEXT NOT NULL,
  -- 当たった記録（ボタンのない件を、返事で「3番を直して」と頼まれたときに PC の Claude が探す手がかり）
  record_table TEXT,
  record_id TEXT,
  -- 知らせた文（日付・ユニット・子ども・何が起きているか・直し方）
  summary TEXT NOT NULL,
  -- ボタンで直すときの中身（{ type, label, 対象の id, 知らせたときの値 }）。ボタンのない件は null
  action JSONB,
  -- open = まだ／applied = ボタンで直した／declined = 「変更しない」／stale = 押したときにはデータが変わっていた
  -- failed = 直せなかった／superseded = 次の日のお知らせに置きかわった
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'applied', 'declined', 'stale', 'failed', 'superseded')),
  decided_at TIMESTAMPTZ,
  decided_by UUID REFERENCES dev_desk_members(id),
  -- 書き換える前の行（控え）
  backup JSONB,
  result TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (notice_date, no)
);

CREATE INDEX IF NOT EXISTS idx_dev_desk_check_items_check ON dev_desk_check_items (check_id, status);
CREATE INDEX IF NOT EXISTS idx_dev_desk_check_items_open ON dev_desk_check_items (status, notice_date);

-- 読み書きはサーバー（service role）と PC だけ。ポリシーは作らない
ALTER TABLE dev_desk_check_items ENABLE ROW LEVEL SECURITY;

-- 毎朝の点検が送った文を、やり取りの記録に sender = 'check' で残す
ALTER TABLE dev_desk_messages DROP CONSTRAINT IF EXISTS dev_desk_messages_sender_check;
ALTER TABLE dev_desk_messages
  ADD CONSTRAINT dev_desk_messages_sender_check CHECK (sender IN ('bot', 'claude_code', 'owner', 'check'));
