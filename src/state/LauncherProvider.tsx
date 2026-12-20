import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { NEWS_ITEMS } from "../data/news";
import { BUNDLED_GAME_VERSIONS } from "../data/versions";
import {
  COSMETIC_IDS_BY_MODULE,
  COSMETIC_MODULE_NAMES,
  cosmeticItemById,
  cosmeticLoadoutString,
  normalizeCosmeticProfile,
  profilePatchForCosmetic,
  type CosmeticCategory,
} from "../features/play/minecraft/cosmetics";
import { skinDataUrl as bundledSkinDataUrl } from "../features/play/minecraft/skin";
import {
  errorCode,
  errorMessage,
  invoke,
  listenEvent,
  openExternal as openExternalUrl,
} from "../lib/bridge";
import { createDefaultConfig } from "../lib/defaults";
import { friendsApi } from "../lib/friends";
import { resolveFont } from "../lib/fonts";
import { profileSkinSource } from "../lib/skin-source";
import type {
  Account,
  AuthSnapshot,
  CustomSkin,
  GameVersion,
  InstallProgress,
  LauncherConfig,
  LaunchResult,
  NewsFeed,
  NewsItem,
  PendingLogin,
  SkinModel,
  SystemInfo,
  UpdateCheck,
  UpdateInstallOutcome,
  VersionCatalog,
} from "../lib/types";

export type SaveState = "idle" | "saving" | "saved" | "error";
export type ToastKind = "info" | "success" | "error";

/** Conversation a toast can jump to: a direct message or a group chat. */
export type ChatToastTarget =
  | { kind: "friend"; uuid: string; name: string }
  | { kind: "group"; id: number; name: string };

export interface Toast {
  id: string;
  kind: ToastKind;
  message: string;
  /** Set on new-message toasts: clicking opens this conversation. */
  chat?: ChatToastTarget;
}

/** A party member pressed Play: the launcher offers to start too. */
export interface LaunchInvite {
  name: string;
  /** `<uuid>:<timestamp>`, so the same start is only offered once. */
  key: string;
}

/** Presence detail published right before a game start. */
const LAUNCH_DETAIL_PREFIX = "Startet Minecraft|";
/** Presence detail carrying the server the game runs on. */
const SERVER_DETAIL_PREFIX = "Spielt|";
/** Older start announcements no longer raise a prompt. */
const LAUNCH_INVITE_WINDOW = 10 * 60 * 1000;

/** One-line preview of a chat message, used inside the message toast. */
function messageSnippet(body: string, kind: string): string {
  if (kind === "image") return "Bild";
  if (kind === "gif") return "GIF";
  const clean = body.replace(/\s+/g, " ").trim();
  if (clean.startsWith("data:image/")) return "Bild";
  if (/^https?:\/\/\S+\.(gif|webp|png|jpe?g)(\?\S*)?$/i.test(clean)) {
    return /\.gif(\?|$)/i.test(clean) ? "GIF" : "Bild";
  }
  if (!clean) return "Neue Nachricht";
  return clean.length > 80 ? `${clean.slice(0, 80)}…` : clean;
}

type SectionKey = Exclude<keyof LauncherConfig, "version">;

interface LauncherContextValue {
  ready: boolean;
  config: LauncherConfig;
  system: SystemInfo | null;
  account: Account | null;
  pending: PendingLogin | null;
  /** Every saved Microsoft account; switching needs no new login. */
  accounts: Account[];
  news: NewsItem[];
  newsSource: "bundled" | "remote";
  /** Minecraft versions from Mojang (live, cached or bundled fallback). */
  versions: GameVersion[];
  versionsSource: "bundled" | "live" | "cached";
  versionsLoading: boolean;
  /** `force` bypasses the Rust-side cache and asks Mojang again. */
  refreshVersions: (force?: boolean) => Promise<void>;
  /** Set while game files/Java are being downloaded before a launch. */
  installProgress: InstallProgress | null;
  saving: SaveState;
  launching: boolean;
  /** Covers install + the first seconds after the game process was spawned. */
  starting: boolean;
  /** Instance whose start is in flight right now; `null` when nothing starts. */
  launchingInstanceId: string | null;
  /** Saved instances whose Minecraft window is running right now. */
  runningInstances: string[];
  toasts: Toast[];
  /** Messages waiting in friend chats (badge on the friends tab). */
  unreadMessages: number;
  /** A party member started Minecraft and asks whether to start too. */
  launchInvite: LaunchInvite | null;
  dismissLaunchInvite: () => void;
  updateConfig: (updater: (current: LauncherConfig) => LauncherConfig) => void;
  updateSection: <K extends SectionKey>(
    section: K,
    patch: Partial<LauncherConfig[K]>,
  ) => void;
  resetConfig: () => Promise<void>;
  refreshSystem: () => Promise<void>;
  signIn: () => Promise<void>;
  cancelSignIn: () => Promise<void>;
  signOut: () => Promise<void>;
  switchAccount: (uuid: string) => Promise<void>;
  removeAccount: (uuid: string) => Promise<void>;
  /** Opens the Microsoft device-code page in its own launcher window. */
  openAuthPopup: (url: string) => Promise<void>;
  /** Same page in a private Edge window, without a saved Microsoft session. */
  openAuthPrivate: (url: string) => Promise<void>;
  /** Stores a loaded skin in the history tiles and makes it active. */
  rememberSkin: (name: string, dataUrl: string, model: SkinModel) => void;
  removeSkin: (id: string) => void;
  refreshNews: () => Promise<void>;
  /** Launches an instance; with `instanceId` it starts that saved instance. */
  launch: (options?: {
    instanceId?: string;
    config?: LauncherConfig;
    /** Tell the party about this start; off when answering their prompt. */
    announce?: boolean;
    /** `host:port` to join right after the start (party server button). */
    server?: string;
  }) => Promise<void>;
  /** Aborts the start that is still downloading or installing. */
  cancelLaunch: () => void;
  /** Ends the Minecraft window of a running instance. */
  stopInstance: (instanceId: string) => Promise<void>;
  /** Equips a catalog cosmetic in both the launcher and the game config. */
  equipCosmetic: (category: CosmeticCategory, id: string) => Promise<void>;
  /** Imports the cosmetics currently enabled in Minecraft's config. */
  syncCosmeticsFromGame: (announce?: boolean) => Promise<void>;
  cosmeticSyncing: boolean;
  openExternal: (url: string) => Promise<void>;
  pushToast: (kind: ToastKind, message: string) => void;
  dismissToast: (id: string) => void;
}

