import { appendFileSync } from "node:fs";
import { retryDownload } from "../desktop/download.js";
import { Repository } from "./repository.js";

interface Pull {
  html_url: string;
  state: string;
  head: { sha: string };
}

export class GitHub {
  constructor(readonly repository: string, readonly token: string, readonly request = fetch) {}

  async response(route: string, init: RequestInit = {}) {
    const upload = init.body instanceof Blob;
    const host = upload ? "uploads.github.com" : "api.github.com";
    const response = await this.request(`https://${host}/repos/${this.repository}/${route}`, {
      signal: AbortSignal.timeout(300_000),
      ...init,
      headers: {
        Authorization: "Bearer " + this.token,
        Accept: "application/vnd.github+json",
        ...(init.body ? { "Content-Type": upload ? "application/octet-stream" : "application/json" } : {}),
        ...init.headers,
      },
    });
    if (!response.ok || (!response.body && init.method !== "DELETE")) {
      await response.body?.cancel();
      throw Object.assign(new Error(`GitHub ${init.method ?? "GET"} ${route} HTTP ${response.status}`), { status: response.status });
    }
    return response;
  }

  async get<T>(route: string): Promise<T> {
    return retryDownload(async () => (await this.response(route)).json() as Promise<T>);
  }

  async post<T>(route: string, data: object): Promise<T> {
    const body = data instanceof Blob ? data : JSON.stringify(data);
    return (await this.response(route, { method: "POST", body })).json() as Promise<T>;
  }

  async pull(head: string, sha: string, base: string, title: string, body: string) {
    const query = new URLSearchParams({ state: "all", head: this.repository.split("/")[0] + ":" + head, base });
    const pulls = await this.get<Pull[]>("pulls?" + query);
    if (pulls.length) {
      if (pulls.length !== 1 || pulls[0].state !== "open" || pulls[0].head.sha !== sha) {
        throw new Error("已有 PR 已关闭或来源提交变化，请核对 " + head);
      }
      return pulls[0].html_url;
    }
    return (await this.post<Pull>("pulls", { head, base, title, body })).html_url;
  }
}

export function context() {
  const { GITHUB_ACTIONS, GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_REF, GH_TOKEN, GITHUB_STEP_SUMMARY } = process.env;
  if (GITHUB_ACTIONS !== "true" || !GITHUB_REPOSITORY || !GITHUB_SHA || !GITHUB_REF || !GH_TOKEN || !GITHUB_STEP_SUMMARY) {
    throw new Error("该发布操作仅在 GitHub Actions 中执行");
  }
  return {
    repo: new Repository(process.cwd()), api: new GitHub(GITHUB_REPOSITORY, GH_TOKEN),
    sha: GITHUB_SHA, ref: GITHUB_REF,
    summary: (text: string) => appendFileSync(GITHUB_STEP_SUMMARY, text + "\n"),
  };
}
