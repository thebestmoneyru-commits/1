import fs from 'node:fs';
import path from 'node:path';

export const LOCAL_SWITCHER_COMMIT_MESSAGE = 'chore(local): enable in-app git branch switcher';

export const SWITCHER_FILES = [
  'shared/gitBranchParser.ts',
  'shared/gitBranchParser.test.ts',
  'server/gitBranchService.ts',
  'server/gitBranchFallbackPage.ts',
  'server/switcherInjector.ts',
  'src/components/GitBranchBar.tsx',
] as const;

export interface CapturedSwitcherFiles {
  files: Record<string, string>;
}

/**
 * Captures the branch-switcher source files into memory before switching branches
 * so they can be preserved when checking out branches that do not yet include them.
 */
export function captureSwitcherFiles(workspaceDir: string): CapturedSwitcherFiles {
  const files: Record<string, string> = {};
  for (const relPath of SWITCHER_FILES) {
    const absPath = path.join(workspaceDir, relPath);
    if (fs.existsSync(absPath)) {
      files[relPath] = fs.readFileSync(absPath, 'utf8');
    }
  }
  return { files };
}

/**
 * Writes captured switcher files onto disk if missing in the checked-out branch.
 */
export function restoreCapturedSwitcherFiles(workspaceDir: string, captured: CapturedSwitcherFiles): boolean {
  let changed = false;
  for (const [relPath, content] of Object.entries(captured.files)) {
    const absPath = path.join(workspaceDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    const existing = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : null;
    if (existing !== content) {
      fs.writeFileSync(absPath, content, 'utf8');
      changed = true;
    }
  }
  return changed;
}

/**
 * Idempotently ensures `server.ts` mounts `/__branches`, `/api/git/status`, `/api/git/switch`,
 * and invalidates Vite's module graph after switching branches.
 */
export function patchServerTsWithBranchRoutes(source: string): { updated: string; changed: boolean } {
  if (source.includes('./server/gitBranchService.ts') && source.includes('/api/git/switch')) {
    return { updated: source, changed: false };
  }

  let next = source;

  const importAnchor = "} from './promptgpt-v2/index.ts';";
  const importAddition = `${importAnchor}\nimport { GitBranchService } from './server/gitBranchService.ts';\nimport { GIT_BRANCH_FALLBACK_HTML } from './server/gitBranchFallbackPage.ts';`;
  if (!next.includes('./server/gitBranchService.ts')) {
    if (next.includes(importAnchor)) {
      next = next.replace(importAnchor, importAddition);
    } else {
      next = `import { GitBranchService } from './server/gitBranchService.ts';\nimport { GIT_BRANCH_FALLBACK_HTML } from './server/gitBranchFallbackPage.ts';\n${next}`;
    }
  }

  const healthBlock = `app.get('/api/health', (_req, res) => {\n  res.json({\n    status: 'ok',\n    uptime: process.uptime(),\n    hasApiKey: !!process.env.GEMINI_API_KEY,\n  });\n});`;
  const routesReplacement = `let viteMiddleware: express.RequestHandler | null = null;\nlet viteServerInstance: import('vite').ViteDevServer | null = null;\n\nconst gitBranchService = new GitBranchService({\n  workspaceDir: __dirname,\n  onBranchSwitched: () => {\n    viteServerInstance?.moduleGraph.invalidateAll();\n  },\n});\n\n${healthBlock}\n\napp.get('/__branches', (_req, res) => {\n  res.setHeader('Content-Type', 'text/html; charset=utf-8');\n  res.send(GIT_BRANCH_FALLBACK_HTML);\n});\n\napp.get('/api/git/status', async (req, res) => {\n  try {\n    const includeRemote = req.query.includeRemote === '1' || req.query.includeRemote === 'true';\n    const refreshRemote = req.query.refresh === '1' || req.query.refresh === 'true';\n    const snapshot = await gitBranchService.getStatus({ includeRemote, refreshRemote });\n    res.json(snapshot);\n  } catch (err: any) {\n    console.error('[Git Status Error]', err);\n    res.status(500).json({ error: 'Не удалось получить статус Git.' });\n  }\n});\n\napp.post('/api/git/switch', async (req, res) => {\n  try {\n    const target = typeof req.body?.target === 'string' ? req.body.target : '';\n    const autoStash = Boolean(req.body?.autoStash);\n    const preserveSwitcher = req.body?.preserveSwitcher !== false;\n    const result = await gitBranchService.switchBranch({ target, autoStash, preserveSwitcher });\n    if (!result.ok) {\n      return res.status(result.statusCode).json(result);\n    }\n    return res.json(result);\n  } catch (err: any) {\n    console.error('[Git Switch Error]', err);\n    return res.status(500).json({\n      ok: false,\n      code: 'GIT_SWITCH_ERROR',\n      message: 'Внутренняя ошибка при переключении ветки Git.',\n    });\n  }\n});`;

  if (!next.includes('/api/git/switch')) {
    next = next.replace(/\nlet viteMiddleware: express\.RequestHandler \| null = null;\n/, '\n');
    if (next.includes(healthBlock)) {
      next = next.replace(healthBlock, routesReplacement);
    }
  }

  if (!next.includes('viteServerInstance = vite;')) {
    next = next.replace(
      '    viteMiddleware = vite.middlewares;',
      '    viteServerInstance = vite;\n    viteMiddleware = vite.middlewares;',
    );
  }

  return { updated: next, changed: next !== source };
}

/**
 * Idempotently ensures `src/App.tsx` renders `<GitBranchBar />` and header toggle button.
 */
export function patchAppTsxWithBranchBar(source: string): { updated: string; changed: boolean } {
  if (source.includes('./components/GitBranchBar') && source.includes('<GitBranchBar')) {
    return { updated: source, changed: false };
  }

  let next = source;

  if (!next.includes('GitBranch,')) {
    next = next.replace(
      "  Trash2,\n} from 'lucide-react';",
      "  Trash2,\n  GitBranch,\n} from 'lucide-react';",
    );
  }

  if (!next.includes('./components/GitBranchBar')) {
    const sidebarImport = "import { PromptTemplateSidebar } from './components/PromptTemplateSidebar';";
    if (next.includes(sidebarImport)) {
      next = next.replace(
        sidebarImport,
        `${sidebarImport}\nimport { GitBranchBar } from './components/GitBranchBar';`,
      );
    }
  }

  if (!next.includes('const [isGitBarOpen')) {
    const stateAnchor = '  // Sidebar prompt template library';
    const stateBlock = `  const [isGitBarOpen, setIsGitBarOpen] = useState<boolean>(() => {\n    try {\n      const saved = localStorage.getItem('promptgpt_git_bar_open');\n      return saved === null ? true : saved === 'true';\n    } catch {\n      return true;\n    }\n  });\n  const toggleGitBar = () => {\n    setIsGitBarOpen((prev) => {\n      const next = !prev;\n      try {\n        localStorage.setItem('promptgpt_git_bar_open', String(next));\n      } catch {\n        /* ignore storage error */\n      }\n      return next;\n    });\n  };\n  const [currentGitBranch, setCurrentGitBranch] = useState<string | null>(null);\n\n`;
    if (next.includes(stateAnchor)) {
      next = next.replace(stateAnchor, `${stateBlock}${stateAnchor}`);
    }
  }

  if (!next.includes('toggle-git-bar-btn')) {
    const headerButtonsAnchor = '<div className="flex items-center space-x-2 flex-wrap gap-y-2">';
    const toggleBtn = `${headerButtonsAnchor}
            <button
              type="button"
              onClick={toggleGitBar}
              data-testid="toggle-git-bar-btn"
              className={\`px-3 py-1.5 rounded-lg text-xs font-semibold border transition flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 \${
                isGitBarOpen
                  ? 'bg-indigo-950/70 text-indigo-200 border-indigo-600/70'
                  : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border-slate-700'
              }\`}
              title="Открыть или скрыть переключение веток Git"
            >
              <GitBranch className="h-3.5 w-3.5 text-indigo-300" />
              <span>{currentGitBranch ? \`Ветка: \${currentGitBranch}\` : 'Ветки Git'}</span>
            </button>`;
    if (next.includes(headerButtonsAnchor)) {
      next = next.replace(headerButtonsAnchor, toggleBtn);
    }
  }

  if (!next.includes('<GitBranchBar')) {
    const mainContentAnchor = '      </header>\n\n      {/* Main Content */}';
    const barRender = `      </header>\n\n      <GitBranchBar\n        isOpen={isGitBarOpen}\n        onToggleOpen={toggleGitBar}\n        onBranchChange={setCurrentGitBranch}\n      />\n\n      {/* Main Content */}`;
    if (next.includes(mainContentAnchor)) {
      next = next.replace(mainContentAnchor, barRender);
    }
  }

  return { updated: next, changed: next !== source };
}

/**
 * Ensures the checked-out workspace integrates the branch switcher files and UI hooks.
 */
export function ensureBranchSwitcherIntegrated(
  workspaceDir: string,
  captured: CapturedSwitcherFiles,
): boolean {
  let changed = restoreCapturedSwitcherFiles(workspaceDir, captured);

  const serverPath = path.join(workspaceDir, 'server.ts');
  if (fs.existsSync(serverPath)) {
    const rawServer = fs.readFileSync(serverPath, 'utf8');
    const serverPatch = patchServerTsWithBranchRoutes(rawServer);
    if (serverPatch.changed) {
      fs.writeFileSync(serverPath, serverPatch.updated, 'utf8');
      changed = true;
    }
  }

  const appPath = path.join(workspaceDir, 'src', 'App.tsx');
  if (fs.existsSync(appPath)) {
    const rawApp = fs.readFileSync(appPath, 'utf8');
    const appPatch = patchAppTsxWithBranchBar(rawApp);
    if (appPatch.changed) {
      fs.writeFileSync(appPath, appPatch.updated, 'utf8');
      changed = true;
    }
  }

  return changed;
}
