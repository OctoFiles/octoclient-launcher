import type { Account, ProfileSelection, SkinModel } from "./types";

export interface SkinSource {
  /** Bundled procedural skin id drawn when no data URL is set. */
  skinId: string;
  skinModel: SkinModel;
  /** PNG data URL to paint over the bundled skin, if any. */
  dataUrl: string | null;
  /** True when the preview shows the signed-in Microsoft skin. */
  account: boolean;
}

/**
 * Picks the skin a preview has to show.
 *
 * A custom PNG always wins. Otherwise the Microsoft skin is used only while
 * the profile still says "use my account skin": as soon as a bundled skin is
 * picked in the Skins screen, that choice has to win over the (possibly stale)
 * account skin, which is what made picking a skin look like it did nothing.
 */
export function profileSkinSource(
  profile: ProfileSelection,
  account: Account | null,
): SkinSource {
  const skinId = profile.skinId || "frost";
  const skinModel = profile.skinModel;
  if (profile.customSkinDataUrl) {
    return { skinId, skinModel, dataUrl: profile.customSkinDataUrl, account: false };
  }
  const useAccount = profile.useAccountSkin ?? true;
  if (useAccount && account?.skinDataUrl) {
    return { skinId, skinModel, dataUrl: account.skinDataUrl, account: true };
  }
  return { skinId, skinModel, dataUrl: null, account: false };
}
