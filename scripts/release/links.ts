import { GFM, parser } from "@lezer/markdown";
import type { Release } from "./version.js";

const markdown = parser.configure(GFM);

function reference(label: string) {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

function destinations(notes: string) {
  const images = new Set<string>();
  const links: { from: number; to: number; image: boolean; label?: string }[] = [];

  // 引用定义可能先于图片出现。只记录 Markdown 目标的位置，保留标题、代码示例和原文排版。
  markdown.parse(notes).iterate({
    enter({ name, from, to, node }) {
      if (name === "Image" && !node.getChild("URL")) {
        const label = node.getChild("LinkLabel");
        const id = label && notes.slice(label.from + 1, label.to - 1);
        images.add(reference(id || notes.slice(from + 2, (label?.from ?? to) - 1)));
      }
      if (name !== "URL") return;
      const parent = node.parent;
      if (!parent || !["Link", "Image", "LinkReference"].includes(parent.name)) return;
      if (notes[from] === "<" && notes[to - 1] === ">") {
        from++;
        to--;
      }
      const label = parent.getChild("LinkLabel");
      links.push({
        from, to, image: parent.name === "Image",
        label: label ? reference(notes.slice(label.from + 1, label.to - 1)) : undefined,
      });
    },
  });
  return { images, links };
}

export function releaseLinks(notes: string, release: Release, repository: string, directories: ReadonlySet<string>) {
  const { images, links } = destinations(notes);
  const base = new URL(release.notes, "https://github.com/");
  let result = "";
  let offset = 0;
  for (const { from, to, image, label } of links) {
    const href = notes.slice(from, to);
    if (!href || /^(?:[a-z][a-z\d+.-]*:|\/\/|#|\?)/i.test(href)) continue;
    // 先在仓库根目录内解析相对路径，再拼接标签，避免 ../ 改变版本或仓库。
    const path = href.split(/[?#]/, 1)[0];
    const unescaped = path.replaceAll("\\(", "%28").replaceAll("\\)", "%29");
    const file = new URL(unescaped, base).pathname.slice(1).replace(/\/$/, "");
    const kind = !file || directories.has(file) ? "tree" : "blob";
    const prefix = image || (label && images.has(label))
      ? `https://raw.githubusercontent.com/${repository}/${release.tag}`
      : `https://github.com/${repository}/${kind}/${release.tag}`;
    result += notes.slice(offset, from) + prefix + (file ? "/" + file : "") + href.slice(path.length);
    offset = to;
  }
  return result + notes.slice(offset);
}
