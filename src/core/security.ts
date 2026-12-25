import {
  randomBytes,
  createCipheriv,
  createDecipheriv,
  scrypt,
  timingSafeEqual,
  createHash,
  createHmac,
} from "node:crypto";
import { promisify } from "node:util";
import { AppError } from "./errors.js";
const derive = promisify(scrypt);
export const token = () => randomBytes(32).toString("base64url");
export const tokenHash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export function equal(a: string, b: string): boolean {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export async function passwordHash(password: string): Promise<string> {
  if (password.length < 12 || password.length > 1024)
    throw new AppError(
      422,
      "PASSWORD_LENGTH",
      "密码长度必须为 12–1024 个字符。",
    );
  const salt = randomBytes(16),
    key = (await derive(password, salt, 32)) as Buffer;
  return "scrypt$" + salt.toString("base64") + "$" + key.toString("base64");
}
export async function passwordMatches(
  password: string,
  hash: string,
): Promise<boolean> {
  try {
    const [method, salt, expected] = hash.split("$");
    if (method !== "scrypt" || password.length > 1024) return false;
    const actual = (await derive(
        password,
        Buffer.from(salt, "base64"),
        32,
      )) as Buffer,
      check = Buffer.from(expected, "base64");
    return check.length === actual.length && timingSafeEqual(actual, check);
  } catch {
    return false;
  }
}
export class Vault {
  private key: Buffer;
  constructor(
    key: string,
    private instanceId: string,
  ) {
    this.key = Buffer.from(key, "base64");
  }
  operationDigest(bytes: Uint8Array): string {
    const key = createHmac("sha256", this.key).update("operation:" + this.instanceId).digest();
    return createHmac("sha256", key).update(bytes).digest("hex");
  }
  encrypt(value: unknown): string {
    const nonce = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", this.key, nonce);
    cipher.setAAD(Buffer.from(this.instanceId));
    const content = Buffer.concat([
      cipher.update(JSON.stringify(value), "utf8"),
      cipher.final(),
    ]);
    return [
      nonce.toString("base64"),
      cipher.getAuthTag().toString("base64"),
      content.toString("base64"),
    ].join(".");
  }
  decrypt<T>(value: string): T {
    try {
      const parts = value.split(".");
      if (parts.length !== 3) throw new Error();
      const [nonce, tag, data] = parts;
      if (
        Buffer.from(nonce, "base64").length !== 12 ||
        Buffer.from(tag, "base64").length !== 16 ||
        !data
      )
        throw new Error();
      const cipher = createDecipheriv(
        "aes-256-gcm",
        this.key,
        Buffer.from(nonce, "base64"),
      );
      cipher.setAAD(Buffer.from(this.instanceId));
      cipher.setAuthTag(Buffer.from(tag, "base64"));
      return JSON.parse(
        Buffer.concat([
          cipher.update(Buffer.from(data, "base64")),
          cipher.final(),
        ]).toString("utf8"),
      ) as T;
    } catch {
      throw new AppError(
        409,
        "CREDENTIAL_INVALID",
        "连接凭据无法解密，请检查实例密钥。",
      );
    }
  }
}
export class LoginLimiter {
  private attempts = new Map<string, number[]>();
  check(key: string): void {
    const now = Date.now(),
      events = (this.attempts.get(key) ?? []).filter((t) => t > now - 300000);
    if (events.length >= 10)
      throw new AppError(429, "RATE_LIMITED", "登录尝试过多，请稍后再试。");
    events.push(now);
    this.attempts.set(key, events);
    if (this.attempts.size > 10000)
      for (const [k, v] of this.attempts)
        if (v.at(-1)! < now - 300000) this.attempts.delete(k);
  }
}
