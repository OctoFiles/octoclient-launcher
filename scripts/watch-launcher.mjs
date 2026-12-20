#!/usr/bin/env node
/**
 * Publishes a new launcher build as soon as one exists.
 *
 *   node scripts/watch-launcher.mjs            publish when a build is complete
 *   node scripts/watch-launcher.mjs --build    build missing bundles first
 *   node scripts/watch-launcher.mjs --dry-run  only print what would happen
 *
 * The script runs from the user timer `octoclient-launcher-release.timer`
 * every five minutes, like the mod watcher does for the jar. It reads the
 * version from src-tauri/tauri.conf.json, compares it with the API manifest
 * and publishes only when all four files exist for that version: the Windows
 * setup, the AppImage, the .deb and the .rpm. publish-release.mjs writes the
 * manifest last, so no launcher ever sees an update without its file.
 *
 * The project sits on an NTFS mount that rejects rustc's archive renames
 * ("Invalid argument"), so both builds write to the home folder and the
 * finished bundles are copied back into the project afterwards.
 *
 * Environment:
 *   OCTOCLIENT_UPDATE_API          API base
 *   OCTOCLIENT_LAUNCHER_STATE      state folder (default ~/.local/state/octoclient-launcher-release)
 *   OCTOCLIENT_LAUNCHER_LOG        log file
 *   OCTOCLIENT_BUILD_DIR           Linux build dir (default ~/octo-target)
 *   OCTOCLIENT_WIN_TARGET_DIR      Windows build dir (default ~/octo-win-target)
 */

import { spawnSync } from "node:child_process";
import { appendFile, copyFile, mkdir, readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const configPath = path.join(root, "src-tauri", "tauri.conf.json");
const bundleRoot = path.join(root, "src-tauri", "target", "release", "bundle");
const linuxTargetDir = process.env.OCTOCLIENT_BUILD_DIR ?? path.join(homedir(), "octo-target");
const windowsTargetDir =
  process.env.OCTOCLIENT_WIN_TARGET_DIR ?? path.join(homedir(), "octo-win-target");
const windowsBundle = path.join(
  windowsTargetDir,
  "x86_64-pc-windows-msvc",
  "release",
  "bundle",
  "nsis",
);
const apiBase = (
  process.env.OCTOCLIENT_UPDATE_API ?? "https://octoclient-api.octoclient.workers.dev"
)
  .trim()
  .replace(/\/+$/, "");
const stateDir =
  process.env.OCTOCLIENT_LAUNCHER_STATE ??
  path.join(homedir(), ".local", "state", "octoclient-launcher-release");
const logFile = process.env.OCTOCLIENT_LAUNCHER_LOG ?? path.join(stateDir, "watch.log");
const dryRun = process.argv.includes("--dry-run");
const buildMissing = process.argv.includes("--build");

/** Every file a launcher on any of the friends' machines can ask for. */
const TARGETS = [
  { key: "windows-x86_64", dir: "nsis", match: /\.exe$/i, label: "Windows-Setup" },
  { key: "linux-x86_64", dir: "appimage", match: /\.AppImage$/i, label: "AppImage" },
  { key: "linux-x86_64-deb", dir: "deb", match: /\.deb$/i, label: ".deb" },
  { key: "linux-x86_64-rpm", dir: "rpm", match: /\.rpm$/i, label: ".rpm" },
];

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

function parts(version) {
  return String(version)
    .trim()
    .replace(/^v/i, "")
    .split(/[.\-+]/)
    .map((part) => Number.parseInt(part, 10) || 0);
}

function isNewer(latest, current) {
  const left = parts(latest);
  const right = parts(current);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    if (a !== b) return a > b;
  }
  return false;
}

/** The version this working tree would build. */
async function localVersion() {
  const config = JSON.parse(await readFile(configPath, "utf8"));
  return String(config.version).replace(/^v/i, "");
}

/** The version the API currently offers, or null when unreachable. */
async function publishedVersion() {
  try {
    const response = await fetch(`${apiBase}/v1/updates/latest?t=${Date.now()}`, {
      cache: "no-store",
    });
    if (!response.ok) return null;
    const current = await response.json();
    return String(current.version ?? "").replace(/^v/i, "") || null;
  } catch {
    return null;
  }
}

async function findIn(folder, version, pattern) {
  let names;
  try {
    names = await readdir(folder);
  } catch {
    return null;
  }
  for (const name of names) {
    if (!pattern.test(name) || !name.includes(version)) continue;
    const file = path.join(folder, name);
    const info = await stat(file).catch(() => null);
    if (info?.isFile() && info.size > 0) {
      return { file, name, size: info.size, mtime: info.mtimeMs };
    }
  }
  return null;
}

