import path from "node:path";
import { fileURLToPath } from "node:url";
import { packageName, productName } from "../../src/shared/brand.js";
import { desktopBuildTarget } from "../../src/desktop/build-target.js";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const toolNames = ["mongodump", "mongorestore", "mongoimport", "mongoexport", "bsondump", "mongostat", "mongotop", "mongofiles"];
const release = "100.20.1";
export const resources = {
  "win32-x64": { name: "windows-x86_64", extension: "zip", sha256: "5a1a8aa2c87ca0685ffdcad403601b110d495d44afe579473b8f75ec46621c80" },
  "linux-x64": {
    deb: { name: "debian12-x86_64", extension: "tgz", sha256: "8f25dcd1d769560fae1b5e724dc0c5eba54f2410dd293a9bab62be055507e521" },
    rpm: { name: "rhel93-x86_64", extension: "tgz", sha256: "8f87c72d896323d203cfc4355a7f8add274c16baf53aeea1de3882b77fb8603f" },
  },
  "linux-arm64": {
    deb: { name: "ubuntu2404-arm64", extension: "tgz", sha256: "7644e12e351bceea542921e60769e3ed658fc770dc09eed07bc5cc2a1ca2ca41" },
    rpm: { name: "rhel93-aarch64", extension: "tgz", sha256: "6b121158b8a3a57a2c4f972d07d9501c7457450d7f281cb627fb0b2ba95f2ccf" },
  },
  "darwin-x64": { name: "macos-x86_64", extension: "zip", sha256: "de677258cb2dd2f8dfce714021dcf5ebdd812b07f391118d3af5200370d2f67c" },
  "darwin-arm64": { name: "macos-arm64", extension: "zip", sha256: "2d49b4bd58477ce7ffbad2c4d1a686f2befa3ce27e8c7cf8fcd2869d8f73063a" },
} as const;
export type Target = keyof typeof resources;

export function target(value = process.env.DESKTOP_TARGET ?? `${process.platform}-${process.arch}`): Target {
  if (!Object.hasOwn(resources, value)) throw new Error("不支持的桌面构建目标：" + value);
  if (value !== `${process.platform}-${process.arch}`) throw new Error("请在对应系统和架构的构建机上执行：" + value);
  return value as Target;
}

export function resource(target: Target, linuxFormat?: string) {
  const { format, directory: key } = desktopBuildTarget(target, linuxFormat);
  const options = resources[target];
  const entry = "deb" in options ? options[format === "rpm" ? "rpm" : "deb"] : options;
  const arch = target.endsWith("-arm64") ? "arm64" : "x64";
  const suffix = arch === "arm64" ? "-arm64" : "";
  const executable = format === "exe" ? `win-unpacked/${productName}.exe`
    : format === "dmg" ? `mac${suffix}/${productName}.app/Contents/MacOS/${productName}`
    : `linux${suffix}-unpacked/${packageName}`;
  const output = path.join(root, "out/desktop", key);
  const directory = path.join(root, ".runtime/desktop", key);
  const name = `mongodb-database-tools-${entry.name}-${release}`;
  return {
    ...entry, target, arch, format, release, name,
    artifact: "desktop-" + target + (target.startsWith("linux-") ? "-" + format : ""),
    url: `https://fastdl.mongodb.org/tools/db/${name}.${entry.extension}`,
    directory, tools: path.join(directory, "database-tools"),
    output, executable: path.join(output, executable),
    binding: target + ".node",
  } as const;
}

export type DesktopResource = ReturnType<typeof resource>;

export function installerName(spec: DesktopResource, version: string) {
  if (spec.format === "exe") return `${productName}-${version}-windows-${spec.arch}-Setup.exe`;
  const platform = spec.format === "dmg" ? "mac" : "linux";
  return `${productName}-${platform}-${spec.arch}.${spec.format}`;
}

export function checkToolsSource(spec: DesktopResource, source: { target: string; url: string; sha256: string }) {
  if (source.target !== spec.target || source.url !== spec.url || source.sha256 !== spec.sha256) {
    throw new Error("桌面资源与当前目标不一致，请重新准备。");
  }
}
