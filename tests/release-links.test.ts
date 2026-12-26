import assert from "node:assert/strict";
import test from "node:test";
import { releaseLinks } from "../scripts/release/links.js";
import { releaseVersion } from "../scripts/release/version.js";

const release = releaseVersion("0.1.0-rc.1");
const directories = new Set(["docs", "docs/release-notes"]);

function render(text: string) {
  return releaseLinks(text, release, "mushuren/DBForester", directories);
}

test("draft links pin the screenshot and both Chinese section links to the same RC tag", () => {
  const notes = [
    "![实例概览](../../assets/readme/overview.png)",
    "请参考[快速开始](../../README.md#快速开始)和[安全政策](../../SECURITY.md#私下报告安全问题)。",
  ].join("\n\n");
  const blob = "https://github.com/mushuren/DBForester/blob/v0.1.0-rc.1";
  const draft = [
    "![实例概览](https://raw.githubusercontent.com/mushuren/DBForester/v0.1.0-rc.1/assets/readme/overview.png)",
    `请参考[快速开始](${blob}/README.md#快速开始)和[安全政策](${blob}/SECURITY.md#私下报告安全问题)。`,
  ].join("\n\n");
  assert.equal(render(notes), draft);
  assert.equal(render(draft), draft);
});

test("stable drafts resolve paths from the notes file and preserve titles, query strings and fragments", () => {
  const notes = [
    '[![UI](/assets/ui.png "preview")](../guide%20(1).md?view=1#setup "guide")',
    "[previous](v1.2.2.md) [notes](./)",
    "[docs](/docs) [root](../../)",
    "[escape](../name\\(2\\).md)",
  ].join("\n");
  const blob = "https://github.com/example/project/blob/v1.2.3";
  const tree = "https://github.com/example/project/tree/v1.2.3";
  const raw = "https://raw.githubusercontent.com/example/project/v1.2.3";
  assert.equal(releaseLinks(notes, releaseVersion("1.2.3"), "example/project", directories), [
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
  const raw = "https://raw.githubusercontent.com/mushuren/DBForester/v0.1.0-rc.1";
  assert.equal(render(notes), notes
    .replace("../ui.png", raw + "/docs/ui.png")
    .replace("/icon.svg", raw + "/icon.svg")
    .replace("./logo.jpg", raw + "/docs/release-notes/logo.jpg")
    .replace("../DESKTOP.md", "https://github.com/mushuren/DBForester/blob/v0.1.0-rc.1/docs/DESKTOP.md"));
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
