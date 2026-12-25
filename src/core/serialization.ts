import { BSON, type Document } from "mongodb";
import { AppError } from "./errors.js";
export function encode(value: unknown): any {
  return BSON.EJSON.serialize(value, { relaxed: false });
}
// Plain JSON integers outside the safe range have already lost precision.
// Require Canonical EJSON wrappers instead of accepting a rounded value.
function assertSafeNumbers(value: unknown): void {
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    !Number.isSafeInteger(value)
  )
    throw new Error("Unsafe integer; use Canonical Extended JSON");
  if (Array.isArray(value)) value.forEach(assertSafeNumbers);
  else if (value && typeof value === "object")
    Object.values(value).forEach(assertSafeNumbers);
}
export function decode(value: unknown): Document {
  try {
    assertSafeNumbers(value);
    return BSON.EJSON.deserialize(value as Document, { relaxed: false });
  } catch {
    throw new AppError(422, "INVALID_EJSON", "Extended JSON 格式无效。");
  }
}
export function stable(value: unknown): string {
  const sort = (v: any): any =>
    Array.isArray(v)
      ? v.map(sort)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, sort(v[k])]),
          )
        : v;
  return JSON.stringify(sort(encode(value)));
}
export function commandName(command: Document): string {
  const name = Object.keys(command)[0];
  if (!name || name.startsWith("$"))
    throw new AppError(
      422,
      "INVALID_COMMAND",
      "命令必须为非空 Extended JSON 对象。",
    );
  return name;
}
