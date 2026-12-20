/** A member's cosmetics, reduced to what the party UI shows. */
export interface PartyLook {
  labels: string[];
  /** Frame colour taken from the aura, halo or hat colour. */
  accent: string;
}

/**
 * The game publishes `bandana|wings|hat|hatColor|halo|haloColor|aura|auraColor|
 * auraShape|cape[~capeSettings]|...`. Only what is actually worn is listed, and
 * the first enabled cosmetic colour becomes the card frame.
 */
export function parseLook(raw: string | undefined): PartyLook {
  if (!raw) return { labels: ["keine Cosmetics"], accent: "#8e97c4" };
  const parts = raw.split("|");
  const labels: string[] = [];
  // `catalogSelection` (index 13) is the launcher's own extension; index 14
  // carries the published skin, which is not a cosmetic label.
  if (parts[13]) labels.push("Catalog");
  if (parts[1]) labels.push(parts[1]);
  if (parts[11]) labels.push(parts[11]);
  else if (parts[2] === "1") labels.push("Hat");
  if (parts[4] === "1") labels.push("Halo");
  if (parts[0]) labels.push(parts[0]);
  if (parts[10]) labels.push(parts[10]);
  const cape = (parts[9] ?? "").split("~")[0].replace(/\.[a-z0-9]+$/i, "");
  if (cape) labels.push(cape);
  if (parts[6] === "1") labels.push(`${parts[8] || "Ring"} Aura`);

  const colour =
    parts[6] === "1" ? Number(parts[7])
      : parts[4] === "1" ? Number(parts[5])
        : parts[2] === "1" ? Number(parts[3])
          : 0;
  const rgb = Number.isFinite(colour) ? (colour & 0xffffff) : 0;
  return {
    labels: labels.length > 0 ? labels : ["keine Cosmetics"],
    accent: rgb ? `#${rgb.toString(16).padStart(6, "0")}` : "#8e97c4",
  };
}
