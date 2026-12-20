import {
  Check,
  Gamepad2,
  ImagePlus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  UserRound,
} from "lucide-react";
import {
  useCallback,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";

import { Button } from "../../components/ui/Button";
import { Segmented } from "../../components/ui/Segmented";
import { SkinFigure } from "../../components/ui/SkinFigure";
import { SkinHead } from "../../components/ui/SkinHead";
import { errorMessage, invoke, isDesktop } from "../../lib/bridge";
import { applySkinToMinecraft } from "../../lib/skin-apply";
import { profileSkinSource } from "../../lib/skin-source";
import type { ResolvedSkin, SkinModel } from "../../lib/types";
import { useLauncher } from "../../state/LauncherProvider";
import { getSkin } from "../play/minecraft/skin";
import { PlayerStage } from "../play/PlayerStage";
import { SkinsCosmetics } from "./SkinsCosmetics";
import "./skins.css";

/** Skin editing and the cosmetics catalogue share this tab. */
type SkinTab = "skin" | "cosmetics";

/** Reads a skin PNG from disk and checks the Minecraft skin dimensions. */
function readSkinPng(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.name.toLowerCase().endsWith(".png") && !file.type.includes("png")) {
      reject(new Error("Skins müssen PNG-Dateien sein."));
      return;
    }
    if (file.size > 2_000_000) {
      reject(new Error("Die Skin-Datei ist zu groß (maximal 2 MB)."));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Die Datei konnte nicht gelesen werden."));
    reader.onload = () => {
      const dataUrl = String(reader.result);
      const image = new Image();
      image.onerror = () => reject(new Error("Die Datei ist kein gültiges PNG."));
      image.onload = () => {
        if (image.width !== 64 || (image.height !== 64 && image.height !== 32)) {
          reject(
            new Error(
              `Skins müssen 64×64 oder 64×32 Pixel groß sein (dieses Bild: ${image.width}×${image.height}).`,
            ),
          );
          return;
        }
        resolve(dataUrl);
      };
      image.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

/** "27.11." for the gallery cards. */
function shortDate(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
}

export function SkinsView() {
  const { config, account, updateSection, rememberSkin, removeSkin, pushToast } = useLauncher();
  const skin = getSkin(config.profile.skinId);
  const customSkin = config.profile.customSkinDataUrl;
  const skinSource = profileSkinSource(config.profile, account);
  const skinDataUrl = skinSource.dataUrl;
  const skinModel = config.profile.skinModel;
  const history = config.profile.customSkins;

  const [tab, setTab] = useState<SkinTab>("skin");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [customName, setCustomName] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const activeHistory = history.find((entry) => entry.dataUrl === customSkin);
  const skinLabel = customSkin
    ? (activeHistory?.name ?? customName ?? "Eigener Skin")
    : skinSource.account
      ? "Microsoft-Skin"
      : skin.name;
  const modelLabel = skinModel === "slim" ? "Slim" : "Classic";
  const sourceLabel = customSkin
    ? "Eigene Datei"
    : skinSource.account
      ? "Microsoft-Konto"
      : "Launcher-Skin";
  const equippedCount = config.profile.cosmeticSelection.length;

  /** The stage is shared: skin preview on the left of both sub-tabs. */
  const stage = (
    <section className="skins-preview card">
      <span className="skins-preview__tag">
        {tab === "cosmetics" ? "Cosmetics-Vorschau" : "Vorschau"}
      </span>
      <PlayerStage
        skinId={skin.id}
        skinModel={skinModel}
        capeId={config.profile.capeId}
        accessoryId={config.profile.accessoryId}
        headId={config.profile.headId}
        bandanaId={config.profile.bandanaId}
        wingId={config.profile.wingId}
        shieldId={config.profile.shieldId}
        skinDataUrlSrc={skinDataUrl}
        name={account?.username ?? "OctoClient"}
        performance={config.appearance.performance}
        reduceMotion={config.appearance.reduceMotion}
        showNameTag={false}
      />
      <div className="skins-preview__caption">
        <span className="skins-preview__name">{skinLabel}</span>
        <span className="skins-preview__chips">
          {tab === "cosmetics" ? (
            <>
              <span>
                {equippedCount === 0
                  ? "Nichts getragen"
                  : equippedCount === 1
                    ? "1 Cosmetic"
                    : `${equippedCount} Cosmetics`}
              </span>
              <span>{modelLabel}</span>
            </>
          ) : (
            <>
              <span>{modelLabel}</span>
              <span>{sourceLabel}</span>
            </>
          )}
        </span>
      </div>
    </section>
  );

  /**
   * Uploads a skin to the Minecraft account as soon as it is picked, so the
   * skin in the launcher is the skin in the game without an extra click.
   */
  const applySkin = useCallback(
    async (dataUrl: string, model: SkinModel, label: string) => {
      if (!account) return;
      await applySkinToMinecraft(dataUrl, model, label, pushToast);
    },
    [account, pushToast],
  );

  const loadByName = async () => {
    const trimmed = query.trim();
    if (!trimmed) {
      pushToast("info", "Gib einen Minecraft-Namen oder eine UUID ein.");
      return;
    }
    if (!isDesktop) {
      pushToast(
        "info",
        "Skins von Mojang lassen sich nur in der Desktop-App laden. Eine PNG-Datei funktioniert auch hier.",
      );
      return;
    }
    setBusy(true);
    try {
      const resolved = await invoke<ResolvedSkin>("resolve_minecraft_skin", {
        query: trimmed,
      });
      const model: SkinModel = resolved.model === "slim" ? "slim" : "classic";
      rememberSkin(resolved.name, resolved.skinDataUrl, model);
      setCustomName(resolved.name);
      setQuery("");
      pushToast(
        "success",
        `Skin von ${resolved.name} geladen (${resolved.model === "slim" ? "Slim" : "Classic"}).`,
      );
      void applySkin(resolved.skinDataUrl, model, resolved.name);
    } catch (error) {
      pushToast("error", errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  /** Shared by the file picker and the drop zone. */
  const applyFile = async (file: File) => {
    setBusy(true);
    try {
      const dataUrl = await readSkinPng(file);
      const name = file.name.replace(/\.png$/i, "");
      rememberSkin(name, dataUrl, skinModel);
      setCustomName(name);
      pushToast("success", "Skin-Datei geladen.");
      void applySkin(dataUrl, skinModel, name);
    } catch (error) {
      pushToast("error", errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const loadFromFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void applyFile(file);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) void applyFile(file);
  };

  const resetSkin = () => {
    updateSection("profile", { customSkinDataUrl: null, useAccountSkin: true });
    setCustomName(null);
    pushToast("info", "Zurück zum Konto-Skin.");
  };

  return (
    <div className="view skins-view">
      <header className="view-head">
        <div>
          <span className="eyebrow">Aussehen</span>
          <h1 className="view-title">Skins</h1>
        </div>
        <div className="skins-head">
          <Segmented<SkinTab>
            ariaLabel="Skin oder Cosmetics"
            value={tab}
            options={[
              { value: "skin", label: "Skin" },
              { value: "cosmetics", label: "Capes & Cosmetics" },
            ]}
            onChange={setTab}
          />
          <div className="skin-summary">
            <SkinHead skinId={skin.id} skinDataUrlSrc={skinDataUrl} size={40} />
            <div>
              <span>{skinLabel}</span>
              <small>
                {modelLabel} · {sourceLabel}
              </small>
            </div>
          </div>
        </div>
      </header>

      <div className={tab === "cosmetics" ? "skins-cosmetics-layout" : "skins-layout"}>
        {stage}
        {tab === "cosmetics" ? (
          <SkinsCosmetics />
        ) : (
        <div className="skins-panels">
          <section className="card skin-panel skin-panel--compact">
            <header className="panel-head">
              <h2>Skin laden</h2>
              <span className="panel-hint">Name, UUID oder Datei</span>
            </header>

            <div className="skin-load">
              <div className="skin-load__row">
                <span className="skin-load__input">
                  <Search size={13} />
                  <input
                    aria-label="Minecraft-Name oder UUID"
                    value={query}
                    placeholder="Name oder UUID"
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void loadByName();
                      }
                    }}
                  />
                </span>
                <Button
                  size="sm"
                  variant="primary"
                  loading={busy}
                  onClick={() => void loadByName()}
                >
                  Laden
                </Button>
              </div>

              <button
                type="button"
                className={[
                  "skin-drop",
                  dragging ? "skin-drop--over" : "",
                  busy ? "skin-drop--busy" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                onClick={() => fileRef.current?.click()}
                onDragOver={(event) => {
                  event.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={handleDrop}
                disabled={busy}
              >
                <span className="skin-drop__icon">
                  <ImagePlus size={16} />
                </span>
                <span className="skin-drop__text">
                  <strong>{dragging ? "Loslassen zum Laden" : "PNG hierher ziehen"}</strong>
                  <em>oder klicken · 64×64 oder 64×32, max. 2 MB</em>
                </span>
              </button>

              <div className="skin-load__foot">
                <span className="skin-apply-hint">
                  <Gamepad2 size={13} />
                  {!account
                    ? "Melde dich an, dann wird der Skin automatisch übernommen."
                    : isDesktop
                      ? `Wird automatisch übernommen · ${modelLabel}`
                      : "Automatisch übernehmen geht nur in der Desktop-App."}
                </span>
                {customSkin || (account && !skinSource.account) ? (
                  <button type="button" className="skin-reset" onClick={resetSkin}>
                    <RotateCcw size={12} />
                    Konto-Skin
                  </button>
                ) : null}
              </div>

              <input
                ref={fileRef}
                className="skin-file-input"
                type="file"
                accept="image/png,.png"
                onChange={loadFromFile}
              />
            </div>
          </section>

          <section className="card skin-panel skin-panel--compact">
            <header className="panel-head">
              <h2>Arm-Modell</h2>
              <span className="panel-hint">{modelLabel}</span>
            </header>
            <div className="skin-model-row">
              <Segmented<SkinModel>
                ariaLabel="Skin-Modell"
                value={skinModel}
                options={[
                  { value: "classic", label: "Classic" },
                  { value: "slim", label: "Slim" },
                ]}
                onChange={(value) => {
                  updateSection("profile", { skinModel: value });
                  // The arm model is part of the uploaded skin, so switching
                  // Classic/Slim has to reach Mojang right away instead of
                  // waiting for the next skin pick.
                  if (skinDataUrl) void applySkin(skinDataUrl, value, skinLabel);
                }}
              />
              <span className="skin-model-row__hint">
                {skinModel === "slim"
                  ? "3 px breite Arme (Alex-Modell)."
                  : "4 px breite Arme (Steve-Modell)."}
              </span>
            </div>
          </section>
        </div>
        )}
      </div>

      {tab === "skin" ? (
      <section className="card skins-gallery">
        <header className="panel-head">
          <span className="panel-head__icon">
            <Sparkles size={14} />
          </span>
          <h2>Deine Skins</h2>
          <span className="panel-hint">
            {history.length === 1 ? "1 gespeichert" : `${history.length} gespeichert`}
          </span>
        </header>

        {history.length === 0 ? (
          <div className="skin-cards__empty">
            <UserRound size={18} />
            <div>
              <strong>Noch keine eigenen Skins</strong>
              <span>
                Lade oben einen per Name, UUID oder PNG – er erscheint dann hier und
                lässt sich mit einem Klick anziehen.
              </span>
            </div>
          </div>
        ) : (
          <div className="skin-cards">
            {history.map((entry) => {
              const active = entry.dataUrl === customSkin;
              return (
                <article
                  key={entry.id}
                  className={["skin-card", active ? "skin-card--on" : ""]
                    .filter(Boolean)
                    .join(" ")}
                >
                  <button
                    type="button"
                    className="skin-card__pick"
                    onClick={() => {
                      updateSection("profile", {
                        customSkinDataUrl: entry.dataUrl,
                        skinModel: entry.model,
                        useAccountSkin: false,
                      });
                      void applySkin(entry.dataUrl, entry.model, entry.name);
                    }}
                    aria-pressed={active}
                    title={`${entry.name} anziehen`}
                  >
                    <SkinFigure
                      skinId="frost"
                      skinDataUrlSrc={entry.dataUrl}
                      model={entry.model}
                      height={82}
                    />
                    <span className="skin-card__name">{entry.name}</span>
                    <span className="skin-card__meta">
                      {entry.model === "slim" ? "Slim" : "Classic"}
                      {shortDate(entry.addedAt) ? ` · ${shortDate(entry.addedAt)}` : ""}
                    </span>
                  </button>
                  {active ? (
                    <span className="skin-card__badge">
                      <Check size={10} />
                      Aktiv
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="skin-card__remove"
                    aria-label={`${entry.name} aus dem Verlauf entfernen`}
                    title="Aus dem Verlauf entfernen"
                    onClick={() => removeSkin(entry.id)}
                  >
                    <Trash2 size={11} />
                  </button>
                </article>
              );
            })}
          </div>
        )}
      </section>
      ) : null}
    </div>
  );
}
