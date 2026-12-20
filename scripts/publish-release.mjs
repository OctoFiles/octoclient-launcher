#!/usr/bin/env node
/**
 * Publishes launcher builds and the OctoClient mod jar.
 *
 *   1. build the launcher:  npm run tauri build
 *   2. publish:             node scripts/publish-release.mjs --notes "Was neu ist"
 *
 * The installers and the jar become assets of the GitHub release `v<version>`
 * (jar: `mod-<mod-version>`) in `OctoFiles/octoclient-launcher`. The small
 * manifests `latest.json` and `mod/latest.json` go to the KV namespace bound as
 * `RELEASES` in the API worker, written last — so a launcher never reads a
 * manifest that points at an asset which is not uploaded yet.
 *
 * The mod jar goes to its own tag:
 *   node scripts/publish-release.mjs --jar "../client mod/das neuste/build/libs/octoclient-1.0.0.jar"
 *
 * Options:
 *   --version 0.7.6     override the version from src-tauri/tauri.conf.json
 *   --notes "…"         changelog shown in the launcher
 *   --jar <pfad>        newest OctoClient mod jar to publish
 *   --mod-version 1.0.0 override the mod version taken from the jar name
 *   --jar-only          upload only the jar, leave the launcher manifest alone
 *   --dry-run           print the manifests without uploading
 *
 * Needs `gh auth login` (repo scope) and `wrangler login`.
 */

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bundleRoot = path.join(root, "src-tauri", "target", "release", "bundle");
/** A cross build (e.g. Windows via cargo-xwin) writes to target/<triple>/release/bundle. */
const bundleRoots = [bundleRoot];
for (const dir of await readdir(path.join(root, "src-tauri", "target")).catch(() => [])) {
  if (dir === "release") continue;
  const candidate = path.join(root, "src-tauri", "target", dir, "release", "bundle");
  if (await stat(candidate).then((info) => info.isDirectory()).catch(() => false)) {
    bundleRoots.push(candidate);
  }
}
const workerConfig = path.join(root, "server", "wrangler.jsonc");
const repo = "OctoFiles/octoclient-launcher";
const LATEST_KEY = "latest.json";
const MOD_LATEST_KEY = "mod/latest.json";

const argv = process.argv.slice(2);
const option = (name) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : undefined;
};
const dryRun = argv.includes("--dry-run");
const apiBase = (process.env.OCTOCLIENT_UPDATE_API ?? "https://octoclient-api.octoclient.workers.dev")
  .trim()
  .replace(/\/+$/, "");

const config = JSON.parse(
  await readFile(path.join(root, "src-tauri", "tauri.conf.json"), "utf8"),
);
const version = String(option("version") ?? config.version).replace(/^v/i, "");
const notes = option("notes") ?? "";
const jarOption = option("jar");
// The Syncthing watcher publishes just the jar; the launcher manifest keeps its
// own notes and must not be rewritten by a mod upload.
const jarOnly = argv.includes("--jar-only");
const launcherTag = `v${version}`;

/** One entry per platform key the launcher asks for. */
const targets = [
  { key: "windows-x86_64", dir: "nsis", match: /\.exe$/i, kind: "nsis" },
  { key: "linux-x86_64", dir: "appimage", match: /\.AppImage$/i, kind: "appimage" },
  { key: "linux-x86_64-deb", dir: "deb", match: /\.deb$/i, kind: "deb" },
  { key: "linux-x86_64-rpm", dir: "rpm", match: /\.rpm$/i, kind: "rpm" },
];

/** `gh` lives in ~/.local/bin on this machine, which is not always on PATH. */
function resolveGh() {
  for (const candidate of [process.env.GH_BIN, "gh", path.join(homedir(), ".local", "bin", "gh")]) {
    if (!candidate) continue;
    const probe = spawnSync(candidate, ["--version"], { stdio: "ignore" });
    if (!probe.error && probe.status === 0) return candidate;
  }
  throw new Error("GitHub CLI (gh) nicht gefunden – einmalig `gh auth login` einrichten.");
}

const gh = dryRun ? "gh" : resolveGh();
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

function run(command, args, failure) {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(failure);
}

function assetUrl(tag, name) {
  return `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(name)}`;
}

/** Creates the release when the tag does not exist yet; uploads add assets. */
function ensureRelease(tag, title, body, latest) {
  const probe = spawnSync(gh, ["release", "view", tag, "--repo", repo], { stdio: "ignore" });
  if (probe.status === 0) return;
  const args = [
    "release",
    "create",
    tag,
    "--repo",
    repo,
    "--title",
    title,
    "--notes",
    body || title,
  ];
  // The mod tag must not become the repository's "latest" release.
  if (!latest) args.push("--latest=false");
  run(gh, args, `GitHub-Release ${tag} konnte nicht angelegt werden.`);
}

function uploadAsset(tag, file) {
  const args = ["release", "upload", tag, file, "--repo", repo, "--clobber"];
  // A big AppImage over a slow line can outlive the upload URL and fail with
  // HTTP 404. A fresh attempt asks GitHub for a new URL, so retry instead of
  // leaving the release without its file.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const result = spawnSync(gh, args, { cwd: root, stdio: "inherit" });
    if (!result.error && result.status === 0) return;
    if (attempt === 3) {
      throw new Error(`Upload fehlgeschlagen: ${path.basename(file)}`);
    }
    console.warn(`\nUpload von ${path.basename(file)} fehlgeschlagen, Versuch ${attempt + 1}/3 …`);
  }
}

