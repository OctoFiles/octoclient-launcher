import {
  Check,
  Download,
  FileText,
  FolderOpen,
  Image,
  Layers,
  Package,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Server,
  Settings2,
  Sparkles,
  Square,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { useState } from "react";

import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { MOD_LOADERS, findLoader } from "../../data/versions";
import { errorMessage, invoke, isDesktop } from "../../lib/bridge";
import {
  activateInstance,
  activeInstance,
  createInstance,
  favoriteInstances,
  listInstances,
  nextInstanceName,
  removeInstance,
  toggleInstanceFavorite,
  updateInstance,
  type InstanceDraft,
} from "../../lib/instances";
import type { Instance, LauncherConfig } from "../../lib/types";
import { useLauncher } from "../../state/LauncherProvider";
import { InstanceDetail } from "./InstanceDetail";
import "./instances.css";

type Editor =
  | { mode: "create" }
  | { mode: "edit"; instance: Instance };

/** One entry the export picker can include. */
interface PackExportOption {
  path: string;
  label: string;
  files: number;
  bytes: number;
  available: boolean;
}

interface PackExportResult {
  path: string;
  entries: number;
}

/** Result of a modpack import: a fresh instance plus its content snapshot. */
interface PackImportOutcome {
  imported: number;
  skipped: string[];
  instanceId: string;
  instanceName: string;
  config: LauncherConfig;
}

/** One icon per export entry, so the picker is readable at a glance. */
const EXPORT_ICONS: Record<string, typeof Package> = {
  mods: Package,
  config: Settings2,
  resourcepacks: Image,
  shaderpacks: Sparkles,
  "options.txt": FileText,
  "servers.dat": Server,
};

function formatPackSize(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

export function InstancesView() {
  const {
    config,
    system,
    versions,
    versionsSource,
    versionsLoading,
    refreshVersions,
    updateConfig,
    launch,
    launching,
    launchingInstanceId,
    runningInstances,
    cancelLaunch,
    stopInstance,
    pushToast,
  } = useLauncher();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [draft, setDraft] = useState<InstanceDraft>({
    name: "",
    version: versions[0]?.id ?? "1.21.10",
    modProfile: "vanilla",
  });
  const [pendingDelete, setPendingDelete] = useState<Instance | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [packBusy, setPackBusy] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportOptions, setExportOptions] = useState<PackExportOption[]>([]);
  const [exportSelected, setExportSelected] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState<PackExportResult | null>(null);
  const [revealing, setRevealing] = useState(false);

  const instances = listInstances(config);
  const active = activeInstance(config);
  const favorites = favoriteInstances(config);
  const installed = new Set((system?.installedVersions ?? []).map((entry) => entry.id));

  const versionOptions = (current: string) => {
    const options = versions.map((entry) => ({
      value: entry.id,
      label: entry.kind === "release" ? entry.id : `${entry.id} · Snapshot`,
    }));
    if (!options.some((option) => option.value === current)) {
      options.unshift({ value: current, label: `${current} · eigene` });
    }
    return options;
  };

  const startInstance = (instance: Instance) => {
    const next = activateInstance(config, instance.id);
    updateConfig(() => next);
    void launch({ instanceId: instance.id, config: next });
  };

  const openCreate = () => {
    setDraft({
      name: nextInstanceName(config),
      version: versions[0]?.id ?? active.version,
      modProfile: active.modProfile,
    });
    setEditor({ mode: "create" });
    void refreshVersions();
  };

  const openEdit = (instance: Instance) => {
    setDraft({
      name: instance.name,
      version: instance.version,
      modProfile: instance.modProfile,
    });
    setEditor({ mode: "edit", instance });
  };

  const save = () => {
    if (!editor) return;
    const clean: InstanceDraft = {
      name: draft.name.trim() || "Instanz",
      version: draft.version,
      modProfile: draft.modProfile,
    };
    const next =
      editor.mode === "create"
        ? createInstance(config, clean)
        : updateInstance(config, editor.instance.id, clean);
    updateConfig(() => next);
    setEditor(null);
    if (editor.mode === "create") {
      const created = listInstances(next).find(
        (entry) => !listInstances(config).some((old) => old.id === entry.id),
      );
      if (created) void addOctoClientMod(created.id, created.name, next);
    }
  };

  // A new instance gets the newest OctoClient mod jar right away, so it is in
  // the mods folder before the first start.
  const addOctoClientMod = async (
    instanceId: string,
    name: string,
    nextConfig?: LauncherConfig,
  ) => {
    if (!isDesktop) return;
    try {
      // The autosave is debounced; the backend needs the new instance now.
      if (nextConfig) await invoke<LauncherConfig>("save_config", { config: nextConfig });
      const note = await invoke<string | null>("ensure_instance_mod", { instanceId });
      if (note) pushToast("success", `OctoClient-Mod in „${name}“ hinzugefügt.`);
    } catch {
      /* the first start installs it later */
    }
  };

  // The picker hands over a path and Rust reads the file itself; a 500 MB pack
  // as base64 through the webview ran the renderer out of memory.
  const importPack = async () => {
    if (!isDesktop) {
      pushToast("info", "Pakete lassen sich nur in der Desktop-App importieren.");
      return;
    }
    let path: string | null = null;
    try {
      const picked = await openFileDialog({
        multiple: false,
        directory: false,
        title: "Modpack auswählen",
        filters: [
          {
            name: "Modpacks",
            extensions: ["mrpack", "noriskpack", "octopack", "zip"],
          },
        ],
      });
      path = typeof picked === "string" ? picked : null;
    } catch (error) {
      pushToast("error", errorMessage(error));
      return;
    }
    if (!path) return;
    setPackBusy(true);
    try {
      const outcome = await invoke<PackImportOutcome>("import_pack_path", { path });
      // The backend created the instance, so adopt its config wholesale.
      updateConfig(() => outcome.config);
      setDetailId(outcome.instanceId);
      void addOctoClientMod(outcome.instanceId, outcome.instanceName);
      pushToast(
        "success",
        `Instanz „${outcome.instanceName}“ erstellt · ${outcome.imported} Dateien${outcome.skipped.length ? `, ${outcome.skipped.length} übersprungen` : ""}.`,
      );
    } catch (error) {
      pushToast("error", errorMessage(error));
    } finally {
      setPackBusy(false);
    }
  };

  const openExport = async () => {
    if (!isDesktop) {
      pushToast("info", "Pakete lassen sich nur in der Desktop-App exportieren.");
      return;
    }
    setExportResult(null);
    setExportOpen(true);
    try {
      const options = await invoke<PackExportOption[]>("pack_export_options", {
        instanceId: active.id,
      });
      setExportOptions(options);
      setExportSelected(options.filter((option) => option.available).map((option) => option.path));
    } catch (error) {
      setExportOptions([]);
      setExportSelected([]);
      pushToast("error", errorMessage(error));
    }
  };

  const runExport = async () => {
    if (exportSelected.length === 0) return;
    setExporting(true);
    try {
      const result = await invoke<PackExportResult>("export_instance_pack", {
        instanceId: active.id,
        paths: exportSelected,
      });
      setExportResult(result);
      pushToast("success", `Pack exportiert: ${result.entries} Dateien.`);
    } catch (error) {
      pushToast("error", errorMessage(error));
    } finally {
      setExporting(false);
    }
  };

  const revealExport = async () => {
    if (!exportResult) return;
    setRevealing(true);
    try {
      await invoke<string>("reveal_export_file", { path: exportResult.path });
    } catch (error) {
      pushToast("error", errorMessage(error));
    } finally {
      setRevealing(false);
    }
  };

  return (
    <div className="view instances-view">
      <header className="view-head">
        <div>
          <span className="eyebrow">Spielprofile</span>
          <h1 className="view-title">Instanzen</h1>
        </div>
        <div className="instance-head-actions">
          <Button
            variant="secondary"
            icon={<Upload size={14} />}
            loading={packBusy}
            onClick={() => void importPack()}
          >
            Pack importieren
          </Button>
          <Button
            variant="secondary"
            icon={<Download size={14} />}
            loading={packBusy}
            onClick={() => void openExport()}
          >
            Export
          </Button>
          <Button variant="primary" icon={<Plus size={15} />} onClick={openCreate}>
            Neue Instanz
          </Button>
        </div>
      </header>

      <div className="instance-grid">
        {instances.map((instance) => {
          const isActive = instance.id === active.id;
          const loader = findLoader(instance.modProfile);
          const isInstalled = installed.has(instance.version);

          return (
            <article
              key={instance.id}
              className={["instance-card", isActive ? "instance-card--active" : ""]
                .filter(Boolean)
                .join(" ")}
              role="button"
              tabIndex={0}
              onClick={() => setDetailId(instance.id)}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  setDetailId(instance.id);
                }
              }}
              title="Öffnen: Mods, Resource Packs, Shader, Modpacks"
            >
              <header className="instance-card__head">
                <span className="instance-card__version">
                  <Layers size={12} /> {instance.version}
                </span>
                <button
                  type="button"
                  className={["instance-star", instance.favorite ? "instance-star--on" : ""]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={(event) => {
                    event.stopPropagation();
                    updateConfig((current) => toggleInstanceFavorite(current, instance.id));
                  }}
                  aria-pressed={instance.favorite}
                  disabled={isActive}
                  title={
                    isActive
                      ? "Die aktive Instanz bleibt Favorit"
                      : instance.favorite
                        ? "Aus Favoriten entfernen"
                        : "Zu Favoriten hinzufügen"
                  }
                >
                  <Star size={15} fill={instance.favorite ? "currentColor" : "none"} />
                </button>
              </header>

              <h2 className="instance-card__name">{instance.name}</h2>
              <p className="instance-card__meta">{loader.name}</p>

                              <div className="instance-card__tags">
                <span
                  className={["instance-tag", isInstalled ? "instance-tag--ok" : ""]
                    .filter(Boolean)
                    .join(" ")}
                >
                  {isInstalled ? "installiert" : "nicht installiert"}
                </span>
                {runningInstances.includes(instance.id) ? (
                  <span className="instance-tag instance-tag--running">läuft</span>
                ) : null}
                {instance.favorite ? (
                  <span className="instance-tag instance-tag--fav">Favorit</span>
                ) : null}
              </div>

              <footer
                className="instance-card__foot"
                onClick={(event) => event.stopPropagation()}
              >
                {isActive ? (
                  <span className="instance-active">
                    <Check size={13} /> Aktiv
                  </span>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      updateConfig((current) => activateInstance(current, instance.id))
                    }
                  >
                    Aktivieren
                  </Button>
                )}
                <div className="instance-card__actions">
                  {launching && launchingInstanceId === instance.id ? (
                    <button
                      type="button"
                      className="icon-btn instance-stop"
                      onClick={cancelLaunch}
                      aria-label={`${instance.name} abbrechen`}
                      title="Download und Start abbrechen"
                    >
                      <X size={14} />
                    </button>
                  ) : runningInstances.includes(instance.id) ? (
                    <button
                      type="button"
                      className="icon-btn instance-stop"
                      onClick={() => void stopInstance(instance.id)}
                      aria-label={`${instance.name} stoppen`}
                      title="Minecraft dieser Instanz beenden"
                    >
                      <Square size={13} fill="currentColor" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="icon-btn instance-play"
                      onClick={() => startInstance(instance)}
                      disabled={launching}
                      aria-label={`${instance.name} starten`}
                      title="Diese Instanz starten"
                    >
                      <Play size={14} fill="currentColor" />
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => openEdit(instance)}
                    aria-label={`${instance.name} bearbeiten`}
                  >
                    <Pencil size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setPendingDelete(instance)}
                    disabled={instances.length <= 1}
                    aria-label={`${instance.name} löschen`}
                    title={
                      instances.length <= 1
                        ? "Mindestens eine Instanz behalten"
                        : "Löschen"
                    }
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </footer>
            </article>
          );
        })}
      </div>

      <p className="instances-note">
        Jede Instanz lässt sich direkt über das Play-Symbol starten; sie wird dabei
        zur aktiven Instanz. {favorites.length} Favorit
        {favorites.length === 1 ? "" : "en"} erscheinen im Play-Switcher. Skin und Cape
        gelten launcherweit und bleiben im Tab „Skins“.
      </p>

      <Modal
        open={editor !== null}
        onClose={() => setEditor(null)}
        title={editor?.mode === "edit" ? "Instanz bearbeiten" : "Neue Instanz"}
        subtitle="Minecraft-Version und Loader"
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditor(null)}>
              Abbrechen
            </Button>
            <Button variant="primary" onClick={save}>
              Speichern
            </Button>
          </>
        }
      >
        <div className="instance-form">
          <label className="instance-field">
            <span>Name</span>
            <input
              className="text-input"
              value={draft.name}
              maxLength={48}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </label>

          <div className="instance-field">
            <div className="instance-field__head">
              <span>Minecraft-Version</span>
              <button
                type="button"
                className="link-btn instance-refresh"
                onClick={() => void refreshVersions(true)}
                disabled={versionsLoading}
              >
                <RefreshCw size={11} className={versionsLoading ? "instance-spin" : ""} />
                Neu laden
              </button>
            </div>
            <Select
              aria-label="Minecraft-Version"
              value={draft.version}
              options={versionOptions(draft.version)}
              onChange={(event) => setDraft({ ...draft, version: event.target.value })}
            />
            <span className="instance-field__hint">
              {versionsSource === "live"
                ? "Live von Mojang"
                : versionsSource === "cached"
                  ? "Mojang-Cache"
                  : "Browser-Vorschau"}{" "}
              · neueste Release: {versions[0]?.id ?? "—"}
            </span>
          </div>

          <label className="instance-field">
            <span>Mod-Profil</span>
            <Select
              aria-label="Mod-Profil"
              value={draft.modProfile}
              options={MOD_LOADERS.map((entry) => ({
                value: entry.id,
                label: entry.name,
              }))}
              onChange={(event) => setDraft({ ...draft, modProfile: event.target.value })}
            />
          </label>
        </div>
      </Modal>

      <Modal
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title="Instanz löschen?"
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setPendingDelete(null)}>
              Abbrechen
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (pendingDelete) {
                  if (detailId === pendingDelete.id) setDetailId(null);
                  updateConfig((current) => removeInstance(current, pendingDelete.id));
                }
                setPendingDelete(null);
              }}
            >
              Löschen
            </Button>
          </>
        }
      >
        <p className="modal-text">
          „{pendingDelete?.name}“ wird entfernt. Falls sie aktiv war, übernimmt die erste
          verbleibende Instanz. Skin, Cape und Einstellungen bleiben unverändert.
        </p>
      </Modal>

      <Modal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        title="Pack exportieren"
        subtitle={`${active.name} · ${active.version}`}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setExportOpen(false)}>
              Schließen
            </Button>
            <Button
              variant="primary"
              loading={exporting}
              disabled={exportSelected.length === 0}
              onClick={() => void runExport()}
            >
              Exportieren
            </Button>
          </>
        }
      >
        <div className="instance-form">
          <p className="instance-field__hint">
            Wähle, was in die Datei kommt. Der Export entsteht als .mrpack und lässt
            sich in Modrinth, Prism, MultiMC, ATLauncher und NoRisk importieren;
            nicht ausgewählte Ordner bleiben draußen.
          </p>
          <ul className="pack-export-list">
            {exportOptions.map((option) => {
              const checked = exportSelected.includes(option.path);
              return (
                <li key={option.path} className="pack-export-row">
                  <label>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!option.available}
                      onChange={(event) =>
                        setExportSelected((current) =>
                          event.target.checked
                            ? [...current, option.path]
                            : current.filter((entry) => entry !== option.path),
                        )
                      }
                    />
                    {(() => {
                      const Icon = EXPORT_ICONS[option.path] ?? Package;
                      return <Icon size={13} className="pack-export-row__icon" />;
                    })()}
                    <span className="pack-export-row__label">{option.label}</span>
                    <span className="pack-export-row__meta">
                      {option.available
                        ? `${option.files} Datei${option.files === 1 ? "" : "en"} · ${formatPackSize(option.bytes)}`
                        : "nicht vorhanden"}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          {exportOptions.length === 0 ? (
            <p className="detail-empty">Keine exportierbaren Inhalte gefunden.</p>
          ) : null}
          {exportResult ? (
            <div className="pack-export-result" role="status">
              <strong>Export fertig · {exportResult.entries} Dateien</strong>
              <code className="path-box">{exportResult.path}</code>
              <Button
                size="sm"
                variant="secondary"
                icon={<FolderOpen size={14} />}
                loading={revealing}
                onClick={() => void revealExport()}
              >
                Ordner öffnen
              </Button>
            </div>
          ) : null}
        </div>
      </Modal>

      {detailId ? (
        <InstanceDetail instanceId={detailId} onClose={() => setDetailId(null)} />
      ) : null}
    </div>
  );
}
