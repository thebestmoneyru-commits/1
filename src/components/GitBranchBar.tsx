import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  FolderGit2,
  GitBranch,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import {
  DEFAULT_SAVED_BRANCHES,
  SAVED_BRANCHES_STORAGE_KEY,
  buildGitHubBranchUrl,
  parseGitBranchTarget,
  parseStoredSavedBranches,
  type SavedBranchPreset,
} from '../../shared/gitBranchParser';

export interface GitStatusResponse {
  initialized: boolean;
  repoSlug: string;
  originUrl: string;
  currentBranch: string | null;
  commitHash: string | null;
  commitSubject: string | null;
  isDirty: boolean;
  changedFilesCount: number;
  localBranches: string[];
  remoteBranches: string[];
  remoteError: string | null;
  switcherPresentInBranch: boolean;
}

interface SwitchFeedback {
  type: 'success' | 'error';
  message: string;
  code?: string;
  pendingTarget?: string;
  backendChanged?: boolean;
  frontendChanged?: boolean;
  switcherPresentInBranch?: boolean;
}

interface GitBranchBarProps {
  isOpen: boolean;
  onToggleOpen: () => void;
  onBranchChange?: (branch: string | null) => void;
}

export const GitBranchBar: React.FC<GitBranchBarProps> = ({
  isOpen,
  onToggleOpen,
  onBranchChange,
}) => {
  const [status, setStatus] = useState<GitStatusResponse | null>(null);
  const [isLoadingStatus, setIsLoadingStatus] = useState(false);
  const [switchingBranch, setSwitchingBranch] = useState<string | null>(null);
  const [targetInput, setTargetInput] = useState('');
  const [autoStash, setAutoStash] = useState(false);
  const [preserveSwitcher, setPreserveSwitcher] = useState(true);
  const [showRemoteBrowser, setShowRemoteBrowser] = useState(false);
  const [remoteSearch, setRemoteSearch] = useState('');
  const [feedback, setFeedback] = useState<SwitchFeedback | null>(null);
  const [savedBranches, setSavedBranches] = useState<SavedBranchPreset[]>(() => {
    try {
      return parseStoredSavedBranches(localStorage.getItem(SAVED_BRANCHES_STORAGE_KEY));
    } catch {
      return [...DEFAULT_SAVED_BRANCHES];
    }
  });

  const persistSavedBranches = useCallback((next: SavedBranchPreset[]) => {
    setSavedBranches(next);
    try {
      localStorage.setItem(SAVED_BRANCHES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* ignore localStorage quota errors */
    }
  }, []);

  const addQuickBranch = useCallback(
    (branch: string, url?: string) => {
      setSavedBranches((prev) => {
        if (prev.some((item) => item.branch === branch)) {
          return prev;
        }
        const next: SavedBranchPreset[] = [
          { branch, label: branch, url: url || buildGitHubBranchUrl(branch, status?.repoSlug) },
          ...prev,
        ];
        try {
          localStorage.setItem(SAVED_BRANCHES_STORAGE_KEY, JSON.stringify(next));
        } catch {
          /* ignore localStorage quota errors */
        }
        return next;
      });
    },
    [status?.repoSlug],
  );

  const removeQuickBranch = useCallback(
    (branch: string) => {
      const next = savedBranches.filter((item) => item.branch !== branch);
      persistSavedBranches(next);
    },
    [savedBranches, persistSavedBranches],
  );

  const loadStatus = useCallback(
    async (includeRemote = false, refreshRemote = false) => {
      setIsLoadingStatus(true);
      try {
        const params = new URLSearchParams();
        if (includeRemote) params.set('includeRemote', '1');
        if (refreshRemote) params.set('refresh', '1');
        const res = await fetch(`/api/git/status?${params.toString()}`);
        if (!res.ok) return;
        const data: GitStatusResponse = await res.json();
        setStatus(data);
        onBranchChange?.(data.currentBranch);
      } catch {
        /* ignore initial poll failure */
      } finally {
        setIsLoadingStatus(false);
      }
    },
    [onBranchChange],
  );

  useEffect(() => {
    loadStatus(false, false);
  }, [loadStatus]);

  useEffect(() => {
    if (isOpen && (!status || status.remoteBranches.length === 0)) {
      loadStatus(true, false);
    }
  }, [isOpen, status, loadStatus]);

  const executeSwitch = async (rawTarget: string, forceAutoStash?: boolean) => {
    const expectedRepo = status?.repoSlug;
    const parsed = parseGitBranchTarget(rawTarget, expectedRepo);
    if (!parsed.ok) {
      setFeedback({ type: 'error', message: parsed.error });
      return;
    }

    setSwitchingBranch(parsed.branch);
    setFeedback(null);

    try {
      const res = await fetch('/api/git/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target: rawTarget.trim(),
          autoStash: forceAutoStash ?? autoStash,
          preserveSwitcher,
        }),
      });
      const data = await res.json();

      if (!res.ok || !data.ok) {
        setFeedback({
          type: 'error',
          message: data.message || data.error || 'Не удалось переключить ветку.',
          code: data.code,
          pendingTarget: rawTarget.trim(),
        });
        return;
      }

      addQuickBranch(data.currentBranch || parsed.branch, parsed.originalUrl);
      if (data.initializedNow) {
        addQuickBranch('local/workspace-snapshot');
      }

      setTargetInput('');
      onBranchChange?.(data.currentBranch);
      await loadStatus(true, false);

      const parts = [
        `Активна ветка ${data.currentBranch}${data.commitHash ? ` (${data.commitHash})` : ''}.`,
      ];
      if (data.stashedChanges) {
        parts.push('Локальные изменения сохранены в git stash.');
      }
      if (data.note) {
        parts.push(data.note);
      }
      if (data.backendChanged) {
        parts.push('В новой ветке отличаются серверные файлы — чтобы обновилась и серверная часть API, перезапустите сервер в AI Studio.');
      }

      setFeedback({
        type: 'success',
        message: parts.join(' '),
        backendChanged: data.backendChanged,
        frontendChanged: data.frontendChanged,
        switcherPresentInBranch: data.switcherPresentInBranch,
      });
    } catch {
      setFeedback({
        type: 'error',
        message: 'Не удалось связаться с сервером при переключении ветки.',
      });
    } finally {
      setSwitchingBranch(null);
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetInput.trim()) {
      setFeedback({ type: 'error', message: 'Вставьте URL ветки GitHub или введите имя ветки.' });
      return;
    }
    executeSwitch(targetInput);
  };

  const handleSaveOnly = () => {
    const parsed = parseGitBranchTarget(targetInput, status?.repoSlug);
    if (!parsed.ok) {
      setFeedback({ type: 'error', message: parsed.error });
      return;
    }
    addQuickBranch(parsed.branch, parsed.originalUrl);
    setTargetInput('');
    setFeedback({
      type: 'success',
      message: `Ветка «${parsed.branch}» добавлена в быстрые кнопки переключения.`,
    });
  };

  const allQuickPresets = useMemo(() => {
    const items = [...savedBranches];
    if (status?.localBranches?.includes('local/workspace-snapshot')) {
      if (!items.some((item) => item.branch === 'local/workspace-snapshot')) {
        items.push({
          branch: 'local/workspace-snapshot',
          label: 'local/workspace-snapshot (исходная)',
        });
      }
    }
    return items;
  }, [savedBranches, status?.localBranches]);

  const filteredRemoteBranches = useMemo(() => {
    const list = status?.remoteBranches ?? [];
    const q = remoteSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter((name) => name.toLowerCase().includes(q));
  }, [status?.remoteBranches, remoteSearch]);

  if (!isOpen) return null;

  const isBusy = switchingBranch !== null;

  return (
    <section
      aria-label="Быстрое переключение веток Git"
      data-testid="git-branch-bar"
      className="border-b border-slate-800 bg-slate-900/95"
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3.5 space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3 min-w-0 flex-wrap">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
              <GitBranch className="h-4 w-4 text-indigo-400 shrink-0" />
              <span>Переключение веток Git</span>
            </div>
            <span className="text-xs text-slate-400 font-mono tabular-nums truncate">
              {status?.initialized ? (
                <>
                  ветка: <strong className="text-emerald-400">{status.currentBranch || 'detached'}</strong>
                  {status.commitHash ? ` @ ${status.commitHash}` : ''}
                  {status.isDirty ? (
                    <span className="text-amber-400 ml-2">
                      (изменено файлов: {status.changedFilesCount})
                    </span>
                  ) : null}
                </>
              ) : (
                'локальный снимок (Git подключится при первом переключении)'
              )}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <a
              href="/__branches"
              className="px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 text-[11px] font-medium text-slate-300 transition whitespace-nowrap shrink-0"
              title="Резервный пульт переключения веток"
            >
              Пульт /__branches
            </a>
            <button
              type="button"
              onClick={() => loadStatus(true, true)}
              disabled={isLoadingStatus || isBusy}
              className="px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 disabled:opacity-50 text-[11px] font-medium text-slate-300 flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`h-3 w-3 ${isLoadingStatus ? 'animate-spin' : ''}`} />
              <span>Обновить GitHub</span>
            </button>
            <button
              type="button"
              onClick={onToggleOpen}
              className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer shrink-0"
              title="Свернуть панель веток"
            >
              <ChevronUp className="h-4 w-4" />
            </button>
          </div>
        </div>

        <form onSubmit={handleFormSubmit} className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1 min-w-0">
            <FolderGit2 className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="git-branch-target-input"
              data-testid="git-branch-input"
              type="text"
              value={targetInput}
              onChange={(e) => setTargetInput(e.target.value)}
              placeholder="Вставьте URL ветки GitHub (https://github.com/thebestmoneyru-commits/1/tree/...) или имя ветки"
              className="w-full bg-slate-950 border border-slate-700 focus:border-indigo-500 rounded-lg pl-9 pr-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 font-mono outline-none"
            />
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="submit"
              data-testid="git-switch-submit-btn"
              disabled={isBusy}
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
            >
              {isBusy ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <GitBranch className="h-3.5 w-3.5" />
              )}
              <span>{isBusy ? 'Переключаем...' : 'Переключить'}</span>
            </button>
            <button
              type="button"
              data-testid="git-save-branch-btn"
              onClick={handleSaveOnly}
              disabled={isBusy}
              className="px-3 py-2 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
              title="Сохранить в панель быстрого переключения без немедленного перехода"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>В быстрые</span>
            </button>
          </div>
        </form>

        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            <span className="text-[11px] text-slate-400 mr-1 whitespace-nowrap">Быстрые ветки:</span>
            {allQuickPresets.map((preset) => {
              const isCurrent = status?.currentBranch === preset.branch;
              const isThisSwitching = switchingBranch === preset.branch;
              return (
                <div key={preset.branch} className="inline-flex items-center rounded-lg border border-slate-700/90 bg-slate-950 overflow-hidden">
                  <button
                    type="button"
                    data-testid={`quick-branch-btn-${preset.branch}`}
                    onClick={() => executeSwitch(preset.url || preset.branch)}
                    disabled={isBusy || isCurrent}
                    className={`px-2.5 py-1 text-[11px] font-mono transition flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                      isCurrent
                        ? 'bg-emerald-950/90 text-emerald-300 font-semibold cursor-default'
                        : 'text-slate-200 hover:bg-indigo-600/30 hover:text-white cursor-pointer disabled:opacity-50'
                    }`}
                    title={`Нажмите, чтобы переключиться на ${preset.branch}`}
                  >
                    {isThisSwitching ? (
                      <RefreshCw className="h-3 w-3 animate-spin text-indigo-300" />
                    ) : isCurrent ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <GitBranch className="h-3 w-3 text-slate-400" />
                    )}
                    <span>{preset.branch}</span>
                  </button>
                  {!preset.isDefault && preset.branch !== 'local/workspace-snapshot' && (
                    <button
                      type="button"
                      onClick={() => removeQuickBranch(preset.branch)}
                      disabled={isBusy}
                      className="px-1.5 py-1 text-slate-500 hover:text-rose-400 hover:bg-slate-900 border-l border-slate-800 transition cursor-pointer shrink-0"
                      title="Убрать из быстрых кнопках"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex items-center gap-3 shrink-0 flex-wrap">
            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none whitespace-nowrap">
              <input
                type="checkbox"
                checked={preserveSwitcher}
                onChange={(e) => setPreserveSwitcher(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-indigo-500 cursor-pointer"
              />
              <span>Сохранять панель веток в ветке</span>
            </label>

            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none whitespace-nowrap">
              <input
                type="checkbox"
                checked={autoStash}
                onChange={(e) => setAutoStash(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-indigo-500 cursor-pointer"
              />
              <span>Авто-stash правок</span>
            </label>

            <button
              type="button"
              onClick={() => {
                setShowRemoteBrowser((prev) => !prev);
                if (!showRemoteBrowser && (!status || status.remoteBranches.length === 0)) {
                  loadStatus(true, false);
                }
              }}
              className="px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 text-[11px] font-medium text-slate-300 flex items-center gap-1 transition cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>Все ветки GitHub ({status?.remoteBranches.length ?? 0})</span>
              {showRemoteBrowser ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          </div>
        </div>

        {showRemoteBrowser && (
          <div className="p-3 rounded-xl border border-slate-800 bg-slate-950 space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="h-3.5 w-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={remoteSearch}
                  onChange={(e) => setRemoteSearch(e.target.value)}
                  placeholder="Фильтр по названию ветки на GitHub..."
                  className="w-full bg-slate-900 border border-slate-800 focus:border-indigo-500 rounded-lg pl-8 pr-3 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 font-mono outline-none"
                />
              </div>
              {status?.remoteError && (
                <span className="text-[11px] text-amber-400">{status.remoteError}</span>
              )}
            </div>

            {filteredRemoteBranches.length === 0 ? (
              <div className="text-xs text-slate-500 py-2">
                {isLoadingStatus ? 'Загружаем список веток с GitHub...' : 'Подходящие ветки не найдены.'}
              </div>
            ) : (
              <div className="max-h-44 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 pr-1">
                {filteredRemoteBranches.map((branchName) => {
                  const isCurrent = status?.currentBranch === branchName;
                  const isPinned = savedBranches.some((s) => s.branch === branchName);
                  return (
                    <div
                      key={branchName}
                      className="flex items-center justify-between gap-1 rounded-lg border border-slate-800 bg-slate-900/70 px-2 py-1"
                    >
                      <button
                        type="button"
                        onClick={() => executeSwitch(branchName)}
                        disabled={isBusy || isCurrent}
                        className={`text-left text-[11px] font-mono truncate flex-1 cursor-pointer disabled:cursor-default ${
                          isCurrent ? 'text-emerald-400 font-semibold' : 'text-slate-200 hover:text-indigo-300'
                        }`}
                        title={`Переключиться на ${branchName}`}
                      >
                        {branchName}
                      </button>
                      <button
                        type="button"
                        onClick={() => addQuickBranch(branchName)}
                        disabled={isPinned}
                        className="p-1 text-slate-400 hover:text-indigo-300 disabled:text-emerald-500 cursor-pointer disabled:cursor-default shrink-0"
                        title={isPinned ? 'Уже в быстрых кнопках' : 'Закрепить в быстрых кнопках'}
                      >
                        {isPinned ? <Check className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {feedback && (
          <div
            data-testid="git-switch-feedback"
            className={`rounded-lg border px-3 py-2 text-xs flex items-center justify-between gap-3 flex-wrap ${
              feedback.type === 'success'
                ? 'bg-emerald-950/40 border-emerald-700/60 text-emerald-200'
                : 'bg-rose-950/40 border-rose-700/60 text-rose-200'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {feedback.type === 'success' ? (
                <Check className="h-4 w-4 text-emerald-400 shrink-0" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />
              )}
              <span>{feedback.message}</span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {feedback.type === 'error' &&
                (feedback.code === 'DIRTY_WORKTREE' || feedback.code === 'UNTRACKED_CONFLICT') &&
                feedback.pendingTarget && (
                  <button
                    type="button"
                    onClick={() => {
                      setAutoStash(true);
                      executeSwitch(feedback.pendingTarget!, true);
                    }}
                    disabled={isBusy}
                    className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Сохранить правки в stash и переключить
                  </button>
                )}

              {feedback.type === 'success' && (
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="px-2.5 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
                >
                  Обновить интерфейс
                </button>
              )}

              {feedback.type === 'success' && feedback.switcherPresentInBranch === false && (
                <a
                  href="/__branches"
                  className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold whitespace-nowrap shrink-0"
                >
                  Открыть /__branches
                </a>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
