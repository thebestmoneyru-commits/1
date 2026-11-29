export const DEFAULT_GITHUB_OWNER = 'thebestmoneyru-commits';
export const DEFAULT_GITHUB_REPO = '1';
export const DEFAULT_GITHUB_REPO_SLUG = `${DEFAULT_GITHUB_OWNER}/${DEFAULT_GITHUB_REPO}`;
export const DEFAULT_GITHUB_REMOTE_URL = `https://github.com/${DEFAULT_GITHUB_REPO_SLUG}.git`;

export const SAVED_BRANCHES_STORAGE_KEY = 'promptgpt_git_saved_branches';

export interface SavedBranchPreset {
  branch: string;
  label: string;
  url?: string;
  isDefault?: boolean;
}

export const DEFAULT_SAVED_BRANCHES: readonly SavedBranchPreset[] = [
  {
    branch: 'feature/promptgpt-one-click-stable-mode-2026-11-26',
    label: 'One-click stable mode (2026-11-26)',
    url: 'https://github.com/thebestmoneyru-commits/1/tree/feature/promptgpt-one-click-stable-mode-2026-11-26',
    isDefault: true,
  },
  {
    branch: 'main',
    label: 'main',
    url: 'https://github.com/thebestmoneyru-commits/1/tree/main',
    isDefault: true,
  },
];

export type BranchValidationResult =
  | { valid: true; branch: string }
  | { valid: false; error: string };

export type ParsedGitTargetResult =
  | {
      ok: true;
      branch: string;
      repoSlug: string;
      remoteUrl: string;
      sourceType: 'url' | 'branch';
      originalUrl?: string;
    }
  | { ok: false; error: string };

const SAFE_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;
const SAFE_BRANCH_CHARS_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

/**
 * Validates a git branch name against ref-format and CLI flag-injection rules.
 */
export function validateGitBranchName(rawBranch: string): BranchValidationResult {
  if (typeof rawBranch !== 'string') {
    return { valid: false, error: 'Укажите имя ветки.' };
  }

  const branch = rawBranch.trim();
  if (!branch) {
    return { valid: false, error: 'Имя ветки не может быть пустым.' };
  }

  if (branch.length > 200) {
    return { valid: false, error: 'Имя ветки слишком длинное (максимум 200 символов).' };
  }

  if (branch.startsWith('-')) {
    return { valid: false, error: 'Некорректное имя ветки: не должно начинаться с дефиса.' };
  }

  if (branch.startsWith('/') || branch.endsWith('/') || branch.endsWith('.')) {
    return { valid: false, error: 'Некорректный формат имени ветки.' };
  }

  if (
    branch.includes('..') ||
    branch.includes('//') ||
    branch.includes('@{') ||
    branch.includes('\\') ||
    /[\s~^:?*[\]\x00-\x1f\x7f]/.test(branch)
  ) {
    return { valid: false, error: 'Имя ветки содержит недопустимые символы.' };
  }

  if (!SAFE_BRANCH_CHARS_RE.test(branch)) {
    return {
      valid: false,
      error: 'Разрешены только латинские буквы, цифры, символы ".", "_", "-" и "/".',
    };
  }

  const parts = branch.split('/');
  for (const part of parts) {
    if (!part || part.startsWith('.') || part.endsWith('.lock')) {
      return { valid: false, error: 'Недопустимый сегмент в имени ветки.' };
    }
  }

  return { valid: true, branch };
}

/**
 * Extracts owner/repo from a GitHub HTTPS or SSH remote URL.
 */
export function extractRepoSlugFromRemoteUrl(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim();
  if (!trimmed) return null;

  const sshMatch = trimmed.match(/^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/i);
  if (sshMatch) {
    const [, owner, repo] = sshMatch;
    if (owner !== '.' && owner !== '..' && repo !== '.' && repo !== '..') {
      return `${owner}/${repo}`;
    }
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname.toLowerCase() !== 'github.com') return null;
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length < 2) return null;
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/i, '');
    if (!SAFE_SEGMENT_RE.test(owner) || !SAFE_SEGMENT_RE.test(repo)) return null;
    if (owner === '.' || owner === '..' || repo === '.' || repo === '..') return null;
    return `${owner}/${repo}`;
  } catch {
    return null;
  }
}

/**
 * Parses either a plain branch name or a GitHub branch URL (`https://github.com/<owner>/<repo>/tree/<branch>`).
 */
