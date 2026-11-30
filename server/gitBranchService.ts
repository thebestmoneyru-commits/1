import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  DEFAULT_GITHUB_REMOTE_URL,
  DEFAULT_GITHUB_REPO_SLUG,
  extractRepoSlugFromRemoteUrl,
  parseGitBranchTarget,
  validateGitBranchName,
} from '../shared/gitBranchParser';
import {
  LOCAL_SWITCHER_COMMIT_MESSAGE,
  SWITCHER_FILES,
  captureSwitcherFiles,
  ensureBranchSwitcherIntegrated,
} from './switcherInjector';

const execFileAsync = promisify(execFile);

export interface GitStatusSnapshot {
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

export interface GitSwitchResult {
  ok: true;
  initializedNow: boolean;
  previousBranch: string | null;
  currentBranch: string;
  commitHash: string;
  commitSubject: string;
  stashedChanges: boolean;
  backendChanged: boolean;
  frontendChanged: boolean;
  switcherPresentInBranch: boolean;
  note: string | null;
}

export interface GitSwitchErrorResult {
  ok: false;
  statusCode: number;
  code: string;
  message: string;
  changedFilesCount?: number;
}

export interface GitBranchServiceOptions {
  workspaceDir: string;
  onBranchSwitched?: () => void;
}

const LOCAL_EXCLUDE_RULES = [
  'node_modules/',
  'dist/',
  '.env',
  '.env.*',
  '!.env.example',
  '.aistudio/',
  '*.zip',
  '123456.txt',
  'код.txt',
];

function resolveConfiguredRepoSlug(): string {
  const raw = process.env.PROMPTGPT_GIT_REPO?.trim();
  if (raw && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(raw)) {
    return raw;
  }
  return DEFAULT_GITHUB_REPO_SLUG;
}

export class GitBranchService {
  private readonly workspaceDir: string;
  private readonly onBranchSwitched?: () => void;
  private switchInProgress = false;
  private remoteBranchesCache: { branches: string[]; fetchedAt: number; error: string | null } | null = null;

  constructor(options: GitBranchServiceOptions) {
    this.workspaceDir = options.workspaceDir;
    this.onBranchSwitched = options.onBranchSwitched;
  }

  private async runGit(args: string[], timeoutMs = 45_000): Promise<{ stdout: string; stderr: string }> {
    const resolvedDir = path.resolve(this.workspaceDir);
    const fullArgs = ['-c', `safe.directory=${resolvedDir}`, ...args];
    return execFileAsync('git', fullArgs, {
      cwd: resolvedDir,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        LC_ALL: 'C',
      },
    });
  }

  private isGitInitialized(): boolean {
    return fs.existsSync(path.join(this.workspaceDir, '.git'));
  }

  private async getExpectedRepoInfo(): Promise<{ repoSlug: string; originUrl: string }> {
    const fallbackSlug = resolveConfiguredRepoSlug();
    const fallbackUrl = `https://github.com/${fallbackSlug}.git`;

    if (!this.isGitInitialized()) {
      return { repoSlug: fallbackSlug, originUrl: fallbackUrl };
    }

    try {
      const { stdout } = await this.runGit(['remote', 'get-url', 'origin'], 5_000);
      const originUrl = stdout.trim();
      const extracted = extractRepoSlugFromRemoteUrl(originUrl);
      if (extracted) {
        return {
          repoSlug: extracted,
          originUrl: `https://github.com/${extracted}.git`,
        };
      }
    } catch {
      /* origin not set yet */
    }

    return { repoSlug: fallbackSlug, originUrl: fallbackUrl };
  }

  private ensureLocalExcludeRules(): void {
    const infoDir = path.join(this.workspaceDir, '.git', 'info');
    const excludePath = path.join(infoDir, 'exclude');
    fs.mkdirSync(infoDir, { recursive: true });
    const existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
    const existingLines = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
    const missing = LOCAL_EXCLUDE_RULES.filter((rule) => !existingLines.has(rule));
    if (missing.length > 0) {
      const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
      fs.appendFileSync(excludePath, `${prefix}${missing.join('\n')}\n`, 'utf8');
    }
  }

