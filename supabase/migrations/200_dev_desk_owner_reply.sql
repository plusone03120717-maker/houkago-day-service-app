-- 開発窓口：大石彰人さん（依頼主）が、やり取りの画面から自分で返事を送れるようにする。
-- 送った文は dev_desk_messages に sender = 'owner' で残す（Bot・PC の Claude Code と見分けるため）。
ALTER TABLE dev_desk_messages DROP CONSTRAINT IF EXISTS dev_desk_messages_sender_check;
ALTER TABLE dev_desk_messages
  ADD CONSTRAINT dev_desk_messages_sender_check CHECK (sender IN ('bot', 'claude_code', 'owner'));
