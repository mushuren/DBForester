import { configFilename, packageName } from "../shared/brand.js";
import { promises as fs, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, randomUUID } from "node:crypto";
import { parse } from "smol-toml";
import Database from "better-sqlite3";
import { protect } from "./private-files.js";
import { AppError } from "./errors.js";
export interface Settings {
  root: string;
  configPath: string;
  dataDir: string;
  host: string;
  port: number;
  toolsDir?: string;
  frontendDir: string;
  cookieSecure: boolean;
  publicOrigin?: string;
  sessionSeconds: number;
  maxUploadBytes: number;
}
export interface Instance {
  id: string;
  key: string;
  bootstrapToken: string;
}
export interface Overrides {
  config?: string;
  host?: string;
  port?: number;
  dataDir?: string;
  toolsDir?: string;
}
export function projectRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (true) {
    const p = path.join(dir, "package.json");
    if (existsSync(p)) {
      try {
        if (JSON.parse(readFileSync(p, "utf8")).name === packageName)
          return dir;
      } catch {}
    }
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error("找不到项目根目录。");
    dir = parent;
  }
}
export async function loadSettings(
  overrides: Overrides = {},
): Promise<Settings> {
  const root = projectRoot(),
    configPath = path.resolve(
      overrides.config ?? path.join(root, configFilename),
    );
  let value: Record<string, any>;
  try {
    value = parse(await fs.readFile(configPath, "utf8")) as Record<string, any>;
  } catch {
    throw new AppError(
      422,
      "CONFIG_ERROR",
      "无法读取 TOML 配置，请检查文件路径和格式。",
    );
  }
  const fields: Record<string, Record<string, string>> = {
    server: { host: "string", port: "number" },
    storage: { data_dir: "string" },
    security: { cookie_secure: "boolean", public_origin: "string" },
    tools: { directory: "string" },
  };
  for (const [section, entries] of Object.entries(value)) {
    if (
      !fields[section] ||
      !entries ||
      typeof entries !== "object" ||
      Array.isArray(entries)
    )
      throw new AppError(422, "CONFIG_ERROR", "未知或无效的配置节：" + section);
    for (const [key, v] of Object.entries(entries)) {
      if (
        typeof v !== fields[section][key] ||
        (typeof v === "string" && !v.trim())
      )
        throw new AppError(
          422,
          "CONFIG_ERROR",
          "未知或无效的配置项：" + section + "." + key,
        );
    }
  }
  const host = overrides.host ?? value.server?.host ?? "127.0.0.1",
    port = overrides.port ?? value.server?.port ?? 9100;
  if (!host.trim() || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new AppError(422, "CONFIG_ERROR", "监听地址或端口无效。");
  const directory = (v: string) => path.resolve(path.dirname(configPath), v);
  let publicOrigin: string | undefined;
  if (value.security?.public_origin !== undefined) {
    try {
      const url = new URL(value.security.public_origin);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
          url.pathname !== '/' || url.search || url.hash)
        throw new Error('Invalid origin');
      publicOrigin = url.origin;
    } catch {
      throw new AppError(422, "CONFIG_ERROR", "security.public_origin 必须是完整的 HTTP(S) 来源地址，不含账号、路径、查询或片段。");
    }
  }
  return {
    root,
    configPath,
    dataDir: overrides.dataDir
      ? path.resolve(overrides.dataDir)
      : directory(value.storage?.data_dir ?? "./data"),
    host,
    port,
    toolsDir: overrides.toolsDir
      ? path.resolve(overrides.toolsDir)
      : value.tools?.directory
        ? directory(value.tools.directory)
        : undefined,
    frontendDir: path.join(root, "dist/web"),
    cookieSecure: value.security?.cookie_secure ?? false,
    publicOrigin,
    sessionSeconds: 28800,
    maxUploadBytes: 256 * 1024 * 1024,
  };
}
export async function writeInstance(
  dir: string,
  instance: Instance,
): Promise<void> {
  const target = path.join(dir, "instance.json"),
    temp = path.join(dir, ".instance-" + randomUUID() + ".tmp");
  await fs.writeFile(temp, JSON.stringify(instance, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
    flag: "wx",
  });
  try {
    await fs.rename(temp, target);
    await protect(target);
  } finally {
    await fs.rm(temp, { force: true });
  }
}
export async function openInstance(
  settings: Settings,
): Promise<{ instance: Instance; release: () => Promise<void> }> {
  await fs.mkdir(settings.dataDir, { recursive: true, mode: 0o700 });
  const real = await fs.realpath(settings.dataDir);
  settings.dataDir = real;
  const filename = path.join(real, "instance.json");
  const ensureAvailable = async () => {
    if (existsSync(filename)) return;
    const entries = await fs.readdir(real);
    if (
      entries.some(
        (name) =>
          ![
            ".instance-lock.sqlite3",
            ".instance-lock.sqlite3-journal",
          ].includes(name),
      )
    )
      throw new AppError(
        409,
        "INSTANCE_NOT_EMPTY",
        `无法初始化数据目录：${real}\n目录中已有文件，但缺少 instance.json。请完整备份并移走现有文件后重试，或使用 --data-dir 指定空目录。`,
      );
  };
  await ensureAvailable();
  // The operating system releases this exclusive lease when the process exits.
  let lease: Database.Database | undefined;
  try {
    lease = new Database(path.join(real, ".instance-lock.sqlite3"), {
      timeout: 0,
    });
    lease.pragma("journal_mode = DELETE");
    lease.exec("BEGIN EXCLUSIVE");
  } catch {
    lease?.close();
    throw new AppError(409, "INSTANCE_BUSY", "此数据目录已被其他实例使用。");
  }
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    try {
      lease!.exec("ROLLBACK");
    } finally {
      lease!.close();
    }
  };
  try {
    await ensureAvailable();
    let instance: Instance;
    if (existsSync(filename)) {
      try {
        instance = JSON.parse(await fs.readFile(filename, "utf8")) as Instance;
      } catch {
        throw new AppError(422, "INSTANCE_INVALID", "实例密钥文件无法读取。");
      }
      if (
        !instance ||
        typeof instance !== "object" ||
        Object.keys(instance).length !== 3 ||
        Object.keys(instance).some(
          (key) => !["id", "key", "bootstrapToken"].includes(key),
        ) ||
        typeof instance.id !== "string" ||
        !instance.id ||
        typeof instance.key !== "string" ||
        Buffer.from(instance.key, "base64").length !== 32 ||
        typeof instance.bootstrapToken !== "string" ||
        !instance.bootstrapToken
      )
        throw new AppError(422, "INSTANCE_INVALID", "实例信息或密钥无效。");
    } else {
      await protect(real, true);
      instance = {
        id: randomUUID(),
        key: randomBytes(32).toString("base64"),
        bootstrapToken: randomBytes(32).toString("base64url"),
      };
      await writeInstance(real, instance);
    }
    return { instance, release };
  } catch (error) {
    await release();
    throw error;
  }
}
