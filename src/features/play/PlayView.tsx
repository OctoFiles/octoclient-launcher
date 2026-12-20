import {
  Check,
  ChevronUp,
  LayoutGrid,
  Layers,
  Newspaper,
  Palette,
  Play,
  Square,
  Star,
  Users,
  X,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";

import { SkinFigure } from "../../components/ui/SkinFigure";
import { NEWS_ITEMS } from "../../data/news";
import { findLoader } from "../../data/versions";
import { resolveFont } from "../../lib/fonts";
import { activateInstance, activeInstance, favoriteInstances } from "../../lib/instances";
import { friendsApi, type FriendsSnapshot } from "../../lib/friends";
import { applySkinToMinecraft } from "../../lib/skin-apply";
import { profileSkinSource } from "../../lib/skin-source";
import type { CustomSkin, PageId, PlayWidget, PlayWidgetKind } from "../../lib/types";
import { useLauncher } from "../../state/LauncherProvider";
import { PartyStage } from "./PartyStage";
import "./play.css";

interface PlayViewProps {
  onNavigate: (page: PageId) => void;
  onRequireAuth: () => void;
}

function installStageLabel(stage: string): string {
  switch (stage) {
    case "version":
      return "Version wird geladen";
    case "libraries":
      return "Bibliotheken";
    case "assets":
      return "Assets";
    case "fabric":
      return "Fabric-Loader";
    case "mods":
      return "Performance-Mods";
    case "runtime":
      return "Java wird installiert";
    default:
      return "Installation";
  }
}

interface FavoriteServer {
  name: string;
  address: string;
  /** Base64 PNG from the in-game server list; null when the server has none. */
  icon: string | null;
}

/** Blocky fallback icon in the style of the vanilla server list. */
const DEFAULT_SERVER_ICON =
  "data:image/svg+xml;charset=utf-8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" shape-rendering="crispEdges">` +
      `<rect width="16" height="16" fill="#5a8f3d"/>` +
      `<rect width="16" height="5" fill="#7cc45a"/>` +
      `<rect y="5" width="16" height="2" fill="#3f6b2b"/>` +
      `<rect y="7" width="16" height="9" fill="#8a6a43"/>` +
      `<rect x="1" y="8" width="3" height="3" fill="#6f5333"/>` +
      `<rect x="6" y="10" width="4" height="3" fill="#6f5333"/>` +
      `<rect x="11" y="8" width="3" height="3" fill="#6f5333"/>` +
      `</svg>`,
  );

const WIDGET_DEFS: Record<
  PlayWidgetKind,
  { title: string; icon: typeof Users }
> = {
  friends: { title: "Freunde", icon: Users },
  news: { title: "News", icon: Newspaper },
  instances: { title: "Instanzen", icon: Layers },
  skins: { title: "Skins", icon: Star },
};

/** Keeps a widget fully inside the window; `max` is 100 − widget width. */
const clampPercent = (value: number, max = 100) =>
  Math.min(Math.max(0, max), Math.max(0, value));

/** Short date for the news widget: "27.11." */
function shortDate(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
}

export function PlayView({ onNavigate, onRequireAuth }: PlayViewProps) {
  const {
    config,
    account,
    launching,
    starting,
    runningInstances,
    installProgress,
    launch,
    cancelLaunch,
    stopInstance,
    updateConfig,
    pushToast,
  } = useLauncher();
  const [menuOpen, setMenuOpen] = useState(false);
  const [servers, setServers] = useState<FavoriteServer[]>([]);
  const switcherRef = useRef<HTMLDivElement>(null);
  // Free layout of the Play screen; widgets are placed (and dragged) in percent.
  const [editing, setEditing] = useState(false);
  const [dragPreview, setDragPreview] = useState<{ id: string; x: number; y: number } | null>(null);
  const [dragOffset, setDragOffset] = useState<{
    dx: number;
    dy: number;
    /** Widget size in percent of the window, so it cannot leave the screen. */
    w: number;
    h: number;
  } | null>(null);
  const [party, setParty] = useState<FriendsSnapshot | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);

  const active = activeInstance(config);
  const favorites = favoriteInstances(config);
  const versionLabel = active.version;
  const loader = findLoader(active.modProfile);
  const skinSource = profileSkinSource(config.profile, account);
  const skinDataUrl = skinSource.dataUrl;
  const busy = launching || starting;
  const widgets = config.playWidgets ?? [];
  const hasFriendsWidget = widgets.some((widget) => widget.kind === "friends");
  const onlineFriends = party?.friends.filter((friend) => friend.status !== "offline") ?? [];
  const activeSkinDataUrl = config.profile.customSkinDataUrl;
  // Widget look from the settings, handed to the CSS as custom properties.
  const widgetStyle = config.playWidgetStyle;
  const widgetVars = {
    "--wg-accent": widgetStyle.accent,
    "--wg-bg": widgetStyle.background,
    "--wg-alpha": `${widgetStyle.opacity}%`,
    "--wg-text": widgetStyle.textColor,
    "--wg-font": resolveFont(widgetStyle.fontFamily).stack,
    "--wg-size": `${widgetStyle.fontSize}px`,
    "--wg-radius": `${widgetStyle.cornerRadius}px`,
  } as CSSProperties;
  const activeRunning = runningInstances.includes(active.id);
  const installPercent =
    installProgress && installProgress.total > 0
      ? Math.min(100, Math.round((installProgress.current / installProgress.total) * 100))
      : 0;

  // Close the instance menu on outside click or Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!switcherRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  // Favourites are starred in the mod's multiplayer list and written into the
  // shared game config, so they show up here without any extra setup.
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const list = await invoke<FavoriteServer[]>("favorite_servers");
        if (alive) setServers(list);
      } catch {
        /* no favourites yet, or an older backend */
      }
    };
    void load();
    const timer = window.setInterval(load, 20_000);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  // Friends list for the friends widget, refreshed while it is placed.
  useEffect(() => {
    if (!hasFriendsWidget) return;
    let alive = true;
    const load = () => {
      friendsApi
        .overview()
        .then((next) => {
          if (alive) setParty(next);
        })
        .catch(() => {
          /* signed out or offline: the widget simply stays empty */
        });
    };
    load();
    const timer = window.setInterval(load, 30_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [hasFriendsWidget]);

  const addWidget = (kind: PlayWidgetKind) => {
    const id = `${kind}-${Date.now().toString(36)}`;
    updateConfig((current) => {
      const existing = current.playWidgets ?? [];
      if (existing.length >= 12) return current;
      const slot = existing.length;
      return {
        ...current,
        playWidgets: [
          ...existing,
          { id, kind, x: 6 + ((slot * 8) % 40), y: 10 + ((slot * 14) % 48) },
        ],
      };
    });
  };

  const removeWidget = (id: string) => {
    updateConfig((current) => ({
      ...current,
      playWidgets: (current.playWidgets ?? []).filter((widget) => widget.id !== id),
    }));
  };

  // Palette buttons switch a kind on and off again, so a widget can always be
  // removed even when its own cross is hard to hit.
  const toggleWidget = (kind: PlayWidgetKind) => {
    if (widgets.some((widget) => widget.kind === kind)) {
      updateConfig((current) => ({
        ...current,
        playWidgets: (current.playWidgets ?? []).filter((widget) => widget.kind !== kind),
      }));
      return;
    }
    addWidget(kind);
  };

  const startWidgetDrag = (
    event: ReactPointerEvent<HTMLElement>,
    widget: PlayWidget,
  ) => {
    if (!editing) return;
    // Buttons inside the bar (the close cross) must stay clickable: capturing
    // the pointer on the header would steal their click.
    if ((event.target as HTMLElement).closest("button")) return;
    const surface = surfaceRef.current;
    if (!surface) return;
    const rect = surface.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * 100;
    const y = ((event.clientY - rect.top) / rect.height) * 100;
    const box = event.currentTarget.closest(".play-widget")?.getBoundingClientRect();
    setDragOffset({
      dx: x - widget.x,
      dy: y - widget.y,
      w: box ? (box.width / rect.width) * 100 : 0,
      h: box ? (box.height / rect.height) * 100 : 0,
    });
    setDragPreview({ id: widget.id, x: widget.x, y: widget.y });
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveWidget = (event: ReactPointerEvent<HTMLElement>) => {
    if (!editing || !dragOffset || !dragPreview) return;
    const surface = surfaceRef.current;
    if (!surface) return;
    const rect = surface.getBoundingClientRect();
    setDragPreview({
      id: dragPreview.id,
      x: ((event.clientX - rect.left) / rect.width) * 100 - dragOffset.dx,
      y: ((event.clientY - rect.top) / rect.height) * 100 - dragOffset.dy,
    });
  };

  const endWidgetDrag = () => {
    if (dragPreview) {
      const { id, x, y } = dragPreview;
      const maxX = 100 - (dragOffset?.w ?? 0);
      const maxY = 100 - (dragOffset?.h ?? 0);
      updateConfig((current) => ({
        ...current,
        playWidgets: (current.playWidgets ?? []).map((widget) =>
          widget.id === id
            ? {
                ...widget,
                x: clampPercent(x, maxX),
                y: clampPercent(y, maxY),
              }
            : widget,
        ),
      }));
    }
    setDragOffset(null);
    setDragPreview(null);
  };

  // Quick skin swap straight from the widget, without leaving the page. The
  // widget is a skin picker like the Skins tab, so the pick has to reach the
  // Minecraft account too — a config-only swap left the game on the old skin.
  const applyQuickSkin = (skin: CustomSkin | null) => {
    updateConfig((current) => ({
      ...current,
      profile: {
        ...current.profile,
        customSkinDataUrl: skin ? skin.dataUrl : null,
        useAccountSkin: !skin,
        skinModel: skin ? skin.model : current.profile.skinModel,
      },
    }));
    if (skin) void applySkinToMinecraft(skin.dataUrl, skin.model, skin.name, pushToast);
  };

  const handleJoin = (server: string) => {
    if (!account) {
      onRequireAuth();
      return;
    }
    void launch({ server });
  };

  // The button follows the picked instance: it starts a stopped instance and
  // stops the one that runs. Picking another favourite turns it back into PLAY.
  const handlePlay = () => {
    if (activeRunning) {
      void stopInstance(active.id);
      return;
    }
    if (!account) {
      onRequireAuth();
      return;
    }
    void launch();
  };

  const chooseInstance = (id: string) => {
    updateConfig((current) => activateInstance(current, id));
    setMenuOpen(false);
  };

  // Starts the picked instance straight away, in its own Minecraft window, so
  // a second client (for example to test the party) can run next to the first.
  const startInstance = (id: string) => {
    if (!account) {
      onRequireAuth();
      return;
    }
    const next = activateInstance(config, id);
    updateConfig(() => next);
    setMenuOpen(false);
    void launch({ instanceId: id, config: next });
  };

  return (
    <div className="view play-view">
      <header className="play-head">
        <div className="play-head__copy">
          <span className="eyebrow">OctoClient · Launcher</span>
          <h1 className="view-title">
            {account ? `Bereit, ${account.username}?` : "Willkommen bei OctoClient"}
          </h1>
        </div>

        <div className="play-head__side">
          <span
            className={["play-status", activeRunning ? "play-status--running" : ""]
              .filter(Boolean)
              .join(" ")}
            role="status"
          >
            <span className="play-status__dot" />
            {activeRunning ? `Läuft · ${active.name}` : account ? "Bereit" : "Nicht angemeldet"}
          </span>
          <button
            type="button"
            className={["play-layout-btn", editing ? "play-layout-btn--on" : ""]
              .filter(Boolean)
              .join(" ")}
            onClick={() => setEditing((value) => !value)}
            title="Widgets auf der Play-Seite platzieren"
            aria-pressed={editing}
          >
            <LayoutGrid size={13} />
            {editing ? "Fertig" : "Anpassen"}
          </button>
        </div>
      </header>

      <div className="play-stage-wrap">
        <div className="stage-backdrop" aria-hidden="true">
          <span className="stage-backdrop__floor" />
          <span className="stage-backdrop__halo" />
        </div>

        <PartyStage
          self={{
            skinId: config.profile.skinId,
            skinModel: config.profile.skinModel,
            capeId: config.profile.capeId,
            accessoryId: config.profile.accessoryId,
            headId: config.profile.headId,
            bandanaId: config.profile.bandanaId,
            wingId: config.profile.wingId,
            shieldId: config.profile.shieldId,
            skinDataUrlSrc: skinDataUrl,
            name: account?.username ?? "OctoClient",
            // The size slider is gone; a value picked earlier would keep the
            // figure inflated, so the stage always draws it at normal size.
            playerScale: 1,
          }}
          performance={config.appearance.performance}
          reduceMotion={config.appearance.reduceMotion}
        />

        <span className="stage-hint">Ziehen zum Drehen</span>
      </div>

      <div className="play-actions">
        <div className="play-instance" ref={switcherRef}>
          <button
            type="button"
            className={["play-instance__trigger", menuOpen ? "play-instance__trigger--open" : ""]
              .filter(Boolean)
              .join(" ")}
            onClick={() => setMenuOpen((current) => !current)}
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            title="Favorisierte Instanz wählen"
          >
            <Layers size={14} />
            <span className="play-instance__text">
              <strong>{active.name}</strong>
              <em>
                {versionLabel} · {loader.name}
              </em>
            </span>
            <ChevronUp
              size={15}
              className={["play-instance__chevron", menuOpen ? "play-instance__chevron--open" : ""]
                .filter(Boolean)
                .join(" ")}
            />
          </button>

          {menuOpen ? (
            <div className="instance-menu" role="menu" aria-label="Favorisierte Instanzen">
              <span className="instance-menu__title">Favorisierte Instanzen</span>
              {favorites.map((instance) => {
                const isActive = instance.id === active.id;
                const isRunning = runningInstances.includes(instance.id);
                const instanceLoader = findLoader(instance.modProfile);
                return (
                  <div
                    key={instance.id}
                    className={["instance-menu__item", isActive ? "instance-menu__item--active" : ""]
                      .filter(Boolean)
                      .join(" ")}
                  >
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={isActive}
                      className="instance-menu__pick"
                      onClick={() => chooseInstance(instance.id)}
                    >
                      <span className="instance-menu__text">
                        <strong>{instance.name}</strong>
                        <em>
                          {instance.version} · {instanceLoader.name}
                          {isRunning ? (
                            <span className="instance-menu__running">
                              <span className="instance-menu__running-dot" />
                              Läuft
                            </span>
                          ) : null}
                        </em>
                      </span>
                      {isActive ? <Check size={14} /> : null}
                    </button>
                    <button
                      type="button"
                      className="instance-menu__start"
                      title={`${instance.name} in einem eigenen Minecraft-Fenster starten`}
                      disabled={busy}
                      onClick={() =>
                        isRunning ? void stopInstance(instance.id) : startInstance(instance.id)
                      }
                      aria-label={
                        isRunning ? `${instance.name} stoppen` : `${instance.name} starten`
                      }
                    >
                      {isRunning ? (
                        <Square size={11} fill="currentColor" />
                      ) : (
                        <Play size={13} fill="currentColor" />
                      )}
                    </button>
                  </div>
                );
              })}
              {favorites.length === 0 ? (
                <p className="instance-menu__empty">Noch keine Favoriten markiert.</p>
              ) : null}
              <button
                type="button"
                className="instance-menu__manage"
                onClick={() => {
                  setMenuOpen(false);
                  onNavigate("instances");
                }}
              >
                Instanzen verwalten
              </button>
            </div>
          ) : null}
        </div>

        <div className="play-bar">
          {servers.length > 0 ? (
            <div className="play-favorites" aria-label="Favorisierte Server">
              {servers.map((server, index) => (
                <button
                  key={`${server.address}-${index}`}
                  type="button"
                  className="play-favorite"
                  title={`${server.name} · ${server.address}?`}
                  disabled={busy}
                  style={{
                    transform: `rotateY(${18 + index * 12}deg) translateZ(${-index * 26}px) scale(${Math.max(
                      0.74,
                      1 - index * 0.05,
                    )})`,
                    opacity: Math.max(0.38, 1 - index * 0.16),
                    zIndex: 40 - index,
                  }}
                  onClick={() => handleJoin(server.address)}
                >
                  <img
                    className="play-favorite__icon"
                    src={server.icon ? `data:image/png;base64,${server.icon}` : DEFAULT_SERVER_ICON}
                    alt=""
                    aria-hidden="true"
                    draggable={false}
                  />
                  <span className="play-favorite__text">
                    <strong>{server.name}</strong>
                    <em>{server.address}</em>
                  </span>
                </button>
              ))}
            </div>
          ) : null}
          <button
            type="button"
            className={[
              "play-button",
              busy ? "play-button--busy" : "",
              !busy && activeRunning ? "play-button--stop" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            onClick={handlePlay}
            disabled={busy}
            aria-busy={busy}
            title={
              activeRunning
                ? `${active.name} beenden`
                : `${active.name} starten`
            }
          >
            <span
              className={[
                "play-button__progress",
                installPercent > 0 ? "play-button__progress--determinate" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              aria-hidden="true"
            >
              <span style={installPercent > 0 ? { width: `${installPercent}%` } : undefined} />
            </span>
            <span className="play-button__icon">
              {busy ? (
                <span className="play-button__spinner" />
              ) : activeRunning ? (
                <Square size={20} fill="currentColor" />
              ) : (
                <Play size={22} fill="currentColor" />
              )}
            </span>
            <span className="play-button__label">
              {busy
                ? installPercent > 0
                  ? `${installPercent}%`
                  : "STARTET…"
                : activeRunning
                  ? "STOPPEN"
                  : "PLAY"}
            </span>
          </button>
          {launching ? (
            <button
              type="button"
              className="play-cancel"
              onClick={cancelLaunch}
              title="Download und Start dieses Versuchs abbrechen"
            >
              <X size={14} />
              Abbrechen
            </button>
          ) : null}
        </div>
        <p className="play-hint">
          {starting
            ? "Spielfenster öffnet sich…"
            : account
              ? "Bereit zum Start"
              : "Mit deinem Microsoft-Konto anmelden, um Minecraft zu starten."}
        </p>
        <button type="button" className="play-news" onClick={() => onNavigate("news")}>
          <span className="play-news__tag">Neu</span>
          <span className="play-news__title">{NEWS_ITEMS[0]?.title ?? "Alle News ansehen"}</span>
          <ChevronUp size={12} className="play-news__arrow" />
        </button>
        {installProgress ? (
          <div className="play-install" role="status" aria-live="polite">
            <div className="play-install__head">
              <span>
                {installStageLabel(installProgress.stage)}
                {installProgress.version ? ` · ${installProgress.version}` : ""}
              </span>
              {installProgress.total > 0 ? (
                <span>
                  {installProgress.current} / {installProgress.total}
                </span>
              ) : null}
            </div>
            {installProgress.total > 0 ? (
              <div className="play-install__bar">
                <span
                  style={{
                    width: `${Math.min(
                      100,
                      Math.round((installProgress.current / installProgress.total) * 100),
                    )}%`,
                  }}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Rendered into the window instead of this view: widgets can be dropped
          anywhere in the UI, not just inside the Play panel. */}
      {createPortal(
        <>
      {widgets.length > 0 || editing ? (
        <div className="play-widgets" ref={surfaceRef} style={widgetVars}>
          {widgets.map((widget) => {
            const def = WIDGET_DEFS[widget.kind];
            if (!def) return null;
            const Icon = def.icon;
            const shown = dragPreview?.id === widget.id ? dragPreview : widget;
            return (
              <section
                key={widget.id}
                className={[
                  "play-widget",
                  `play-widget--${widget.kind}`,
                  editing ? "play-widget--editing" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                style={{ left: `${shown.x}%`, top: `${shown.y}%` }}
              >
                <header
                  className="play-widget__head"
                  onPointerDown={(event) => startWidgetDrag(event, widget)}
                  onPointerMove={moveWidget}
                  onPointerUp={endWidgetDrag}
                  onPointerCancel={endWidgetDrag}
                >
                  <Icon size={13} />
                  <span>{def.title}</span>
                  {widget.kind === "friends" && onlineFriends.length > 0 ? (
                    <span className="play-widget__head-meta">{onlineFriends.length} online</span>
                  ) : null}
                  {widget.kind === "news" ? (
                    <span className="play-widget__head-meta">
                      {NEWS_ITEMS[0] ? `v${NEWS_ITEMS[0].version}` : ""}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className={["play-widget__remove", editing ? "" : "play-widget__remove--idle"]
                      .filter(Boolean)
                      .join(" ")}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() => removeWidget(widget.id)}
                    aria-label={`${def.title}-Widget entfernen`}
                    title="Widget entfernen"
                  >
                    <X size={12} />
                  </button>
                </header>

                <div className="play-widget__body">
                  {widget.kind === "friends" ? (
                    party?.friends.some((friend) => friend.status !== "offline") ? (
                      party.friends
                        .filter((friend) => friend.status !== "offline")
                        .slice(0, 4)
                        .map((friend) => (
                          <button
                            key={friend.uuid}
                            type="button"
                            className="play-widget__row"
                            onClick={() => onNavigate("friends")}
                          >
                            <span
                              className={`play-widget__dot play-widget__dot--${friend.status}`}
                            />
                            <span className="play-widget__name">{friend.name}</span>
                            <span className="play-widget__meta">
                              {friend.unread > 0
                                ? `${friend.unread} neu`
                                : friend.status === "ingame"
                                  ? "im Spiel"
                                  : "online"}
                            </span>
                          </button>
                        ))
                    ) : (
                      <button
                        type="button"
                        className="play-widget__row"
                        onClick={() => onNavigate("friends")}
                      >
                        <span className="play-widget__meta">Niemand online · Freunde öffnen</span>
                      </button>
                    )
                  ) : null}

                  {widget.kind === "news"
                    ? NEWS_ITEMS.slice(0, 3).map((item, index) => (
                        <button
                          key={item.id}
                          type="button"
                          className={[
                            "play-widget__row",
                            index === 0 ? "play-widget__row--lead" : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          onClick={() => onNavigate("news")}
                        >
                          <span className="play-widget__news-copy">
                            <span className="play-widget__name">{item.title}</span>
                            <span className="play-widget__meta">
                              v{item.version} · {shortDate(item.date)}
                            </span>
                          </span>
                          {index === 0 ? <span className="play-widget__tag">Neu</span> : null}
                        </button>
                      ))
                    : null}

                  {widget.kind === "instances" ? (
                    favorites.length > 0 ? (
                      favorites.slice(0, 4).map((instance) => (
                        <div
                          key={instance.id}
                          className="play-widget__row play-widget__row--static"
                        >
                          <span className="play-widget__name">{instance.name}</span>
                          <span className="play-widget__meta">
                            {instance.version} · {findLoader(instance.modProfile).name}
                          </span>
                          <button
                            type="button"
                            className="play-widget__play"
                            onClick={() => startInstance(instance.id)}
                            disabled={busy}
                            aria-label={`${instance.name} starten`}
                          >
                            <Play size={11} fill="currentColor" />
                          </button>
                        </div>
                      ))
                    ) : (
                      <span className="play-widget__empty">Keine Favoriten markiert.</span>
                    )
                  ) : null}

                  {widget.kind === "skins" ? (
                    <>
                      <div className="play-widget__skins">
                        {config.profile.customSkins.slice(0, 4).map((skin) => (
                          <button
                            key={skin.id}
                            type="button"
                            className={[
                              "play-widget__skin",
                              activeSkinDataUrl === skin.dataUrl ? "play-widget__skin--on" : "",
                            ]
                              .filter(Boolean)
                              .join(" ")}
                            onClick={() => applyQuickSkin(skin)}
                            title={`${skin.name} anziehen`}
                            aria-pressed={activeSkinDataUrl === skin.dataUrl}
                          >
                            <SkinFigure
                              skinId={config.profile.skinId}
                              skinDataUrlSrc={skin.dataUrl}
                              model={skin.model}
                              height={56}
                            />
                            <span className="play-widget__skin-name">{skin.name}</span>
                          </button>
                        ))}
                        <button
                          type="button"
                          className={[
                            "play-widget__skin",
                            !activeSkinDataUrl ? "play-widget__skin--on" : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          onClick={() => applyQuickSkin(null)}
                          title="Skin des Microsoft-Kontos"
                          aria-pressed={!activeSkinDataUrl}
                        >
                          <SkinFigure
                            skinId={config.profile.skinId}
                            skinDataUrlSrc={account?.skinDataUrl ?? null}
                            model={config.profile.skinModel}
                            height={56}
                          />
                          <span className="play-widget__skin-name">Konto</span>
                        </button>
                      </div>
                      <span className="play-widget__meta">
                        {config.profile.customSkins.length === 0
                          ? "Noch keine eigenen Skins gespeichert."
                          : "Klicken zum Anziehen"}
                      </span>
                    </>
                  ) : null}
                </div>
              </section>
            );
          })}
        </div>
      ) : null}

      {editing ? (
        <div className="play-palette">
          <span className="play-palette__label">Widgets hinzufügen</span>
          <div className="play-palette__list">
            {(Object.keys(WIDGET_DEFS) as PlayWidgetKind[]).map((kind) => {
              const def = WIDGET_DEFS[kind];
              const Icon = def.icon;
              const used = widgets.some((widget) => widget.kind === kind);
              return (
                <button
                  key={kind}
                  type="button"
                  className={["play-palette__btn", used ? "play-palette__btn--on" : ""]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={() => toggleWidget(kind)}
                  disabled={!used && widgets.length >= 12}
                  aria-pressed={used}
                  title={used ? `${def.title}-Widget entfernen` : `${def.title}-Widget hinzufügen`}
                >
                  <Icon size={13} />
                  {def.title}
                  {used ? <X size={11} /> : null}
                </button>
              );
            })}
            <button
              type="button"
              className="play-palette__btn play-palette__btn--style"
              onClick={() => {
                setEditing(false);
                onNavigate("settings");
              }}
              title="Farbe, Schrift und Größe der Widgets einstellen"
            >
              <Palette size={13} />
              Widget-Stil
            </button>
          </div>
          <span className="play-palette__hint">
            Ziehen = platzieren · Klick an/aus · X = entfernen
          </span>
        </div>
      ) : null}
        </>,
        document.body,
      )}

    </div>
  );
}