const LauncherContext = createContext<LauncherContextValue | null>(null);

/** Every module name the game can use for a cosmetic, for the config sync. */
const KNOWN_COSMETIC_MODULES = Array.from(new Set(COSMETIC_MODULE_NAMES.values()));

/** Launcher ids → the module names stored in the game's own config. */
function moduleNamesFor(selection: string[]): string[] {
  return selection
    .map((id) => COSMETIC_MODULE_NAMES.get(id))
    .filter((name): name is string => Boolean(name));
}

/** Picks black or white text for a hex accent colour. */
function readableTextOn(color: string): string {
  const hex = color.replace("#", "");
  const full =
    hex.length === 3
      ? hex
          .split("")
          .map((part) => part + part)
          .join("")
      : hex;
  if (full.length !== 6) return "#06121a";
  const [r, g, b] = [0, 2, 4].map((index) => parseInt(full.slice(index, index + 2), 16) / 255);
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.2 ? "#06121a" : "#ffffff";
}

function mergeNews(remote: NewsItem[]): NewsItem[] {
  const seen = new Set(remote.map((item) => item.id));
  return [...remote, ...NEWS_ITEMS.filter((item) => !seen.has(item.id))];
}

export function LauncherProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<LauncherConfig>(createDefaultConfig);
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [pending, setPending] = useState<PendingLogin | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [news, setNews] = useState<NewsItem[]>(NEWS_ITEMS);
  const [newsSource, setNewsSource] = useState<"bundled" | "remote">("bundled");
  const [versions, setVersions] = useState<GameVersion[]>(BUNDLED_GAME_VERSIONS);
  const [versionsSource, setVersionsSource] = useState<"bundled" | "live" | "cached">(
    "bundled",
  );
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [installProgress, setInstallProgress] = useState<InstallProgress | null>(null);
  const [saving, setSaving] = useState<SaveState>("idle");
  const [ready, setReady] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [launchingInstanceId, setLaunchingInstanceId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [runningInstances, setRunningInstances] = useState<string[]>([]);
  const [cosmeticSyncing, setCosmeticSyncing] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [unreadMessages, setUnreadMessages] = useState(0);
  const [launchInvite, setLaunchInvite] = useState<LaunchInvite | null>(null);
  /** Start announcements the player already answered. */
  const dismissedInvites = useRef<Set<string>>(new Set());

  const dirtyRef = useRef(false);
  const lastAccountRef = useRef<string | null>(null);
  /** Last unread counter per friend, so only new messages raise a toast. */
  const unreadRef = useRef<Record<string, number>>({});
  const groupUnreadRef = useRef<Record<number, number>>({});
  /** The startup update check runs once per session. */
  const updateCheckedRef = useRef(false);
  /** The last version already announced by the running check. */
  const updateAnnouncedRef = useRef<string | null>(null);

  const pushToast = useCallback(
    (
      kind: ToastKind,
      message: string,
      options?: { chat?: ChatToastTarget; ttlMs?: number },
    ) => {
      const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((current) => [
        ...current.slice(-3),
        { id, kind, message, ...(options?.chat ? { chat: options.chat } : {}) },
      ]);
      window.setTimeout(() => {
        setToasts((current) => current.filter((toast) => toast.id !== id));
      }, options?.ttlMs ?? 5200);
    },
    [],
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const dismissLaunchInvite = useCallback(() => {
    setLaunchInvite((current) => {
      if (current) dismissedInvites.current.add(current.key);
      return null;
    });
  }, []);

  const updateConfig = useCallback(
    (updater: (current: LauncherConfig) => LauncherConfig) => {
      dirtyRef.current = true;
      setConfig((current) => updater(current));
    },
    [],
  );

  function updateSection<K extends SectionKey>(
    section: K,
    patch: Partial<LauncherConfig[K]>,
  ) {
    updateConfig(
      (current) =>
        ({
          ...current,
          [section]: { ...(current[section] as object), ...patch },
        }) as LauncherConfig,
    );
  }

  const refreshVersions = useCallback(
    async (force = false) => {
      setVersionsLoading(true);
      try {
        const catalog = await invoke<VersionCatalog>(
          "list_minecraft_versions",
          force ? { force: true } : undefined,
        );
        if (catalog.versions.length > 0) {
          setVersions(catalog.versions);
          setVersionsSource(
            catalog.source === "live"
              ? "live"
              : catalog.source === "cache"
                ? "cached"
                : "bundled",
          );
        }
      } catch (error) {
        if (force) pushToast("error", errorMessage(error));
      } finally {
        setVersionsLoading(false);
      }
    },
    [pushToast],
  );

  // Keep the version list current: on start, then every 30 minutes. Rust asks
  // Mojang again at most once an hour, so this stays cheap.
  useEffect(() => {
    void refreshVersions();
    const timer = window.setInterval(() => {
      void refreshVersions();
    }, 30 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [refreshVersions]);

  // --- Initial load --------------------------------------------------------
  useEffect(() => {
    let active = true;

    (async () => {
      try {
        const [loadedConfig, info, auth] = await Promise.all([
          invoke<LauncherConfig>("get_config"),
          invoke<SystemInfo>("system_info"),
          invoke<AuthSnapshot>("auth_current"),
        ]);
        if (!active) return;

        setConfig({
          ...loadedConfig,
          profile: normalizeCosmeticProfile(loadedConfig.profile),
        });
        setSystem(info);
        setAccount(auth.account);
        setPending(auth.pending);
        setAccounts(auth.accounts ?? (auth.account ? [auth.account] : []));
        lastAccountRef.current = auth.account?.username ?? null;

        if (loadedConfig.integrations.newsFeedUrl) {
          void invoke<NewsFeed>("fetch_news")
            .then((feed) => {
              if (!active || feed.items.length === 0) return;
              setNews(mergeNews(feed.items));
              setNewsSource("remote");
            })
            .catch(() => {
              /* remote feed is optional */
            });
        }

        // Silently renew an expired Minecraft session on startup.
        if (auth.account && auth.account.expiresAt * 1000 < Date.now()) {
          void invoke<AuthSnapshot>("auth_refresh")
            .then((snapshot) => {
              if (active) {
                setAccount(snapshot.account);
                setAccounts(snapshot.accounts ?? []);
              }
            })
            .catch(() => {
              /* user can re-authenticate from the account menu */
            });
        }
      } catch (error) {
        pushToast("error", errorMessage(error));
      } finally {
        if (active) setReady(true);
      }
    })();

    return () => {
      active = false;
    };
  }, [pushToast]);

  // --- Launcher update on startup -----------------------------------------
  // `launch.autoUpdate`: check once after the config is loaded and install a
  // newer build right away, like the mod does. An AppImage or installer
  // restarts the launcher itself; a .deb/.rpm needs one click in the package
  // manager, so there only a note appears.
  useEffect(() => {
    if (!ready || !config.launch.autoUpdate || updateCheckedRef.current) return;
    updateCheckedRef.current = true;
    void (async () => {
      // Being offline at startup is normal: stay quiet, the manual check in
      // the settings reports errors with a message.
      const check = await invoke<UpdateCheck>("check_updates").catch(() => null);
      if (!check?.launcher.hasUpdate) return;
      const kind = check.launcher.download?.kind;
      if (!kind || kind === "deb" || kind === "rpm") {
        pushToast(
          "info",
          `Launcher ${check.launcher.latest} ist verfügbar – Einstellungen → Updates.`,
          { ttlMs: 9000 },
        );
        return;
      }
      pushToast("info", `Launcher ${check.launcher.latest} wird installiert…`, {
        ttlMs: 180_000,
      });
      try {
        const outcome = await invoke<UpdateInstallOutcome>("install_update");
        if (outcome.action === "none") pushToast("info", outcome.message);
      } catch (error) {
        // A failed automatic update must not block the launcher.
        pushToast("error", errorMessage(error));
      }
    })();
  }, [ready, config.launch.autoUpdate, pushToast]);

  // --- Launcher update while the window stays open ------------------------
  // A release can land hours after the start. Look again every 15 minutes and
  // say it once; installing mid-session would close the window without a
  // warning, so the next start installs it.
  useEffect(() => {
    if (!ready || !config.launch.autoUpdate) return;
    const timer = window.setInterval(() => {
      void invoke<UpdateCheck>("check_updates")
        .then((check) => {
          if (!check.launcher.hasUpdate) return;
          const key = `${check.launcher.latest}:${check.launcher.download?.kind ?? ""}`;
          if (updateAnnouncedRef.current === key) return;
          updateAnnouncedRef.current = key;
          pushToast(
            "info",
            `Launcher ${check.launcher.latest} ist verfügbar – beim nächsten Start wird er installiert.`,
            { ttlMs: 12000 },
          );
        })
        .catch(() => undefined);
    }, 15 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [ready, config.launch.autoUpdate, pushToast]);

  // --- Debounced config autosave -----------------------------------------
  useEffect(() => {
    if (!ready || !dirtyRef.current) return;
    setSaving("saving");
    const timer = window.setTimeout(async () => {
      try {
        await invoke<LauncherConfig>("save_config", { config });
        setSaving("saved");
        window.setTimeout(() => {
          setSaving((current) => (current === "saved" ? "idle" : current));
        }, 1600);
      } catch (error) {
        setSaving("error");
        pushToast("error", errorMessage(error));
      }
    }, 650);

    return () => window.clearTimeout(timer);
  }, [config, ready, pushToast]);

  // Theme variables follow the appearance settings. Keeping them on :root
  // lets every feature CSS file use the same glass and radius tokens.
  useEffect(() => {
    const root = document.documentElement;
    const {
      accent,
      cornerRadius,
      backgroundColor,
      backgroundImage,
      tileTint,
      tileOpacity,
      textColor,
      fontFamily,
    } = config.appearance;
    const radius = Math.min(28, Math.max(0, Math.round(cornerRadius)));

    root.style.setProperty("--accent", accent);
    root.style.setProperty("--accent-contrast", readableTextOn(accent));
    root.style.setProperty("--radius", `${radius}px`);
    root.style.setProperty("--radius-sm", `${Math.round(radius * 0.55)}px`);
    root.style.setProperty("--radius-xs", `${Math.round(radius * 0.38)}px`);
    root.style.setProperty("--radius-lg", `${radius + 8}px`);
    root.style.setProperty("--bg-base", backgroundColor);
    root.style.setProperty("--tile-tint", tileTint);
    root.style.setProperty(
      "--tile-strength",
      String(Math.min(100, Math.max(0, tileOpacity)) / 100),
    );

    // Text colour: the muted tones are derived so the hierarchy survives any
    // pick. A missing value (config written before this setting existed) falls
    // back to the default ink instead of an empty custom property.
    const ink = textColor || "#f3f8ff";
    root.style.setProperty("--text", ink);
    root.style.setProperty("--muted", `color-mix(in srgb, ${ink} 78%, ${backgroundColor})`);
    root.style.setProperty("--muted-dim", `color-mix(in srgb, ${ink} 56%, ${backgroundColor})`);

    const font = resolveFont(fontFamily);
    root.style.setProperty("--font-ui", font.stack);
    root.style.setProperty("--font-display", font.display ?? font.stack);

    if (backgroundImage) {
      root.style.setProperty("--custom-bg-image", `url("${backgroundImage}")`);
    } else {
      root.style.removeProperty("--custom-bg-image");
    }
  }, [
    config.appearance.accent,
    config.appearance.cornerRadius,
    config.appearance.backgroundColor,
    config.appearance.backgroundImage,
    config.appearance.tileTint,
    config.appearance.tileOpacity,
    config.appearance.textColor,
    config.appearance.fontFamily,
  ]);

  // --- Unread messages ---------------------------------------------------
  // One quiet overview call every 20 s: it keeps the badges current and doubles
  // as the presence heartbeat, so friends see "online" without opening the tab.
  useEffect(() => {
    if (!account) {
      unreadRef.current = {};
      groupUnreadRef.current = {};
      setUnreadMessages(0);
      return;
    }
    let cancelled = false;

    const tick = async () => {
      try {
        const snapshot = await friendsApi.overview();
        if (cancelled) return;
        const counts = snapshot.unread ?? {};
        const previous = unreadRef.current;
        for (const friend of snapshot.friends) {
          const before = previous[friend.uuid] ?? 0;
          const current = counts[friend.uuid] ?? 0;
          if (current > before) {
            // Show what was written, so the toast is answerable at a glance.
            let snippet = "";
            try {
              const thread = await friendsApi.messages(friend.uuid, 0);
              const last =
                [...thread.messages]
                  .reverse()
                  .find((message) => message.from !== snapshot.me.uuid) ??
                thread.messages[thread.messages.length - 1];
              if (last) snippet = messageSnippet(last.body, last.kind);
            } catch {
              /* the preview is optional; the toast still opens the chat */
            }
            pushToast(
              "info",
              snippet ? `${friend.name}: ${snippet}` : `Neue Nachricht von ${friend.name}.`,
              {
                chat: { kind: "friend", uuid: friend.uuid, name: friend.name },
                ttlMs: 9000,
              },
            );
          }
        }
        // Group chats count towards the same sidebar badge.
        const groupCounts: Record<number, number> = {};
        for (const group of snapshot.groups ?? []) {
          const current = group.unread ?? 0;
          groupCounts[group.id] = current;
          if (current > (groupUnreadRef.current[group.id] ?? 0)) {
            const last = group.last;
            const snippet = last ? messageSnippet(last.body, last.kind) : "";
            const who = last?.fromName?.trim();
            pushToast(
              "info",
              snippet
                ? `${group.name}${who ? ` · ${who}` : ""}: ${snippet}`
                : `Neue Nachricht in ${group.name}.`,
              {
                chat: { kind: "group", id: group.id, name: group.name },
                ttlMs: 9000,
              },
            );
          }
        }
        // A party member who presses Play announces it in their presence
        // detail; everyone else gets a prompt at the bottom of the launcher.
        const party = (snapshot.groups ?? []).find(
          (group) => group.name.trim().toLowerCase() === "party",
        );
        if (party) {
          for (const member of party.members) {
            if (member.uuid === snapshot.me.uuid) continue;
            const friend = snapshot.friends.find((entry) => entry.uuid === member.uuid);
            const detail = friend?.detail ?? "";
            if (!detail.startsWith(LAUNCH_DETAIL_PREFIX)) continue;
            const started = Number(detail.slice(LAUNCH_DETAIL_PREFIX.length));
            if (!Number.isFinite(started) || Date.now() - started > LAUNCH_INVITE_WINDOW) {
              continue;
            }
            const key = `${member.uuid}:${started}`;
            if (dismissedInvites.current.has(key)) continue;
            setLaunchInvite((current) =>
              current?.key === key
                ? current
                : { name: friend?.name ?? member.name, key },
            );
            break;
          }
        }
        groupUnreadRef.current = groupCounts;
        unreadRef.current = counts;
        setUnreadMessages(
          Object.values(counts).reduce((sum, value) => sum + value, 0) +
            Object.values(groupCounts).reduce((sum, value) => sum + value, 0),
        );
      } catch {
        /* offline or not registered yet — the tab shows the reason */
      }
    };

    void tick();
    const timer = window.setInterval(() => void tick(), 20_000);
    // Pushes arrive over the WebSocket; the timer above is only the fallback for
    // a dropped connection.
    let dispose: (() => void) | undefined;
    void listenEvent("friends://event", () => void tick()).then((cleanup) => {
      if (cancelled) cleanup();
      else dispose = cleanup;
    });
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      dispose?.();
    };
  }, [account, pushToast]);

  // Install progress from the automatic game downloader.
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let active = true;

    listenEvent<InstallProgress>("install://progress", (progress) => {
      setInstallProgress(progress.stage === "done" ? null : progress);
    })
      .then((dispose) => {
        if (active) cleanup = dispose;
      })
      .catch(() => {
        /* events are only available in the desktop app */
      });

    return () => {
      active = false;
      cleanup?.();
    };
  }, []);

  // --- Auth events from Rust ---------------------------------------------
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let active = true;

    listenEvent<AuthSnapshot>("auth://changed", (snapshot) => {
      setAccount(snapshot.account);
      setPending(snapshot.pending);
      setAccounts(snapshot.accounts ?? (snapshot.account ? [snapshot.account] : []));
      const username = snapshot.account?.username ?? null;
      if (username && username !== lastAccountRef.current) {
        pushToast("success", `Angemeldet als ${username}.`);
      }
      lastAccountRef.current = username;
    })
      .then((dispose) => {
        if (active) cleanup = dispose;
      })
      .catch(() => {
        /* events are only available in the desktop app */
      });

    return () => {
      active = false;
      cleanup?.();
    };
  }, [pushToast]);

  const refreshSystem = useCallback(async () => {
    try {
      setSystem(await invoke<SystemInfo>("system_info"));
    } catch (error) {
      pushToast("error", errorMessage(error));
    }
  }, [pushToast]);

  const resetConfig = useCallback(async () => {
    try {
      const fresh = await invoke<LauncherConfig>("reset_config");
      dirtyRef.current = false;
      setConfig(fresh);
      setSaving("idle");
      setSystem(await invoke<SystemInfo>("system_info"));
      pushToast("info", "Einstellungen zurückgesetzt.");
    } catch (error) {
      pushToast("error", errorMessage(error));
    }
  }, [pushToast]);

  const signIn = useCallback(async () => {
    try {
      setPending(await invoke<PendingLogin>("auth_begin_login"));
    } catch (error) {
      pushToast("error", errorMessage(error));
    }
  }, [pushToast]);

  const cancelSignIn = useCallback(async () => {
    try {
      const snapshot = await invoke<AuthSnapshot>("auth_cancel_login");
      setPending(snapshot.pending);
    } catch (error) {
      pushToast("error", errorMessage(error));
    }
  }, [pushToast]);

  const signOut = useCallback(async () => {
    try {
      const snapshot = await invoke<AuthSnapshot>("auth_sign_out");
      setAccount(snapshot.account);
      setPending(snapshot.pending);
      setAccounts(snapshot.accounts ?? []);
      lastAccountRef.current = null;
      pushToast("info", "Microsoft-Konto abgemeldet.");
    } catch (error) {
      pushToast("error", errorMessage(error));
    }
  }, [pushToast]);

  const switchAccount = useCallback(
    async (uuid: string) => {
      try {
        const snapshot = await invoke<AuthSnapshot>("auth_switch", { uuid });
        setAccount(snapshot.account);
        setPending(snapshot.pending);
        setAccounts(snapshot.accounts);
        lastAccountRef.current = snapshot.account?.username ?? null;
        pushToast("success", `Konto gewechselt: ${snapshot.account?.username ?? "unbekannt"}.`);
      } catch (error) {
        pushToast("error", errorMessage(error));
      }
    },
    [pushToast],
  );

  const removeAccount = useCallback(
    async (uuid: string) => {
      try {
        const snapshot = await invoke<AuthSnapshot>("auth_remove", { uuid });
        setAccount(snapshot.account);
        setAccounts(snapshot.accounts);
        lastAccountRef.current = snapshot.account?.username ?? null;
        pushToast("info", "Konto entfernt.");
      } catch (error) {
        pushToast("error", errorMessage(error));
      }
    },
    [pushToast],
  );

  const openAuthPopup = useCallback(
    async (url: string) => {
      try {
        await invoke("open_auth_popup", { url });
      } catch (error) {
        pushToast("error", errorMessage(error));
      }
    },
    [pushToast],
  );

  const openAuthPrivate = useCallback(
    async (url: string) => {
      try {
        await invoke("open_auth_private", { url });
      } catch (error) {
        pushToast("error", errorMessage(error));
      }
    },
    [pushToast],
  );

  const rememberSkin = useCallback(
    (name: string, dataUrl: string, model: SkinModel) => {
      const entry: CustomSkin = {
        id: `skin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        dataUrl,
        model,
        addedAt: new Date().toISOString(),
      };
      updateConfig((current) => {
        const history = current.profile.customSkins.filter((skin) => skin.dataUrl !== dataUrl);
        return {
          ...current,
          profile: {
            ...current.profile,
            customSkinDataUrl: dataUrl,
            skinModel: model,
            customSkins: [entry, ...history].slice(0, 24),
          },
        };
      });
    },
    [updateConfig],
  );

  const removeSkin = useCallback(
    (id: string) => {
      updateConfig((current) => {
        const removed = current.profile.customSkins.find((skin) => skin.id === id);
        return {
          ...current,
          profile: {
            ...current.profile,
            customSkins: current.profile.customSkins.filter((skin) => skin.id !== id),
            customSkinDataUrl:
              removed && current.profile.customSkinDataUrl === removed.dataUrl
                ? null
                : current.profile.customSkinDataUrl,
          },
        };
      });
    },
    [updateConfig],
  );

  const refreshNews = useCallback(async () => {
    try {
      const feed = await invoke<NewsFeed>("fetch_news");
      if (feed.items.length > 0) {
        setNews(mergeNews(feed.items));
        setNewsSource("remote");
        pushToast("success", `${feed.items.length} Meldungen geladen.`);
      } else {
        pushToast("info", feed.message ?? "Kein Remote-Feed konfiguriert.");
      }
    } catch (error) {
      pushToast("error", errorMessage(error));
    }
  }, [pushToast]);

  /**
   * Mirrors the equipped cosmetics to the shared server (best effort).
   *
   * The game switches its modules by name, so module names travel instead of
   * ids. Sending them here means another PC (or the next game start) picks the
   * same cosmetics up even when this launcher is closed.
   */
  const pushCosmeticLoadout = useCallback((profile: LauncherConfig["profile"]) => {
    // An empty selection is published too: clearing every cosmetic is a change
    // the party has to see like any other.
    void invoke("sync_cosmetic_loadout", {
      loadout: cosmeticLoadoutString(profile),
    }).catch(() => {
      /* signed out, offline or an older server: the local config still applies */
    });
  }, []);

  // The loadout string covers the whole outfit (cosmetics, cape, skin, scale),
  // so any change republishes it. The previous dependency list only watched the
  // skin fields, which left friends seeing the old cosmetics until a restart.
  const loadoutSignature = cosmeticLoadoutString(config.profile);

  useEffect(() => {
    if (!ready) return;
    const publish = () => pushCosmeticLoadout(config.profile);
    publish();
    // One lost push (signing in, short network drop) used to stay lost until
    // the next restart; the party polls, so a quiet repeat fixes it.
    const timer = window.setInterval(publish, 90_000);
    window.addEventListener("focus", publish);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", publish);
    };
  }, [ready, loadoutSignature, pushCosmeticLoadout]);

  const launch = useCallback(
    async (options?: {
      instanceId?: string;
      config?: LauncherConfig;
      announce?: boolean;
      server?: string;
    }) => {
      if (launching || starting) return;
      // Remember which instance is starting, so both the Play screen and the
      // instance cards can offer "Abbrechen" while the files are downloading.
      setLaunchingInstanceId(
        options?.instanceId ?? (options?.config ?? config).activeInstanceId,
      );
      setLaunching(true);
      setStarting(true);
      try {
        // A direct instance start may follow an unsaved version/loader change;
        // persist it first so the Rust side resolves the same setup.
        if (options?.instanceId && options.config) {
          await invoke<LauncherConfig>("save_config", { config: options.config });
        }
        // Another PC may have equipped something since the last start.
        pushCosmeticLoadout(options?.config?.profile ?? config.profile);
        // Tell the party that this player is starting, so their launchers can
        // offer to start as well. Cleared again after a short window. Starting
        // from a party prompt stays quiet: the others already started.
        if (options?.announce !== false) {
          void friendsApi
            .setDetail(`${LAUNCH_DETAIL_PREFIX}${Date.now()}`)
            .catch(() => {
              /* not registered on the friends server */
            });
          window.setTimeout(() => {
            void friendsApi.setDetail(null).catch(() => {
              /* best effort */
            });
          }, 150_000);
        }
        const result = await invoke<LaunchResult>("launch_game", {
          ...(options?.instanceId ? { instanceId: options.instanceId } : {}),
          ...(options?.server ? { server: options.server } : {}),
        });
        pushToast("success", `${result.version} gestartet.`);
        void refreshSystem();
        // Keep the button in its loading state until the game window is up.
        window.setTimeout(() => setStarting(false), 7000);
      } catch (error) {
        setStarting(false);
        const code = errorCode(error);
        // Cancelling is not a failure: no error toast, just a short note.
        if (code === "cancelled") {
          pushToast("info", "Start abgebrochen.");
          return;
        }
        pushToast(
          code === "version_missing" || code === "java_missing" ? "info" : "error",
          errorMessage(error),
        );
      } finally {
        setLaunching(false);
        setLaunchingInstanceId(null);
        setInstallProgress(null);
      }
    },
    [launching, starting, pushToast, refreshSystem, pushCosmeticLoadout, config.profile],
  );

  const cancelLaunch = useCallback(() => {
    void invoke("cancel_launch").catch(() => {
      /* older backend without cancellation support */
    });
  }, []);

  const stopInstance = useCallback(
    async (instanceId: string) => {
      try {
        const stopped = await invoke<boolean>("stop_instance", { instanceId });
        const ids = await invoke<string[]>("running_instances").catch(() => []);
        setRunningInstances(ids);
        pushToast(
          "info",
          stopped ? "Instanz gestoppt." : "Diese Instanz läuft schon nicht mehr.",
        );
      } catch (error) {
        pushToast("error", errorMessage(error));
      }
    },
    [pushToast],
  );

  // Every game writes a heartbeat into the config folder of its own game
  // directory while it stays open. Rust turns that into instance ids, so the
  // favourites list can mark the versions that are already running.
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    const load = async () => {
      try {
        const ids = await invoke<string[]>("running_instances");
        if (!alive) return;
        const signature = ids.join("|");
        setRunningInstances((current) =>
          current.join("|") === signature ? current : ids,
        );
      } catch {
        /* an older backend without the command simply shows no badge */
      }
    };
    void load();
    const timer = window.setInterval(load, 6000);
    window.addEventListener("focus", load);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, [ready]);

  // Publish the skin the launcher draws, so the party stage shows the exact
  // skin of the other account right away (custom PNGs included) instead of
  // waiting for Mojang's texture cache. Republished once a minute in case the
  // first attempt ran before the friends identity was ready.
  useEffect(() => {
    if (!ready) return;
    const source = profileSkinSource(config.profile, account);
    const publish = () => {
      // Always publish the exact PNG this launcher draws, account skins too:
      // Mojang's session lookup often has no cached texture for a friend, which
      // left their figure wearing the launcher's default skin.
      const skin = source.dataUrl ?? bundledSkinDataUrl(source.skinId);
      void friendsApi.publishSkin(skin, source.skinModel).catch(() => {
        /* old server without /v1/skins: Mojang fallback still applies */
      });
    };
    publish();
    const timer = window.setInterval(publish, 60_000);
    return () => window.clearInterval(timer);
  }, [
    ready,
    account,
    config.profile.skinId,
    config.profile.skinModel,
    config.profile.customSkinDataUrl,
    config.profile.useAccountSkin,
    config.profile.playerScale,
  ]);

  // Report the server Minecraft is on right now, so party members can join it
  // with one click. The mod writes the address while the game runs; the detail
  // is the only channel the friends server already shares with the party.
  useEffect(() => {
    if (!ready || !account) return;
    let active = true;
    let published: string | null = null;
    let publishedAt = 0;

    const sync = async () => {
      try {
        const presence = await invoke<{
          running: boolean;
          server: string | null;
          name: string | null;
        }>("game_presence");
        if (!active) return;
        const detail =
          presence.running && presence.server
            ? `${SERVER_DETAIL_PREFIX}${presence.server}|${presence.name ?? presence.server}`
            : null;
        // Republished every 30 s: a start announcement temporarily replaces the
        // detail on the server, and the line has to come back afterwards.
        const stale = detail !== null && Date.now() - publishedAt > 30_000;
        if (detail === published && !stale) return;
        if (detail === null && published === null) return;
        published = detail;
        publishedAt = Date.now();
        await friendsApi.setDetail(detail);
      } catch {
        /* not registered or the game bridge is missing: nothing to report */
      }
    };

    void sync();
    const timer = window.setInterval(() => void sync(), 5_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [ready, account]);

  const equipCosmetic = useCallback(
    async (category: CosmeticCategory, id: string) => {
      const updated = normalizeCosmeticProfile({
        ...config.profile,
        ...profilePatchForCosmetic(config.profile, category, id),
      });
      updateConfig((current) => ({ ...current, profile: updated }));
      try {
        // Written straight away: the loadout file plus the game's module flags,
        // so the cosmetic is worn on the next start without any extra click.
        await invoke("write_cosmetic_loadout", {
          selection: updated.cosmeticSelection,
          moduleNames: moduleNamesFor(updated.cosmeticSelection),
          knownModuleNames: KNOWN_COSMETIC_MODULES,
        });
        pushCosmeticLoadout(updated);
        const label = cosmeticItemById(id)?.name ?? id;
        pushToast(
          "success",
          id === "none"
            ? `${category} geleert.`
            : `Cosmetic „${label}“ wird jetzt im Spiel getragen.`,
        );
      } catch (error) {
        pushToast("error", errorMessage(error));
      }
    },
    [config.profile, updateConfig, pushToast],
  );

  const syncCosmeticsFromGame = useCallback(
    async (announce = false) => {
      setCosmeticSyncing(true);
      try {
        // `null` means the game has never written a config; keep the launcher's
        // selection in that case instead of silently clearing it.
        const enabled = await invoke<string[] | null>("read_cosmetic_loadout", {
          moduleNames: Array.from(COSMETIC_MODULE_NAMES.values()),
        });
        if (enabled === null) {
          if (announce) pushToast("info", "Noch kein Cosmetic-Loadout im Spiel vorhanden.");
          return;
        }
        const selection = enabled
          .map((name) => COSMETIC_IDS_BY_MODULE.get(name))
          .filter((id): id is string => Boolean(id));
        updateConfig((current) => ({
          ...current,
          profile: normalizeCosmeticProfile({ ...current.profile, cosmeticSelection: selection }),
        }));
        // Keep the shared file in step with the game, otherwise the next start
        // would re-apply the older launcher loadout and undo in-game changes.
        await invoke("write_cosmetic_loadout", {
          selection,
          moduleNames: moduleNamesFor(selection),
          knownModuleNames: KNOWN_COSMETIC_MODULES,
        });
        if (announce) {
          pushToast("success", `${selection.length} Cosmetics aus Minecraft übernommen.`);
        }
      } catch (error) {
        if (announce) pushToast("error", errorMessage(error));
      } finally {
        setCosmeticSyncing(false);
      }
    },
    [updateConfig, pushToast],
  );

  // Import the loadout left by the game once on startup. No toast: this is a
  // background sync and must not interrupt whatever the user is doing.
  useEffect(() => {
    if (ready) void syncCosmeticsFromGame(false);
  }, [ready, syncCosmeticsFromGame]);

  const openExternal = useCallback(
    async (url: string) => {
      try {
        await openExternalUrl(url);
      } catch (error) {
        pushToast("error", errorMessage(error));
      }
    },
    [pushToast],
  );

  const value = useMemo<LauncherContextValue>(
    () => ({
      ready,
      config,
      system,
      account,
      pending,
      accounts,
      news,
      newsSource,
      versions,
      versionsSource,
      versionsLoading,
      refreshVersions,
      installProgress,
      saving,
      launching,
      starting,
      launchingInstanceId,
      runningInstances,
      toasts,
      unreadMessages,
      launchInvite,
      dismissLaunchInvite,
      updateConfig,
      updateSection,
      resetConfig,
      refreshSystem,
      signIn,
      cancelSignIn,
      signOut,
      switchAccount,
      removeAccount,
      openAuthPopup,
      openAuthPrivate,
      rememberSkin,
      removeSkin,
      refreshNews,
      launch,
      cancelLaunch,
      stopInstance,
      equipCosmetic,
      syncCosmeticsFromGame,
      cosmeticSyncing,
      openExternal,
      pushToast,
      dismissToast,
    }),
    [
      ready,
      config,
      system,
      account,
      pending,
      accounts,
      news,
      newsSource,
      versions,
      versionsSource,
      versionsLoading,
      refreshVersions,
      installProgress,
      saving,
      launching,
      starting,
      launchingInstanceId,
      runningInstances,
      toasts,
      unreadMessages,
      launchInvite,
      dismissLaunchInvite,
      updateConfig,
      resetConfig,
      refreshSystem,
      signIn,
      cancelSignIn,
      signOut,
      switchAccount,
      removeAccount,
      openAuthPopup,
      openAuthPrivate,
      rememberSkin,
      removeSkin,
      refreshNews,
      launch,
      cancelLaunch,
      stopInstance,
      equipCosmetic,
      syncCosmeticsFromGame,
      cosmeticSyncing,
      openExternal,
      pushToast,
      dismissToast,
    ],
  );

  return <LauncherContext.Provider value={value}>{children}</LauncherContext.Provider>;
}

export function useLauncher(): LauncherContextValue {
  const context = useContext(LauncherContext);
  if (!context) {
    throw new Error("useLauncher muss innerhalb von <LauncherProvider> verwendet werden.");
  }
  return context;
}
