/**
 * Uploads a skin to the signed-in Minecraft account (Mojang skin API).
 *
 * The launcher preview is not the game: a skin that only lands in the config
 * stays a launcher skin. Every place that equips a skin — the Skins tab, the
 * gallery and the Play screen's skin widget — has to go through here, so the
 * game shows what the launcher shows.
 */

import { errorMessage, invoke, isDesktop } from "./bridge";
import type { SkinModel } from "./types";

type Toast = (kind: "info" | "success" | "error", message: string) => void;

/** Last upload, shared by all pickers so a repeat pick is not sent again. */
let lastApplied: string | null = null;

function skinKey(dataUrl: string, model: SkinModel): string {
  return `${model}:${dataUrl.length}:${dataUrl.slice(-48)}`;
}

export async function applySkinToMinecraft(
  dataUrl: string,
  model: SkinModel,
  label: string,
  pushToast: Toast,
): Promise<void> {
  if (!isDesktop) return;
  const key = skinKey(dataUrl, model);
  if (lastApplied === key) return;
  lastApplied = key;
  try {
    await invoke("apply_minecraft_skin", { dataUrl, model });
    pushToast("success", `Skin „${label}“ ist jetzt in Minecraft aktiv.`);
  } catch (error) {
    lastApplied = null;
    pushToast(
      "error",
      `Skin konnte nicht übernommen werden: ${errorMessage(error)}`,
    );
  }
}
