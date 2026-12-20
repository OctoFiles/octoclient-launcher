import {
  AppWindow,
  ChevronDown,
  Coffee,
  Cpu,
  DownloadCloud,
  FolderSearch,
  Gamepad2,
  Gauge,
  Image as ImageIcon,
  ImagePlus,
  LayoutGrid,
  MemoryStick,
  MessagesSquare,
  MonitorCog,
  Palette,
  RefreshCw,
  RotateCcw,
  Rocket,
  ScanSearch,
  Settings2,
  Sparkles,
  Trash2,
  Users,
  Volume2,
  type LucideIcon,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ChangeEvent,
  type KeyboardEvent,
} from "react";

import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { Segmented } from "../../components/ui/Segmented";
import { SettingRow } from "../../components/ui/SettingRow";
import { Toggle } from "../../components/ui/Toggle";
import { readBackgroundImage } from "../../lib/background";
import { createDefaultConfig } from "../../lib/defaults";
import { errorMessage, invoke, listenEvent, openExternal } from "../../lib/bridge";
import { FONTS } from "../../lib/fonts";
import { formatMemory } from "../../lib/format";
import { resolveFont } from "../../lib/fonts";
import { playInterfaceSound, setInterfaceSoundsEnabled } from "../../lib/sfx";
import type {
  BackgroundMode,
  DiscordStatus,
  JavaInfo,
  PerformanceMode,
  UpdateCheck,
  UpdateInstallOutcome,
  UpdateProgress,
} from "../../lib/types";
import { useLauncher } from "../../state/LauncherProvider";
// The widget preview below reuses the real Play-screen widget styles.
import "../play/play.css";
import "./settings.css";

type Tab = "java" | "game" | "behavior" | "appearance" | "system";

const TABS: Array<{ id: Tab; label: string; icon: LucideIcon }> = [
  { id: "java", label: "Java & RAM", icon: Cpu },
  { id: "game", label: "Spiel", icon: Gamepad2 },
  { id: "behavior", label: "Verhalten", icon: Rocket },
  { id: "appearance", label: "Darstellung", icon: Palette },
  { id: "system", label: "System", icon: Settings2 },
];

const ACCENT_PRESETS = ["#6ee7f9", "#a78bfa", "#4ade80", "#fb923c", "#f472b6"];
const BACKGROUND_PRESETS = ["#070d18", "#0b1424", "#101b2e", "#1a1230", "#06282b"];
const TEXT_PRESETS = ["#f3f8ff", "#ffffff", "#c9d7e8", "#ffe6b8"];

