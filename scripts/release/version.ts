import semver from "semver";

const pattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta|rc)\.([1-9]\d*))?$/;

export function releaseVersion(version: string) {
  const match = pattern.exec(version);
  if (!match || semver.valid(version) !== version || version.split("-")[0] === "0.0.0" ||
      (match[5] && !Number.isSafeInteger(Number(match[5])))) {
    throw new Error("请指定非占位版本 X.Y.Z 或 X.Y.Z-{alpha,beta,rc}.N，序号从 1 开始");
  }
  const [, major, minor, patch, stage, sequence] = match;
  const target = version.split("-")[0];
  return {
    version, target, stage, sequence: Number(sequence || 0), tag: "v" + version,
    branch: "release/" + target, prepare: "chore/prepare-" + version,
    sync: "chore/sync-release-" + version, notes: "docs/release-notes/v" + version + ".md",
    previous: patch === "0" ? undefined : `v${major}.${minor}.${Number(patch) - 1}`,
  };
}

export type Release = ReturnType<typeof releaseVersion>;

export function checkOrder(release: Release, tags: string[]) {
  const versions = tags.filter(tag => tag.startsWith("v")).map(tag => tag.slice(1))
    .filter(v => pattern.test(v) && semver.valid(v) === v);
  const stable = versions.filter(v => !v.includes("-")).sort(semver.rcompare)[0];
  if (stable && semver.lte(release.version, stable)) throw new Error("目标版本必须高于已发行的正式版");
  if (release.previous && release.previous !== "v" + stable) throw new Error("修订版必须基于上一正式版标签");
  const latest = versions.filter(v => v.startsWith(release.target + "-")).sort(semver.rcompare)[0];
  if (latest && semver.lte(release.version, latest)) throw new Error("预发布阶段或版本序号重复、回退");
  if (release.stage) {
    const last = latest && releaseVersion(latest);
    const expected = last && last.stage === release.stage ? last.sequence + 1 : 1;
    if (release.sequence !== expected) throw new Error("该预发布阶段的下一个序号应为 " + expected);
  }
  return latest;
}

export const manifests = ["package.json", "package-lock.json"];

export function projectVersion(pkg: string, lock: string) {
  const version = JSON.parse(pkg).version;
  const data = JSON.parse(lock);
  if (typeof version !== "string" || semver.valid(version) !== version ||
      data.version !== version || data.packages?.[""]?.version !== version) {
    throw new Error("项目与锁文件的三个版本字段必须一致");
  }
  return version;
}

export function setVersion(file: string, source: string, version: string) {
  const value = JSON.parse(source);
  value.version = version;
  if (file === "package-lock.json") value.packages[""].version = version;
  return JSON.stringify(value, null, 2) + "\n";
}

export function notesTemplate(manual: string, release: Release) {
  const template = manual.replaceAll("\r\n", "\n").split("## 发布说明模板\n")[1]
    ?.match(/```markdown\n(# DBForester <完整标签>\n[\s\S]*?)\n```/);
  if (!template) throw new Error("发布手册中缺少发布说明模板");
  return template[1].replace("<完整标签>", release.tag) + "\n";
}

export function checkNotes(text: string, release: Release) {
  const [title, ...lines] = text.replaceAll("\r\n", "\n").split("\n");
  if (title !== "# DBForester " + release.tag || lines.some(line => /^#\s/.test(line))) {
    throw new Error("发布说明标题必须为 # DBForester " + release.tag);
  }
  const body = lines.join("\n").trim();
  if (/<[^<>\n]+>|(?:^|\s)(?:TODO|TBD|待填写|待补充)(?:\s|$)/im.test(body)) {
    throw new Error("请在准备分支替换发布说明中的占位符，删除不适用的章节");
  }
  const sections = body.split(/^##\s+[^\n]+$/m);
  if (sections.length === 1 || sections.slice(1).some(part => !part.replace(/^[\s*-]+/gm, "").trim())) {
    throw new Error("发布说明须至少含一个有内容的章节，请删除空章节");
  }
  return body;
}