/** The manifests stay tiny, so they live in KV next to the worker. */
async function putManifest(key, text) {
  const staging = path.join(bundleRoot, `manifest-${key.replaceAll("/", "-")}`);
  await writeFile(staging, text, "utf8");
  run(
    npx,
    [
      "--yes",
      "wrangler@4",
      "kv",
      "key",
      "put",
      key,
      "--binding",
      "RELEASES",
      "--path",
      staging,
      "--remote",
      "--config",
      workerConfig,
    ],
    `Manifest ${key} konnte nicht geschrieben werden.`,
  );
}

async function newest(dir, pattern) {
  const found = [];
  for (const base of bundleRoots) {
    const folder = path.join(base, dir);
    let names;
    try {
      names = await readdir(folder);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!pattern.test(name)) continue;
      // A leftover build from an older version must never be published under
      // the new version number — it would silently ship the previous code.
      if (!name.includes(version)) continue;
      const file = path.join(folder, name);
      const info = await stat(file);
      if (info.isFile()) found.push({ file, name, size: info.size, mtime: info.mtimeMs });
    }
  }
  found.sort((left, right) => right.mtime - left.mtime);
  return found[0] ?? null;
}

async function sha256(file) {
  const hash = createHash("sha256");
  hash.update(await readFile(file));
  return hash.digest("hex");
}

/**
 * Platform files already published for this same version. Windows and Linux
 * are built on different machines, so publishing one platform must not drop the
 * other one from `latest.json`.
 */
async function publishedFiles() {
  try {
    const response = await fetch(`${apiBase}/v1/updates/latest`, { cache: "no-store" });
    if (!response.ok) return {};
    const current = await response.json();
    if (String(current.version ?? "").replace(/^v/i, "") !== version) return {};
    return current.files && typeof current.files === "object" ? current.files : {};
  } catch {
    return {};
  }
}

/**
 * The mod jar to publish: name, hash and manifest. The version comes from the
 * file name (`octoclient-1.0.0.jar`), so a fresh Gradle build needs no flags.
 */
async function modRelease() {
  const file = path.resolve(jarOption);
  const name = path.basename(file);
  if (!/\.jar$/i.test(name) || /sources/i.test(name)) {
    throw new Error(`--jar erwartet eine Mod-Jar ohne "sources": ${name}`);
  }
  const info = await stat(file);
  if (!info.isFile() || info.size === 0) throw new Error(`Jar nicht gefunden: ${file}`);
  const fromName = /octoclient-(.+?)\.jar$/i.exec(name)?.[1];
  const modVersion = String(option("mod-version") ?? fromName ?? version).replace(/^v/i, "");
  const tag = `mod-${modVersion}`;
  return {
    path: file,
    tag,
    manifest: {
      version: modVersion,
      notes,
      publishedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      file: name,
      sha256: await sha256(file),
      size: info.size,
      url: assetUrl(tag, name),
    },
  };
}

const previous = await publishedFiles();
const files = {};
const uploads = [];
for (const target of jarOnly ? [] : targets) {
  const found = await newest(target.dir, target.match);
  if (!found) {
    if (previous[target.key]) {
      files[target.key] = previous[target.key];
      console.log(`· ${target.key}: bereits veröffentlicht, übernommen`);
    } else {
      console.warn(`· ${target.key}: kein Build gefunden (${target.dir}/)`);
    }
    continue;
  }
  files[target.key] = {
    file: found.name,
    sha256: await sha256(found.file),
    size: found.size,
    kind: target.kind,
    url: assetUrl(launcherTag, found.name),
  };
  uploads.push({ file: found.file });
  console.log(`· ${target.key}: ${found.name} (${(found.size / 1024 / 1024).toFixed(1)} MB)`);
}

const mod = jarOption ? await modRelease() : null;

if (uploads.length === 0 && !mod) {
  console.error(
    `Keine Builds unter ${bundleRoot} gefunden. Zuerst "npm run tauri build" ausführen (oder --jar <pfad> angeben).`,
  );
  process.exit(1);
}

const manifest = {
  version,
  notes,
  publishedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  files,
};
const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
const modText = mod ? `${JSON.stringify(mod.manifest, null, 2)}\n` : "";

if (dryRun) {
  if (!jarOnly && uploads.length > 0) {
    console.log(`\nlatest.json für ${version} (GitHub-Release ${launcherTag}):`);
    console.log(manifestText);
  }
  if (mod) {
    console.log(`mod/latest.json für ${mod.manifest.version} (GitHub-Release ${mod.tag}):`);
    console.log(modText);
  }
  process.exit(0);
}

try {
  if (!jarOnly && uploads.length > 0) {
    ensureRelease(launcherTag, `OctoClient Launcher ${version}`, notes, true);
    for (const entry of uploads) uploadAsset(launcherTag, entry.file);
    // The manifest goes last: until it is replaced, the previous release stays
    // the newest one.
    await putManifest(LATEST_KEY, manifestText);
  }

  if (mod) {
    ensureRelease(mod.tag, `OctoClient Mod ${mod.manifest.version}`, notes, false);
    uploadAsset(mod.tag, mod.path);
    await putManifest(MOD_LATEST_KEY, modText);
  }
} catch (error) {
  console.error(`\nUpload abgebrochen: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}

console.log(
  jarOnly
    ? `\nMod ${mod?.manifest.version ?? version} veröffentlicht. Launcher prüfen jetzt /v1/updates/mod/latest.`
    : `\nVersion ${version} veröffentlicht.` +
        (mod ? ` Mod ${mod.manifest.version} liegt ebenfalls bereit.` : "") +
        " Launcher prüfen jetzt /v1/updates/latest.",
);
