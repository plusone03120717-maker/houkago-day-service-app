' 開発窓口の見回り（poll.mjs）を、画面を出さずに動かす。タスク スケジューラから5分おきに呼ぶ
Set sh = CreateObject("WScript.Shell")
sh.Run """C:\Program Files\nodejs\node.exe"" ""C:\houkago-desk-runner\scripts\dev-desk\poll.mjs""", 0, True
