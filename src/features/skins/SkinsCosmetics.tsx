import {
  Backpack,
  Check,
  CircleDashed,
  Crown,
  Dog,
  Glasses,
  GraduationCap,
  HardHat,
  Rabbit,
  RefreshCw,
  Ribbon,
  Search,
  Shield,
  Shirt,
  Sparkles,
  VenetianMask,
  Wind,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import {
  COSMETIC_CATEGORIES,
  COSMETIC_COUNT,
  cosmeticItemById,
  cosmeticItems,
  cosmeticPreviewShape,
  getCosmeticItem,
  isPetCosmetic,
  selectedCosmeticId,
  type CosmeticCategory,
  type CosmeticItem,
  type CosmeticPreviewShape,
} from "../play/minecraft/cosmetics";
import { ANIMATED_CAPES, animatedCapeThumbUrl } from "../play/minecraft/animatedCapes";
import {
  cosmeticTextureUrl,
  loadCosmeticManifest,
} from "../play/minecraft/cosmeticAssets";
import { useLauncher } from "../../state/LauncherProvider";

/** Pets are their own tab, but the mod stores them in the accessory slot. */
type CosmeticTab = CosmeticCategory | "pets";

const CATEGORY_ICONS: Record<CosmeticTab, LucideIcon> = {
  capes: Shirt,
  accessories: Backpack,
  pets: Dog,
  heads: Crown,
  bandanas: Ribbon,
  wings: Wind,
  shields: Shield,
};

/** Catalogue order with Accessories split into accessories and pets. */
const TABS: Array<{ id: CosmeticTab; label: string; hint: string }> =
  COSMETIC_CATEGORIES.flatMap((entry) =>
    entry.id === "accessories"
      ? [entry, { id: "pets" as const, label: "Pets", hint: "Begleiter & Haustiere" }]
      : [entry],
  );

/** One glyph per preview shape, so hats, masks, glasses and pets differ. */
const SHAPE_ICONS: Partial<Record<CosmeticPreviewShape, LucideIcon>> = {
  halo: CircleDashed,
  crown: Crown,
  beanie: HardHat,
  tophat: GraduationCap,
  mask: VenetianMask,
  glasses: Glasses,
  ears: Rabbit,
  pet: Dog,
  band: Ribbon,
  wrap: Ribbon,
  scarf: Shirt,
  backpack: Backpack,
  feather: Wind,
  crystal: Sparkles,
  round: Shield,
  kite: Shield,
};

function CosmeticArt({
  item,
  textureUrl,
}: {
  item: CosmeticItem;
  /** Baked in-game texture of this cosmetic, when the pack has one. */
  textureUrl?: string;
}) {
  const Icon =
    SHAPE_ICONS[cosmeticPreviewShape(item)] ?? CATEGORY_ICONS[item.category];
  const empty = item.id === "none";
  if (textureUrl) {
    return (
      <span className="cosmetic-art cosmetic-art--textured">
        <img
          className="cosmetic-art__texture"
          src={textureUrl}
          alt=""
          loading="lazy"
          draggable={false}
        />
      </span>
    );
  }
  return (
    <span
      className={[
        "cosmetic-art",
        `cosmetic-art--${item.category}`,
        empty ? "cosmetic-art--none" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={
        empty
          ? undefined
          : {
              background: `linear-gradient(150deg, ${item.primary}, ${item.secondary})`,
              borderColor: item.accent,
            }
      }
    >
      {item.category === "capes" && !empty ? (
        <>
          <span
            className="cosmetic-art__cape"
            style={{ borderColor: item.accent, background: item.primary }}
          />
          <span
            className="cosmetic-art__emblem"
            style={{ background: item.accent }}
          />
        </>
      ) : (
        <Icon size={22} style={{ color: empty ? "#64748b" : item.accent }} />
      )}
    </span>
  );
}

/**
 * Inline cosmetics picker of the Skins tab.
 *
 * The old launcher hid the catalogue behind a small strip and a modal, so the
 * selection was two clicks away and the preview sat behind the dialog. Here the
 * categories, the search and the grid are part of the page, next to the live
 * character preview: every pick is one click and immediately visible.
 */
export function SkinsCosmetics() {
  const {
    config,
    equipCosmetic,
    syncCosmeticsFromGame,
    cosmeticSyncing,
    pushToast,
  } = useLauncher();
  const [category, setCategory] = useState<CosmeticTab>("capes");
  const [search, setSearch] = useState("");
  const [visibleCount, setVisibleCount] = useState(120);
  const [textureUrls, setTextureUrls] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    void loadCosmeticManifest().then((entries) => {
      if (cancelled) return;
      const urls: Record<string, string> = {};
      for (const [id, entry] of Object.entries(entries)) {
        urls[id] = cosmeticTextureUrl(entry);
      }
      // GIF capes live outside the catalogue pack; their tiles show the baked
      // first frame cropped to the cape face.
      for (const cape of ANIMATED_CAPES) {
        urls[cape.id] = animatedCapeThumbUrl(cape.module);
      }
      setTextureUrls(urls);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Pets share the accessory slot with backpacks and effects; splitting the
  // catalogue keeps one stored field while giving pets their own tab.
  const storage: CosmeticCategory = category === "pets" ? "accessories" : category;
  const allItems = useMemo(() => {
    const base = cosmeticItems(storage);
    if (category === "pets") {
      return base.filter((item) => item.id === "none" || isPetCosmetic(item));
    }
    if (category === "accessories") {
      return base.filter((item) => item.id === "none" || !isPetCosmetic(item));
    }
    return base;
  }, [category, storage]);
  const query = search.trim().toLowerCase();
  const items = useMemo(
    () =>
      query
        ? allItems.filter((item) =>
            `${item.name} ${item.type} ${item.id} ${item.description}`
              .toLowerCase()
              .includes(query),
          )
        : allItems,
    [allItems, query],
  );
  useEffect(() => setVisibleCount(120), [category, search]);
  const visibleItems = items.slice(0, visibleCount);

  const selectedId = selectedCosmeticId(config.profile, storage);
  const selectedItem =
    selectedId && selectedId !== "none" ? cosmeticItemById(selectedId) : undefined;
  // A pet worn in the accessory slot must not light up the Accessories tab
  // (and vice versa), so each tab only claims ids that belong to it.
  const petSelected = Boolean(selectedItem && isPetCosmetic(selectedItem));
  const selectedForTab =
    category === "pets"
      ? petSelected
        ? selectedId
        : "none"
      : category === "accessories"
        ? selectedItem && !isPetCosmetic(selectedItem)
          ? selectedId
          : "none"
        : selectedId;
  const activeItem = getCosmeticItem(storage, selectedForTab);
  const categoryMeta = TABS.find((entry) => entry.id === category);
  const ActiveIcon = CATEGORY_ICONS[category];
  const equipped = config.profile.cosmeticSelection.length;

  return (
    <section className="card skins-cosmetics">
      <header className="panel-head">
        <span className="panel-head__icon">
          <Sparkles size={14} />
        </span>
        <h2>Capes &amp; Cosmetics</h2>
        <span className="panel-hint">
          {equipped === 0
            ? `${COSMETIC_COUNT} Cosmetics`
            : equipped === 1
              ? "1 getragen"
              : `${equipped} getragen`}
        </span>
      </header>

      <nav className="cosmetics-tabs" aria-label="Cosmetic-Kategorien">
        {TABS.map((entry) => {
          const Icon = CATEGORY_ICONS[entry.id];
          const stored = selectedCosmeticId(
            config.profile,
            entry.id === "pets" ? "accessories" : entry.id,
          );
          const storedItem = stored && stored !== "none" ? cosmeticItemById(stored) : undefined;
          const isOn =
            entry.id === "pets"
              ? Boolean(storedItem && isPetCosmetic(storedItem))
              : entry.id === "accessories"
                ? Boolean(storedItem && !isPetCosmetic(storedItem))
                : Boolean(stored) && stored !== "none";
          return (
            <button
              key={entry.id}
              type="button"
              className={[
                "cosmetics-tabs__item",
                category === entry.id ? "cosmetics-tabs__item--active" : "",
                isOn ? "cosmetics-tabs__item--on" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              onClick={() => setCategory(entry.id)}
              aria-pressed={category === entry.id}
              title={entry.hint}
            >
              <Icon size={13} />
              <span>{entry.label}</span>
              {isOn ? <span className="cosmetics-tabs__dot" /> : null}
            </button>
          );
        })}
      </nav>

      <div className="cosmetics-main__head">
        <div>
          <h3>
            <ActiveIcon size={14} /> {categoryMeta?.label}
          </h3>
          <p>{categoryMeta?.hint}</p>
        </div>
        <span className="skins-cosmetics__now">
          {selectedForTab && selectedForTab !== "none" ? (
            <>
              <Check size={11} />
              {activeItem.name}
            </>
          ) : (
            "Nicht getragen"
          )}
        </span>
      </div>

      <div className="cosmetics-toolbar">
        <label className="cosmetics-search">
          <Search size={14} />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Cosmetic suchen (Name, Typ oder ID)"
            aria-label="Cosmetic suchen"
          />
        </label>
        <button
          type="button"
          className="cosmetics-sync"
          onClick={() => void syncCosmeticsFromGame(true)}
          disabled={cosmeticSyncing}
          title="Aus der Minecraft-Konfiguration laden"
        >
          <RefreshCw size={14} className={cosmeticSyncing ? "is-spinning" : ""} />
          Aus Spiel laden
        </button>
      </div>

      <div className="cosmetics-grid skins-cosmetics__grid">
        {visibleItems.map((item) => {
          const active = item.id === selectedForTab;
          return (
            <button
              key={item.id}
              type="button"
              className={["cosmetic-card", active ? "cosmetic-card--active" : ""]
                .filter(Boolean)
                .join(" ")}
              onClick={() => {
                if (active) return;
                void equipCosmetic(storage, item.id);
              }}
              aria-pressed={active}
              title={item.description}
            >
              <CosmeticArt item={item} textureUrl={textureUrls[item.id]} />
              <span className="cosmetic-card__name">
                {item.name}
                {active ? <Check size={13} /> : null}
              </span>
              <span className="cosmetic-card__desc">{item.description}</span>
              {active ? (
                <span className="cosmetic-card__badge">
                  <Sparkles size={10} /> Aktiv
                </span>
              ) : null}
            </button>
          );
        })}
        {items.length === 0 ? (
          <p className="cosmetics-empty">
            Kein Cosmetic gefunden – such nach Name, Typ oder ID.
          </p>
        ) : null}
        {visibleItems.length < items.length ? (
          <button
            type="button"
            className="cosmetics-more"
            onClick={() => setVisibleCount((count) => count + 240)}
          >
            Mehr anzeigen ({visibleItems.length} von {items.length})
          </button>
        ) : null}
      </div>

      <footer className="skins-cosmetics__foot">
        <span>
          Ein Klick zieht das Cosmetic sofort im Spiel an – gespeichert im
          gemeinsamen Loadout, keine weitere Bestätigung nötig.
        </span>
        <button
          type="button"
          className="skin-reset"
          onClick={() => {
            if (!selectedForTab || selectedForTab === "none") {
              pushToast("info", `Es wird gerade kein ${categoryMeta?.label}-Cosmetic getragen.`);
              return;
            }
            void equipCosmetic(storage, "none");
          }}
        >
          {categoryMeta?.label} ablegen
        </button>
      </footer>
    </section>
  );
}
