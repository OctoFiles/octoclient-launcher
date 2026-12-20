import { useState, type CSSProperties } from "react";

// Global layout styles must load before feature-level CSS.
import "./styles/app.css";

import { GalaxyBackground } from "./components/galaxy/GalaxyBackground";
import { Sidebar } from "./components/navigation/Sidebar";
import { LaunchPrompt } from "./components/ui/LaunchPrompt";
import { Toasts } from "./components/ui/Toasts";
import { TitleBar } from "./components/window/TitleBar";
import { AuthModal } from "./features/auth/AuthModal";
import { FriendsView } from "./features/friends/FriendsView";
import { InstancesView } from "./features/instances/InstancesView";
import { NewsView } from "./features/news/NewsView";
import { PlayView } from "./features/play/PlayView";
import { SettingsView } from "./features/settings/SettingsView";
import { WorkshopView } from "./features/workshop/WorkshopView";
import { SkinsView } from "./features/skins/SkinsView";
import { useInterfaceSounds } from "./lib/sfx";
import type { PageId } from "./lib/types";
import { LauncherProvider, useLauncher, type ChatToastTarget } from "./state/LauncherProvider";
import "./styles/tiles.css";

function BootScreen() {
  return (
    <div className="boot-screen">
      <img src="/logo.png" alt="" width={64} height={64} draggable={false} />
      <span className="boot-screen__mark">OCTOCLIENT</span>
      <span className="boot-screen__sub">Launcher wird geladen…</span>
      <span className="boot-screen__bar" />
    </div>
  );
}

function Shell() {
  const { ready, config, toasts, dismissToast, launchInvite, dismissLaunchInvite, launch } =
    useLauncher();
  const [page, setPage] = useState<PageId>("play");
  const [authOpen, setAuthOpen] = useState(false);
  // A message toast asks the friends tab to open that conversation.
  const [chatRequest, setChatRequest] = useState<ChatToastTarget | null>(null);

  useInterfaceSounds(config.appearance.sounds);

  const backgroundMode = config.appearance.backgroundMode;
  const backgroundImage = config.appearance.backgroundImage;
  // Animated GIFs need a real <img> to keep playing. Every other image goes
  // through a CSS background: a full-size <img> layer makes WebKitGTK on
  // NVIDIA render the WebGL player completely black.
  const animatedBackground =
    typeof backgroundImage === "string" && /^data:image\/gif/i.test(backgroundImage);
  const photoBackground =
    backgroundMode === "image" && Boolean(backgroundImage) && !animatedBackground;

  return (
    <div
      className={`app-shell app-shell--bg-${backgroundMode}${photoBackground ? " app-shell--bg-photo" : ""}`}
      data-perf={config.appearance.performance}
      data-motion={config.appearance.reduceMotion ? "off" : "on"}
      style={
        photoBackground
          ? ({ "--shell-bg-image": `url("${backgroundImage}")` } as CSSProperties)
          : undefined
      }
    >
      {backgroundMode === "stars" ? (
        <GalaxyBackground
          performance={config.appearance.performance}
          reduceMotion={config.appearance.reduceMotion}
          showParticles={config.appearance.showParticles}
        />
      ) : null}

      {/* Plain <img> only for animated GIFs; static images use the CSS
          background above to avoid the WebKitGTK <img> + WebGL black-player bug. */}
      {backgroundMode === "image" && backgroundImage && animatedBackground ? (
        <img
          className="app-shell__bg"
          src={backgroundImage}
          alt=""
          aria-hidden="true"
        />
      ) : null}

      <div className="app-surface">
        <TitleBar onOpenAuth={() => setAuthOpen(true)} />

        <div className="app-body">
          <Sidebar page={page} onNavigate={setPage} />
          <main className="app-main">
            {!ready ? (
              <BootScreen />
            ) : (
              <>
                {page === "play" ? (
                  <PlayView
                    onNavigate={setPage}
                    onRequireAuth={() => setAuthOpen(true)}
                  />
                ) : null}
                {page === "friends" ? (
                  <FriendsView
                    chatRequest={chatRequest}
                    onChatOpened={() => setChatRequest(null)}
                  />
                ) : null}
                {page === "instances" ? <InstancesView /> : null}
                {page === "news" ? <NewsView /> : null}
                {page === "skins" ? <SkinsView /> : null}
                {page === "workshop" ? <WorkshopView /> : null}
                {page === "settings" ? <SettingsView /> : null}
              </>
            )}
          </main>
        </div>
      </div>

      <AuthModal open={authOpen} onClose={() => setAuthOpen(false)} />
      {launchInvite ? (
        <LaunchPrompt
          name={launchInvite.name}
          onStart={() => {
            dismissLaunchInvite();
            void launch({ announce: false });
          }}
          onDismiss={dismissLaunchInvite}
        />
      ) : null}
      <Toasts
        toasts={toasts}
        onDismiss={dismissToast}
        onOpenChat={(chat) => {
          setChatRequest(chat);
          setPage("friends");
        }}
      />
    </div>
  );
}

export default function App() {
  return (
    <LauncherProvider>
      <Shell />
    </LauncherProvider>
  );
}