  private async ensureLocalGitIdentity(): Promise<void> {
    try {
      await this.runGit(['config', '--get', 'user.name'], 5_000);
    } catch {
      await this.runGit(['config', 'user.name', 'PROMPTGPT Workspace'], 5_000);
    }
    try {
      await this.runGit(['config', '--get', 'user.email'], 5_000);
    } catch {
      await this.runGit(['config', 'user.email', 'workspace@local'], 5_000);
    }
  }

  private async ensureGitInitialized(originUrl: string): Promise<boolean> {
    const wasUninitialized = !this.isGitInitialized();
    if (wasUninitialized) {
      await this.runGit(['init', '-b', 'local/workspace-snapshot'], 10_000);
    }

    this.ensureLocalExcludeRules();

    let hasHeadCommit = false;
    try {
      await this.runGit(['rev-parse', '--verify', 'HEAD'], 5_000);
      hasHeadCommit = true;
    } catch {
      hasHeadCommit = false;
    }

    let createdSnapshotNow = wasUninitialized;
    if (!hasHeadCommit) {
      await this.ensureLocalGitIdentity();
      await this.runGit(['add', '-A'], 20_000);
      await this.runGit(
        ['commit', '--no-verify', '--allow-empty', '-m', 'Initial workspace snapshot before branch switch'],
        20_000,
      );
      createdSnapshotNow = true;
    }

    try {
      await this.runGit(['remote', 'get-url', 'origin'], 5_000);
    } catch {
      await this.runGit(['remote', 'add', 'origin', originUrl], 5_000);
    }

    return createdSnapshotNow;
  }

  private async verifyRefFormat(branch: string): Promise<boolean> {
    const check = validateGitBranchName(branch);
    if (!check.valid) return false;
    try {
      await this.runGit(['check-ref-format', '--branch', check.branch], 5_000);
      return true;
    } catch {
      return false;
    }
  }

