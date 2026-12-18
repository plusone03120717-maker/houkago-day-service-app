-- 開発窓口：LINE の「リプライ」で前の文を引用して送られたとき、どの文への返事かを残す。
-- こちらが送った文にも LINE のメッセージ ID（複数に分けたときは空白でつなぐ）を line_message_id に残すようにする（コード側）。
ALTER TABLE dev_desk_messages
  ADD COLUMN IF NOT EXISTS quoted_message_id UUID REFERENCES dev_desk_messages(id) ON DELETE SET NULL;

COMMENT ON COLUMN dev_desk_messages.quoted_message_id IS
  'LINE のリプライで引用した文（このやり取りの記録にあるもの）。「これを画像にして」の「これ」を探すため';
