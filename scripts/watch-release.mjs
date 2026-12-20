#!/usr/bin/env node
/**
 * Publishes the newest OctoClient mod jar that Syncthing dropped into the
 * project folder.
 *
 *   node scripts/watch-release.mjs            publish when the jar is new
 *   node scripts/watch-release.mjs --dry-run  only print what would happen
 *
 * The script runs from a systemd `--user` path unit
 * (`octoclient-release.path`) and from the catch-up timer
 * (`octoclient-release.timer`), so it costs nothing while the folder is quiet.
 *
 * It searches the whole folder `das neuste` (skipping caches and run output),
 * not just one fixed directory: a Gradle build writes the jar to `build/libs`,
 * an older workflow copied it to the folder root. Newest file wins.
 *
 * A jar is only published when its SHA-256 differs from the manifest that is
 * online. Hashes are cached by path, size and mtime, so a quiet run does not
 * re-read a 270 MB file every five minutes.
 *
 * Environment:
 *   OCTOCLIENT_WATCH_DIRS  folders to search, separated by `:`
 *                          (default: the mod folder `das neuste`)
 *   OCTOCLIENT_UPDATE_API  API base, default the OctoClient worker
 *   OCTOCLIENT_WATCH_LOG   log file
 */

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { appendFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const modRoot =
  "/run/media/doctocapybara/2 Terabyte/ki/opencode projekts/client mod/das neuste";
const watchDirs = (
  process.env.OCTOCLIENT_WATCH_DIRS ??
  process.env.OCTOCLIENT_WATCH_DIR ?? // older units set a single folder
  modRoot
)
  .split(path.delimiter)
  .map((dir) => path.resolve(dir.trim()))
  .filter((dir, index, all) => dir.length > 1 && all.indexOf(dir) === index);
const apiBase = (
  process.env.OCTOCLIENT_UPDATE_API ?? "https://octoclient-api.octoclient.workers.dev"
)
  .trim()
  .replace(/\/+$/, "");
const stateDir =
  process.env.OCTOCLIENT_WATCH_STATE ??
  path.join(homedir(), ".local", "state", "octoclient-release");
const logFile = process.env.OCTOCLIENT_WATCH_LOG ?? path.join(stateDir, "watch.log");
const cacheFile = path.join(stateDir, "hashes.json");
const lastPublishedFile = path.join(stateDir, "last-published.json");
const dryRun = process.argv.includes("--dry-run") || process.env.OCTOCLIENT_WATCH_DRY === "1";

/** How long the size must stay the same before the file counts as finished. */
const STABLE_MS = 5000;
/** Give up when Syncthing needs longer than this. */
const MAX_WAIT_MS = 15 * 60 * 1000;
/** A Syncthing temp file older than this is a leftover, not work in progress. */
const STALE_TMP_MS = 10 * 60 * 1000;
/** How deep the folder search goes. */
const MAX_DEPTH = 6;
/**
 * Folders that never hold the mod jar. `build/libs` stays, everything else in
 * `build` is build output; `run` is the test client.
 */
const SKIP_DIRS = [
  /^\.git$/,
  /^\.gradle/,
  /^\.kotlin$/,
  /^node_modules$/,
  /^run$/,
  /^logs?$/,
  /^backups?$/,
  /^build\/tmp$/,
  /^build\/classes$/,
  /^build\/resources$/,
  /^build\/generated$/,
  /^build\/kotlin$/,
  /^build\/reports$/,
  /^build\/official-mods$/,
  /^build\/oneconfig/,
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  process.stdout.write(line);
  try {
    await mkdir(path.dirname(logFile), { recursive: true });
    await appendFile(logFile, line, "utf8");
  } catch {
    // A log that cannot be written must not stop the publish.
  }
}

/** The mod jar name: `octoclient-1.0.0.jar`, never `sources`, never a copy. */
function isModJar(name) {
  if (!/^octoclient-[0-9][^/]*\.jar$/i.test(name)) return false;
  return !/sources|sync-conflict|\.tmp/i.test(name);
}

/** Every mod jar in the watched folders, newest first. */
async function findJars() {
  const found = [];
  let readable = 0;
  for (const dir of watchDirs) {
    let entries;
    try {
      entries = await readdir(dir, { recursive: true, withFileTypes: true, maxDepth: MAX_DEPTH });
      readable += 1;
    } catch (error) {
      await log(`Ordner nicht lesbar: ${dir} (${error.code ?? error})`);
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !isModJar(entry.name)) continue;
      const relative = path.relative(dir, path.join(entry.parentPath, entry.name));
      const parent = path.dirname(relative).split(path.sep).join("/");
      if (SKIP_DIRS.some((pattern) => pattern.test(parent))) continue;
      const file = path.join(entry.parentPath, entry.name);
      const info = await stat(file).catch(() => null);
      if (!info || !info.isFile() || info.size === 0) continue;
      found.push({ file, name: entry.name, size: info.size, mtime: info.mtimeMs });
    }
  }
  if (readable === 0) await log("Kein Wächter-Ordner ist lesbar.");
  found.sort((left, right) => right.mtime - left.mtime);
  return found;
}

/** Waits until Syncthing is done with the file. */
async function waitUntilWritten(entry) {
  const start = Date.now();
  const dir = path.dirname(entry.file);
  let lastSize = entry.size;
  while (Date.now() - start < MAX_WAIT_MS) {
    await sleep(STABLE_MS);
    const info = await stat(entry.file).catch(() => null);
    if (!info) return null;
    if (info.size !== lastSize) {
      lastSize = info.size;
      continue;
    }
    // A leftover temp file from an older, aborted sync must not block us.
    const names = await readdir(dir).catch(() => []);
    let pending = false;
    for (const name of names) {
      if (!name.startsWith(".syncthing.") || !name.includes(entry.name)) continue;
      const temp = await stat(path.join(dir, name)).catch(() => null);
      if (temp && Date.now() - temp.mtimeMs < STALE_TMP_MS) pending = true;
    }
    if (!pending && info.size > 0) return { ...entry, size: info.size, mtime: info.mtimeMs };
    lastSize = info.size;
  }
  return null;
}

