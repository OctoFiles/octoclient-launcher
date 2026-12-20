/**
 * IPC contract.
 *
 * These types mirror the `#[serde(rename_all = "camelCase")]` structs in
 * `src-tauri/src/*`. Keep both sides in sync when extending the launcher.
 */

export type PerformanceMode = "high" | "balanced" | "low";
export type SkinModel = "classic" | "slim";
export type BackgroundMode = "stars" | "aurora" | "solid" | "image";
export type FontId = "standard" | "bahnschrift" | "georgia" | "mono" | "pixel";

export interface ProfileSelection {
  version: string;
  modProfile: string;
  skinId: string;
  /** Arm width model: classic (4 px) or slim (3 px). */
  skinModel: SkinModel;
  capeId: string;
  /** Preview slots; `none` disables the slot. The game uses `cosmeticSelection`. */
  accessoryId: string;
  headId: string;
  bandanaId: string;
  wingId: string;
  shieldId: string;
  /** Equipped catalog cosmetics as `TYPE:id` keys, one per Minecraft type. */
  cosmeticSelection: string[];
  /** Custom skin PNG as data URL; wins over the Microsoft account skin. */
  customSkinDataUrl: string | null;
  /**
   * Show the signed-in Microsoft skin. Picking a bundled skin sets this to
   * false so the choice wins over the account skin. Missing means true.
   */
  useAccountSkin?: boolean;
  /** Character size in the party stage; 1 = normal. */
  playerScale: number;
  /** Every skin loaded from a file, name or UUID, newest first. */
  customSkins: CustomSkin[];
}

/** One remembered skin in the launcher's skin history. */
export interface CustomSkin {
  id: string;
  name: string;
  dataUrl: string;
  model: SkinModel;
  addedAt: string;
}

export interface Instance {
  id: string;
  name: string;
  version: string;
  /** Loader: `vanilla`, `fabric` or `forge`. */
  modProfile: string;
  /** Pinned Fabric loader version; `null` uses the newest stable loader. */
  loaderVersion?: string | null;
  /** Favourites appear in the Play screen's instance switcher. */
  favorite: boolean;
  /** Custom game directory; empty = per-instance folder. */
  directory: string | null;
}

export type PlayWidgetKind = "friends" | "news" | "instances" | "skins";

/** One widget the user placed freely on the Play screen. */
export interface PlayWidget {
  id: string;
  kind: PlayWidgetKind;
  /** Position in percent of the Play view (0–100). */
  x: number;
  y: number;
}

/** Look of the Play-screen widgets; saved next to their positions. */
export interface PlayWidgetStyle {
  /** Accent for icons, the widget bar and hovers. */
  accent: string;
  /** Panel colour behind the content. */
  background: string;
  /** Panel opacity in percent, 20–100. */
  opacity: number;
  /** Colour of the widget text. */
  textColor: string;
  /** Font preset, same ids as `lib/fonts.ts`. */
  fontFamily: FontId;
  /** Base font size in px, 10–18. */
  fontSize: number;
  /** Corner radius in px, 0–28. */
  cornerRadius: number;
}

export interface JavaSettings {
  path: string | null;
  minRamMb: number;
  maxRamMb: number;
  extraJvmArgs: string;
}

export interface GameSettings {
  directory: string | null;
  width: number;
  height: number;
  fullscreen: boolean;
}

export interface LaunchSettings {
  closeLauncher: boolean;
  keepOpenOnError: boolean;
  showConsole: boolean;
  autoUpdate: boolean;
}

export interface DiscordStatus {
  /** An app id is configured, so a presence is possible at all. */
  configured: boolean;
  /** Discord accepted the handshake and the activity right now. */
  connected: boolean;
  message: string;
}

export interface DiscordSettings {
  enabled: boolean;
  showServer: boolean;
  /** Discord application id that owns the Rich Presence assets. */
  appId: string | null;
}

export interface AppearanceSettings {
  performance: PerformanceMode;
  reduceMotion: boolean;
  showParticles: boolean;
  /** Short interface sounds on clicks and toggles. */
  sounds: boolean;
  accent: string;
  /** Global corner radius in px; 0 = square, 28 = very round. */
  cornerRadius: number;
  /** Base colour behind the glass panels. */
  backgroundColor: string;
  backgroundMode: BackgroundMode;
  /** Locally stored background image as a data URL. */
  backgroundImage: string | null;
  /** Colour wash applied to every card/tile. */
  tileTint: string;
  /** Tile opacity, 0–100; 0 hides the tile background completely. */
  tileOpacity: number;
  /** Global text colour for titles, labels, hints, values and inputs. */
  textColor: string;
  /** Font preset for the whole UI; see `lib/fonts.ts`. */
  fontFamily: FontId;
}

export interface SystemSettings {
  startMinimized: boolean;
  alwaysOnTop: boolean;
}

export interface IntegrationSettings {
  /** Azure public client id for Microsoft OAuth (optional). */
  msClientId: string | null;
  /** Remote news feed URL (optional placeholder). */
  newsFeedUrl: string | null;
  /** Optional CurseForge key; without one the public mirror is used. */
  curseforgeApiKey: string | null;
}

export interface LauncherConfig {
  version: number;
  profile: ProfileSelection;
  instances: Instance[];
  activeInstanceId: string;
  java: JavaSettings;
  game: GameSettings;
  launch: LaunchSettings;
  discord: DiscordSettings;
  appearance: AppearanceSettings;
  system: SystemSettings;
  integrations: IntegrationSettings;
  /** Player-placed widgets on the Play screen. */
  playWidgets: PlayWidget[];
  /** Their colours, font and size. */
  playWidgetStyle: PlayWidgetStyle;
}

