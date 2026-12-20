/** Typed bridge for the "Werkstatt" commands (`src-tauri/src/commands/workshop.rs`). */

import { invoke } from "./bridge";

export interface WorkshopWorld {
  world: string;
  playSeconds: number;
  deaths: number;
  mobKills: number;
  blocksMined: number;
  distanceCm: number;
  /** ISO timestamp of the last stats write. */
  modified: string | null;
}

export interface WorkshopPlayStats {
  directory: string;
  worlds: WorkshopWorld[];
  playSeconds: number;
  deaths: number;
  mobKills: number;
  blocksMined: number;
  distanceCm: number;
  lastPlayed: string | null;
}

export interface WorkshopStorageFolder {
  name: string;
  bytes: number;
}

export interface WorkshopStorageEntry {
  instanceId: string;
  name: string;
  version: string;
  directory: string;
  exists: boolean;
  bytes: number;
  files: number;
  top: WorkshopStorageFolder[];
}

export interface WorkshopLogLine {
  /** `info`, `warn`, `error` or `trace` (stack frame). */
  level: string;
  text: string;
}

export interface WorkshopLog {
  path: string;
  exists: boolean;
  lines: WorkshopLogLine[];
  errors: number;
  warns: number;
  size: number;
  modified: string | null;
}

export const workshopApi = {
  stats: (instanceId?: string) =>
    invoke<WorkshopPlayStats>("workshop_stats", instanceId ? { instanceId } : {}),
  storage: () => invoke<WorkshopStorageEntry[]>("workshop_storage"),
  log: (instanceId?: string, lines = 400) =>
    invoke<WorkshopLog>("workshop_log", { instanceId: instanceId ?? null, lines }),
};

/** `1,4 GB`, `812 MB`, `12 KB` – launcher-style, one decimal from MB upwards. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit <= 1 ? 0 : 1;
  return `${value.toLocaleString("de-DE", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })} ${units[unit]}`;
}

/** `12,4 h`, `47 min` or `–`. */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "–";
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min`;
  const hours = seconds / 3600;
  return `${hours.toLocaleString("de-DE", {
    minimumFractionDigits: hours < 10 ? 1 : 0,
    maximumFractionDigits: 1,
  })} h`;
}

/** Kilometres walked/farmed, as the game counts centimetres. */
export function formatDistance(centimetres: number): string {
  if (!Number.isFinite(centimetres) || centimetres <= 0) return "–";
  const km = centimetres / 100_000;
  return `${km.toLocaleString("de-DE", { maximumFractionDigits: 1 })} km`;
}

export function formatCount(value: number): string {
  return Math.max(0, Math.round(value)).toLocaleString("de-DE");
}

/** `24.11.2026, 20:14` for an ISO timestamp, empty when unknown. */
export function formatStamp(value: string | null): string {
  if (!value) return "";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleString("de-DE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
