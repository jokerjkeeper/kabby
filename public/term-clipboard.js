/* kabby — xterm 終端複製支援（房主頁 app.js、訪客頁 room.js 共用）
 *
 * 1. 有選取時 Ctrl+C / Ctrl+Shift+C → 複製選取內容（不送 ^C 給 PTY）；沒選取時 Ctrl+C 照常交給 PTY
 * 2. OSC 52：cc 新版自己處理滑鼠選取，選完用 OSC 52 請終端寫剪貼簿；xterm.js 預設不支援 → 掛 addon-clipboard
 *    - 只寫不讀：readText 一律回空字串，PTY 裡的程式讀不到使用者剪貼簿
 *    - 只接受「本機剛操作過這個終端」時的 OSC 52：同一個 session 的輸出會廣播給所有 client，
 *      別人在 cc 裡選取時，不該連帶改掉你的剪貼簿
 * 3. http（非 https）下 navigator.clipboard 不可用 → textarea + execCommand fallback，複製完焦點還回去
 *
 * 需先載入 @xterm/addon-clipboard（UMD，全域 ClipboardAddon）；沒載到時只少 OSC 52，按鍵複製照常。
 */
(function () {
  const LOCAL_INTERACTION_WINDOW_MS = 3000;   // OSC 52 只在本機最近操作後這段時間內生效

  // 寫剪貼簿：https 用 Clipboard API，http 退回 execCommand
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => false);
    }
    const prevFocus = document.activeElement;
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return Promise.resolve(ok);
    } catch { return Promise.resolve(false); }
    finally { if (prevFocus && prevFocus.focus) try { prevFocus.focus(); } catch {} }
  }

  /**
   * 幫一個 xterm 加上複製支援。
   * @param term   xterm Terminal（已 open）
   * @param hostEl 終端所在的 DOM 元素（用來偵測本機滑鼠 / 鍵盤操作）
   * @param toast  (text, kind) => void，顯示結果提示
   * @returns 給 attachCustomKeyEventHandler 用的判斷函式：回 false 代表這個按鍵已被複製處理掉
   */
  function attach(term, hostEl, toast) {
    const notify = (ok, text, failHint) => {
      if (typeof toast !== 'function') return;
      toast(ok ? `已複製 ${text.length} 字` : `複製失敗（瀏覽器拒絕存取剪貼簿${failHint || ''}）`, ok ? undefined : 'warn');
    };

    let lastLocalInteraction = 0;
    const markInteraction = () => { lastLocalInteraction = Date.now(); };
    ['mousedown', 'mouseup', 'keydown', 'touchend'].forEach((type) =>
      hostEl.addEventListener(type, markInteraction, { capture: true, passive: true }));

    // 保住 Shift+拖曳 的選取：cc 開了「任何移動都回報」的滑鼠追蹤（?1003h），而 xterm 把滑鼠回報
    // 當成使用者輸入、一有輸入就清掉選取（SelectionService onUserInput）→ 放開滑鼠後稍微一動，選取就沒了。
    // 有選取、且沒按著滑鼠鍵時，攔下 mousemove 不讓 xterm 回報；點一下（mousedown）照常送出並清掉選取。
    hostEl.addEventListener('mousemove', (e) => {
      if (e.buttons === 0 && term.hasSelection()) e.stopPropagation();
    }, { capture: true });

    if (window.ClipboardAddon) {
      term.loadAddon(new window.ClipboardAddon.ClipboardAddon(undefined, {
        readText: async () => '',
        writeText: async (_selection, text) => {
          if (!text) return;
          if (Date.now() - lastLocalInteraction > LOCAL_INTERACTION_WINDOW_MS) return;   // 別人觸發的複製
          notify(await copyText(text), text, '，可改用 Shift+拖曳 選取後 Ctrl+C');
        },
      }));
    }

    return function handleCopyKey(e) {
      if (e.type !== 'keydown' || !e.ctrlKey || e.altKey || e.metaKey || e.code !== 'KeyC') return true;
      if (term.hasSelection()) {
        const text = term.getSelection();
        copyText(text).then((ok) => notify(ok, text));
        term.clearSelection();
        e.preventDefault();
        return false;
      }
      return !e.shiftKey;   // Ctrl+Shift+C 沒選取時什麼都不做；Ctrl+C 交給 PTY（中斷）
    };
  }

  window.KabbyTermClipboard = { attach, copyText };
})();
