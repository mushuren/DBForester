import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
const entry = new URL("../dist/server/server/cli.js", import.meta.url);
if (Number(process.versions.node.split(".")[0]) !== 24) {
  console.error("请使用 Node.js 24 LTS。");
  process.exitCode = 1;
} else if (!existsSync(fileURLToPath(entry))) {
  console.error("尚未构建。请先执行 npm ci，再执行 npm run build。");
  process.exitCode = 1;
} else {
  await import(entry.href);
}