export function parseGitBranchTarget(
  rawInput: string,
  expectedRepoSlug: string = DEFAULT_GITHUB_REPO_SLUG,
): ParsedGitTargetResult {
  if (typeof rawInput !== 'string') {
    return { ok: false, error: 'Введите ссылку GitHub или название ветки.' };
  }

  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: 'Поле ветки пустое. Вставьте ссылку GitHub или имя ветки.' };
  }

  const looksLikeUrl = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) || trimmed.toLowerCase().startsWith('github.com/');

  if (looksLikeUrl) {
    const candidateUrl = trimmed.toLowerCase().startsWith('github.com/') ? `https://${trimmed}` : trimmed;
    let url: URL;
    try {
      url = new URL(candidateUrl);
    } catch {
      return { ok: false, error: 'Некорректный формат URL ветки GitHub.' };
    }

    if (url.protocol !== 'https:') {
      return { ok: false, error: 'Разрешены только безопасные HTTPS-ссылки GitHub.' };
    }
    if (url.hostname.toLowerCase() !== 'github.com') {
      return { ok: false, error: 'Поддерживаются только ссылки на github.com.' };
    }
    if (url.username || url.password || url.port) {
      return { ok: false, error: 'URL не должен содержать учётные данные или нестандартный порт.' };
    }

    const rawSegments = url.pathname.split('/').filter(Boolean);
    if (rawSegments.length < 4 || rawSegments[2] !== 'tree') {
      return {
        ok: false,
        error: 'Укажите ссылку на конкретную ветку в формате https://github.com/owner/repo/tree/имя-ветки.',
      };
    }

    let owner: string;
    let repo: string;
    let branchRaw: string;
    try {
      owner = decodeURIComponent(rawSegments[0]);
      repo = decodeURIComponent(rawSegments[1]).replace(/\.git$/i, '');
      branchRaw = rawSegments.slice(3).map((seg) => decodeURIComponent(seg)).join('/');
    } catch {
      return { ok: false, error: 'Некорректное URL-кодирование в ссылке на ветку.' };
    }

    if (!SAFE_SEGMENT_RE.test(owner) || !SAFE_SEGMENT_RE.test(repo) || owner === '.' || owner === '..' || repo === '.' || repo === '..') {
      return { ok: false, error: 'Некорректное имя владельца или репозитория в URL GitHub.' };
    }

    const repoSlug = `${owner}/${repo}`;
    if (expectedRepoSlug && repoSlug.toLowerCase() !== expectedRepoSlug.toLowerCase()) {
      return {
        ok: false,
        error: `Репозиторий в ссылке (${repoSlug}) не совпадает с текущим репозиторием проекта (${expectedRepoSlug}).`,
      };
    }

    const validated = validateGitBranchName(branchRaw);
    if (!validated.valid) {
      return { ok: false, error: validated.error };
    }

    return {
      ok: true,
      branch: validated.branch,
      repoSlug,
      remoteUrl: `https://github.com/${repoSlug}.git`,
      sourceType: 'url',
      originalUrl: `https://github.com/${repoSlug}/tree/${validated.branch}`,
    };
  }

  let normalizedBranch = trimmed;
  if (normalizedBranch.startsWith('refs/heads/')) {
    normalizedBranch = normalizedBranch.slice('refs/heads/'.length);
  }

  const validated = validateGitBranchName(normalizedBranch);
  if (!validated.valid) {
    return { ok: false, error: validated.error };
  }

  return {
    ok: true,
    branch: validated.branch,
    repoSlug: expectedRepoSlug,
    remoteUrl: `https://github.com/${expectedRepoSlug}.git`,
    sourceType: 'branch',
  };
}

export function buildGitHubBranchUrl(branch: string, repoSlug: string = DEFAULT_GITHUB_REPO_SLUG): string {
  return `https://github.com/${repoSlug}/tree/${branch}`;
}

export function parseStoredSavedBranches(raw: string | null): SavedBranchPreset[] {
  if (!raw) return [...DEFAULT_SAVED_BRANCHES];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_SAVED_BRANCHES];
    const seen = new Set<string>();
    const validItems: SavedBranchPreset[] = [];
    for (const item of parsed) {
      if (!item || typeof item.branch !== 'string') continue;
      const check = validateGitBranchName(item.branch);
      if (!check.valid || seen.has(check.branch)) continue;
      seen.add(check.branch);
      validItems.push({
        branch: check.branch,
        label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : check.branch,
        url: typeof item.url === 'string' && item.url.startsWith('https://github.com/') ? item.url : undefined,
        isDefault: Boolean(item.isDefault),
      });
    }
    return validItems.length > 0 ? validItems : [...DEFAULT_SAVED_BRANCHES];
  } catch {
    return [...DEFAULT_SAVED_BRANCHES];
  }
}
