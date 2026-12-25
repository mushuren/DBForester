import { desktopAppId, packageName, productName } from '../../src/shared/brand.js';
import fs from "node:fs/promises";
import path from "node:path";
import { Platform, Arch, type Configuration } from "electron-builder";
import { checkToolsSource, installerName, root, resource, target, toolNames } from "./resources.js";
import { checkInstaller, checkNativeBinaries } from "./validate.js";
import { windowsAppIcon, windowsInstallerOptions } from "./windows-installer.js";
import { buildDesktop, executableVersions } from "./windows-manifest.js";
import { stableUpdateSource } from '../../src/desktop/update-controller.js';

const selected = target(), spec = resource(selected);
const { version } = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
const updateSource = process.platform === 'win32'
  ? stableUpdateSource(version, process.env.DESKTOP_UPDATE_URL, process.env.DESKTOP_UPDATE_ALLOW_LOOPBACK === '1') : null;
const prepared = JSON.parse(await fs.readFile(path.join(spec.tools, "source.json"), "utf8").catch(() => { throw new Error("缺少桌面资源，请先运行 npm run desktop:prepare。"); }));
checkToolsSource(spec, prepared);
const toolFiles = [
  "LICENSE.md", "THIRD-PARTY-NOTICES", "README.md", "source.json",
  ...toolNames.map(name => "bin/" + name + (process.platform === "win32" ? ".exe" : "")),
];
for (const file of toolFiles) await fs.access(path.join(spec.tools, file));
const electronVersion = (await fs.readFile(path.join(root, "node_modules/electron/dist/version"), "utf8")).trim().replace(/^v/, "");
const electronPackage = JSON.parse(await fs.readFile(path.join(root, "node_modules/electron/package.json"), "utf8"));
if (electronVersion !== electronPackage.version) throw new Error("Electron 运行时与依赖版本不一致，请重新准备桌面资源。");
const nativeDir = "node_modules/better-sqlite3/prebuilds";
const bindings = (await fs.readdir(path.join(root, nativeDir))).filter(file => file.endsWith(".node"));
if (!bindings.includes(spec.binding)) throw new Error("缺少目标平台的 SQLite 运行模块。");
await checkNativeBinaries(spec);
const signed = process.env.DESKTOP_SIGN === "1";
if (!signed) {
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
  for (const key of ["CSC_LINK", "WIN_CSC_LINK", "CSC_KEY_PASSWORD", "WIN_CSC_KEY_PASSWORD"])
    delete process.env[key];
}
const platform = process.platform === "win32" ? Platform.WINDOWS : process.platform === "darwin" ? Platform.MAC : Platform.LINUX;
await fs.writeFile(path.join(root, 'dist/desktop/update-source.json'), JSON.stringify(updateSource) + '\n');
if (!updateSource) await fs.rm(path.join(spec.output, 'latest.yml'), { force: true });
// RPM 升级或重装时，旧包的 %postun 在新包 %post 之后执行。仅最后卸载时清理入口。
let rpmAfterRemove: string | undefined;
if (spec.format === "rpm") {
  const template = await fs.readFile(path.join(root, "node_modules/app-builder-lib/templates/linux/after-remove.tpl"), "utf8");
  rpmAfterRemove = path.join(spec.directory, "rpm-after-remove.tpl");
  await fs.writeFile(rpmAfterRemove, '#!/bin/bash\n[ "$1" = 0 ] || exit 0\n' + template.replace(/^#!.*\n/, ""));
}
const config: Configuration = {
  appId: desktopAppId, productName, executableName: productName,
  // FPM 要求项目地址，源码归档中没有 Git 远端可供推断。
  extraMetadata: platform === Platform.LINUX
    ? { homepage: "https://github.com/mushuren/DBForester", desktopName: packageName + ".desktop" } : undefined,
  icon: process.platform === "win32" ? windowsAppIcon : path.join(root, "src/web/public/brand/icon.png"),
  directories: { output: spec.output },
  electronDist: path.join(root, "node_modules/electron/dist"),
  npmRebuild: false, nodeGypRebuild: false,
  asar: true,
  files: ["dist/desktop/**/*", "dist/server/**/*", "dist/web/**/*", "package.json",
    "!dist/desktop/update-check.*", "!**/*.map", "!node_modules/{antd,@ant-design,@monaco-editor,monaco-editor,react,react-dom}/**/*",
    "!node_modules/**/{benchmark,benchmarks,fixtures,__tests__,__mocks__,tests,test,spec,examples}/**/*",
    "!node_modules/**/{test,bench,benchmark,example}.{js,cjs,mjs,ts}",
    "!node_modules/{fastify,@pinojs/redact}/scripts/**/*", "!node_modules/fastify/integration/**/*",
    "!node_modules/better-sqlite3/{deps,src}/**/*",
    ...bindings.filter(file => file !== spec.binding).map(file => "!" + nativeDir + "/" + file)],
  asarUnpack: ["**/*.node"],
  extraResources: [
    { from: spec.tools, to: "database-tools", filter: toolFiles },
    { from: "dist/web/licenses", to: "licenses", filter: ["*.txt"] },
  ],
  artifactName: productName + "-${os}-${arch}.${ext}",
  publish: updateSource ? { ...updateSource, channel: 'latest' } : null,
  afterPack: async context => {
    const resources = context.packager.getResourcesDir(context.appOutDir);
    await fs.rm(path.join(resources, 'default_app.asar'), { force: true });
    if (!updateSource) await fs.rm(path.join(resources, 'app-update.yml'), { force: true });
  },
  win: { target: ["nsis"], signAndEditExecutable: true },
  nsis: windowsInstallerOptions(),
  linux: platform === Platform.LINUX ? {
    target: [spec.format], category: "Development", maintainer: productName + " contributors", executableName: packageName,
    // electron-builder 的 Linux 架构占位符会按包格式改写 x64。
    artifactName: installerName(spec, version), syncDesktopName: true,
  } : undefined,
  deb: {
    depends: ["libgtk-3-0", "libnotify4", "libnss3", "libxss1", "libxtst6", "xdg-utils", "libatspi2.0-0",
      // Ubuntu 24.04 的无版本兼容包 liboss4-salsa-asound2 缺少 Electron 需要的 ALSA 接口。
      "libuuid1", "libsecret-1-0", "libasound2 (>= 1.0.16)", "libgbm1", "libdrm2", "libxkbcommon0", "libgssapi-krb5-2"],
  },
  rpm: {
    afterRemove: rpmAfterRemove,
    depends: ["gtk3", "libnotify", "nss", "libXScrnSaver", "libXtst", "xdg-utils", "at-spi2-core",
      "libuuid", "libsecret", "alsa-lib", "mesa-libgbm", "libdrm", "libxkbcommon", "krb5-libs"],
  },
  mac: { target: ["dmg"], category: "public.app-category.developer-tools", identity: signed ? undefined : "-", notarize: signed },
};
const directoryOnly = process.argv.includes("--dir");
const files = await buildDesktop({ projectDir: root, config, publish: "never", targets: platform.createTarget(directoryOnly ? "dir" : undefined, Arch[spec.arch]) });
if (!directoryOnly) {
  const installer = await checkInstaller(spec, version, files);
  if (spec.format === "exe") await executableVersions(installer, productName, version);
}
console.log(JSON.stringify({ target: selected, format: spec.format, signed, artifacts: files }, null, 2));
