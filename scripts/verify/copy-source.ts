import { configFilename } from "../../src/shared/brand.js";
import fs from "node:fs/promises";
import path from "node:path";
export async function copySource(target: string) {
  const root = path.resolve("."),
    destination = path.resolve(target);
  if (destination === root || !destination.startsWith(root + path.sep))
    throw new Error("Source copy must stay inside the workspace");
  await fs.mkdir(destination, { recursive: true });
  for (const name of [
    ".npmrc",
    "LICENSE",
    "NOTICE",
    "assets/desktop/installer.nsh",
    "assets/licenses/icons-svg.txt",
    "assets/licenses/mit.txt",
    "frontend/tsconfig.tests.json",
    "package.json",
    "package-lock.json",
    configFilename,
    "tsconfig.server.json",
    "tsconfig.scripts.json",
    "tsconfig.web.json",
    "tsconfig.desktop.json",
    "tsconfig.tests.json",
    "vite.config.ts",
  ]) {
    await fs.mkdir(path.dirname(path.join(destination, name)), {
      recursive: true,
    });
    await fs.copyFile(path.join(root, name), path.join(destination, name));
  }
  for (const name of [
    "src/core",
    "src/shared",
    "src/server",
    "src/web",
    "src/desktop",
    "scripts",
    "tests",
    "frontend/tests",
  ]) {
    await fs.cp(path.join(root, name), path.join(destination, name), {
      recursive: true,
      filter: async (source) => {
        const info = await fs.lstat(source);
        if (info.isSymbolicLink() || path.basename(source) === "node_modules") return false;
        return (
          info.isDirectory() ||
          source.endsWith(".ts") ||
          source.endsWith(".cts") ||
          source.endsWith(".tsx") ||
          source.endsWith(".json") ||
          source.endsWith(".css") ||
          source.endsWith(".svg") ||
          source.endsWith(".ico") ||
          source.endsWith(".png") ||
          source.endsWith(".html")
        );
      },
    });
  }
  return destination;
}
if (process.argv[1]?.replaceAll("\\", "/").endsWith("/copy-source.ts"))
  console.log(await copySource(process.argv[2]));