export function SettingsView() {
  const {
    config,
    system,
    updateSection,
    updateConfig,
    resetConfig,
    refreshSystem,
    pushToast,
  } = useLauncher();
  const [tab, setTab] = useState<Tab>("java");
  const [detecting, setDetecting] = useState(false);
  const [autoDetected, setAutoDetected] = useState(false);
  const [resetScope, setResetScope] = useState<"tab" | "all" | null>(null);
  const [bgBusy, setBgBusy] = useState(false);
  const [updates, setUpdates] = useState<UpdateCheck | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [installingMod, setInstallingMod] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(null);
  const [discordBusy, setDiscordBusy] = useState(false);
  const [discordStatus, setDiscordStatus] = useState<DiscordStatus | null>(null);

  const updatePercent = useMemo(() => {
    if (!updateProgress || updateProgress.total <= 0) return null;
    return Math.min(100, Math.round((updateProgress.downloaded / updateProgress.total) * 100));
  }, [updateProgress]);

  // One immediate connect: the user sees whether Discord accepted the app id
  // instead of waiting for the next background update.
  const testDiscord = async () => {
    setDiscordBusy(true);
    try {
      setDiscordStatus(await invoke<DiscordStatus>("discord_status"));
    } catch (error) {
      setDiscordStatus({
        configured: true,
        connected: false,
        message: errorMessage(error),
      });
    } finally {
      setDiscordBusy(false);
    }
  };

  // The backend reports how much of the installer has arrived.
  useEffect(() => {
    let dispose: () => void = () => undefined;
    void listenEvent<UpdateProgress>("update://progress", setUpdateProgress).then((off) => {
      dispose = off;
    });
    return () => dispose();
  }, []);

  const memoryCap = useMemo(
    () => Math.max(4096, Math.min(65536, system?.totalMemoryMb ?? 8192)),
    [system?.totalMemoryMb],
  );

  // Half the installed memory, rounded to 512 MB and clamped to the slider.
  const widgetStyle = config.playWidgetStyle;
  const widgetPreviewVars = {
    "--wg-accent": widgetStyle.accent,
    "--wg-bg": widgetStyle.background,
    "--wg-alpha": `${widgetStyle.opacity}%`,
    "--wg-text": widgetStyle.textColor,
    "--wg-font": resolveFont(widgetStyle.fontFamily).stack,
    "--wg-size": `${widgetStyle.fontSize}px`,
    "--wg-radius": `${widgetStyle.cornerRadius}px`,
  } as CSSProperties;

  const recommendedRam = useMemo(() => {
    const half = Math.round((system?.totalMemoryMb ?? 8192) / 2 / 512) * 512;
    return Math.min(memoryCap, Math.max(2048, half));
  }, [system?.totalMemoryMb, memoryCap]);

  const detectJava = async () => {
    setDetecting(true);
    try {
      // No path argument: the backend scans JAVA_HOME, PATH and the usual
      // install locations on its own.
      const info = await invoke<JavaInfo | null>("detect_java");
      if (info) {
        updateSection("java", { path: info.path });
        await refreshSystem();
        pushToast("success", `Java ${info.version ?? ""} automatisch erkannt (${info.source}).`);
      } else {
        pushToast(
          "info",
          "Keine Java-Installation gefunden. Beim Spielstart lädt der Launcher Mojangs Runtime.",
        );
      }
    } catch (error) {
      pushToast("error", errorMessage(error));
    } finally {
      setDetecting(false);
    }
  };

  // Detect automatically once the system scan has finished without a result.
  useEffect(() => {
    if (!system || system.java || autoDetected) return;
    setAutoDetected(true);
    void detectJava();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [system, autoDetected]);

  const checkUpdates = async () => {
    setCheckingUpdates(true);
    try {
      const result = await invoke<UpdateCheck>("check_updates");
      setUpdates(result);
      pushToast(
        result.launcher.hasUpdate ? "success" : "info",
        result.launcher.hasUpdate
          ? `Launcher ${result.launcher.latest} ist verfügbar.`
          : "Launcher ist aktuell. Die Mod prüft sich beim Spielstart selbst.",
      );
    } catch (error) {
      pushToast("error", errorMessage(error));
    } finally {
      setCheckingUpdates(false);
    }
  };

  const installModUpdate = async () => {
    setInstallingMod(true);
    setUpdateProgress(null);
    try {
      const result = await invoke<UpdateInstallOutcome>("install_mod_update");
      setUpdates((current) =>
        current
          ? { ...current, modRelease: { ...current.modRelease, hasUpdate: false } }
          : current,
      );
      pushToast(result.action === "none" ? "info" : "success", result.message);
    } catch (error) {
      pushToast("error", errorMessage(error));
    } finally {
      setInstallingMod(false);
    }
  };

  const installUpdate = async () => {
    setInstallingUpdate(true);
    setUpdateProgress(null);
    try {
      const result = await invoke<UpdateInstallOutcome>("install_update");
      setUpdates((current) =>
        current
          ? { ...current, launcher: { ...current.launcher, hasUpdate: false } }
          : current,
      );
      pushToast(result.action === "none" ? "info" : "success", result.message);
      if (result.action === "package" || result.action === "manual") void refreshSystem();
    } catch (error) {
      pushToast("error", errorMessage(error));
    } finally {
      setInstallingUpdate(false);
    }
  };

  const handleBackgroundFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBgBusy(true);
    try {
      const dataUrl = await readBackgroundImage(file);
      updateSection("appearance", { backgroundImage: dataUrl, backgroundMode: "image" });
      pushToast("success", "Hintergrundbild gespeichert.");
    } catch (error) {
      pushToast("error", errorMessage(error));
    } finally {
      setBgBusy(false);
    }
  };

  const clearBackgroundImage = () => {
    updateSection("appearance", {
      backgroundImage: null,
      backgroundMode:
        config.appearance.backgroundMode === "image"
          ? "stars"
          : config.appearance.backgroundMode,
    });
  };

  const resetTab = () => {
    const defaults = createDefaultConfig();
    updateConfig((current) => {
      switch (tab) {
        case "java":
          return { ...current, java: defaults.java };
        case "game":
          return { ...current, game: defaults.game };
        case "behavior":
          return { ...current, launch: defaults.launch, discord: defaults.discord };
        case "appearance":
          return {
            ...current,
            appearance: defaults.appearance,
            playWidgetStyle: defaults.playWidgetStyle,
          };
        case "system":
          return { ...current, system: defaults.system, integrations: defaults.integrations };
        default:
          return current;
      }
    });
    pushToast("info", "Bereich auf Standardwerte gesetzt.");
  };

  const handleTabKeys = (event: KeyboardEvent<HTMLElement>) => {
    const index = TABS.findIndex((entry) => entry.id === tab);
    let next = index;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowRight":
        next = (index + 1) % TABS.length;
        break;
      case "ArrowUp":
      case "ArrowLeft":
        next = (index - 1 + TABS.length) % TABS.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = TABS.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const target = TABS[next].id;
    setTab(target);
    document.getElementById(`settings-tab-${target}`)?.focus();
  };

  return (
    <div className="view settings-view">
      <header className="view-head">
        <div>
          <span className="eyebrow">Konfiguration</span>
          <h1 className="view-title">Einstellungen</h1>
        </div>
      </header>

      <div className="settings-layout">
        <nav
          className="settings-rail"
          role="tablist"
          aria-orientation="vertical"
          aria-label="Einstellungsbereiche"
          onKeyDown={handleTabKeys}
        >
          {TABS.map((entry) => {
            const Icon = entry.icon;
            const active = tab === entry.id;
            return (
              <button
                key={entry.id}
                type="button"
                role="tab"
                id={`settings-tab-${entry.id}`}
                aria-selected={active}
                aria-controls="settings-panel"
                tabIndex={active ? 0 : -1}
                className={["rail-tab", active ? "rail-tab--active" : ""]
                  .filter(Boolean)
                  .join(" ")}
                onClick={() => setTab(entry.id)}
              >
                <Icon size={15} />
                <span>{entry.label}</span>
              </button>
            );
          })}
          <button
            type="button"
            className="rail-reset"
            onClick={() => setResetScope("tab")}
            title="Diesen Bereich auf Standardwerte zurücksetzen"
          >
            <RotateCcw size={13} />
            <span>Zurücksetzen</span>
          </button>
        </nav>

        <div
          className="settings-panel"
          role="tabpanel"
          id="settings-panel"
          aria-labelledby={`settings-tab-${tab}`}
        >
      {tab === "java" ? (
        <>
        <section className="card settings-section">
          <header className="panel-head">
            <span className="panel-head__icon">
              <MemoryStick size={14} />
            </span>
            <h2>Arbeitsspeicher</h2>
            <span className="panel-hint">RAM</span>
          </header>

          <SettingRow
            label="Maximaler RAM"
            description={`Empfohlen: 4–8 GB. System: ${formatMemory(system?.totalMemoryMb ?? 0)}.`}
          >
            <div className="ram-control">
              <input
                type="range"
                min={1024}
                max={memoryCap}
                step={512}
                value={config.java.maxRamMb}
                onChange={(event) =>
                  updateSection("java", { maxRamMb: Number(event.target.value) })
                }
                aria-label="Maximaler Arbeitsspeicher"
              />
              <span className="ram-value">{formatMemory(config.java.maxRamMb)}</span>
              <button
                type="button"
                className="ram-suggest"
                disabled={config.java.maxRamMb === recommendedRam}
                onClick={() => updateSection("java", { maxRamMb: recommendedRam })}
                title="Empfohlenen Wert für dieses System übernehmen"
              >
                <Sparkles size={11} />
                {formatMemory(recommendedRam)}
              </button>
            </div>
          </SettingRow>

          <SettingRow label="Start-RAM" description="Wird als -Xms verwendet.">
            <div className="ram-control ram-control--short">
              <input
                type="number"
                className="text-input text-input--number"
                min={512}
                max={config.java.maxRamMb}
                step={256}
                value={config.java.minRamMb}
                onChange={(event) =>
                  updateSection("java", { minRamMb: Number(event.target.value) || 512 })
                }
                aria-label="Start-RAM in MB"
              />
              <span className="unit">MB</span>
            </div>
          </SettingRow>

        </section>

        <details className="card settings-section settings-fold">
          <summary className="panel-head">
            <span className="panel-head__icon">
              <Coffee size={14} />
            </span>
            <h2>Java</h2>
            <span className="panel-hint">
              Automatisch
              <ChevronDown size={13} className="fold-chevron" />
            </span>
          </summary>

          <SettingRow
            label="Java automatisch"
            description="Der Launcher sucht JAVA_HOME, PATH und die üblichen Installationsordner. Fehlt eine passende Version, lädt er beim Start Mojangs Runtime – eine manuelle Pfadeingabe ist nicht nötig."
            stacked
          >
            <div className="java-auto">
              <div className="java-auto__status">
                <ScanSearch size={14} />
                <span>
                  {system?.java
                    ? "Java gefunden"
                    : detecting
                      ? "Suche läuft…"
                      : "Noch nicht gefunden"}
                </span>
                {system?.java?.version ? (
                  <em className="java-auto__version">Java {system.java.version}</em>
                ) : null}
              </div>
              <code className="java-auto__path">
                {system?.java?.path ?? "Automatische Suche aktiv"}
              </code>
              <div className="java-auto__foot">
                <span>
                  {system?.java
                    ? `${system.java.vendor ?? "Java"} · Quelle: ${system.java.source}`
                    : "Wird beim Start und auf Wunsch erneut gesucht."}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<ScanSearch size={14} />}
                  loading={detecting}
                  onClick={() => void detectJava()}
                >
                  Automatisch suchen
                </Button>
              </div>
            </div>
          </SettingRow>
        </details>

        <details className="card settings-section settings-fold">
          <summary className="panel-head">
            <span className="panel-head__icon">
              <Settings2 size={14} />
            </span>
            <h2>JVM-Argumente</h2>
            <span className="panel-hint">
              Optional
              <ChevronDown size={13} className="fold-chevron" />
            </span>
          </summary>

          <SettingRow
            label="Zusätzliche JVM-Argumente"
            description="Durch Leerzeichen getrennt, z. B. -XX:+UseG1GC"
            stacked
          >
            <input
              className="text-input"
              value={config.java.extraJvmArgs}
              placeholder="-XX:+UseG1GC -XX:+UnlockExperimentalVMOptions"
              onChange={(event) =>
                updateSection("java", { extraJvmArgs: event.target.value })
              }
              spellCheck={false}
            />
          </SettingRow>
        </details>
        </>
      ) : null}

      {tab === "game" ? (
        <section className="card settings-section">
          <header className="panel-head">
            <span className="panel-head__icon">
              <Gamepad2 size={14} />
            </span>
            <h2>Spiel</h2>
            <span className="panel-hint">Fenster & Verzeichnis</span>
          </header>

          <p className="panel-note">
            Minecraft-Version und Mod-Profil wählst du im Tab „Instanzen“ und auf
            „Spielen“ über den Pfeil über dem PLAY-Button.
          </p>

          <SettingRow label="Auflösung" description="Fenstergröße des Spiels.">
            <div className="resolution">
              <input
                type="number"
                className="text-input text-input--number"
                value={config.game.width}
                min={320}
                max={7680}
                onChange={(event) =>
                  updateSection("game", { width: Number(event.target.value) || 1280 })
                }
                aria-label="Breite"
              />
              <span className="unit">×</span>
              <input
                type="number"
                className="text-input text-input--number"
                value={config.game.height}
                min={240}
                max={4320}
                onChange={(event) =>
                  updateSection("game", { height: Number(event.target.value) || 720 })
                }
                aria-label="Höhe"
              />
            </div>
          </SettingRow>

          <SettingRow label="Vollbild" description="Startet Minecraft im Vollbildmodus.">
            <Toggle
              label="Vollbild"
              checked={config.game.fullscreen}
              onChange={(next) => updateSection("game", { fullscreen: next })}
            />
          </SettingRow>

          <SettingRow
            label="Spielverzeichnis"
            description={`Basisordner für Installationen. Leer = Standardordner (${system?.defaultGameDir ?? "~/.minecraft"}). Eigene Instanzen erhalten dort einen Unterordner.`}
            stacked
          >
            <div className="inline-controls">
              <FolderSearch size={15} className="inline-icon" />
              <input
                className="text-input"
                value={config.game.directory ?? ""}
                placeholder={system?.defaultGameDir ?? "%APPDATA%\\.minecraft"}
                onChange={(event) =>
                  updateSection("game", { directory: event.target.value || null })
                }
                spellCheck={false}
              />
            </div>
          </SettingRow>
        </section>
      ) : null}

      {tab === "behavior" ? (
        <>
          <section className="card settings-section">
            <header className="panel-head">
              <span className="panel-head__icon">
                <Rocket size={14} />
              </span>
              <h2>Starten</h2>
              <span className="panel-hint">Beim Spielstart</span>
            </header>
            <SettingRow label="Launcher schließen" description="Beendet den Launcher nach dem Spielstart.">
              <Toggle
                label="Launcher schließen"
                checked={config.launch.closeLauncher}
                onChange={(next) => updateSection("launch", { closeLauncher: next })}
              />
            </SettingRow>
            <SettingRow label="Bei Fehlern geöffnet bleiben" description="Zeigt die Fehlermeldung im Launcher.">
              <Toggle
                label="Bei Fehlern geöffnet bleiben"
                checked={config.launch.keepOpenOnError}
                onChange={(next) => updateSection("launch", { keepOpenOnError: next })}
              />
            </SettingRow>
            <SettingRow label="Konsolenfenster anzeigen" description="Startet Java mit sichtbarer Konsole.">
              <Toggle
                label="Konsolenfenster"
                checked={config.launch.showConsole}
                onChange={(next) => updateSection("launch", { showConsole: next })}
              />
            </SettingRow>
          </section>

          <section className="card settings-section">
            <header className="panel-head">
              <span className="panel-head__icon">
                <DownloadCloud size={14} />
              </span>
              <h2>Updates</h2>
              <span className="panel-hint">Launcher</span>
            </header>
            <SettingRow label="Automatisch aktualisieren" description="Installiert beim Start neue Launcher-Versionen.">
              <Toggle
                label="Automatische Updates"
                checked={config.launch.autoUpdate}
                onChange={(next) => updateSection("launch", { autoUpdate: next })}
              />
            </SettingRow>
            <SettingRow label="Launcher-Version">
              <span className="version-chip">v{system?.appVersion ?? "—"}</span>
            </SettingRow>

            <SettingRow
              label="Nach Updates suchen"
              description="Vergleicht Launcher und Mod mit der OctoClient-API. Beides lässt sich direkt hier herunterladen und installieren."
              stacked
            >
              <div className="update-check">
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<RefreshCw size={13} />}
                  loading={checkingUpdates}
                  onClick={() => void checkUpdates()}
                >
                  Jetzt prüfen
                </Button>
                {updates ? (
                  <div className="update-check__result" role="status">
                    <span>
                      Launcher:{" "}
                      {updates.launcher.hasUpdate
                        ? `Version ${updates.launcher.latest} verfügbar`
                        : `aktuell (v${system?.appVersion ?? "—"})`}
                    </span>
                    {updates.modRelease.latest ? (
                      <span>
                        Mod:{" "}
                        {updates.modRelease.hasUpdate
                          ? `Version ${updates.modRelease.latest} verfügbar`
                          : `aktuell (${updates.modRelease.latest})`}
                      </span>
                    ) : null}
                    {updates.modRelease.hasUpdate && updates.modRelease.download ? (
                      <div className="update-check__actions">
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={<DownloadCloud size={13} />}
                          loading={installingMod}
                          onClick={() => void installModUpdate()}
                        >
                          Mod installieren
                        </Button>
                      </div>
                    ) : null}
                    {updates.launcher.hasUpdate ? (
                      <div className="update-check__actions">
                        {updates.launcher.download ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            icon={<DownloadCloud size={13} />}
                            loading={installingUpdate}
                            onClick={() => void installUpdate()}
                          >
                            Herunterladen & installieren
                          </Button>
                        ) : null}
                        {updates.launcher.url ? (
                          <button
                            type="button"
                            className="update-check__link"
                            onClick={() => void openExternal(updates.launcher.url)}
                          >
                            Release öffnen
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                    {installingUpdate || installingMod ? (
                      <div className="update-progress" role="status">
                        <div className="update-progress__track">
                          <div
                            className="update-progress__bar"
                            style={{ width: `${updatePercent ?? 0}%` }}
                          />
                        </div>
                        <span>
                          {updatePercent !== null
                            ? `${updatePercent} % geladen`
                            : "Update wird vorbereitet …"}
                        </span>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </SettingRow>
          </section>

          <section className="card settings-section">
            <header className="panel-head">
              <span className="panel-head__icon">
                <MessagesSquare size={14} />
              </span>
              <h2>Discord RPC</h2>
              <span className="panel-hint">Discord IPC</span>
            </header>
            <SettingRow
              label="Discord App-ID"
              description="Application-ID deiner Discord-App (Developer Portal → Applications). Leer = Standard-App des Launchers."
              stacked
            >
              <input
                className="text-input"
                value={config.discord.appId ?? ""}
                placeholder="App-ID aus dem Discord Developer Portal"
                onChange={(event) =>
                  updateSection("discord", {
                    appId: event.target.value.trim() || null,
                  })
                }
                spellCheck={false}
              />
            </SettingRow>
            <SettingRow
              label="Verbindung testen"
              description="Prüft sofort, ob Discord läuft und die App-ID akzeptiert wird."
              stacked
            >
              <div className="update-check">
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<RefreshCw size={13} />}
                  loading={discordBusy}
                  onClick={() => void testDiscord()}
                >
                  Jetzt testen
                </Button>
                {discordStatus ? (
                  <span className="update-check__result" role="status">
                    {discordStatus.message}
                  </span>
                ) : null}
              </div>
            </SettingRow>
            <SettingRow label="Rich Presence" description="Zeigt den Launcher-Status in Discord.">
              <Toggle
                label="Discord Rich Presence"
                checked={config.discord.enabled}
                onChange={(next) => updateSection("discord", { enabled: next })}
              />
            </SettingRow>
            <SettingRow label="Server anzeigen" description="Teilt den aktuellen Server in der Presence.">
              <Toggle
                label="Server anzeigen"
                checked={config.discord.showServer}
                disabled={!config.discord.enabled}
                onChange={(next) => updateSection("discord", { showServer: next })}
              />
            </SettingRow>
            <p className="panel-note">
              Name in Discord = Name der Discord-App. Anlegen unter
              discord.com/developers/applications → „New Application“, als Name
              z. B. „OctoClient“ eintragen und die Application ID oben einfügen.
              Der Launcher verbindet sich per IPC und zeigt Instanz und
              Minecraft-Version; Assets musst du dafür nicht hochladen.
            </p>
          </section>
        </>
      ) : null}

      {tab === "appearance" ? (
        <>
          <section className="card settings-section">
            <header className="panel-head">
              <span className="panel-head__icon">
                <Palette size={14} />
              </span>
              <h2>Liquid Glass</h2>
              <span className="panel-hint">Theme anpassen</span>
            </header>

            <SettingRow
              label="Eckenradius"
              description="0 px = eckig, 28 px = stark gerundet. Gilt für Panels, Buttons und Eingaben."
            >
              <div className="radius-control">
                <span className="radius-control__edge">Eckig</span>
                <input
                  type="range"
                  min={0}
                  max={28}
                  step={1}
                  value={config.appearance.cornerRadius}
                  onChange={(event) =>
                    updateSection("appearance", { cornerRadius: Number(event.target.value) })
                  }
                  aria-label="Eckenradius in Pixeln"
                />
                <span className="radius-value">{config.appearance.cornerRadius} px</span>
              </div>
            </SettingRow>

            <SettingRow
              label="Mainfarbe"
              description="Akzent für Buttons, Fokus, Highlights und den Aurora-Hintergrund."
            >
              <div className="accent-picker">
                {ACCENT_PRESETS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    className={["accent-swatch", config.appearance.accent === color ? "accent-swatch--active" : ""].filter(Boolean).join(" ")}
                    style={{ background: color }}
                    onClick={() => updateSection("appearance", { accent: color })}
                    aria-label={`Akzent ${color}`}
                  />
                ))}
                <input
                  type="color"
                  value={config.appearance.accent}
                  onChange={(event) =>
                    updateSection("appearance", { accent: event.target.value })
                  }
                  className="accent-input"
                  aria-label="Eigene Akzentfarbe"
                />
              </div>
            </SettingRow>

            <SettingRow
              label="Hintergrundfarbe"
              description="Grundton hinter den Glasflächen und im Sternenhimmel."
            >
              <div className="accent-picker">
                {BACKGROUND_PRESETS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    className={["accent-swatch", config.appearance.backgroundColor === color ? "accent-swatch--active" : ""].filter(Boolean).join(" ")}
                    style={{ background: color }}
                    onClick={() => updateSection("appearance", { backgroundColor: color })}
                    aria-label={`Hintergrund ${color}`}
                  />
                ))}
                <input
                  type="color"
                  value={config.appearance.backgroundColor}
                  onChange={(event) =>
                    updateSection("appearance", { backgroundColor: event.target.value })
                  }
                  aria-label="Eigene Hintergrundfarbe"
                />
              </div>
            </SettingRow>

            <SettingRow
              label="Kachel-Farbe"
              description="Färbt alle Karten, Instanz-Kacheln, Skins und Cosmetics auf einmal."
            >
              <div className="accent-picker">
                {ACCENT_PRESETS.map((color) => (
                  <button
                    key={`tile-${color}`}
                    type="button"
                    className={[
                      "accent-swatch",
                      config.appearance.tileTint === color ? "accent-swatch--active" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    style={{ background: color }}
                    onClick={() => updateSection("appearance", { tileTint: color })}
                    aria-label={`Kachelfarbe ${color}`}
                  />
                ))}
                <input
                  type="color"
                  value={config.appearance.tileTint}
                  onChange={(event) =>
                    updateSection("appearance", { tileTint: event.target.value })
                  }
                  className="accent-input"
                  aria-label="Eigene Kachelfarbe"
                />
              </div>
            </SettingRow>

            <SettingRow
              label="Kachel-Deckkraft"
              description="0 % = Kacheln verschwinden komplett, 100 % = volle Deckkraft und Farbe."
            >
              <div className="radius-control">
                <span className="radius-control__edge">Aus</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={config.appearance.tileOpacity}
                  onChange={(event) =>
                    updateSection("appearance", { tileOpacity: Number(event.target.value) })
                  }
                  aria-label="Kachel-Deckkraft in Prozent"
                />
                <span className="radius-value">{config.appearance.tileOpacity} %</span>
              </div>
            </SettingRow>

            <SettingRow
              label="Schriftfarbe"
              description="Gilt für Titel, Beschriftungen, Hinweise, Werte und Eingaben im ganzen Launcher."
            >
              <div className="accent-picker">
                {TEXT_PRESETS.map((color) => (
                  <button
                    key={`text-${color}`}
                    type="button"
                    className={[
                      "accent-swatch",
                      config.appearance.textColor === color ? "accent-swatch--active" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    style={{ background: color }}
                    onClick={() => updateSection("appearance", { textColor: color })}
                    aria-label={`Schriftfarbe ${color}`}
                  />
                ))}
                <input
                  type="color"
                  value={config.appearance.textColor ?? "#f3f8ff"}
                  onChange={(event) =>
                    updateSection("appearance", { textColor: event.target.value })
                  }
                  className="accent-input"
                  aria-label="Eigene Schriftfarbe"
                />
              </div>
            </SettingRow>

            <SettingRow
              label="Schrift"
              description="Schriftart für Titel, Beschriftungen und alle Eingaben."
            >
              <div className="font-picker">
                {FONTS.map((font) => (
                  <button
                    key={font.id}
                    type="button"
                    className={[
                      "font-option",
                      config.appearance.fontFamily === font.id ? "font-option--active" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    style={{ fontFamily: font.stack }}
                    onClick={() => updateSection("appearance", { fontFamily: font.id })}
                    aria-pressed={config.appearance.fontFamily === font.id}
                  >
                    {font.label}
                  </button>
                ))}
              </div>
            </SettingRow>
          </section>

          <section className="card settings-section">
            <header className="panel-head">
              <span className="panel-head__icon">
                <ImageIcon size={14} />
              </span>
              <h2>Hintergrund</h2>
              <span className="panel-hint">Sternenhimmel, Aurora oder eigenes Bild</span>
            </header>

            <SettingRow label="Hintergrundart" description="Was hinter den Glasflächen liegt.">
              <Segmented<BackgroundMode>
                ariaLabel="Hintergrundart"
                value={config.appearance.backgroundMode}
                options={[
                  { value: "stars", label: "Sterne" },
                  { value: "aurora", label: "Aurora" },
                  { value: "solid", label: "Einfarbig" },
                  { value: "image", label: "Bild" },
                ]}
                onChange={(value) => {
                  if (value === "image" && !config.appearance.backgroundImage) {
                    pushToast("info", "Wähle zuerst ein Hintergrundbild aus.");
                    return;
                  }
                  updateSection("appearance", { backgroundMode: value });
                }}
              />
            </SettingRow>

            <SettingRow
              label="Eigenes Hintergrundbild"
              description="PNG, JPG, WebP oder GIF. Bilder werden verkleinert, animierte GIFs bleiben animiert (max. 4 MB)."
            >
              <div className="bg-controls">
                <label className="btn btn--sm btn--secondary bg-upload">
                  <ImagePlus size={14} />
                  {bgBusy ? "Wird geladen…" : "Bild wählen"}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    hidden
                    disabled={bgBusy}
                    onChange={handleBackgroundFile}
                  />
                </label>
                {config.appearance.backgroundImage ? (
                  <button
                    type="button"
                    className="btn btn--sm btn--ghost"
                    onClick={clearBackgroundImage}
                  >
                    <Trash2 size={13} /> Entfernen
                  </button>
                ) : null}
              </div>
            </SettingRow>

            {config.appearance.backgroundImage ? (
              <div
                className="bg-preview"
                style={{ backgroundImage: `url(${config.appearance.backgroundImage})` }}
              >
                <span className="bg-preview__tag">Eigenes Bild</span>
              </div>
            ) : null}

            <p className="panel-note">
              Sterne nutzt den animierten Sternenhimmel. Aurora erzeugt weiche Farbwolken aus
              Main- und Hintergrundfarbe, Einfarbig nur den Grundton. Eigene Bilder werden
              maximal 1920 px groß gespeichert und mit den Glasflächen abgedunkelt.
            </p>
          </section>

          <section className="card settings-section">
            <header className="panel-head">
              <span className="panel-head__icon">
                <LayoutGrid size={14} />
              </span>
              <h2>Widgets</h2>
              <span className="panel-hint">Spielen-Seite</span>
            </header>

            <p className="panel-note">
              Gilt für alle Widgets, die du auf der Spielen-Seite über „Anpassen“ ablegst.
              Jedes Widget lässt sich dort jederzeit mit dem X entfernen.
            </p>

            <SettingRow
              label="Widget-Farbe"
              description="Akzent für Symbole, Kopfzeile, Hover und den Start-Knopf im Instanzen-Widget."
            >
              <div className="accent-picker">
                {ACCENT_PRESETS.map((color) => (
                  <button
                    key={`wg-accent-${color}`}
                    type="button"
                    className={[
                      "accent-swatch",
                      widgetStyle.accent === color ? "accent-swatch--active" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    style={{ background: color }}
                    onClick={() => updateSection("playWidgetStyle", { accent: color })}
                    aria-label={`Widget-Farbe ${color}`}
                  />
                ))}
                <input
                  type="color"
                  value={widgetStyle.accent}
                  onChange={(event) =>
                    updateSection("playWidgetStyle", { accent: event.target.value })
                  }
                  className="accent-input"
                  aria-label="Eigene Widget-Farbe"
                />
              </div>
            </SettingRow>

            <SettingRow
              label="Widget-Hintergrund"
              description="Grundton der Widget-Flächen; die Deckkraft darunter mischt ihn weich über die Bühne."
            >
              <div className="accent-picker">
                {BACKGROUND_PRESETS.map((color) => (
                  <button
                    key={`wg-bg-${color}`}
                    type="button"
                    className={[
                      "accent-swatch",
                      widgetStyle.background === color ? "accent-swatch--active" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    style={{ background: color }}
                    onClick={() => updateSection("playWidgetStyle", { background: color })}
                    aria-label={`Widget-Hintergrund ${color}`}
                  />
                ))}
                <input
                  type="color"
                  value={widgetStyle.background}
                  onChange={(event) =>
                    updateSection("playWidgetStyle", { background: event.target.value })
                  }
                  className="accent-input"
                  aria-label="Eigener Widget-Hintergrund"
                />
              </div>
            </SettingRow>

            <SettingRow
              label="Deckkraft"
              description="20 % = fast durchsichtig, 100 % = volle Farbe."
            >
              <div className="radius-control">
                <span className="radius-control__edge">Transparent</span>
                <input
                  type="range"
                  min={20}
                  max={100}
                  step={1}
                  value={widgetStyle.opacity}
                  onChange={(event) =>
                    updateSection("playWidgetStyle", { opacity: Number(event.target.value) })
                  }
                  aria-label="Widget-Deckkraft in Prozent"
                />
                <span className="radius-value">{widgetStyle.opacity} %</span>
              </div>
            </SettingRow>

            <SettingRow
              label="Widget-Schriftfarbe"
              description="Text in den Widgets; Hinweise und Werte werden daraus abgestuft."
            >
              <div className="accent-picker">
                {TEXT_PRESETS.map((color) => (
                  <button
                    key={`wg-text-${color}`}
                    type="button"
                    className={[
                      "accent-swatch",
                      widgetStyle.textColor === color ? "accent-swatch--active" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    style={{ background: color }}
                    onClick={() => updateSection("playWidgetStyle", { textColor: color })}
                    aria-label={`Widget-Schriftfarbe ${color}`}
                  />
                ))}
                <input
                  type="color"
                  value={widgetStyle.textColor}
                  onChange={(event) =>
                    updateSection("playWidgetStyle", { textColor: event.target.value })
                  }
                  className="accent-input"
                  aria-label="Eigene Widget-Schriftfarbe"
                />
              </div>
            </SettingRow>

            <SettingRow
              label="Widget-Schrift"
              description="Schriftart nur für die Widgets – der Rest des Launchers bleibt, wie er ist."
            >
              <div className="font-picker">
                {FONTS.map((font) => (
                  <button
                    key={`wg-font-${font.id}`}
                    type="button"
                    className={[
                      "font-option",
                      widgetStyle.fontFamily === font.id ? "font-option--active" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    style={{ fontFamily: font.stack }}
                    onClick={() => updateSection("playWidgetStyle", { fontFamily: font.id })}
                    aria-pressed={widgetStyle.fontFamily === font.id}
                  >
                    {font.label}
                  </button>
                ))}
              </div>
            </SettingRow>

            <SettingRow label="Schriftgröße" description="10 px = kompakt, 18 px = groß.">
              <div className="radius-control">
                <span className="radius-control__edge">Klein</span>
                <input
                  type="range"
                  min={10}
                  max={18}
                  step={1}
                  value={widgetStyle.fontSize}
                  onChange={(event) =>
                    updateSection("playWidgetStyle", { fontSize: Number(event.target.value) })
                  }
                  aria-label="Widget-Schriftgröße in Pixeln"
                />
                <span className="radius-value">{widgetStyle.fontSize} px</span>
              </div>
            </SettingRow>

            <SettingRow label="Eckenradius" description="0 px = eckig, 28 px = stark gerundet.">
              <div className="radius-control">
                <span className="radius-control__edge">Eckig</span>
                <input
                  type="range"
                  min={0}
                  max={28}
                  step={1}
                  value={widgetStyle.cornerRadius}
                  onChange={(event) =>
                    updateSection("playWidgetStyle", {
                      cornerRadius: Number(event.target.value),
                    })
                  }
                  aria-label="Widget-Eckenradius in Pixeln"
                />
                <span className="radius-value">{widgetStyle.cornerRadius} px</span>
              </div>
            </SettingRow>

            <div className="widget-preview" style={widgetPreviewVars}>
              <section className="play-widget" style={{ left: 14, top: 14 }}>
                <header className="play-widget__head">
                  <Users size={13} />
                  <span>Freunde</span>
                </header>
                <div className="play-widget__body">
                  <div className="play-widget__row">
                    <span className="play-widget__dot play-widget__dot--online" />
                    <span className="play-widget__name">Alex</span>
                    <span className="play-widget__meta">online</span>
                  </div>
                  <div className="play-widget__row">
                    <span className="play-widget__dot play-widget__dot--ingame" />
                    <span className="play-widget__name">Max</span>
                    <span className="play-widget__meta">im Spiel</span>
                  </div>
                  <div className="play-widget__row">
                    <span className="play-widget__dot play-widget__dot--away" />
                    <span className="play-widget__name">Kim</span>
                    <span className="play-widget__meta">2 neu</span>
                  </div>
                </div>
              </section>
              <span className="widget-preview__tag">Vorschau</span>
            </div>
          </section>

          <section className="card settings-section">
            <header className="panel-head">
              <span className="panel-head__icon">
                <Gauge size={14} />
              </span>
              <h2>Performance</h2>
              <span className="panel-hint">Galaxy & 3D</span>
            </header>

            <SettingRow label="Animationen" description="Steuert Sterne, Sternschnuppen und Parallaxe.">
              <Segmented<PerformanceMode>
                ariaLabel="Performance-Stufe"
                value={config.appearance.performance}
                options={[
                  { value: "high", label: "Hoch" },
                  { value: "balanced", label: "Ausgewogen" },
                  { value: "low", label: "Niedrig" },
                ]}
                onChange={(value) => updateSection("appearance", { performance: value })}
              />
            </SettingRow>

            <SettingRow label="Bewegung reduzieren" description="Statischer Hintergrund, keine Idle-Animation.">
              <Toggle
                label="Bewegung reduzieren"
                checked={config.appearance.reduceMotion}
                onChange={(next) => updateSection("appearance", { reduceMotion: next })}
              />
            </SettingRow>

            <SettingRow label="Partikel" description="Sternschnuppen und Funkeln.">
              <Toggle
                label="Partikel"
                checked={config.appearance.showParticles}
                disabled={config.appearance.reduceMotion}
                onChange={(next) => updateSection("appearance", { showParticles: next })}
              />
            </SettingRow>

            <p className="panel-note">
              Niedrig = statisches Bild, 1× Pixelverhältnis und 30 FPS für die 3D-Bühne.
              Ideal für schwächere Systeme oder Akkubetrieb.
            </p>
          </section>

          <section className="card settings-section">
            <header className="panel-head">
              <span className="panel-head__icon">
                <Volume2 size={14} />
              </span>
              <h2>Klang</h2>
              <span className="panel-hint">Klicks & Schalter</span>
            </header>

            <SettingRow
              label="Klick-Töne"
              description="Kurze, leise Töne beim Anklicken von Buttons, Tabs und Schaltern. Wird sofort übernommen und gespeichert."
            >
              <Toggle
                label="Klick-Töne"
                checked={config.appearance.sounds}
                onChange={(next) => {
                  setInterfaceSoundsEnabled(next);
                  updateSection("appearance", { sounds: next });
                  // Einschalten ist selbst noch stumm, deshalb hier ein Ton.
                  if (next) playInterfaceSound("click");
                }}
              />
            </SettingRow>

            <p className="panel-note">
              Die Töne erzeugt der Launcher selbst, es werden keine Audiodateien geladen.
              Beim Ausschalten ist er sofort still.
            </p>
          </section>
        </>
      ) : null}

      {tab === "system" ? (
        <>
          <section className="card settings-section">
            <header className="panel-head">
              <span className="panel-head__icon">
                <AppWindow size={14} />
              </span>
              <h2>Fenster & System</h2>
            </header>
            <SettingRow label="Minimiert starten" description="Startet nur im Taskleisten-Bereich.">
              <Toggle
                label="Minimiert starten"
                checked={config.system.startMinimized}
                onChange={(next) => updateSection("system", { startMinimized: next })}
              />
            </SettingRow>
            <SettingRow label="Immer im Vordergrund" description="Fenster bleibt über anderen Anwendungen.">
              <Toggle
                label="Immer im Vordergrund"
                checked={config.system.alwaysOnTop}
                onChange={(next) => updateSection("system", { alwaysOnTop: next })}
              />
            </SettingRow>
            <SettingRow label="Konfigurationsdatei" description="Wird beim Start geladen." stacked>
              <code className="path-box">{system?.configFile ?? "…"}</code>
            </SettingRow>
          </section>

          <section className="card settings-section">
            <header className="panel-head">
              <span className="panel-head__icon">
                <MonitorCog size={14} />
              </span>
              <h2>System</h2>
            </header>
            <dl className="system-grid">
              <div>
                <dt>Betriebssystem</dt>
                <dd>{system ? `${system.os} · ${system.arch}` : "…"}</dd>
              </div>
              <div>
                <dt>Arbeitsspeicher</dt>
                <dd>{formatMemory(system?.totalMemoryMb ?? 0)}</dd>
              </div>
              <div>
                <dt>Java</dt>
                <dd>{system?.java ? `${system.java.version} (${system.java.vendor})` : "nicht erkannt"}</dd>
              </div>
              <div>
                <dt>Installierte Versionen</dt>
                <dd>{system?.installedVersions.length ?? 0}</dd>
              </div>
              <div>
                <dt>Spielverzeichnis</dt>
                <dd className="mono">{system?.gameDir ?? "…"}</dd>
              </div>
              <div>
                <dt>Launcher</dt>
                <dd>OctoClient {system?.appVersion ?? "0.1.0"}</dd>
              </div>
            </dl>

            <div className="danger-zone">
              <div>
                <span className="danger-zone__title">Konfiguration zurücksetzen</span>
                <span className="danger-zone__hint">
                  Setzt alle Einstellungen auf Standardwerte. Freunde und Konto bleiben erhalten.
                </span>
              </div>
              <Button
                variant="danger"
                icon={<RotateCcw size={14} />}
                onClick={() => setResetScope("all")}
              >
                Zurücksetzen
              </Button>
            </div>
          </section>
        </>
      ) : null}
        </div>
      </div>

      <Modal
        open={resetScope !== null}
        onClose={() => setResetScope(null)}
        title={resetScope === "all" ? "Einstellungen zurücksetzen?" : "Bereich zurücksetzen?"}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setResetScope(null)}>
              Abbrechen
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                const scope = resetScope;
                setResetScope(null);
                if (scope === "all") void resetConfig();
                else resetTab();
              }}
            >
              Zurücksetzen
            </Button>
          </>
        }
      >
        <p className="modal-text">
          {resetScope === "all"
            ? "Java-Pfad, RAM, Auflösung, Startverhalten und Darstellung werden auf die Standardwerte gesetzt. Deine Freundesliste und die Microsoft-Sitzung bleiben unberührt."
            : `Alle Einstellungen im Bereich „${TABS.find((entry) => entry.id === tab)?.label ?? ""}“ werden auf die Standardwerte gesetzt.`}
        </p>
      </Modal>
    </div>
  );
}
