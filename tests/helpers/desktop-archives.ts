import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { installerName } from "../../scripts/desktop/resources.js";
import type { Asset, ReleaseRecord } from "../../scripts/release/assets.js";
import { GitHub } from "../../scripts/release/github.js";
import type { Release } from "../../scripts/release/version.js";
import { packages } from "../../scripts/verify/desktop-summary.js";

function digest(data: Buffer) {
  return createHash("sha256").update(data).digest("hex");
}

// Exercise the platform ZIP reader, including verification of the Windows EXE report.
export function desktopArchives(directory: string, release: Release, sha: string, source: string) {
  const zip = new Map<number, Buffer>();
  const artifacts = packages.map((spec, index) => {
    const id = index + 1;
    const files = new Map<string, string>();
    const installer = Buffer.from(spec.artifact + " " + sha);
    files.set("dist/desktop/build-info.json", JSON.stringify({ commit: sha, dirty: false }));
    files.set(`artifacts/desktop/platform-${spec.target}-${spec.format}-1/platform-results.json`, JSON.stringify({
      status: "passed", target: spec.target, format: spec.format, version: release.version,
    }));
    if (spec.format === "exe") files.set("artifacts/desktop/acceptance/installer-results.json",
      JSON.stringify({ status: "passed", sha256: digest(installer) }));
    files.set("out/desktop/" + path.basename(spec.output) + "/" + installerName(spec, release.version), installer.toString());
    for (const [file, text] of files) {
      const name = path.join(directory, file);
      mkdirSync(path.dirname(name), { recursive: true });
      writeFileSync(name, text);
    }
    const name = id + ".zip";
    if (process.platform === "win32") {
      execFileSync("tar.exe", ["-a", "-cf", name, ...files.keys()], { cwd: directory });
    } else {
      execFileSync("zip", ["-q", name, ...files.keys()], { cwd: directory });
    }
    const bytes = readFileSync(path.join(directory, name));
    zip.set(id, bytes);
    return {
      id, name: spec.artifact, expired: false, size_in_bytes: bytes.length,
      digest: "sha256:" + digest(bytes), workflow_run: { id: 42, head_sha: sha },
    };
  });

  const assets: Asset[] = [];
  const data = new Map<string, Buffer>();
  const records: ReleaseRecord[] = [];
  const ci = { event: "push", head_branch: release.branch, head_sha: sha, status: "completed", conclusion: "success" };
  const pull = {
    base: { ref: release.branch }, head: { repo: { full_name: "owner/repo" }, ref: release.prepare, sha: source },
    merged_at: "2026-01-01", merge_commit_sha: sha,
  };
  const mock = new GitHub("owner/repo", "fixture", async (input, init) => {
    const url = new URL(String(input));
    const route = url.pathname.slice("/repos/owner/repo/".length);
    assert.equal(url.hostname, init?.body instanceof Blob ? "uploads.github.com" : "api.github.com");
    if (route === "commits/" + sha + "/pulls") return Response.json([pull]);
    if (route === "actions/workflows/ci.yml/runs") {
      assert.equal(url.searchParams.get("head_sha"), sha);
      assert.equal(url.searchParams.get("branch"), release.branch);
      return Response.json({ workflow_runs: [ci] });
    }
    if (route === "actions/runs/42/artifacts") return Response.json({ artifacts, total_count: artifacts.length });
    if (route.startsWith("actions/artifacts/")) return new Response(new Uint8Array(zip.get(Number(route.split("/")[2]))!));
    if (route === "releases" && init?.method === "POST") {
      assert.equal(records.length, 0);
      records.push({ ...JSON.parse(String(init.body)), id: 55, html_url: "https://example.org/draft" });
      return Response.json(records[0]);
    }
    if (route === "releases") return Response.json(records);
    if (route === "releases/55" || route === "releases/tags/" + release.tag) return Response.json(records[0]);
    if (route === "releases/55/assets" && init?.body instanceof Blob) {
      assert.equal(records[0].draft, true);
      const name = url.searchParams.get("name")!;
      assert.ok(!data.has(name));
      const bytes = Buffer.from(await init.body.arrayBuffer());
      data.set(name, bytes);
      const asset = { id: assets.length + 1, name, size: bytes.length, state: "uploaded", digest: "sha256:" + digest(bytes) };
      assets.push(asset);
      return Response.json(asset);
    }
    if (route === "releases/55/assets") return Response.json(assets);
    if (route.startsWith("releases/assets/")) {
      const asset = assets.find(item => item.id === Number(route.split("/")[2]))!;
      if (init?.method === "DELETE") {
        assert.ok(records[0].draft && asset.state === "starter" && !asset.size);
        assets.splice(assets.indexOf(asset), 1);
        return new Response(null, { status: 204 });
      }
      if (new Headers(init?.headers).get("accept") !== "application/octet-stream") return Response.json(asset);
      return new Response(new Uint8Array(data.get(asset.name)!));
    }
    throw new Error("Unexpected request " + url);
  });
  return { api: mock, ci, pull, artifacts, assets, records, data };
}
