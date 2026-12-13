# Session 進度
## 狀態: 已完成（GCP 部署問題與終端複製已修好，commit 在 main）
## 最後更新: 2026-12-13 16:25 · claude · jkeeper
## 當前分支: main

### 當前任務
- 無進行中任務。本次處理 GCP（Linux、root）部署：對外監聽、claude 秒退、終端複製

### 本次完成
- [x] GCP 部署排查：`.env` 沒生效是 Node 18 沒有 `process.loadEnvFile`（需 ≥20.12）；root 跑時 claude 拒絕 `--dangerously-skip-permissions`；nvm 換版後 claude 裝在舊版 Node → daemon PATH 找不到 → 秒退。用戶已在 GCP 改用 Node 22 並重裝 claude
- [x] `dca29a5` [修正][啟動]：registry 保留已結束 session 60 秒（晚到的 attach 也拿得到最後輸出與 exit code，pane 不會秒關）；spawn 前用 `providers.isLaunchable` 檢查，找不到執行檔就報錯（提示 KABBY_CLAUDE_CMD、nvm 換版要重裝）；`test/registry-dead.js`
- [x] `68082b6` [修正][終端]：新增共用 `public/term-clipboard.js`（房主頁、訪客頁都用）：有選取時 Ctrl+C 複製、`@xterm/addon-clipboard` 接 OSC 52（只寫不讀，本機 3 秒內有操作才生效）、http 退回 execCommand
- [x] `7cab8b9` [修正][終端]：claude 開了 `?1003h`，xterm 會把滑鼠回報當輸入並清掉選取 → 有選取時攔下 mousemove，Shift+拖曳 的選取不再消失
- [x] 用戶在 GCP 實測：直接拖曳（claude 用 OSC 52 複製）與 Shift+拖曳 → Ctrl+C 都能複製

### 待辦
- [ ] 工作區的 AgentPacks 更新（AGENTS.md、.agent/spec、skills、.codegraph/）尚未 commit，要不要進版控由用戶決定
- [ ] （可選）`public/embed.js` 嵌入式終端也掛 term-clipboard
- [ ] （可選）`/api/health` 的 sessions 數會含保留期內的已結束 session
- [ ] GCP 對外：目前 `HOST=0.0.0.0` + AUTH_TOKEN 走明文 http；建議改 Cloudflare Tunnel 或 TLS reverse proxy，防火牆來源 IP 限縮
- [ ] 使用者用真麥克風實測終端 / 聊天 🎙 與快捷鍵
- [ ] **輪換 3 個 token**：AUTH_TOKEN、WEPAGES_TOKEN、舊 .env token；換完再把 repo 切 Public
- [ ] 使用者實測聊天室角色化權限
- [ ] （未完）tunnel/遠端外網（外部 cloudflared）
- [ ] （可選）codex 完整 reader（function_call 參數 + function_call_output 結果）
- [ ] （可選）Whisper `language=zh` 輸出簡體，要穩定轉繁可加 OpenCC
- [ ] （可清理）已合併的本機分支 `feature/voice-input`、`feature/voice-hotkey`（刪分支需使用者確認）

### 近期決策（最多 5 筆，重要的另記 ROADMAP）
| 日期 | 決策 | 原因 |
|---|---|---|
| 2026-12-13 | 已結束 session 保留 60 秒再移除 | 秒退的 session 在 WS 連上前就被刪，錯誤訊息全失 |
| 2026-12-13 | 終端複製抽成共用 term-clipboard.js | 房主頁 / 訪客頁同一套行為 |
| 2026-12-13 | OSC 52 只寫不讀，且限本機 3 秒內有操作 | 防 PTY 程式讀剪貼簿；共享 session 時別人的選取不改你的剪貼簿 |
| 2026-12-13 | 有選取時攔 mousemove（不改 xterm） | xterm 把滑鼠回報當 user input 清選取，無設定可關 |
| 2026-10-16 | 對話視圖走 PTY + 讀 jsonl，pane 內「終端｜對話」互切 | 改動小、保留多 client attach |

### 已知問題 / 阻塞
- 遠端部署時 claude 寫的是伺服器剪貼簿；只能靠 OSC 52 送回瀏覽器（已支援）。claude 偵測到 SSH 環境變數時不開全螢幕 / 滑鼠，也不送 OSC 52 → 改用 Shift+拖曳 或一般選取
- daemon 跑在 root 時不能用 `--dangerously-skip-permissions`（claude 會拒絕）；建議改用一般帳號跑
- 對話視圖回覆整段出現（jsonl 粒度），非逐字串流 — 設計限制
- 權限確認 / `/` 選單 / AskUserQuestion 只能在終端操作
- 兩個全新 kabby session 同 cwd 同時首次發話，初次綁定可能互換 — 罕見，未處理
- 終端內 Ctrl+Shift+V 被語音佔用 → 失去「貼上純文字」
- `test/smoke.js` 寫死 `localhost:3700` 且不帶 token — 測試需另起臨時 daemon