/** One target's file, including the copied Windows setup. */
async function findTarget(target, version) {
  const found = await findIn(path.join(bundleRoot, target.dir), version, target.match);
  if (found || target.key !== "windows-x86_64") return found;
  return findIn(windowsBundle, version, target.match);
}

async function missingTargets(version) {
  const missing = [];
  for (const target of TARGETS) {
    if (!(await findTarget(target, version))) missing.push(target);
  }
  return missing;
}

function run(command, args, env = {}) {
  log(`Starte: ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} endete mit Status ${result.status}.`);
}

/** Builds Linux, then the Windows setup, exactly like a manual release. */
async function buildAll(version) {
  run("npm", ["run", "tauri", "build"], { CARGO_TARGET_DIR: linuxTargetDir });
  for (const target of TARGETS) {
    if (target.key === "windows-x86_64") continue;
    const found = await findIn(
      path.join(linuxTargetDir, "release", "bundle", target.dir),
      version,
      target.match,
    );
    if (!found) continue;
    const destination = path.join(bundleRoot, target.dir);
    await mkdir(destination, { recursive: true });
    await copyFile(found.file, path.join(destination, found.name));
    log(`Bereit: ${found.name}`);
  }
  const windowsEnv = {
    CARGO_TARGET_DIR: windowsTargetDir,
    PATH: [
      path.join(homedir(), ".cargo", "bin"),
      path.join(homedir(), ".local", "bin"),
      process.env.PATH ?? "",
    ].join(path.delimiter),
  };
  run(
    "npm",
    [
      "run",
      "tauri",
      "build",
      "--",
      "--runner",
      "cargo-xwin",
      "--target",
      "x86_64-pc-windows-msvc",
      "--bundles",
      "nsis",
    ],
    windowsEnv,
  );

  // publish-release.mjs reads target/release/bundle only; bring the setup over.
  const setup = await findIn(windowsBundle, version, /\.exe$/i);
  if (setup) {
    const destination = path.join(bundleRoot, "nsis");
    await mkdir(destination, { recursive: true });
    await copyFile(setup.file, path.join(destination, setup.name));
    log(`Windows-Setup bereit: ${setup.name}`);
  }
}

/** Waits until a running build stopped growing the files. */
async function waitUntilStable(version, timeoutMs = 5 * 60 * 1000) {
  const start = Date.now();
  let previous = new Map();
  while (Date.now() - start < timeoutMs) {
    const current = new Map();
    for (const target of TARGETS) {
      const found = await findTarget(target, version);
      if (found) current.set(target.key, found.size);
    }
    const complete = TARGETS.every((target) => current.has(target.key));
    const settled =
      complete &&
      [...current.entries()].every(([key, size]) => previous.get(key) === size);
    if (settled) return true;
    previous = current;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  return false;
}

await log(`Start: Version aus ${path.relative(root, configPath)}${dryRun ? " (Probelauf)" : ""}`);

const local = await localVersion();
const online = await publishedVersion();
if (!online) {
  await log("Online-Version unbekannt (API nicht erreichbar), nächster Versuch beim nächsten Lauf.");
  process.exit(0);
}
if (!isNewer(local, online)) {
  await log(`Lokal ${local}, online ${online}: nichts zu tun.`);
  process.exit(0);
}

await log(`Neu: lokal ${local}, online ${online}.`);
let missing = await missingTargets(local);
if (missing.length > 0 && buildMissing) {
  await log(`Fehlende Pakete: ${missing.map((target) => target.label).join(", ")} – wird gebaut.`);
  try {
    await buildAll(local);
  } catch (error) {
    await log(`Bauen fehlgeschlagen: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
  missing = await missingTargets(local);
}

if (missing.length > 0) {
  await log(
    `Wartet auf: ${missing.map((target) => target.label).join(", ")}. Der nächste Lauf prüft wieder.`,
  );
  process.exit(0);
}

if (!(await waitUntilStable(local))) {
  await log("Die Dateien ändern sich noch, nächster Lauf übernimmt es.");
  process.exit(0);
}

const notes = `OctoClient ${local} ist da.`;
const args = [
  path.join(root, "scripts", "publish-release.mjs"),
  "--version",
  local,
  "--notes",
  notes,
];
if (dryRun) args.push("--dry-run");
run(process.execPath, args);
await log(`Version ${local} veröffentlicht.`);
