/**
 * Standalone fallback control page served at `/__branches` by Express.
 * Ensures the user can still switch back or pick another branch with one click
 * even after checking out a branch whose React bundle does not include GitBranchBar.
 */
export const GIT_BRANCH_FALLBACK_HTML = `<!doctype html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>PROMPTGPT — Быстрое переключение веток Git</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #020617;
      color: #e2e8f0;
      min-height: 100vh;
      padding: 24px;
    }
    .wrap { max-width: 920px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; }
    .card {
      background: #0f172a;
      border: 1px solid #1e293b;
      border-radius: 14px;
      padding: 20px;
    }
    .row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
    .between { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
    h1 { font-size: 18px; margin: 0 0 6px; color: #f8fafc; }
    .muted { color: #94a3b8; font-size: 13px; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    input[type="text"] {
      flex: 1 1 320px;
      background: #020617;
      border: 1px solid #334155;
      color: #f8fafc;
      border-radius: 10px;
      padding: 10px 12px;
      font-size: 13px;
      outline: none;
    }
    input[type="text"]:focus { border-color: #6366f1; }
    button {
      border: 1px solid #334155;
      background: #1e293b;
      color: #f8fafc;
      border-radius: 10px;
      padding: 9px 14px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
    }
    button:hover:not(:disabled) { background: #334155; }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    button.primary { background: #4f46e5; border-color: #6366f1; }
    button.primary:hover:not(:disabled) { background: #6366f1; }
    button.active-branch { background: #064e3b; border-color: #10b981; color: #d1fae5; }
    .status-box {
      padding: 12px 14px;
      border-radius: 10px;
      border: 1px solid #1e293b;
      background: #020617;
      font-size: 13px;
      display: none;
    }
    .status-box.ok { display: block; border-color: #059669; color: #6ee7b7; }
    .status-box.err { display: block; border-color: #e11d48; color: #fda4af; }
    .chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
    a.back-link { color: #818cf8; text-decoration: none; font-size: 13px; font-weight: 600; }
    a.back-link:hover { text-decoration: underline; }
    label.check { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; color: #cbd5e1; cursor: pointer; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <div class="between">
        <div>
          <h1>Пульт переключения веток Git</h1>
          <div class="muted">Текущая ветка: <span id="current-branch" class="mono">загрузка...</span></div>
        </div>
        <a href="/" class="back-link">← Вернуться в приложение</a>
      </div>
    </div>

    <div class="card">
      <form id="switch-form" class="row">
        <input id="branch-input" type="text" placeholder="Вставьте ссылку GitHub (https://github.com/.../tree/...) или имя ветки" />
        <button type="submit" id="switch-btn" class="primary">Переключить в 1 клик</button>
        <button type="button" id="save-btn">Добавить в быстрые</button>
      </form>
      <div class="row" style="margin-top: 12px;">
        <label class="check">
          <input type="checkbox" id="auto-stash" />
          <span>Автоматически сохранять незафиксированные правки в stash</span>
        </label>
      </div>
      <div id="status-msg" class="status-box" style="margin-top: 12px;"></div>
    </div>

    <div class="card">
      <div class="between">
        <div style="font-size: 14px; font-weight: 700;">Быстрое переключение</div>
        <button type="button" id="refresh-btn">Обновить ветки GitHub</button>
      </div>
      <div id="quick-list" class="chips"></div>
      <div id="local-list" class="chips"></div>
    </div>
  </div>

  <script>
    (function () {
      var STORAGE_KEY = 'promptgpt_git_saved_branches';
      var DEFAULT_BRANCHES = [
        { branch: 'feature/promptgpt-one-click-stable-mode-2026-11-26', label: 'One-click stable mode (2026-11-26)' },
        { branch: 'main', label: 'main' }
      ];

      var currentEl = document.getElementById('current-branch');
      var inputEl = document.getElementById('branch-input');
      var switchBtn = document.getElementById('switch-btn');
      var saveBtn = document.getElementById('save-btn');
      var refreshBtn = document.getElementById('refresh-btn');
      var autoStashEl = document.getElementById('auto-stash');
      var statusEl = document.getElementById('status-msg');
      var quickListEl = document.getElementById('quick-list');
      var localListEl = document.getElementById('local-list');
      var activeBranch = null;

      function loadSaved() {
        try {
          var raw = localStorage.getItem(STORAGE_KEY);
          if (!raw) return DEFAULT_BRANCHES.slice();
          var parsed = JSON.parse(raw);
          return Array.isArray(parsed) && parsed.length ? parsed : DEFAULT_BRANCHES.slice();
        } catch (e) {
          return DEFAULT_BRANCHES.slice();
        }
      }

      function saveList(list) {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); } catch (e) {}
      }

      function parseInputToBranch(val) {
        var trimmed = (val || '').trim();
        if (!trimmed) return '';
        if (/^https:\\/\\/github\\.com\\//i.test(trimmed)) {
          try {
            var u = new URL(trimmed);
            var segs = u.pathname.split('/').filter(Boolean);
            if (segs.length >= 4 && segs[2] === 'tree') {
              return segs.slice(3).map(decodeURIComponent).join('/');
            }
          } catch (e) {}
        }
        return trimmed;
      }

      function showStatus(text, isError) {
        statusEl.textContent = text;
        statusEl.className = 'status-box ' + (isError ? 'err' : 'ok');
      }

      function renderQuick() {
        quickListEl.textContent = '';
        var list = loadSaved();
        list.forEach(function (item) {
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = item.branch === activeBranch ? '● ' + item.branch : item.branch;
          if (item.branch === activeBranch) btn.className = 'active-branch';
          btn.addEventListener('click', function () {
            performSwitch(item.branch);
          });
          quickListEl.appendChild(btn);
        });
      }

      async function loadStatus(refreshRemote) {
        try {
          var res = await fetch('/api/git/status?includeRemote=1' + (refreshRemote ? '&refresh=1' : ''));
          var data = await res.json();
          activeBranch = data.currentBranch;
          currentEl.textContent = data.initialized
            ? (data.currentBranch || 'detached') + (data.commitHash ? ' (' + data.commitHash + ')' : '')
            : 'не инициализирован';
          renderQuick();

          localListEl.textContent = '';
          var combined = Array.from(new Set((data.localBranches || []).concat(data.remoteBranches || [])));
          combined.forEach(function (branchName) {
            if (loadSaved().some(function (x) { return x.branch === branchName; })) return;
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = branchName === activeBranch ? '● ' + branchName : branchName;
            if (branchName === activeBranch) btn.className = 'active-branch';
            btn.addEventListener('click', function () { performSwitch(branchName); });
            localListEl.appendChild(btn);
          });
        } catch (err) {
          showStatus('Не удалось загрузить статус Git.', true);
        }
      }

      async function performSwitch(targetValue) {
        switchBtn.disabled = true;
        showStatus('Переключаем ветку...', false);
        try {
          var res = await fetch('/api/git/switch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target: targetValue, autoStash: Boolean(autoStashEl.checked), preserveSwitcher: true })
          });
          var data = await res.json();
          if (!res.ok || !data.ok) {
            showStatus(data.message || data.error || 'Ошибка переключения ветки.', true);
            return;
          }
          var parsedBranch = parseInputToBranch(targetValue) || data.currentBranch;
          var list = loadSaved();
          if (parsedBranch && !list.some(function (x) { return x.branch === parsedBranch; })) {
            list.unshift({ branch: parsedBranch, label: parsedBranch });
            saveList(list);
          }
          var msg = 'Переключено на ветку ' + data.currentBranch + ' (' + data.commitHash + ').';
          if (data.backendChanged) {
            msg += ' Внимание: изменились серверные файлы — для применения серверной логики перезапустите сервер.';
          }
          showStatus(msg, false);
          await loadStatus(false);
        } catch (err) {
          showStatus('Ошибка сети при переключении ветки.', true);
        } finally {
          switchBtn.disabled = false;
        }
      }

      document.getElementById('switch-form').addEventListener('submit', function (e) {
        e.preventDefault();
        var val = inputEl.value.trim();
        if (!val) return showStatus('Вставьте ссылку GitHub или имя ветки.', true);
        performSwitch(val);
      });

      saveBtn.addEventListener('click', function () {
        var b = parseInputToBranch(inputEl.value);
        if (!b) return showStatus('Введите ссылку или имя ветки.', true);
        var list = loadSaved();
        if (!list.some(function (x) { return x.branch === b; })) {
          list.unshift({ branch: b, label: b });
          saveList(list);
        }
        renderQuick();
        showStatus('Ветка «' + b + '» добавлена в быстрые кнопки.', false);
      });

      refreshBtn.addEventListener('click', function () { loadStatus(true); });
      loadStatus(false);
    })();
  </script>
</body>
</html>
`;
