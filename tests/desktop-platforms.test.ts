import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkToolsSource, installerName, resource, root, target } from "../scripts/desktop/resources.js";
import { checkArchive, checkInstaller, checkLinuxMetadata } from "../scripts/desktop/validate.js";

test("desktop builds reject unsupported and mismatched hosts before preparing resources", () => {
  for (const name of ["win32-arm64", "win32-ia32", "linux-arm", "darwin-universal", "toString", "__proto__"]) {
    assert.throws(() => target(name), /不支持的桌面构建目标/);
  }
  const other = process.platform === "win32" ? "darwin-x64" : "win32-x64";
  assert.throws(() => target(other), /对应系统和架构/);
});

test("packaging and runtime verification use the same native modules and executable paths", () => {
  for (const [name, format, executable] of [
    ["win32-x64", "exe", "win-unpacked/DBForester.exe"],
    ["linux-x64", "deb", "linux-unpacked/dbforester"],
    ["linux-arm64", "deb", "linux-arm64-unpacked/dbforester"],
    ["darwin-x64", "dmg", "mac/DBForester.app/Contents/MacOS/DBForester"],
    ["darwin-arm64", "dmg", "mac-arm64/DBForester.app/Contents/MacOS/DBForester"],
  ] as const) {
    const spec = resource(name, "deb");
    assert.equal(spec.format, format);
    assert.equal(spec.arch, name.split("-")[1]);
    assert.equal(spec.binding, name + ".node");
    assert.equal(spec.executable, path.join(root, "out/desktop", name, executable));
    assert.match(spec.sha256, /^[a-f0-9]{64}$/);
  }
});

test("DEB packages use native Database Tools and stable download names", () => {
  const x64 = resource("linux-x64", "deb"), arm = resource("linux-arm64", "deb");
  assert.equal(x64.url, "https://fastdl.mongodb.org/tools/db/mongodb-database-tools-debian12-x86_64-100.20.1.tgz");
  assert.match(arm.url, /-ubuntu2404-arm64-100\.20\.1\.tgz$/);
  assert.equal(installerName(x64, "0.1.0-rc.1"), "DBForester-linux-x64.deb");
  assert.equal(installerName(arm, "0.1.0"), "DBForester-linux-arm64.deb");
  checkToolsSource(x64, x64);
  for (const invalid of [{ target: arm.target }, { url: arm.url }, { sha256: arm.sha256 }]) {
    assert.throws(() => checkToolsSource(x64, { ...x64, ...invalid }), /资源与当前目标不一致/);
  }
});

test("Linux defaults to DEB and rejects unknown formats without affecting other platforms", () => {
  const previous = process.env.DESKTOP_LINUX_FORMAT;
  try {
    delete process.env.DESKTOP_LINUX_FORMAT;
    assert.equal(resource("linux-x64").format, "deb");
    process.env.DESKTOP_LINUX_FORMAT = "rpm";
    assert.equal(resource("linux-arm64").format, "rpm");
    assert.equal(resource("win32-x64").format, "exe");
    assert.equal(resource("darwin-arm64").format, "dmg");
    for (const invalid of ["", "appimage", "tar", "../rpm"]) {
      assert.throws(() => resource("linux-x64", invalid), /DESKTOP_LINUX_FORMAT/);
    }
  } finally {
    if (previous === undefined) delete process.env.DESKTOP_LINUX_FORMAT;
    else process.env.DESKTOP_LINUX_FORMAT = previous;
  }
});

test("RPM and DEB binaries, tool caches and outputs are isolated on each Linux host", () => {
  for (const [name, vendorArch] of [["linux-x64", "x86_64"], ["linux-arm64", "aarch64"]] as const) {
    const rpm = resource(name, "rpm"), deb = resource(name, "deb");
    assert.equal(rpm.name, `mongodb-database-tools-rhel93-${vendorArch}-100.20.1`);
    assert.equal(installerName(rpm, "0.1.0"), `DBForester-${name}.rpm`);
    assert.notEqual(rpm.sha256, deb.sha256);
    assert.notEqual(rpm.directory, deb.directory);
    assert.notEqual(rpm.tools, deb.tools);
    assert.notEqual(rpm.output, deb.output);
    assert.equal(rpm.binding, deb.binding);
    assert.throws(() => checkToolsSource(rpm, deb), /资源与当前目标不一致/);
  }
});

test("official tool archives are verified from their bytes", async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "dbforester-tools-"));
  const file = path.join(folder, "archive.tgz");
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  await fs.writeFile(file, "corrupt archive");
  await assert.rejects(checkArchive(file, resource("linux-x64", "rpm")), /归档校验失败/);
});

test("package metadata preserves native architectures and prerelease ordering", () => {
  for (const [target, format, arch] of [
    ["linux-x64", "deb", "amd64"], ["linux-arm64", "deb", "arm64"],
    ["linux-x64", "rpm", "x86_64"], ["linux-arm64", "rpm", "aarch64"],
  ] as const) {
    const spec = resource(target, format);
    for (const version of ["0.0.0", "0.1.0-alpha.1", "0.1.0-beta.1", "0.1.0-rc.1", "0.1.0"]) {
      checkLinuxMetadata(spec, version, ["dbforester", version.replace("-", "~"), arch]);
    }
    for (const invalid of [["other", "0.1.0", arch], ["dbforester", "0.1.0~rc.1", arch], ["dbforester", "0.1.0", "i386"]]) {
      assert.throws(() => checkLinuxMetadata(spec, "0.1.0", invalid), /安装包名称、版本或架构错误/);
    }
  }
});

