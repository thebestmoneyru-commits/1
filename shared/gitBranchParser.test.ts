import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_GITHUB_REPO_SLUG,
  extractRepoSlugFromRemoteUrl,
  parseGitBranchTarget,
  parseStoredSavedBranches,
  validateGitBranchName,
} from './gitBranchParser.ts';

test('parseGitBranchTarget parses full GitHub tree URL with nested branch slashes', () => {
  const result = parseGitBranchTarget(
    'https://github.com/thebestmoneyru-commits/1/tree/feature/promptgpt-one-click-stable-mode-2026-11-26',
  );
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.branch, 'feature/promptgpt-one-click-stable-mode-2026-11-26');
    assert.equal(result.repoSlug, DEFAULT_GITHUB_REPO_SLUG);
    assert.equal(result.remoteUrl, 'https://github.com/thebestmoneyru-commits/1.git');
    assert.equal(result.sourceType, 'url');
  }
});

test('parseGitBranchTarget accepts direct branch names and strips refs/heads/', () => {
  const direct = parseGitBranchTarget('fix/v2-ui-api-contract');
  assert.equal(direct.ok, true);
  if (direct.ok) {
    assert.equal(direct.branch, 'fix/v2-ui-api-contract');
    assert.equal(direct.sourceType, 'branch');
  }

  const withRef = parseGitBranchTarget('refs/heads/main');
  assert.equal(withRef.ok, true);
  if (withRef.ok) {
    assert.equal(withRef.branch, 'main');
  }
});

test('parseGitBranchTarget rejects mismatched repositories, non-https URLs, and flag injection', () => {
  const otherRepo = parseGitBranchTarget('https://github.com/evil-org/other-repo/tree/main');
  assert.equal(otherRepo.ok, false);

  const httpUrl = parseGitBranchTarget('http://github.com/thebestmoneyru-commits/1/tree/main');
  assert.equal(httpUrl.ok, false);

  const flagBranch = parseGitBranchTarget('--upload-pack=evil');
  assert.equal(flagBranch.ok, false);

  const traversalBranch = parseGitBranchTarget('feature/../secret');
  assert.equal(traversalBranch.ok, false);

  const shellChars = parseGitBranchTarget('main;rm -rf /');
  assert.equal(shellChars.ok, false);
});

test('validateGitBranchName enforces git ref safety', () => {
  assert.equal(validateGitBranchName('feature/abc-123').valid, true);
  assert.equal(validateGitBranchName('-bad').valid, false);
  assert.equal(validateGitBranchName('bad.lock').valid, false);
  assert.equal(validateGitBranchName('bad//branch').valid, false);
});

test('extractRepoSlugFromRemoteUrl parses HTTPS and SSH GitHub URLs', () => {
  assert.equal(extractRepoSlugFromRemoteUrl('https://github.com/thebestmoneyru-commits/1.git'), 'thebestmoneyru-commits/1');
  assert.equal(extractRepoSlugFromRemoteUrl('git@github.com:thebestmoneyru-commits/1.git'), 'thebestmoneyru-commits/1');
  assert.equal(extractRepoSlugFromRemoteUrl('https://example.com/foo/bar.git'), null);
});

test('parseStoredSavedBranches falls back safely on invalid JSON', () => {
  const defaults = parseStoredSavedBranches('not-json');
  assert.ok(defaults.some((b) => b.branch === 'feature/promptgpt-one-click-stable-mode-2026-11-26'));
  assert.ok(defaults.some((b) => b.branch === 'main'));
});
