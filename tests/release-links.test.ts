import assert from "node:assert/strict";
import test from "node:test";
import { releaseLinks } from "../scripts/release/links.js";
import { releaseVersion } from "../scripts/release/version.js";
import { fixture } from "./helpers/release.js";

const release = releaseVersion("0.1.0-rc.1");
const directories = new Set(["docs", "docs/release-notes"]);
const sha = "0123456789abcdef0123456789abcdef01234567";
const source = { notesPath: release.notes, repository: "mushuren/DBForester", sha, directories };

function render(text: string) {
  return releaseLinks(text, source);
}

test("draft links pin the screenshot and both Chinese section links to the full release commit", () => {
  const notes = [
    "![实例概览](../../assets/readme/overview.png)",
    "请参考[快速开始](../../README.md#快速开始)和[安全政策](../../SECURITY.md#私下报告安全问题)。",
  ].join("\n\n");
  const blob = `https://github.com/mushuren/DBForester/blob/${sha}`;
  const draft = [
    `![实例概览](https://raw.githubusercontent.com/mushuren/DBForester/${sha}/assets/readme/overview.png)`,
    `请参考[快速开始](${blob}/README.md#快速开始)和[安全政策](${blob}/SECURITY.md#私下报告安全问题)。`,
  ].join("\n\n");
  assert.equal(render(notes), draft);
  assert.equal(render(draft), draft);
});

test("draft links reject a branch, tag or abbreviated commit instead of a full SHA", () => {
  for (const invalid of [release.branch, release.tag, sha.slice(0, 7), "x".repeat(40), ""]) {
    assert.throws(() => releaseLinks("[docs](..)", { ...source, sha: invalid }), /完整.*SHA/);
  }
});

test("draft links resolve the original files after a same-named branch and tag are removed", t => {
  const { repo, write, commit } = fixture(t);
  write("docs/preview.svg", "<svg/>");
  const published = commit("release");
  repo.git("tag", "-a", release.tag, published, "-m", "release");
  write("docs/preview.svg", "<svg>later</svg>");
  repo.git("branch", release.tag, commit("later change"));
  const notes = "[guide](../RELEASE.md) [docs](..) ![preview](../preview.svg)";
  const draft = releaseLinks(notes, { ...source, sha: published });
  assert.notEqual(repo.sha("refs/heads/" + release.tag), repo.sha("refs/tags/" + release.tag));
  repo.git("branch", "-d", release.tag);
  repo.git("tag", "-d", release.tag);

  const paths = Array.from(draft.matchAll(/\]\((https:[^)]+)\)/g), match => new URL(match[1]).pathname);
  assert.deepEqual(paths, [
    `/mushuren/DBForester/blob/${published}/docs/RELEASE.md`,
    `/mushuren/DBForester/tree/${published}/docs`,
    `/mushuren/DBForester/${published}/docs/preview.svg`,
  ]);
  assert.equal(repo.file(published, "docs/preview.svg"), "<svg/>");
});

test("stable drafts resolve paths from the notes file and preserve titles, query strings and fragments", () => {
  const notes = [
    '[![UI](/assets/ui.png "preview")](../guide%20(1).md?view=1#setup "guide")',
    "[previous](v1.2.2.md) [notes](./)",
    "[docs](/docs) [root](../../)",
    "[escape](../name\\(2\\).md)",
  ].join("\n");
  const commit = "a".repeat(40);
  const stable = { notesPath: releaseVersion("1.2.3").notes, repository: "example/project", sha: commit, directories };
  const blob = `https://github.com/example/project/blob/${commit}`;
  const tree = `https://github.com/example/project/tree/${commit}`;
  const raw = `https://raw.githubusercontent.com/example/project/${commit}`;
  assert.equal(releaseLinks(notes, stable), [
    `[![UI](${raw}/assets/ui.png "preview")](${blob}/docs/guide%20(1).md?view=1#setup "guide")`,
    `[previous](${blob}/docs/release-notes/v1.2.2.md) [notes](${tree}/docs/release-notes)`,
    `[docs](${tree}/docs) [root](${tree})`,
    `[escape](${blob}/docs/name%282%29.md)`,
  ].join("\n"));
});

test("reference definitions use raw URLs for images regardless of definition order and label case", () => {
  const notes = [
    '[Screen Shot]: ../ui.png "preview"',
    "",
    "![UI][screen  SHOT] ![icon][] ![logo] [Guide][manual]",
    "",
    "[icon]: /icon.svg",
    "[logo]: ./logo.jpg",
    "[manual]: ../DESKTOP.md",
  ].join("\n");
  const raw = `https://raw.githubusercontent.com/mushuren/DBForester/${sha}`;
  assert.equal(render(notes), notes
    .replace("../ui.png", raw + "/docs/ui.png")
    .replace("/icon.svg", raw + "/icon.svg")
    .replace("./logo.jpg", raw + "/docs/release-notes/logo.jpg")
    .replace("../DESKTOP.md", `https://github.com/mushuren/DBForester/blob/${sha}/docs/DESKTOP.md`));
});

test("drafts leave external links, local anchors, examples and ordinary text untouched", () => {
  const notes = [
    "[Issues](https://github.com/mushuren/DBForester/issues/new/choose) ![external](//example.org/img.png)",
    "[mail](mailto:user@example.org) [jump](#快速开始) [query](?tab=1) [empty]()",
    "Plain ../README.md and `[example](../README.md)`",
    "",
    "    ![example](../ui.png)",
    "",
    "```md",
    "[example](../../README.md)",
    "[ref]: ../file",
    "```",
  ].join("\n");
  assert.equal(render(notes), notes);
});
