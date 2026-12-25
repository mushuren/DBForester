import data from "./catalog-data.json" with { type: "json" };
import type { Document } from "mongodb";
export const catalog = data as Document[];
const byName = new Map(catalog.map((item) => [String(item.name), item]));
export function commandEntry(name: string): Document | undefined {
  return byName.get(name);
}
