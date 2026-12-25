import fs from "node:fs/promises";
import path from "node:path";
import { resource, root, target } from "../desktop/resources.js";
import { checkInstaller } from "../desktop/validate.js";

const spec = resource(target());
const { version } = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
const build = JSON.parse(await fs.readFile(path.join(root, "dist/desktop/build-info.json"), "utf8"));
if (process.env.GITHUB_ACTIONS === "true" && (!build.commit || build.commit !== process.env.GITHUB_SHA || build.dirty !== false)) {
  throw new Error("桌面构建记录与本次检出的源码不一致。");
}

const installer = await checkInstaller(spec, version);
const relative = path.relative(root, installer).split(path.sep).join("/");
const outputs = `installer=${relative}\ndirectory=${path.posix.dirname(relative)}\nartifact=${spec.artifact}\n`;
if (process.env.GITHUB_OUTPUT) await fs.appendFile(process.env.GITHUB_OUTPUT, outputs);
console.log(outputs.trim());