  private async getLocalBranches(): Promise<string[]> {
    if (!this.isGitInitialized()) return [];
    try {
      const { stdout } = await this.runGit(['for-each-ref', '--format=%(refname:short)', 'refs/heads'], 5_000);
      return stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  private async getRemoteBranches(originUrl: string, forceRefresh = false): Promise<{ branches: string[]; error: string | null }> {
    const now = Date.now();
    if (!forceRefresh && this.remoteBranchesCache && now - this.remoteBranchesCache.fetchedAt < 30_000) {
      return {
        branches: this.remoteBranchesCache.branches,
        error: this.remoteBranchesCache.error,
      };
    }

    try {
      const { stdout } = await this.runGit(['ls-remote', '--heads', originUrl], 20_000);
      const branches = stdout
        .split(/\r?\n/)
        .map((line) => line.split('\t')[1] || '')
        .filter((ref) => ref.startsWith('refs/heads/'))
        .map((ref) => ref.slice('refs/heads/'.length))
        .filter((name) => validateGitBranchName(name).valid)
        .sort((a, b) => a.localeCompare(b));

      this.remoteBranchesCache = { branches, fetchedAt: now, error: null };
      return { branches, error: null };
    } catch (err: any) {
      const msg = String(err?.message || err || 'Не удалось получить список веток с GitHub.');
      const shortError = msg.includes('timed out')
        ? 'Превышено время ожидания ответа от GitHub.'
        : 'Не удалось загрузить список удалённых веток с GitHub.';
      this.remoteBranchesCache = {
        branches: this.remoteBranchesCache?.branches ?? [],
        fetchedAt: now,
        error: shortError,
      };
      return {
        branches: this.remoteBranchesCache.branches,
        error: shortError,
      };
    }
  }

  private async getHeadInfo(): Promise<{
    currentBranch: string | null;
    commitHash: string | null;
    commitSubject: string | null;
    isDirty: boolean;
    changedFilesCount: number;
  }> {
    if (!this.isGitInitialized()) {
      return {
        currentBranch: null,
        commitHash: null,
        commitSubject: null,
        isDirty: false,
        changedFilesCount: 0,
      };
    }

    let currentBranch: string | null = null;
    try {
      const { stdout } = await this.runGit(['symbolic-ref', '--short', 'HEAD'], 5_000);
      currentBranch = stdout.trim() || null;
    } catch {
      try {
        const { stdout } = await this.runGit(['rev-parse', '--short', 'HEAD'], 5_000);
        currentBranch = stdout.trim() ? `detached@${stdout.trim()}` : null;
      } catch {
        currentBranch = null;
      }
    }

    let commitHash: string | null = null;
    let commitSubject: string | null = null;
    try {
      const { stdout } = await this.runGit(['log', '-1', '--format=%h%n%s'], 5_000);
      const [hashLine, subjectLine] = stdout.split(/\r?\n/);
      commitHash = hashLine?.trim() || null;
      commitSubject = subjectLine?.trim() || null;
    } catch {
      /* repository may have no commits yet */
    }

    let isDirty = false;
    let changedFilesCount = 0;
    try {
      const { stdout } = await this.runGit(['status', '--porcelain'], 10_000);
      const lines = stdout.split(/\r?\n/).filter((line) => line.trim().length > 0);
      changedFilesCount = lines.length;
      isDirty = changedFilesCount > 0;
    } catch {
      /* ignore status failure */
    }

    return {
      currentBranch,
      commitHash,
      commitSubject,
      isDirty,
      changedFilesCount,
    };
  }

  private isSwitcherPresentInWorkspace(): boolean {
    return fs.existsSync(path.join(this.workspaceDir, 'src', 'components', 'GitBranchBar.tsx'));
  }

  async getStatus(options: { includeRemote?: boolean; refreshRemote?: boolean } = {}): Promise<GitStatusSnapshot> {
    const { repoSlug, originUrl } = await this.getExpectedRepoInfo();
    const head = await this.getHeadInfo();
    const localBranches = await this.getLocalBranches();

    let remoteBranches: string[] = this.remoteBranchesCache?.branches ?? [];
    let remoteError: string | null = null;
    if (options.includeRemote) {
      const remoteRes = await this.getRemoteBranches(originUrl, Boolean(options.refreshRemote));
      remoteBranches = remoteRes.branches;
      remoteError = remoteRes.error;
    }

    return {
      initialized: this.isGitInitialized(),
      repoSlug,
      originUrl: originUrl || DEFAULT_GITHUB_REMOTE_URL,
      currentBranch: head.currentBranch,
      commitHash: head.commitHash,
      commitSubject: head.commitSubject,
      isDirty: head.isDirty,
      changedFilesCount: head.changedFilesCount,
      localBranches,
      remoteBranches,
      remoteError,
      switcherPresentInBranch: this.isSwitcherPresentInWorkspace(),
    };
  }

  private async localBranchExists(branch: string): Promise<boolean> {
    try {
      await this.runGit(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], 5_000);
      return true;
    } catch {
      return false;
    }
  }

  private async remoteBranchExists(branch: string): Promise<boolean> {
    try {
      await this.runGit(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`], 5_000);
      return true;
    } catch {
      return false;
    }
  }

  private async hasOnlyLocalSwitcherCommits(branch: string): Promise<boolean> {
    try {
      const { stdout } = await this.runGit(
        ['log', `refs/remotes/origin/${branch}..refs/heads/${branch}`, '--format=%s'],
        5_000,
      );
      const subjects = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      return subjects.length > 0 && subjects.every((subject) => subject === LOCAL_SWITCHER_COMMIT_MESSAGE);
    } catch {
      return false;
    }
  }

  private async commitLocalSwitcherOverlay(): Promise<void> {
    const { stdout: statusOut } = await this.runGit(['status', '--porcelain'], 10_000);
    if (!statusOut.trim()) return;
    await this.ensureLocalGitIdentity();
    const pathsToStage = [...SWITCHER_FILES, 'server.ts', 'src/App.tsx'].filter((rel) =>
      fs.existsSync(path.join(this.workspaceDir, rel)),
    );
    if (pathsToStage.length === 0) return;
    await this.runGit(['add', '--', ...pathsToStage], 15_000);
    await this.runGit(['commit', '--no-verify', '-m', LOCAL_SWITCHER_COMMIT_MESSAGE], 15_000);
  }

  async switchBranch(params: {
    target: string;
    autoStash?: boolean;
    preserveSwitcher?: boolean;
  }): Promise<GitSwitchResult | GitSwitchErrorResult> {
    if (this.switchInProgress) {
      return {
        ok: false,
        statusCode: 409,
        code: 'SWITCH_IN_PROGRESS',
        message: 'Переключение ветки уже выполняется. Подождите завершения текущей операции.',
      };
    }

    this.switchInProgress = true;
    try {
      const { repoSlug, originUrl } = await this.getExpectedRepoInfo();
      const parsed = parseGitBranchTarget(params.target, repoSlug);
      if (!parsed.ok) {
        return {
          ok: false,
          statusCode: 400,
          code: 'INVALID_BRANCH_TARGET',
          message: parsed.error,
        };
      }

      const validFormat = await this.verifyRefFormat(parsed.branch);
      if (!validFormat) {
        return {
          ok: false,
          statusCode: 400,
          code: 'INVALID_BRANCH_REF',
          message: `Имя ветки «${parsed.branch}» не соответствует правилам Git.`,
        };
      }

      const preserveSwitcher = params.preserveSwitcher !== false;
      const capturedSwitcher = captureSwitcherFiles(this.workspaceDir);
      const initializedNow = await this.ensureGitInitialized(originUrl);
      const headBefore = await this.getHeadInfo();

      let previousCommit: string | null = null;
      try {
        const { stdout } = await this.runGit(['rev-parse', 'HEAD'], 5_000);
        previousCommit = stdout.trim() || null;
      } catch {
        previousCommit = null;
      }

      let stashedChanges = false;
      if (headBefore.isDirty) {
        if (!params.autoStash) {
          return {
            ok: false,
            statusCode: 409,
            code: 'DIRTY_WORKTREE',
            changedFilesCount: headBefore.changedFilesCount,
            message: `Есть незафиксированные изменения (${headBefore.changedFilesCount} файл(ов)). Включите опцию авто-сохранения в stash или зафиксируйте правки перед переключением.`,
          };
        }

        await this.runGit(
          ['stash', 'push', '-u', '-m', `promptgpt-auto-stash before ${parsed.branch}`],
          20_000,
        );
        stashedChanges = true;
      }

      const existsLocally = await this.localBranchExists(parsed.branch);
      const isLocalOnlyNamespace = parsed.branch.startsWith('local/');
      let fetchedFromOrigin = false;
      let note: string | null = null;

      if (!isLocalOnlyNamespace) {
        try {
          await this.runGit(
            ['fetch', '--no-tags', 'origin', `refs/heads/${parsed.branch}:refs/remotes/origin/${parsed.branch}`],
            45_000,
          );
          fetchedFromOrigin = true;
        } catch (fetchErr: any) {
          if (!existsLocally) {
            const errText = String(fetchErr?.stderr || fetchErr?.message || '');
            if (/couldn't find remote ref|not found|does not exist/i.test(errText)) {
              return {
                ok: false,
                statusCode: 404,
                code: 'BRANCH_NOT_FOUND',
                message: `Ветка «${parsed.branch}» не найдена в репозитории ${repoSlug} на GitHub.`,
              };
            }
            return {
              ok: false,
              statusCode: 502,
              code: 'GIT_FETCH_FAILED',
              message: 'Не удалось загрузить ветку с GitHub. Проверьте доступ к репозиторию и название ветки.',
            };
          }
          note = 'Не удалось обновить ветку с GitHub, выполнена локальная версия ветки.';
        }
      }

      const hasRemoteTracking = await this.remoteBranchExists(parsed.branch);

      if (existsLocally) {
        if (fetchedFromOrigin && hasRemoteTracking && (await this.hasOnlyLocalSwitcherCommits(parsed.branch))) {
          await this.runGit(['checkout', '-B', parsed.branch, '--track', `refs/remotes/origin/${parsed.branch}`], 20_000);
        } else {
          await this.runGit(['checkout', parsed.branch], 20_000);
          if (fetchedFromOrigin && hasRemoteTracking) {
            try {
              await this.runGit(['merge', '--ff-only', `refs/remotes/origin/${parsed.branch}`], 15_000);
            } catch {
              note = 'Переключено на локальную ветку; есть локальные коммиты, отличающиеся от origin.';
            }
          }
        }
      } else if (hasRemoteTracking) {
        await this.runGit(['checkout', '-b', parsed.branch, '--track', `refs/remotes/origin/${parsed.branch}`], 20_000);
      } else {
        return {
          ok: false,
          statusCode: 404,
          code: 'BRANCH_NOT_FOUND',
          message: `Ветка «${parsed.branch}» не найдена ни локально, ни на GitHub.`,
        };
      }

      let upstreamCommitAfterCheckout = '';
      try {
        const { stdout } = await this.runGit(['rev-parse', 'HEAD'], 5_000);
        upstreamCommitAfterCheckout = stdout.trim();
      } catch {
        upstreamCommitAfterCheckout = '';
      }

      if (preserveSwitcher && Object.keys(capturedSwitcher.files).length > 0) {
        const integratedNow = ensureBranchSwitcherIntegrated(this.workspaceDir, capturedSwitcher);
        if (integratedNow) {
          await this.commitLocalSwitcherOverlay();
        }
      }

      const headAfter = await this.getHeadInfo();

      let backendChanged = false;
      let frontendChanged = false;
      const compareTarget = upstreamCommitAfterCheckout || headAfter.commitHash || '';
      if (previousCommit && compareTarget && previousCommit !== compareTarget) {
        try {
          const { stdout } = await this.runGit(['diff', '--name-only', previousCommit, compareTarget], 10_000);
          const switcherSet = new Set<string>(SWITCHER_FILES);
          const changedPaths = stdout
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line && !switcherSet.has(line));

          backendChanged = changedPaths.some((filePath) =>
            /^(server\.ts|server\/|promptgpt-v2\/|shared\/|package\.json|vite\.config\.ts)/.test(filePath),
          );
          frontendChanged = changedPaths.some((filePath) => /^(src\/|index\.html|public\/)/.test(filePath));
        } catch {
          backendChanged = true;
          frontendChanged = true;
        }
      }

      this.remoteBranchesCache = null;
      this.onBranchSwitched?.();

      return {
        ok: true,
        initializedNow,
        previousBranch: headBefore.currentBranch,
        currentBranch: headAfter.currentBranch || parsed.branch,
        commitHash: headAfter.commitHash || upstreamCommitAfterCheckout.slice(0, 7),
        commitSubject: headAfter.commitSubject || '',
        stashedChanges,
        backendChanged,
        frontendChanged,
        switcherPresentInBranch: this.isSwitcherPresentInWorkspace(),
        note,
      };
    } catch (err: any) {
      const msg = String(err?.stderr || err?.message || 'Ошибка при переключении ветки.');
      if (/would be overwritten by checkout/i.test(msg)) {
        return {
          ok: false,
          statusCode: 409,
          code: 'UNTRACKED_CONFLICT',
          message: 'Неотслеживаемые файлы мешают переключению ветки. Включите авто-сохранение в stash или уберите конфликтующие файлы.',
        };
      }
      return {
        ok: false,
        statusCode: 500,
        code: 'GIT_SWITCH_FAILED',
        message: `Не удалось переключить ветку: ${msg.slice(0, 220)}`,
      };
    } finally {
      this.switchInProgress = false;
    }
  }
}
