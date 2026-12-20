import {
  Boxes,
  Check,
  ChevronDown,
  FolderOpen,
  Image,
  LayoutGrid,
  Package,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";

import { Button } from "../../components/ui/Button";
import { Select } from "../../components/ui/Select";
import { Toggle } from "../../components/ui/Toggle";
import { MOD_LOADERS, findLoader } from "../../data/versions";
import { errorMessage, invoke, isDesktop } from "../../lib/bridge";
import {
  activateInstance,
  activeInstance,
  listInstances,
  updateInstance,
} from "../../lib/instances";
import type {
  ContentEntry,
  ContentSnapshot,
  CurseForgeFile,
  FabricLoaderVersion,
  InstanceImportOutcome,
  InstanceInfo,
  InstalledPack,
  ModrinthHit,
  ModrinthSearch,
  ModpackResult,
  ModVersionOption,
} from "../../lib/types";
import { useLauncher } from "../../state/LauncherProvider";

type TabId = "overview" | "mods" | "resourcepacks" | "shader" | "modpacks";

const TABS: Array<{ id: TabId; label: string; icon: typeof Package }> = [
  { id: "overview", label: "Übersicht", icon: LayoutGrid },
  { id: "mods", label: "Mods", icon: Package },
  { id: "resourcepacks", label: "Resource Packs", icon: Image },
  { id: "shader", label: "Shader", icon: Sparkles },
  { id: "modpacks", label: "Modpacks", icon: Boxes },
];

const KIND_BY_TAB: Record<
  Exclude<TabId, "overview">,
  "mod" | "resourcepack" | "shader" | "modpack"
> = {
  mods: "mod",
  resourcepacks: "resourcepack",
  shader: "shader",
  modpacks: "modpack",
};

const SEARCH_TITLE: Record<Exclude<TabId, "overview">, string> = {
  mods: "Mods",
  resourcepacks: "Resource Packs",
  shader: "Shader",
  modpacks: "Modpacks",
};

const PANEL_TITLE: Record<Exclude<TabId, "overview">, string> = {
  mods: "Mod-Verwaltung",
  resourcepacks: "Resource Packs",
  shader: "Shader",
  modpacks: "Modpacks",
};

const ADD_LABEL: Record<Exclude<TabId, "overview">, string> = {
  mods: "Mod hinzufügen",
  resourcepacks: "Pack hinzufügen",
  shader: "Shader hinzufügen",
  modpacks: "Modpack suchen",
};

const FILTER_OPTIONS = [
  { value: "all", label: "Alle" },
  { value: "on", label: "Aktiviert" },
  { value: "off", label: "Deaktiviert" },
];

const downloads = new Intl.NumberFormat("de-DE", {
  notation: "compact",
  maximumFractionDigits: 1,
});

function formatBytes(bytes: number): string {
  if (!bytes) return "";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function Thumb({ iconUrl }: { iconUrl: string | null }) {
  if (iconUrl) {
    return <img className="content-thumb" src={iconUrl} alt="" loading="lazy" />;
  }
  return (
    <span className="content-thumb content-thumb--fallback">
      <Package size={15} />
    </span>
  );
}

export function InstanceDetail({
  instanceId,
  onClose,
}: {
  instanceId: string;
  onClose: () => void;
}) {
  const {
    config,
    system,
    versions,
    launching,
    runningInstances,
    updateConfig,
    launch,
    stopInstance,
    pushToast,
  } = useLauncher();
  const instance = listInstances(config).find((entry) => entry.id === instanceId);
  const active = activeInstance(config);

  // The window opens on the mod list, like the design it follows.
  const [tab, setTab] = useState<TabId>("mods");
  const [info, setInfo] = useState<InstanceInfo | null>(null);
  const [snapshot, setSnapshot] = useState<ContentSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ModrinthSearch | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [searchNonce, setSearchNonce] = useState(0);
  const [dragActive, setDragActive] = useState(false);
  // The installed list starts folded, so the online selection comes first.
  const [installedOpen, setInstalledOpen] = useState(false);
  // One online source at a time: Modrinth or CurseForge.
  const [source, setSource] = useState<"modrinth" | "curseforge">("modrinth");
  // Quick list filter: everything, only active files or only parked ones.
  const [filter, setFilter] = useState<"all" | "on" | "off">("all");
  // "Add" above the list puts the cursor into the search field.
  const searchRef = useRef<HTMLInputElement>(null);
  // One expanded installed entry shows its version history.
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [rowVersions, setRowVersions] = useState<Array<ModVersionOption | CurseForgeFile>>([]);
  const [rowLoading, setRowLoading] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);
  const [fabricLoaders, setFabricLoaders] = useState<FabricLoaderVersion[]>([]);
  const [fabricLoading, setFabricLoading] = useState(false);

  const refreshInfo = useCallback(async () => {
    try {
      setInfo(await invoke<InstanceInfo>("instance_info", { instanceId }));
    } catch {
      /* counts are cosmetic; the content list below still works */
    }
  }, [instanceId]);

  const loadContent = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [information, content] = await Promise.all([
        invoke<InstanceInfo>("instance_info", { instanceId }),
        invoke<ContentSnapshot>("list_instance_content", { instanceId }),
      ]);
      setInfo(information);
      setSnapshot(content);
    } catch (error) {
      setLoadError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [instanceId]);

  useEffect(() => {
    void loadContent();
  }, [loadContent]);

  // The window replaces the modal, so it keeps Escape working on its own.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const kind = tab === "overview" ? null : KIND_BY_TAB[tab];
  const loader = findLoader(instance?.modProfile ?? "vanilla");
  const modsBlocked = kind === "mod" && loader.id === "vanilla";
  const searchEnabled = Boolean(kind) && isDesktop && !modsBlocked;

  // Reset the queries when switching category tabs.
  useEffect(() => {
    setQuery("");
    setResults(null);
    setSearchError(null);
    setOpenRow(null);
    setInstalledOpen(false);
  }, [tab]);

  // The tab always shows online projects: an empty query browses the picked
  // source, a query searches it. One source at a time keeps the list clear.
  useEffect(() => {
    if (!kind || !instance || !searchEnabled) {
      setResults(null);
      setSearching(false);
      setSearchError(null);
      return;
    }
    // CurseForge modpacks use their own installer, so that tab stays Modrinth.
    const activeSource = kind === "modpack" ? "modrinth" : source;
    const trimmed = query.trim();
    let current = true;
    setSearching(true);
    setSearchError(null);
    const timer = window.setTimeout(async () => {
      const loader = kind === "mod" ? instance.modProfile : null;
      try {
        const found =
          activeSource === "curseforge"
            ? await invoke<ModrinthSearch>("search_curseforge", {
                query: trimmed,
                kind,
                loader,
                gameVersion: kind === "mod" ? instance.version : null,
              })
            : await invoke<ModrinthSearch>("search_modrinth", {
                query: trimmed,
                kind,
                loader,
                gameVersion:
                  kind === "mod" || kind === "modpack" ? instance.version : null,
              });
        if (!current) return;
        setResults(found);
      } catch (error) {
        if (!current) return;
        setResults(null);
        setSearchError(errorMessage(error));
      } finally {
        if (current) setSearching(false);
      }
    }, trimmed ? 350 : 0);

    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [
    kind,
    query,
    source,
    searchEnabled,
    searchNonce,
    instance?.modProfile,
    instance?.version,
  ]);

  // Fabric loader versions for the pinned-version picker on the overview tab.
  useEffect(() => {
    const profile = instance?.modProfile ?? "";
    const gameVersion = instance?.version ?? "";
    if (profile !== "fabric" || !gameVersion || !isDesktop) {
      setFabricLoaders([]);
      return;
    }
    let alive = true;
    setFabricLoading(true);
    invoke<FabricLoaderVersion[]>("list_fabric_loaders", { gameVersion })
      .then((list) => {
        if (alive) setFabricLoaders(list);
      })
      .catch(() => {
        if (alive) setFabricLoaders([]);
      })
      .finally(() => {
        if (alive) setFabricLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [instance?.modProfile, instance?.version]);

  const importPaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      if (kind === "modpack") {
        pushToast("info", "Modpacks werden über die Modrinth-Suche installiert.");
        return;
      }
      setBusy("import");
      try {
        const outcome = await invoke<InstanceImportOutcome>("import_instance_files", {
          instanceId,
          paths,
          kind,
        });
        setSnapshot(outcome.snapshot);
        if (outcome.imported > 0) {
          pushToast(
            "success",
            `${outcome.imported} Datei${outcome.imported === 1 ? "" : "en"} hinzugefügt.`,
          );
        }
        if (outcome.skipped.length > 0) {
          pushToast(
            "info",
            `Nicht übernommen: ${outcome.skipped.slice(0, 3).join(", ")}${
              outcome.skipped.length > 3 ? "…" : ""
            }`,
          );
        }
        if (outcome.imported === 0 && outcome.skipped.length === 0) {
          pushToast("info", "Es wurden keine passenden Dateien gefunden.");
        }
        void refreshInfo();
      } catch (error) {
        pushToast("error", errorMessage(error));
      } finally {
        setBusy(null);
      }
    },
    [instanceId, kind, pushToast, refreshInfo],
  );

  // The native Tauri drag-drop event carries absolute paths, which are needed
  // to copy dropped files into the instance folder.
  useEffect(() => {
    if (!isDesktop) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;

    (async () => {
      try {
        const { getCurrentWebview } = await import("@tauri-apps/api/webview");
        const stop = await getCurrentWebview().onDragDropEvent((event) => {
          if (disposed) return;
          if (event.payload.type === "enter" || event.payload.type === "over") {
            setDragActive(true);
          } else if (event.payload.type === "leave") {
            setDragActive(false);
          } else if (event.payload.type === "drop") {
            setDragActive(false);
            void importPaths(event.payload.paths);
          }
        });
        if (disposed) stop();
        else unlisten = stop;
      } catch {
        /* browser preview: HTML5 drag and drop below */
      }
    })();

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [importPaths]);

  if (!instance) return null;

  const installedEntries =
    snapshot?.entries.filter((entry) => entry.kind === kind) ?? [];
  const normalizedQuery = query.trim().toLowerCase();
  const matchedEntries = normalizedQuery
    ? installedEntries.filter(
        (entry) =>
          entry.title.toLowerCase().includes(normalizedQuery) ||
          entry.path.toLowerCase().includes(normalizedQuery) ||
          (entry.versionNumber?.toLowerCase().includes(normalizedQuery) ?? false),
      )
    : installedEntries;
  const visibleInstalledEntries = matchedEntries.filter((entry) =>
    filter === "all" ? true : filter === "on" ? entry.enabled : !entry.enabled,
  );

  // Modrinth projects that are already in the instance: marked in the hit list,
  // so nobody installs the same mod twice.
  const installedProjects = new Set(
    [
      ...(snapshot?.entries ?? []).map((entry) => entry.projectId),
      ...(snapshot?.packs ?? []).map((pack) => pack.projectId),
    ].filter((id): id is string => Boolean(id)),
  );

  // The picked source lists every project; installed ones are marked, not hidden.
  const onlineHits = results?.hits ?? [];

  const install = async (hit: ModrinthHit) => {
    if (!kind) return;
    setBusy(hit.projectId);
    try {
      if (hit.projectId.startsWith("curseforge:")) {
        const content = await invoke<ContentSnapshot>("install_curseforge_content", {
          instanceId,
          projectId: hit.projectId,
          fileId: null,
          kind,
        });
        setSnapshot(content);
        pushToast("success", `„${hit.title}“ installiert.`);
        void refreshInfo();
      } else if (kind === "modpack") {
        const outcome = await invoke<ModpackResult>("install_modrinth_modpack", {
          instanceId,
          projectId: hit.projectId,
        });
        setSnapshot(outcome.snapshot);
        updateConfig(() => outcome.config);
        setInfo(await invoke<InstanceInfo>("instance_info", { instanceId }));
        pushToast(
          "success",
          `„${outcome.pack.title}“ installiert · ${outcome.pack.gameVersion ?? instance.version} · ${
            outcome.pack.loader ? findLoader(outcome.pack.loader).name : loader.name
          }`,
        );
      } else {
        const content = await invoke<ContentSnapshot>("install_modrinth_content", {
          instanceId,
          projectId: hit.projectId,
          kind,
        });
        setSnapshot(content);
        pushToast("success", `„${hit.title}“ installiert.`);
        void refreshInfo();
      }
    } catch (error) {
      pushToast("error", errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const removeEntry = async (entry: ContentEntry) => {
    setBusy(`remove:${entry.path}`);
    try {
      const content = await invoke<ContentSnapshot>("remove_instance_content", {
        instanceId,
        kind: entry.kind,
        path: entry.path,
      });
      setSnapshot(content);
      pushToast("info", `„${entry.title}“ entfernt.`);
      void refreshInfo();
    } catch (error) {
      pushToast("error", errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const removePack = async (pack: InstalledPack) => {
    setBusy(`pack:${pack.projectId}`);
    try {
      const content = await invoke<ContentSnapshot>("remove_instance_modpack", {
        instanceId,
        projectId: pack.projectId,
      });
      setSnapshot(content);
      pushToast("info", `Modpack „${pack.title}“ entfernt.`);
      void refreshInfo();
    } catch (error) {
      pushToast("error", errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const entrySource = (entry: ContentEntry) =>
    entry.projectId?.startsWith("curseforge:") ? "curseforge" : "modrinth";

  // Expands one installed entry and loads its other versions.
  const loadVersions = async (entry: ContentEntry) => {
    if (openRow === entry.path) {
      setOpenRow(null);
      return;
    }
    setOpenRow(entry.path);
    setRowVersions([]);
    setRowError(null);
    if (!entry.projectId) {
      setRowError("Für von Hand kopierte Dateien gibt es keine Versionsliste.");
      return;
    }
    setRowLoading(true);
    const loader = entry.kind === "mod" ? instance.modProfile : null;
    const gameVersion = entry.kind === "mod" ? instance.version : null;
    try {
      if (entrySource(entry) === "curseforge") {
        setRowVersions(
          await invoke<CurseForgeFile[]>("list_curseforge_files", {
            projectId: entry.projectId,
            kind: entry.kind,
            loader,
            gameVersion,
          }),
        );
      } else {
        setRowVersions(
          await invoke<ModVersionOption[]>("list_modrinth_versions", {
            projectId: entry.projectId,
            kind: entry.kind,
            loader,
            gameVersion,
          }),
        );
      }
    } catch (error) {
      setRowError(errorMessage(error));
    } finally {
      setRowLoading(false);
    }
  };

  // Installs one picked version and drops the previous file of that project.
  const switchVersion = async (entry: ContentEntry, key: string) => {
    if (!entry.projectId) return;
    setBusy(`version:${entry.path}`);
    try {
      const content =
        entrySource(entry) === "curseforge"
          ? await invoke<ContentSnapshot>("install_curseforge_content", {
              instanceId,
              projectId: entry.projectId,
              fileId: Number(key),
              kind: entry.kind,
            })
          : await invoke<ContentSnapshot>("install_modrinth_version", {
              instanceId,
              projectId: entry.projectId,
              versionId: key,
              kind: entry.kind,
            });
      setSnapshot(content);
      setOpenRow(null);
      pushToast("success", `„${entry.title}“ auf eine andere Version gestellt.`);
      void refreshInfo();
    } catch (error) {
      pushToast("error", errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const toggleEntry = async (entry: ContentEntry, enabled: boolean) => {
    setBusy(`toggle:${entry.path}`);
    try {
      const content = await invoke<ContentSnapshot>("toggle_instance_content", {
        instanceId,
        kind: entry.kind,
        path: entry.path,
        enabled,
      });
      setSnapshot(content);
      if (openRow === entry.path) setOpenRow(null);
      pushToast(
        "info",
        enabled ? `„${entry.title}“ aktiviert.` : `„${entry.title}“ deaktiviert.`,
      );
    } catch (error) {
      pushToast("error", errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  // Selects the installed file in Explorer; works for active and disabled files.
  const revealEntry = async (entry: ContentEntry) => {
    try {
      await invoke<string>("reveal_instance_content", {
        instanceId,
        path: entry.path,
      });
    } catch (error) {
      pushToast("error", errorMessage(error));
    }
  };

  const openFolder = async () => {
    try {
      await invoke<string>("open_instance_folder", { instanceId });
    } catch (error) {
      pushToast("error", errorMessage(error));
    }
  };

  const changeLoader = (next: string) => {
    updateConfig((current) =>
      updateInstance(current, instanceId, { modProfile: next }),
    );
  };

  const changeFabricVersion = (next: string) => {
    updateConfig((current) =>
      updateInstance(current, instanceId, { loaderVersion: next || null }),
    );
  };

  const changeVersion = (next: string) => {
    updateConfig((current) => updateInstance(current, instanceId, { version: next }));
  };

  const startInstance = () => {
    const next = activateInstance(config, instanceId);
    updateConfig(() => next);
    void launch({ instanceId, config: next });
  };

  const onHtmlDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    if (!isDesktop) {
      pushToast(
        "info",
        "Drag & Drop benötigt die Desktop-App. In der Browser-Vorschau wird nichts kopiert.",
      );
    }
  };

  const kindCount = (entryId: TabId) => {
    if (!info) return null;
    switch (entryId) {
      case "mods":
        return info.mods;
      case "resourcepacks":
        return info.resourcepacks;
      case "shader":
        return info.shaderpacks;
      case "modpacks":
        return info.packs;
      default:
        return null;
    }
  };

  const isInstalled = (system?.installedVersions ?? []).some(
    (entry) => entry.id === instance.version,
  );

  // Sidebar preview of the packs and shaders that are switched on.
  const activePacks = (snapshot?.entries ?? []).filter(
    (entry) =>
      entry.enabled && (entry.kind === "resourcepack" || entry.kind === "shader"),
  );

  return (
    <div className="modal instance-detail-modal" role="presentation">
      <div className="modal__backdrop" onClick={onClose} />
      <div
        className="instance-shell"
        role="dialog"
        aria-modal="true"
        aria-label={instance.name}
        onDragOver={(event) => {
          event.preventDefault();
          if (!isDesktop) setDragActive(true);
        }}
        onDragLeave={() => {
          if (!isDesktop) setDragActive(false);
        }}
        onDrop={onHtmlDrop}
      >
        <button
          type="button"
          className="icon-btn instance-shell__close"
          onClick={onClose}
          aria-label="Schließen"
        >
          <X size={16} />
        </button>

        <div className="instance-shell__scroll">
          <header className="instance-hero">
            <div className="instance-hero__identity">
              <span className="instance-hero__icon">
                <Boxes size={26} strokeWidth={1.7} />
              </span>
              <div className="instance-hero__text">
                <h2>{instance.name}</h2>
                <div className="instance-hero__tags">
                  <span className="instance-tag">
                    {loader.name} · {instance.version}
                  </span>
                  <span
                    className={["instance-tag", isInstalled ? "instance-tag--ok" : ""]
                      .filter(Boolean)
                      .join(" ")}
                  >
                    {isInstalled ? "installiert" : "nicht installiert"}
                  </span>
                  {runningInstances.includes(instanceId) ? (
                    <span className="instance-tag instance-tag--running">läuft</span>
                  ) : null}
                  {instance.favorite ? (
                    <span className="instance-tag instance-tag--fav">Favorit</span>
                  ) : null}
                </div>
                <p className="instance-hero__sub">
                  Minecraft {instance.version} · {loader.name}
                  {info ? ` · ${info.directory.split(/[\\/]/).pop()}` : ""}
                </p>
              </div>
            </div>

            <div className="instance-hero__actions">
              {runningInstances.includes(instanceId) ? (
                <Button
                  variant="secondary"
                  size="lg"
                  icon={<Square size={13} fill="currentColor" />}
                  onClick={() => void stopInstance(instanceId)}
                  className="instance-hero__play"
                >
                  Stoppen
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="lg"
                  icon={<Play size={15} fill="currentColor" />}
                  loading={launching}
                  onClick={startInstance}
                  className="instance-hero__play"
                >
                  Spielen
                </Button>
              )}
              <div className="instance-hero__links">
                <button
                  type="button"
                  className="instance-hero__link"
                  onClick={() => void openFolder()}
                >
                  <FolderOpen size={13} />
                  Ordner öffnen
                </button>
                {instance.id === active.id ? (
                  <span className="instance-hero__link instance-hero__link--on">
                    <Check size={13} />
                    Aktive Instanz
                  </span>
                ) : (
                  <button
                    type="button"
                    className="instance-hero__link"
                    onClick={() =>
                      updateConfig((current) => activateInstance(current, instanceId))
                    }
                  >
                    <Check size={13} />
                    Aktivieren
                  </button>
                )}
              </div>
            </div>
          </header>

          <nav className="instance-tabs" aria-label="Instanz-Inhalte">
            {TABS.map((entry) => {
              const Icon = entry.icon;
              const count = kindCount(entry.id);
              return (
                <button
                  key={entry.id}
                  type="button"
                  className={["instance-tab", tab === entry.id ? "instance-tab--active" : ""]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={() => setTab(entry.id)}
                  aria-current={tab === entry.id ? "page" : undefined}
                >
                  <Icon size={15} strokeWidth={1.9} />
                  <span>{entry.label}</span>
                  {count ? <em className="instance-tab__count">{count}</em> : null}
                </button>
              );
            })}
          </nav>

        <div className="instance-panel">
          <div className="instance-panel__head">
            <h3>{tab === "overview" ? "Übersicht" : PANEL_TITLE[tab]}</h3>
            {tab === "overview" ? null : (
              <div className="instance-panel__tools">
                {searchEnabled ? (
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<Plus size={13} />}
                    onClick={() => searchRef.current?.focus()}
                  >
                    {ADD_LABEL[tab]}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<FolderOpen size={13} />}
                  onClick={() => void openFolder()}
                >
                  Ordner öffnen
                </Button>
              </div>
            )}
          </div>
          {tab === "overview" ? (
            <div className="instance-detail__overview">
              {loading ? (
                <div className="detail-loading">
                  <RefreshCw size={16} className="instance-spin" />
                  <span>Instanz wird geladen…</span>
                </div>
              ) : loadError ? (
                <div className="detail-error">
                  <p>{loadError}</p>
                  <Button size="sm" onClick={() => void loadContent()}>
                    Erneut versuchen
                  </Button>
                </div>
              ) : (
                <>
                  <dl className="detail-facts">
                    <div>
                      <dt>Minecraft-Version</dt>
                      <dd>{instance.version}</dd>
                    </div>
                    <div>
                      <dt>Loader</dt>
                      <dd>
                        {loader.name}
                        {instance.modProfile === "fabric" && instance.loaderVersion
                          ? ` · ${instance.loaderVersion}`
                          : ""}
                      </dd>
                    </div>
                    <div>
                      <dt>Ordner</dt>
                      <dd>
                        <code>{info?.directory ?? "…"}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>Installierte Versionen</dt>
                      <dd>
                        {info?.installedVersions.length
                          ? info.installedVersions.join(", ")
                          : "noch keine"}
                      </dd>
                    </div>
                    <div>
                      <dt>Inhalte</dt>
                      <dd>
                        {info
                          ? `${info.mods} Mods · ${info.resourcepacks} Packs · ${info.shaderpacks} Shader · ${info.packs} Modpacks`
                          : "…"}
                      </dd>
                    </div>
                  </dl>

                  <p className="detail-note">
                    Änderungen an Version und Loader gelten beim nächsten Start. Mods
                    brauchen Fabric oder Forge; Resource Packs und Shader funktionieren
                    auch mit Vanilla. Dateien kannst du direkt in die Mods-, Resource-
                    Pack- oder Shader-Ansicht ziehen.
                  </p>
                </>
              )}
            </div>
          ) : (
            <>
              {searchEnabled ? (
                <div className="instance-toolbar">
                  <div className="detail-search detail-search--unified">
                    <Search size={14} />
                    <input
                      ref={searchRef}
                      aria-label={`${SEARCH_TITLE[tab as Exclude<TabId, "overview">]} suchen`}
                      placeholder={
                        tab === "mods"
                          ? "Mods durchsuchen – installiert und online…"
                          : tab === "resourcepacks"
                            ? "Resource Packs durchsuchen – installiert und online…"
                            : tab === "shader"
                              ? "Shader durchsuchen – installiert und online…"
                              : "Modpacks durchsuchen – installiert und online…"
                      }
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                    {searching ? <RefreshCw size={13} className="instance-spin" /> : null}
                    {query ? (
                      <button
                        type="button"
                        className="detail-search__clear"
                        onClick={() => setQuery("")}
                        aria-label="Suche leeren"
                      >
                        <X size={13} />
                      </button>
                    ) : null}
                  </div>
                  <Select
                    aria-label="Installierte Inhalte filtern"
                    value={filter}
                    options={FILTER_OPTIONS}
                    onChange={(event) => setFilter(event.target.value as typeof filter)}
                  />
                  <div className="instance-source" role="group" aria-label="Online-Quelle">
                    <button
                      type="button"
                      className={[
                        "instance-source__btn",
                        source === "modrinth" ? "instance-source__btn--on" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      aria-pressed={source === "modrinth"}
                      onClick={() => setSource("modrinth")}
                    >
                      Modrinth
                    </button>
                    {tab === "modpacks" ? null : (
                      <button
                        type="button"
                        className={[
                          "instance-source__btn",
                          source === "curseforge" ? "instance-source__btn--on" : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        aria-pressed={source === "curseforge"}
                        onClick={() => setSource("curseforge")}
                      >
                        CurseForge
                      </button>
                    )}
                  </div>
                </div>
              ) : null}

              <div className="instance-detail__content">
              {modsBlocked ? (
                <div className="detail-note detail-note--warn">
                  <p>
                    Vanilla lädt keine Mods. Stelle die Instanz auf Fabric oder Forge, um
                    Mods von Modrinth zu installieren.
                  </p>
                  <div className="detail-note__actions">
                    <Button size="sm" onClick={() => changeLoader("fabric")}>
                      Auf Fabric stellen
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => changeLoader("forge")}>
                      Auf Forge stellen
                    </Button>
                  </div>
                </div>
              ) : null}

              {installedEntries.length > 0 ? (
                <section className="detail-section">
                  <h3 className="detail-section__title">
                    <button
                      type="button"
                      className="detail-section__toggle"
                      onClick={() => setInstalledOpen((open) => !open)}
                      aria-expanded={installedOpen}
                      title={installedOpen ? "Liste einklappen" : "Liste ausklappen"}
                    >
                      <ChevronDown
                        size={14}
                        className={`detail-section__chev${installedOpen ? "" : " detail-section__chev--closed"}`}
                      />
                      Installiert
                    </button>
                    <span className="detail-section__count">
                      {normalizedQuery
                        ? `${visibleInstalledEntries.length} / ${installedEntries.length}`
                        : installedEntries.length}
                    </span>
                  </h3>
                  {installedOpen && visibleInstalledEntries.length === 0 ? (
                    <p className="detail-empty">
                      Keine installierten Einträge passend zu „{query.trim()}“ gefunden.
                    </p>
                  ) : (
                    <ul className="instance-rows" hidden={!installedOpen}>
                      {visibleInstalledEntries.map((entry) => (
                        <li
                          key={entry.path}
                          className={[
                            "instance-row-item",
                            entry.enabled ? "" : "instance-row-item--off",
                            openRow === entry.path ? "instance-row-item--open" : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                        >
                          <div className="instance-row">
                            <Thumb iconUrl={entry.iconUrl} />
                            <div className="instance-row__text">
                              <span className="instance-row__title" title={entry.title}>
                                {entry.title}
                              </span>
                              <span className="instance-row__meta">
                                {[entry.versionNumber, formatBytes(entry.size)]
                                  .filter(Boolean)
                                  .join(" · ")}
                                {entry.enabled ? "" : " · deaktiviert"}
                              </span>
                            </div>
                            <button
                              type="button"
                              className="instance-row__versions"
                              onClick={() => void loadVersions(entry)}
                              aria-expanded={openRow === entry.path}
                              title="Andere Version installieren"
                            >
                              <ChevronDown
                                size={12}
                                className={[
                                  "content-card__chev",
                                  openRow === entry.path ? "content-card__chev--open" : "",
                                ]
                                  .filter(Boolean)
                                  .join(" ")}
                              />
                              Versionen
                            </button>
                            <Toggle
                              checked={entry.enabled}
                              label={
                                entry.enabled
                                  ? `${entry.title} deaktivieren`
                                  : `${entry.title} aktivieren`
                              }
                              disabled={busy === `toggle:${entry.path}`}
                              onChange={(next) => void toggleEntry(entry, next)}
                            />
                            <button
                              type="button"
                              className="icon-btn"
                              onClick={() => void revealEntry(entry)}
                              title={`${entry.path} · im Explorer anzeigen`}
                              aria-label={`${entry.title} im Ordner zeigen`}
                            >
                              <FolderOpen size={13} />
                            </button>
                            <button
                              type="button"
                              className="icon-btn instance-row__remove"
                              onClick={() => void removeEntry(entry)}
                              disabled={busy === `remove:${entry.path}`}
                              aria-label={`${entry.title} entfernen`}
                              title="Entfernen"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                          {openRow === entry.path ? (
                            <div className="version-panel">
                              {rowLoading ? (
                                <span className="version-panel__hint">
                                  <RefreshCw size={12} className="instance-spin" /> Versionen
                                  werden geladen…
                                </span>
                              ) : null}
                              {rowError ? (
                                <span className="version-panel__error">{rowError}</span>
                              ) : null}
                              {!rowLoading && !rowError && rowVersions.length === 0 ? (
                                <span className="version-panel__hint">
                                  Keine passenden Versionen gefunden.
                                </span>
                              ) : null}
                              {rowVersions.map((item) => {
                                const key = "fileName" in item ? String(item.id) : item.id;
                                const label =
                                  "fileName" in item
                                    ? item.displayName || item.fileName
                                    : item.versionNumber;
                                const meta =
                                  "fileName" in item
                                    ? item.gameVersions.slice(0, 3).join(", ")
                                    : [
                                        item.gameVersions.slice(0, 2).join(", "),
                                        item.loaders.slice(0, 2).join(", "),
                                      ]
                                        .filter(Boolean)
                                        .join(" · ");
                                const current =
                                  ("fileName" in item ? item.displayName : item.versionNumber) ===
                                  entry.versionNumber;
                                return (
                                  <button
                                    key={key}
                                    type="button"
                                    className={[
                                      "version-row",
                                      current ? "version-row--current" : "",
                                    ]
                                      .filter(Boolean)
                                      .join(" ")}
                                    disabled={
                                      current || busy === `version:${entry.path}`
                                    }
                                    onClick={() => void switchVersion(entry, key)}
                                    title={meta}
                                  >
                                    <span className="version-row__label">{label}</span>
                                    <span className="version-row__meta">{meta}</span>
                                    {current ? (
                                      <span className="version-row__tag">Aktiv</span>
                                    ) : busy === `version:${entry.path}` ? (
                                      <RefreshCw size={12} className="instance-spin" />
                                    ) : (
                                      <Plus size={12} />
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              ) : null}

              {tab === "modpacks" && snapshot?.packs.length ? (
                <section className="detail-section">
                  <h3 className="detail-section__title">Installierte Modpacks</h3>
                  <ul className="instance-rows">
                    {snapshot.packs.map((pack) => (
                      <li key={pack.projectId} className="instance-row-item">
                        <div className="instance-row">
                          <Thumb iconUrl={pack.iconUrl} />
                          <div className="instance-row__text">
                            <span className="instance-row__title" title={pack.title}>
                              {pack.title}
                            </span>
                            <span className="instance-row__meta">
                              {[pack.versionNumber, pack.gameVersion, pack.loader
                                ? findLoader(pack.loader).name
                                : null]
                                .filter(Boolean)
                                .join(" · ")}
                              {` · ${pack.files.length} Dateien`}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="icon-btn instance-row__remove"
                            onClick={() => void removePack(pack)}
                            disabled={busy === `pack:${pack.projectId}`}
                            aria-label={`${pack.title} entfernen`}
                            title="Entfernen"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {!isDesktop ? (
                <div className="detail-note">
                  Die Modrinth-Suche und Downloads laufen über das Rust-Backend und sind
                  nur in der Desktop-App verfügbar.
                </div>
              ) : null}


              {searchEnabled ? (
                <section className="detail-section detail-section--online">
                  <h3 className="detail-section__title">
                    {tab === "modpacks" || source === "modrinth" ? "Modrinth" : "CurseForge"}
                    {query.trim() ? ` · Suche „${query.trim()}“` : " · Beliebte Projekte"}
                    {results ? ` · ${onlineHits.length}` : ""}
                  </h3>
                  {searchError ? (
                    <div className="detail-error">
                      <p>{searchError}</p>
                      <Button size="sm" onClick={() => setSearchNonce((value) => value + 1)}>
                        Erneut versuchen
                      </Button>
                    </div>
                  ) : searching && !results ? (
                    <div className="detail-loading">
                      <RefreshCw size={15} className="instance-spin" />
                      <span>Projekte werden geladen…</span>
                    </div>
                  ) : results && onlineHits.length > 0 ? (
                    <ul className="content-grid">
                      {onlineHits.map((hit) => {
                        const installedHit = installedProjects.has(hit.projectId);
                        return (
                        <li
                          key={hit.projectId}
                          className="content-card content-card--hit"
                        >
                          <div className="content-card__head">
                            <Thumb iconUrl={hit.iconUrl} />
                            <span className="content-card__title" title={hit.title}>
                              {hit.title}
                            </span>
                          </div>
                          <span className="content-card__meta">
                            {downloads.format(hit.downloads)} Downloads
                          </span>
                          <span className="content-card__tags">
                            <span className="content-card__source">
                              {hit.projectId.startsWith("curseforge:")
                                ? "CurseForge"
                                : "Modrinth"}
                            </span>
                            {hit.categories.slice(0, 2).join(", ") || hit.projectType}
                          </span>
                          <p className="content-card__description">{hit.description}</p>
                          <div className="content-card__foot">
                            {installedHit ? (
                              <span className="content-card__installed">
                                <Check size={12} /> Installiert
                              </span>
                            ) : (
                              <Button
                                size="sm"
                                variant="primary"
                                icon={<Plus size={13} />}
                                loading={busy === hit.projectId}
                                onClick={() => void install(hit)}
                                className="content-card__download"
                              >
                                Installieren
                              </Button>
                            )}
                          </div>
                        </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="detail-empty">
                      {searching
                        ? "Suche läuft…"
                        : query.trim()
                          ? "Keine passenden Projekte gefunden."
                          : "Keine Projekte von dieser Quelle erhalten."}
                    </p>
                  )}
                </section>
              ) : null}

              {tab === "modpacks" ? (
                <p className="detail-note">
                  Ein Modpack lädt seine Dateien herunter und setzt Minecraft-Version und
                  Loader der Instanz. Das kann einige Minuten dauern.
                </p>
              ) : null}
              </div>
            </>
          )}
        </div>

          <aside className="instance-side">
            <section className="side-card">
              <h4 className="side-card__head">
                <Settings2 size={13} />
                Instanz-Einstellungen
              </h4>
              <div className="side-field">
                <span>Minecraft-Version</span>
                <Select
                  aria-label="Minecraft-Version"
                  value={instance.version}
                  options={versions.map((entry) => ({
                    value: entry.id,
                    label: entry.kind === "release" ? entry.id : `${entry.id} · Snapshot`,
                  }))}
                  onChange={(event) => changeVersion(event.target.value)}
                />
              </div>
              <div className="side-field">
                <span>Loader</span>
                <Select
                  aria-label="Loader"
                  value={instance.modProfile}
                  options={MOD_LOADERS.map((entry) => ({
                    value: entry.id,
                    label: entry.name,
                  }))}
                  onChange={(event) => changeLoader(event.target.value)}
                />
              </div>
              {instance.modProfile === "fabric" ? (
                <div className="side-field">
                  <span>Fabric-Loader</span>
                  <Select
                    aria-label="Fabric-Loader-Version"
                    value={instance.loaderVersion ?? ""}
                    options={[
                      {
                        value: "",
                        label: fabricLoading ? "Lädt…" : "Neueste (automatisch)",
                      },
                      ...fabricLoaders.map((entry) => ({
                        value: entry.version,
                        label: entry.stable
                          ? `${entry.version} · stabil`
                          : `${entry.version} · Test`,
                      })),
                    ]}
                    onChange={(event) => changeFabricVersion(event.target.value)}
                  />
                </div>
              ) : null}
              <div className="side-facts">
                <span className="side-fact">
                  <span>Installierte Version</span>
                  <span>
                    {info?.installedVersions.length
                      ? info.installedVersions.join(", ")
                      : "noch keine"}
                  </span>
                </span>
                <span className="side-fact">
                  <span>Inhalte</span>
                  <span>
                    {info
                      ? `${info.mods} Mods · ${info.resourcepacks} Packs · ${info.shaderpacks} Shader`
                      : "…"}
                  </span>
                </span>
              </div>
            </section>

            <section className="side-card">
              <h4 className="side-card__head">
                <Image size={13} />
                Aktive Packs & Shader
              </h4>
              {activePacks.length > 0 ? (
                <ul className="side-packs">
                  {activePacks.map((entry) => (
                    <li key={entry.path} className="side-pack">
                      <Thumb iconUrl={entry.iconUrl} />
                      <span title={entry.title}>{entry.title}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="side-empty">Noch keine Packs oder Shader aktiv.</p>
              )}
            </section>

            <section className="side-drop">
              <Upload size={16} />
              <strong>Drag & Drop</strong>
              <span>Dateien hier ablegen (.jar, .zip) zum Hinzufügen</span>
            </section>
          </aside>
        </div>

        {dragActive ? (
          <div className="detail-drop-overlay" aria-hidden="true">
            <Upload size={26} />
            <strong>Dateien hier ablegen</strong>
            <span>
              {tab === "mods"
                ? "Mods (.jar)"
                : tab === "resourcepacks"
                  ? "Resource Packs (.zip)"
                  : tab === "shader"
                    ? "Shader (.zip)"
                    : ".jar für Mods · .zip für Packs"}
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