/** Streamed, because a mod jar is a few hundred megabytes. */
async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function loadCache() {
  try {
    const parsed = JSON.parse(await readFile(cacheFile, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function saveCache(cache) {
  try {
    await mkdir(path.dirname(cacheFile), { recursive: true });
    await writeFile(cacheFile, `${JSON.stringify(cache, null, 2)}\n`, "utf8");
  } catch {
    // A cache that cannot be written only costs time.
  }
}

/** SHA-256 of a file, reused while path, size and mtime stay the same. */
async function digest(entry, cache) {
  const hit = cache[entry.file];
  if (hit && hit.size === entry.size && hit.mtimeMs === entry.mtime) return hit.sha256;
  const hash = await sha256(entry.file);
  cache[entry.file] = { size: entry.size, mtimeMs: entry.mtime, sha256: hash };
  return hash;
}

/** The mod manifest that is online now, or null when unknown. */
async function published() {
  try {
    // The worker answers with `max-age=60`, and KV needs a moment after a
    // write. A fresh query string keeps the edge cache out of the way.
    const response = await fetch(`${apiBase}/v1/updates/mod/latest?t=${Date.now()}`, {
      cache: "no-store",
    });
    if (!response.ok) return null;
    const current = await response.json();
    return {
      sha256: typeof current.sha256 === "string" ? current.sha256 : null,
      publishedAt: Date.parse(current.publishedAt ?? "") || 0,
    };
  } catch {
    return null;
  }
}

/** The jar this script uploaded last, or null. */
async function lastPublished() {
  try {
    return JSON.parse(await readFile(lastPublishedFile, "utf8"));
  } catch {
    return null;
  }
}

async function rememberPublished(ready, sha) {
  try {
    await mkdir(path.dirname(lastPublishedFile), { recursive: true });
    await writeFile(
      lastPublishedFile,
      `${JSON.stringify({ file: ready.file, size: ready.size, mtimeMs: ready.mtime, sha256: sha }, null, 2)}\n`,
      "utf8",
    );
  } catch {
    // Losing this only risks one extra upload.
  }
}

async function publish(ready) {
  const notes = `Automatisch veröffentlicht aus Syncthing: ${ready.name}`;
  const args = [
    path.join(root, "scripts", "publish-release.mjs"),
    "--jar",
    ready.file,
    "--jar-only",
    "--notes",
    notes,
  ];
  if (dryRun) args.push("--dry-run");
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
  if (result.error) {
    await log(`Start fehlgeschlagen: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    await log(`Veröffentlichen fehlgeschlagen (Exit ${result.status}).`);
    process.exit(1);
  }
  await rememberPublished(ready, ready.sha256);
  await log(`${ready.name} veröffentlicht.`);
}

await log(`Start: ${watchDirs.join(", ")}${dryRun ? " (Probelauf)" : ""}`);

const online = await published();
const jars = await findJars();
if (jars.length === 0) {
  await log(`Keine Mod-Jar in ${watchDirs.join(", ")}.`);
  process.exit(0);
}
await log(
  `Gefunden: ${jars
    .map((jar) => `${path.relative(path.dirname(jar.file), jar.file) || jar.name} ${(jar.size / 1024 / 1024).toFixed(1)} MB`)
    .join(", ")}`,
);

const cache = await loadCache();
const lastUpload = await lastPublished();
try {
  for (const candidate of jars) {
    const hash = await digest(candidate, cache);
    if (online?.sha256 && online.sha256 === hash) {
      await log(`${candidate.name}: online, nichts zu tun.`);
      continue;
    }
    // An old build that Syncthing brought back must not overwrite a newer
    // release just because the hash differs.
    if (online?.publishedAt && candidate.mtime < online.publishedAt - 60 * 60 * 1000) {
      await log(`${candidate.name}: älter als die Online-Version, übersprungen.`);
      continue;
    }
    const ready = await waitUntilWritten(candidate);
    if (!ready) {
      await log(`${candidate.name}: Syncthing ist nicht fertig geworden, nächster Versuch beim nächsten Ereignis.`);
      process.exit(0);
    }
    const finalHash = await digest(ready, cache);
    if (online?.sha256 && online.sha256 === finalHash) {
      await log(`${candidate.name}: online, nichts zu tun.`);
      continue;
    }
    // Right after an upload the manifest can still answer with the old hash.
    if (lastUpload?.sha256 === finalHash && lastUpload.mtimeMs === ready.mtime) {
      await log(`${candidate.name}: gerade veröffentlicht, nichts zu tun.`);
      continue;
    }
    await log(
      `${ready.name} (${(ready.size / 1024 / 1024).toFixed(1)} MB) aus ${path.dirname(ready.file)} ist neu` +
        `${online ? "" : " (online unbekannt)"} – ${dryRun ? "Probelauf" : "wird veröffentlicht"}.`,
    );
    await publish({ ...ready, sha256: finalHash });
    process.exit(0);
  }
} finally {
  // Only keep hashes of files that still exist.
  const alive = new Set(jars.map((jar) => jar.file));
  for (const key of Object.keys(cache)) if (!alive.has(key)) delete cache[key];
  await saveCache(cache);
}

await log("Alles aktuell, nichts zu tun.");