test("only expected, nonempty installers from this build can be published", async t => {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), "dbforester-package-"));
  t.after(() => fs.rm(output, { recursive: true, force: true }));
  const spec = { ...resource("win32-x64"), output }, version = "0.1.0-rc.1";
  const file = path.join(output, "DBForester-0.1.0-rc.1-windows-x64-Setup.exe");
  assert.equal(installerName(resource("darwin-arm64"), version), "DBForester-mac-arm64.dmg");
  assert.equal(installerName(resource("darwin-x64"), version), "DBForester-mac-x64.dmg");
  await assert.rejects(checkInstaller(spec, version, [file]), { code: "ENOENT" });
  await fs.writeFile(file, "");
  await assert.rejects(checkInstaller(spec, version, [file]), /安装包为空/);
  await fs.writeFile(file, "fixture");
  await assert.rejects(checkInstaller(spec, version, [file + ".blockmap"]), /本次构建未生成/);
  await assert.rejects(checkInstaller(spec, "0.1.0", [file]), /本次构建未生成/);
  assert.equal(await checkInstaller(spec, version, [file]), file);
});

test("the manual and reusable desktop workflow builds each native installer exactly once", async () => {
  const yaml = createRequire(import.meta.url)("js-yaml");
  const workflow = yaml.load(await fs.readFile(path.join(root, ".github/workflows/desktop.yml"), "utf8"));
  const job = workflow.jobs.package;
  assert.deepEqual(workflow.on, { workflow_dispatch: null, workflow_call: null });
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.equal(job.strategy["fail-fast"], false);
  assert.equal(job["runs-on"], "${{ matrix.runner }}");
  assert.equal(job.env.DESKTOP_TARGET, "${{ matrix.target }}");
  assert.equal(job.env.DESKTOP_LINUX_FORMAT, "${{ matrix.format }}");
  const expected = new Map([
    ["desktop-win32-x64", "windows-2025"],
    ["desktop-linux-x64-deb", "ubuntu-24.04"],
    ["desktop-linux-arm64-deb", "ubuntu-24.04-arm"],
    ["desktop-linux-x64-rpm", "ubuntu-24.04"],
    ["desktop-linux-arm64-rpm", "ubuntu-24.04-arm"],
    ["desktop-darwin-x64", "macos-15-intel"],
    ["desktop-darwin-arm64", "macos-15"],
  ]);
  for (const entry of job.strategy.matrix.include) {
    if (entry.target.startsWith("linux-")) assert.ok(["deb", "rpm"].includes(entry.format));
    const { artifact } = resource(entry.target, entry.format);
    assert.equal(entry.runner, expected.get(artifact), artifact);
    assert.ok(expected.delete(artifact), artifact);
  }
  assert.equal(expected.size, 0);
  const summary = workflow.jobs.summary;
  assert.equal(summary.needs, "package");
  assert.equal(summary.if, "${{ !cancelled() }}");
  assert.deepEqual(summary.permissions, { contents: "read", actions: "read" });
  assert.equal(summary.steps[0].with.ref, "${{ github.sha }}");
  assert.equal(summary.steps.at(-1).env.PACKAGE_RESULT, "${{ needs.package.result }}");
  assert.match(summary.steps.at(-1).run, /scripts\/verify\/desktop-summary\.ts/);
  for (const step of [...job.steps, ...summary.steps]) {
    if (step.uses) assert.match(step.uses, /^actions\/[\w-]+@[a-f0-9]{40}$/);
  }
  assert.equal(job.steps[0].with.ref, "${{ github.sha }}");
  const windows = job.steps.find((step: { run?: string }) => step.run?.includes("npm run verify:installer\n"));
  assert.equal(windows.if, "runner.os == 'Windows'");
  assert.equal(windows.env.HOST_TYPE, "${{ runner.environment }}");
  assert.match(windows.run, /if \(\$env:HOST_TYPE -ne 'github-hosted'\) \{ throw [^\n]+\n[\s\S]*npm run verify:installer\n/);
  const upload = job.steps.at(-1);
  assert.match(upload.uses, /^actions\/upload-artifact@/);
  assert.equal(upload.with.name, "${{ steps.bundle.outputs.artifact }}");
  assert.ok(upload.with.path.split("\n").includes("${{ steps.bundle.outputs.installer }}"));
  assert.ok(upload.with.path.split("\n").includes("artifacts/desktop/*/installer-results.json"));
  assert.equal(upload.with["if-no-files-found"], "error");
  assert.equal(upload.with["retention-days"], 1);
  assert.equal(job.steps.at(-2).env.INSTALLER, "${{ steps.bundle.outputs.installer }}");
  assert.equal(job.steps.at(-2).run, 'test -s "$INSTALLER"');
});