export interface Account {
  username: string;
  uuid: string;
  skinDataUrl: string | null;
  signedInAt: string;
  expiresAt: number;
}

export type PendingStatus = "pending" | "complete" | "expired" | "error";

export interface PendingLogin {
  userCode: string;
  verificationUri: string;
  message: string;
  expiresAt: number;
  intervalSecs: number;
  status: PendingStatus;
  error: string | null;
}

export interface AuthSnapshot {
  account: Account | null;
  pending: PendingLogin | null;
  /** All saved Microsoft accounts; switching does not require a new login. */
  accounts: Account[];
}

export type NewsCategory = "patch" | "update" | "info";

export interface NewsItem {
  id: string;
  title: string;
  category: NewsCategory;
  version: string;
  date: string;
  summary: string;
  body: string[];
  tags: string[];
  url?: string | null;
}

export interface NewsFeed {
  source: "remote" | "unavailable";
  items: NewsItem[];
  message: string | null;
}

export interface JavaInfo {
  path: string;
  version: string | null;
  vendor: string | null;
  source: string;
}

export interface InstalledVersion {
  id: string;
  type: string;
  released: string | null;
}

export interface SystemInfo {
  os: string;
  arch: string;
  appVersion: string;
  totalMemoryMb: number;
  configDir: string;
  dataDir: string;
  configFile: string;
  defaultGameDir: string;
  gameDir: string;
  java: JavaInfo | null;
  installedVersions: InstalledVersion[];
}

/** Newest GitHub release of the launcher or the mod. */
export interface ReleaseInfo {
  latest: string;
  url: string;
  notes: string;
  hasUpdate: boolean;
  /** Missing when the release has no build for this platform. */
  download: UpdateDownload | null;
}

export interface UpdateDownload {
  url: string;
  sha256: string;
  size: number;
  kind: string;
}

export interface UpdateProgress {
  downloaded: number;
  total: number;
}

export interface UpdateInstallOutcome {
  version: string;
  action: "restart" | "installer" | "package" | "manual" | "jar" | "none";
  path: string;
  message: string;
}

export interface UpdateCheck {
  launcher: ReleaseInfo;
  modRelease: ReleaseInfo;
}

export interface LaunchResult {
  version: string;
  java: string;
  args: string[];
  note: string;
  pid: number;
}

export interface LaunchPlan {
  version: string;
  mainClass: string;
  java: string;
  args: string[];
  note: string;
}

/** One entry of Mojang's live version manifest. */
export interface GameVersion {
  id: string;
  /** `release`, `snapshot`, `old_beta`, `old_alpha` */
  kind: string;
  released: string;
}

export interface VersionCatalog {
  latestRelease: string;
  latestSnapshot: string;
  fetchedAt: number;
  /** `live` (fetched now) or `cache` (served from disk). */
  source: string;
  versions: GameVersion[];
}

export interface ModrinthHit {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  iconUrl: string | null;
  downloads: number;
  projectType: string;
  categories: string[];
}

export interface ModrinthSearch {
  hits: ModrinthHit[];
  total: number;
  offset: number;
}

export interface ContentEntry {
  /** Path relative to the instance directory, using `/`. */
  path: string;
  /** `mod`, `resourcepack` or `shader`. */
  kind: string;
  projectId: string | null;
  title: string;
  iconUrl: string | null;
  versionNumber: string | null;
  size: number;
  /** `false` while the file is parked with the `.disabled` suffix. */
  enabled: boolean;
}

/** One downloadable version of an installed Modrinth project. */
export interface ModVersionOption {
  id: string;
  versionNumber: string;
  name: string;
  gameVersions: string[];
  loaders: string[];
  publishedAt: string;
  filename: string;
  size: number;
}

/** One downloadable file of an installed CurseForge project. */
export interface CurseForgeFile {
  id: number;
  displayName: string;
  fileName: string;
  downloadUrl: string | null;
  gameVersions: string[];
  releaseType: number;
  fileDate: string;
  fileLength: number;
}

/** A Fabric loader version from meta.fabricmc.net. */
export interface FabricLoaderVersion {
  version: string;
  stable: boolean;
}

export interface InstalledPack {
  projectId: string;
  title: string;
  iconUrl: string | null;
  versionNumber: string;
  installedAt: string;
  loader: string | null;
  gameVersion: string | null;
  files: string[];
}

export interface ContentSnapshot {
  directory: string;
  entries: ContentEntry[];
  packs: InstalledPack[];
}

export interface InstanceInfo {
  id: string;
  name: string;
  version: string;
  loader: string;
  directory: string;
  installedVersions: string[];
  mods: number;
  resourcepacks: number;
  shaderpacks: number;
  packs: number;
}

export interface ModpackResult {
  config: LauncherConfig;
  snapshot: ContentSnapshot;
  pack: InstalledPack;
}

/** Result of a file drop onto the instance window. */
export interface InstanceImportOutcome {
  imported: number;
  skipped: string[];
  snapshot: ContentSnapshot;
}

/** A skin resolved from a Minecraft name or UUID. */
export interface ResolvedSkin {
  name: string;
  uuid: string;
  skinDataUrl: string;
  model: string;
  source: string;
}

/** Progress event emitted while the launcher installs game files or Java. */
export interface InstallProgress {
  version: string;
  /** `version`, `libraries`, `assets`, `runtime` or `done`. */
  stage: string;
  current: number;
  total: number;
}

export type PageId =
  | "play"
  | "friends"
  | "instances"
  | "workshop"
  | "news"
  | "skins"
  | "settings";
