import type { StyleTransferJobRecord } from "../api/styleTransferRouter";

const GITHUB_API = "https://api.github.com";
const JOB_PREFIX = "jobs/";
const MAX_RESTORED_JOBS = 100;
const JOB_TTL_MS = 30 * 60 * 1000;

export interface GitHubJobPersistence {
  loadRecent(): Promise<StyleTransferJobRecord[]>;
  save(record: StyleTransferJobRecord): Promise<void>;
  schedule(record: StyleTransferJobRecord): void;
  flush(record: StyleTransferJobRecord): Promise<void>;
}

type StoredJob = StyleTransferJobRecord;

export function createGitHubJobPersistence(config: {
  token: string;
  repository: string;
  branch?: string;
}): GitHubJobPersistence {
  const token = config.token.trim();
  const repository = config.repository.trim();
  const branch = config.branch?.trim() || "main";
  if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    throw new Error("GitHub job storage requires a token and owner/repository name.");
  }

  const pending = new Map<string, StoredJob>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const writes = new Map<string, Promise<void>>();
  const blobShas = new Map<string, string>();

  const request = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const response = await fetch(url, {
      ...init,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 1000);
      throw new Error(`GitHub job storage request failed (${response.status}): ${detail}`);
    }
    return response;
  };

  const pathFor = (jobId: string) => `${JOB_PREFIX}${encodeURIComponent(jobId)}.json`;
  const apiPath = (path: string) =>
    `${GITHUB_API}/repos/${repository}/contents/${path.split("/").map(encodeURIComponent).join("/")}`;

  const writeSnapshot = async (record: StoredJob): Promise<void> => {
    const path = pathFor(record.jobId);
    const url = apiPath(path);
    const previous = writes.get(record.jobId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(async () => {
      const content = JSON.stringify({
        schemaVersion: 1,
        savedAt: new Date().toISOString(),
        record,
      });
      const knownSha = blobShas.get(record.jobId);
      let sha = knownSha;
      if (!sha) {
        const existing = await fetch(url + `?ref=${encodeURIComponent(branch)}`, {
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${token}`,
            "X-GitHub-Api-Version": "2022-11-28",
          },
        });
        if (existing.ok) {
          const body = await existing.json() as { sha?: string };
          sha = body.sha;
        } else if (existing.status !== 404) {
          throw new Error(`GitHub job storage lookup failed (${existing.status}): ${(await existing.text()).slice(0, 1000)}`);
        }
      }
      const body: Record<string, string> = {
        message: `Save PROMPTGPT job ${record.jobId}`,
        content: Buffer.from(content, "utf8").toString("base64"),
        branch,
      };
      if (sha) body.sha = sha;
      const response = await request(url, { method: "PUT", body: JSON.stringify(body) });
      const result = await response.json() as { content?: { sha?: string } };
      if (!result.content?.sha) throw new Error("GitHub accepted the job snapshot but returned no content SHA.");
      blobShas.set(record.jobId, result.content.sha);
    });
    writes.set(record.jobId, next);
    try {
      await next;
    } finally {
      if (writes.get(record.jobId) === next) writes.delete(record.jobId);
    }
  };

  const flush = async (record: StoredJob): Promise<void> => {
    const timer = timers.get(record.jobId);
    if (timer) clearTimeout(timer);
    timers.delete(record.jobId);
    pending.delete(record.jobId);
    await writeSnapshot(structuredClone(record));
  };

  return {
    async loadRecent() {
      const treeUrl = `${GITHUB_API}/repos/${repository}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
      const treeResponse = await request(treeUrl);
      const tree = await treeResponse.json() as { truncated?: boolean; tree?: Array<{ path?: string; type?: string }> };
      if (tree.truncated) throw new Error("GitHub repository tree was truncated; refusing to claim a complete job restore.");
      const paths = (tree.tree ?? [])
        .filter((item) => item.type === "blob" && item.path?.startsWith(JOB_PREFIX) && item.path.endsWith(".json"))
        .map((item) => item.path!)
        .slice(-MAX_RESTORED_JOBS);
      const loaded: StoredJob[] = [];
      for (const path of paths) {
        const response = await request(apiPath(path) + `?ref=${encodeURIComponent(branch)}`);
        const file = await response.json() as { content?: string; encoding?: string; sha?: string };
        let encodedContent = file.content;
        if ((!encodedContent || file.encoding !== "base64") && file.sha) {
          const blobResponse = await request(`${GITHUB_API}/repos/${repository}/git/blobs/${file.sha}`);
          const blob = await blobResponse.json() as { content?: string; encoding?: string };
          if (blob.encoding === "base64") encodedContent = blob.content;
        }
        if (!encodedContent) throw new Error(`GitHub job snapshot is unreadable: ${path}`);
        const decoded = Buffer.from(encodedContent.replace(/\n/g, ""), "base64").toString("utf8");
        const parsed = JSON.parse(decoded) as { schemaVersion?: number; record?: StoredJob };
        if (parsed.schemaVersion !== 1 || !parsed.record?.jobId) continue;
        const record = parsed.record;
        blobShas.set(record.jobId, file.sha ?? "");
        if (Date.now() - record.updatedAt > JOB_TTL_MS) continue;
        if (record.status === "running") {
          const now = Date.now();
          record.status = "failed";
          record.stage = "failed";
          record.httpStatus = 503;
          record.completedAt = now;
          record.updatedAt = now;
          record.error = {
            code: "SERVER_RESTARTED",
            message: "Сервер перезапустился во время выполнения. Незавершённый этап нельзя продолжить автоматически; запустите задачу заново.",
          };
          record.diagnostics ??= { events: [], modelCalls: [], trace: [], checkpoints: [] };
          record.diagnostics.events.push({
            stage: "server-recovery",
            status: "warning",
            at: now,
            detail: "Задача восстановлена из GitHub как прерванная после перезапуска сервера. Автоматическое продолжение не выполнялось.",
          });
          await writeSnapshot(record);
        }
        loaded.push(record);
      }
      return loaded.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_RESTORED_JOBS);
    },
    save: (record) => flush(record),
    schedule(record) {
      pending.set(record.jobId, structuredClone(record));
      if (timers.has(record.jobId)) return;
      const timer = setTimeout(() => {
        timers.delete(record.jobId);
        const latest = pending.get(record.jobId);
        pending.delete(record.jobId);
        if (latest) void writeSnapshot(latest).catch((error) => {
          console.error("[PROMPTGPT GitHub job storage] Snapshot write failed:", error);
        });
      }, 15000);
      timers.set(record.jobId, timer);
    },
    async flush(record) {
      await flush(record);
    },
  };
}
