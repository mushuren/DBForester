import { configFilename } from "../../src/shared/brand.js";
import fs from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import { spawn, fork } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import { copySource } from "./copy-source.js";
import { port, until, delay, root } from "./harness.js";
const directory = path.join(
  root,
  "artifacts/typescript-rebuild",
  "source-" + process.platform + "-" + Date.now(),
  "中文 空格项目",
);
const source = await copySource(directory),
  node = process.execPath;
const npmCli =
  process.platform === "win32"
    ? path.join(path.dirname(node), "node_modules/npm/bin/npm-cli.js")
    : path.resolve(
        path.dirname(node),
        "../lib/node_modules/npm/bin/npm-cli.js",
      );
const env = {
  ...process.env,
  PATH: [
    path.dirname(node),
    ...(process.platform === "win32"
      ? [
          path.join(process.env.SystemRoot!, "System32"),
        ]
      : ["/usr/bin", "/bin"]),
  ].join(path.delimiter),
};
const records: Record<string, unknown>[] = [];
async function command(
  label: string,
  args: string[],
  expected = 0,
  cwd = source,
) {
  const start = performance.now(),
    child = spawn(node, args, {
      cwd,
      env,
      windowsHide: true,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
  let log = "";
  child.stdout.on("data", (b) => {
    log += b;
  });
  child.stderr.on("data", (b) => {
    log += b;
  });
  const [code] = await once(child, "exit");
  await fs.writeFile(path.join(source, label + ".log"), log);
  assert.equal(code, expected, label + ": " + log.slice(-3000));
  records.push({
    name: label,
    status: "passed",
    milliseconds: performance.now() - start,
  });
  console.log("PASS " + label);
}
let service: ReturnType<typeof fork> | undefined,
  occupied: net.Server | undefined;
try {
  await command("missing-build", ["scripts/start.ts"], 1);
  await command("npm-ci", [npmCli, "ci", "--no-audit", "--no-fund"]);
  await command("native-sqlite", [
    "--input-type=module",
    "-e",
    "import Database from 'better-sqlite3';const db=new Database(':memory:');console.log(db.prepare('SELECT sqlite_version() AS version').get());db.close();",
  ]);
  await command("build", [npmCli, "run", "build"]);
  await command("distribution-licenses", [npmCli, "run", "verify:licenses"]);
  await command("npm-start-help", [npmCli, "start", "--", "--help"]);
  const p = await port(),
    instance = path.join(source, "data");
  // Keep the normal launcher and default data directory; isolate only the port.
  const configPath = path.join(source, configFilename);
  await fs.writeFile(configPath, (await fs.readFile(configPath, "utf8")).replace(/^port\s*=\s*9100/m, "port = " + p));
  service = fork(
    path.join(source, "scripts/start.ts"),
    [],
    { cwd: source, env, silent: true, windowsHide: true, execArgv: [] },
  );
  let serviceLog = "";
  service.stdout!.on("data", (b) => {
    serviceLog += b
      .toString()
      .replace(/setup_token=[A-Za-z0-9_-]+/g, "setup_token=[hidden]");
  });
  service.stderr!.on("data", (b) => {
    serviceLog += b;
  });
  await until(async () => {
    if (service!.exitCode !== null) throw new Error(serviceLog);
    return (await fetch("http://127.0.0.1:" + p + "/health")).ok;
  });
  const identity = JSON.parse(
    await fs.readFile(path.join(instance, "instance.json"), "utf8"),
  );
  assert.deepEqual(Object.keys(identity).sort(), [
    "bootstrapToken",
    "id",
    "key",
  ]);
  assert.deepEqual(
    await (await fetch("http://127.0.0.1:" + p + "/health")).json(),
    { status: "ok", mongodb_baseline: "8.0" },
  );
  assert.equal((await fetch("http://127.0.0.1:" + p + "/")).status, 200);
  for (const file of ["brand/icon.svg", "brand/icon-16.svg", "brand/icon.png", "brand/icon.ico",
    "licenses/LICENSE.txt", "licenses/NOTICE.txt", "licenses/THIRD-PARTY-NOTICES.txt"]) {
    const response = await fetch("http://127.0.0.1:" + p + "/" + file);
    assert.equal(response.status, 200, file);
    const expected = await fs.readFile(path.join(source, "dist/web", file));
    assert(Buffer.from(await response.arrayBuffer()).equals(expected), file);
  }
  records.push({ name: "brand-and-license-resources", status: "passed" });
  assert.equal((await (await fetch("http://127.0.0.1:" + p + "/api/auth/status")).json()).initialized, false);
  records.push({ name: "default-launcher-page-and-setup", status: "passed" });
  await command(
    "data-directory-conflict",
    [
      "scripts/start.ts",
      "--data-dir",
      instance,
      "--port",
      String(await port()),
    ],
    1,
  );
  occupied = net.createServer();
  const taken = await port();
  occupied.listen(taken, "127.0.0.1");
  await once(occupied, "listening");
  await command(
    "port-conflict",
    [
      "scripts/start.ts",
      "--data-dir",
      path.join(source, "port-conflict"),
      "--port",
      String(taken),
    ],
    1,
  );
  await fs.mkdir(path.join(source, "occupied-data"));
  await fs.writeFile(
    path.join(source, "occupied-data/keep.txt"),
    "keep-existing-file",
  );
  await command(
    "nonempty-directory-protected",
    [
      "scripts/start.ts",
      "--data-dir",
      path.join(source, "occupied-data"),
      "--port",
      String(await port()),
    ],
    1,
  );
  assert.equal(
    await fs.readFile(path.join(source, "occupied-data/keep.txt"), "utf8"),
    "keep-existing-file",
  );
  service.send("shutdown");
  await Promise.race([
    once(service, "exit"),
    delay(15000).then(() => {
      throw new Error("Graceful shutdown timed out");
    }),
  ]);
  assert.equal(service.exitCode, 0);
  records.push({
    name: "graceful-shutdown",
    status: "passed",
  });
  await fs.writeFile(path.join(source, "service.log"), serviceLog);
} catch (error) {
  process.exitCode = 1;
  records.push({
    status: "failed",
    error: error instanceof Error ? error.message : String(error),
  });
  console.error(error);
} finally {
  if (service && service.exitCode === null) service.kill("SIGKILL");
  occupied?.close();
  await fs.writeFile(
    path.join(source, "source-results.json"),
    JSON.stringify(
      {
        status: process.exitCode ? "failed" : "passed",
        environment: process.platform + "-" + process.arch,
        node: process.version,
        records,
      },
      null,
      2,
    ),
  );
  console.log("验收记录：" + source);
}
