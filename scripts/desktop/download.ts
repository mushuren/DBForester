import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";

const backoff = [10_000, 30_000, 60_000];

function transient(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ("status" in error) return [408, 429, 500, 502, 503, 504].includes(Number(error.status));
  if ("stderr" in error) {
    // Docker can report a registry limit as text without an HTTP status code.
    return /toomanyrequests|too many requests|rate exceeded|\b(?:408|429|500|502|503|504)\b|i\/o timeout|TLS handshake timeout|connection (?:reset|refused)|temporary failure|unexpected EOF/i.test(String(error.stderr));
  }
  const code = "code" in error ? String(error.code) : "";
  return error.name === "TimeoutError" ||
    /^(?:EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|UND_ERR_(?:CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT|SOCKET))$/.test(code) ||
    transient(error.cause);
}

export async function retryDownload<T>(operation: (attempt: number) => Promise<T>, wait: (ms: number) => Promise<void> = delay) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation(attempt + 1);
    } catch (error) {
      if (attempt >= backoff.length || !transient(error)) throw error;
      console.warn(`下载暂时失败，${backoff[attempt] / 1000} 秒后重试（${attempt + 1}/${backoff.length}）`);
      await wait(backoff[attempt]);
    }
  }
}

// Only write into a staging file. Callers verify the digest before using it.
export async function downloadFile(url: string, file: string, wait?: (ms: number) => Promise<void>) {
  await retryDownload(async () => {
    const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw Object.assign(new Error(`下载失败，HTTP ${response.status}`), { status: response.status });
    }
    await pipeline(response.body, createWriteStream(file));
  }, wait);
}

if (import.meta.main) {
  const [, , url, file] = process.argv;
  if (!url || !file) throw new Error("请指定下载地址和临时文件。");
  await downloadFile(url, file);
}
