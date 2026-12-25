import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { retryDownload } from "../desktop/download.js";

const run = promisify(execFile);

export async function pullImage(
  source: string, fallback?: string,
  pull: (image: string) => Promise<unknown> = image => run("docker", ["pull", "--quiet", image], { timeout: 300_000 }),
  wait?: (ms: number) => Promise<void>,
) {
  return retryDownload(async attempt => {
    const image = attempt > 2 && fallback ? fallback : source;
    console.error("Pulling " + image);
    await pull(image);
    return image;
  }, wait);
}

if (import.meta.main) {
  const [, , source, fallback] = process.argv;
  if (!source) throw new Error("请指定容器镜像。");
  console.log(await pullImage(source, fallback));
}
