import {
  AlertTriangle,
  Clock,
  Copy,
  FolderOpen,
  HardDrive,
  RefreshCw,
  ScrollText,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { Button } from "../../components/ui/Button";
import { errorMessage, invoke } from "../../lib/bridge";
import {
  formatBytes,
  formatCount,
  formatDistance,
  formatDuration,
  formatStamp,
  workshopApi,
  type WorkshopLog,
  type WorkshopPlayStats,
  type WorkshopStorageEntry,
} from "../../lib/workshop";
import { useLauncher } from "../../state/LauncherProvider";
import "./workshop.css";

type LogFilter = "all" | "error" | "warn";

/**
 * Werkstatt: what the launcher otherwise hides — play time, disk usage and the
 * game log. Everything is read-only; nothing here touches the installation.
 */
export function WorkshopView() {
  const { config, pushToast } = useLauncher();
  const [instanceId, setInstanceId] = useState(config.activeInstanceId);
  const [stats, setStats] = useState<WorkshopPlayStats | null>(null);
  const [storage, setStorage] = useState<WorkshopStorageEntry[]>([]);
  const [log, setLog] = useState<WorkshopLog | null>(null);
  const [filter, setFilter] = useState<LogFilter>("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      try {
        const [nextStats, nextStorage, nextLog] = await Promise.all([
          workshopApi.stats(instanceId),
          workshopApi.storage(),
          workshopApi.log(instanceId, 400),
        ]);
        setStats(nextStats);
        setStorage(nextStorage);
        setLog(nextLog);
        setError(null);
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    [instanceId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const totalBytes = useMemo(
    () => storage.reduce((sum, entry) => sum + entry.bytes, 0),
    [storage],
  );

  const visibleLines = useMemo(() => {
    const lines = log?.lines ?? [];
    if (filter === "all") return lines;
    return lines.filter((line) => line.level === filter);
  }, [log, filter]);

  async function openFolder(entry: WorkshopStorageEntry) {
    try {
      await invoke<string>("open_instance_folder", { instanceId: entry.instanceId });
    } catch (err) {
      pushToast("error", errorMessage(err));
    }
  }

  async function copyLog() {
    const text = (log?.lines ?? []).map((line) => line.text).join("\n");
    if (!text) {
      pushToast("info", "Es gibt noch keinen Log zum Kopieren.");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      pushToast("success", "Log in die Zwischenablage kopiert.");
    } catch {
      pushToast("error", "Kopieren hat nicht geklappt.");
    }
  }

  return (
    <div className="view workshop-view">
      <header className="view-head">
        <div>
          <span className="eyebrow">Diagnose & Einblicke</span>
          <h1 className="view-title">Werkstatt</h1>
        </div>
        <div className="workshop-head-tools">
          <label className="workshop-select">
            <span>Profil</span>
            <select
              value={instanceId}
              onChange={(event) => setInstanceId(event.target.value)}
              aria-label="Profil wählen"
            >
              {config.instances.map((instance) => (
                <option key={instance.id} value={instance.id}>
                  {instance.name} · {instance.version}
                </option>
              ))}
            </select>
          </label>
          <Button
            variant="ghost"
            size="sm"
            icon={<RefreshCw size={14} />}
            loading={loading}
            onClick={() => void load()}
          >
            Neu messen
          </Button>
        </div>
      </header>

      {error ? (
        <div className="friends__banner" role="alert">
          {error}
        </div>
      ) : null}

      <div className="workshop-grid">
        <section className="workshop-card">
          <header className="workshop-card__head">
            <Clock size={16} />
            <h2>Spielzeit</h2>
            {stats?.lastPlayed ? (
              <span className="workshop-card__hint">zuletzt {formatStamp(stats.lastPlayed)}</span>
            ) : null}
          </header>

          <p className="workshop-big">
            {formatDuration(stats?.playSeconds ?? 0)}
            <span>insgesamt</span>
          </p>

          <div className="workshop-facts">
            <div className="workshop-fact">
              <span>Welten</span>
              <strong>{formatCount(stats?.worlds.length ?? 0)}</strong>
            </div>
            <div className="workshop-fact">
              <span>Blöcke abgebaut</span>
              <strong>{formatCount(stats?.blocksMined ?? 0)}</strong>
            </div>
            <div className="workshop-fact">
              <span>Mobs besiegt</span>
              <strong>{formatCount(stats?.mobKills ?? 0)}</strong>
            </div>
            <div className="workshop-fact">
              <span>Tode</span>
              <strong>{formatCount(stats?.deaths ?? 0)}</strong>
            </div>
            <div className="workshop-fact">
              <span>Strecke</span>
              <strong>{formatDistance(stats?.distanceCm ?? 0)}</strong>
            </div>
            <div className="workshop-fact">
              <span>Tode pro Stunde</span>
              <strong>
                {stats && stats.playSeconds > 60
                  ? (stats.deaths / (stats.playSeconds / 3600)).toLocaleString("de-DE", {
                      maximumFractionDigits: 1,
                    })
                  : "–"}
              </strong>
            </div>
          </div>

          {stats && stats.worlds.length > 0 ? (
            <div className="workshop-worlds">
              {stats.worlds.slice(0, 8).map((world) => (
                <div key={world.world} className="workshop-world">
                  <span className="workshop-world__name">{world.world}</span>
                  <span>{formatDuration(world.playSeconds)}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="workshop-empty">
              Noch keine Welt gespielt – sobald du einmal Singleplayer startest, stehen hier
              Stunden, Blöcke und Tode.
            </p>
          )}
        </section>

        <section className="workshop-card">
          <header className="workshop-card__head">
            <HardDrive size={16} />
            <h2>Speicherplatz</h2>
            <span className="workshop-card__hint">{formatBytes(totalBytes)} gesamt</span>
          </header>

          {storage.length === 0 ? (
            <p className="workshop-empty">Keine Profile gefunden.</p>
          ) : (
            <div className="workshop-storage">
              {storage.map((entry) => {
                const share = totalBytes > 0 ? Math.max(2, (entry.bytes / totalBytes) * 100) : 0;
                return (
                  <div key={entry.instanceId} className="workshop-storage__item">
                    <div className="workshop-storage__row">
                      <span className="workshop-storage__name" title={entry.directory}>
                        {entry.name}
                        {entry.exists ? null : <em> · Ordner fehlt</em>}
                      </span>
                      <span className="workshop-storage__bytes">{formatBytes(entry.bytes)}</span>
                      <span className="workshop-storage__files">
                        {formatCount(entry.files)} Dateien
                      </span>
                      <button
                        type="button"
                        className="workshop-icon-btn"
                        title={`Ordner von ${entry.name} öffnen`}
                        aria-label={`Ordner von ${entry.name} öffnen`}
                        onClick={() => void openFolder(entry)}
                      >
                        <FolderOpen size={13} />
                      </button>
                    </div>
                    <div className="workshop-bar" aria-hidden="true">
                      <span style={{ width: `${share}%` }} />
                    </div>
                    {entry.top.length > 0 ? (
                      <p className="workshop-storage__top">
                        {entry.top
                          .map((folder) => `${folder.name} ${formatBytes(folder.bytes)}`)
                          .join(" · ")}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="workshop-card workshop-card--wide">
          <header className="workshop-card__head">
            <ScrollText size={16} />
            <h2>Log</h2>
            <span className="workshop-card__hint" title={log?.path ?? ""}>
              {log?.path ? log.path.split(/[\\/]/).slice(-1)[0] : "latest.log"}
              {log?.size ? ` · ${formatBytes(log.size)}` : ""}
            </span>
            <div className="workshop-card__tools">
              <div className="chips" role="group" aria-label="Log filtern">
                <button
                  type="button"
                  className={["chip", filter === "all" ? "chip--active" : ""].filter(Boolean).join(" ")}
                  onClick={() => setFilter("all")}
                  aria-pressed={filter === "all"}
                >
                  Alles
                </button>
                <button
                  type="button"
                  className={["chip", filter === "error" ? "chip--active" : ""].filter(Boolean).join(" ")}
                  onClick={() => setFilter("error")}
                  aria-pressed={filter === "error"}
                >
                  <AlertTriangle size={11} /> Fehler {log?.errors ?? 0}
                </button>
                <button
                  type="button"
                  className={["chip", filter === "warn" ? "chip--active" : ""].filter(Boolean).join(" ")}
                  onClick={() => setFilter("warn")}
                  aria-pressed={filter === "warn"}
                >
                  Warnungen {log?.warns ?? 0}
                </button>
              </div>
              <button
                type="button"
                className="workshop-icon-btn"
                title="Log kopieren"
                aria-label="Log kopieren"
                onClick={() => void copyLog()}
              >
                <Copy size={13} />
              </button>
            </div>
          </header>

          {!log?.exists ? (
            <p className="workshop-empty">
              Kein `logs/latest.log` in diesem Profil – starte das Spiel einmal, dann füllt sich
              diese Ansicht.
            </p>
          ) : visibleLines.length === 0 ? (
            <p className="workshop-empty">
              {filter === "error"
                ? "Keine Fehler im Log – gutes Zeichen."
                : filter === "warn"
                  ? "Keine Warnungen im Log."
                  : "Das Log ist leer."}
            </p>
          ) : (
            <div className="workshop-log">
              {visibleLines.map((line, index) => (
                <span
                  key={`${index}-${line.text.slice(0, 24)}`}
                  className={`workshop-log__line workshop-log__line--${line.level}`}
                >
                  {line.text}
                </span>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
