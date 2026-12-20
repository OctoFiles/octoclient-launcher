/**
 * Font choices for the launcher UI. Every stack lists the Windows family first
 * and then the Linux equivalents (Cantarell/Noto on Fedora & Nobara, Inter and
 * DejaVu on Arch & CachyOS), so a pick is visible without any extra download.
 */

import type { FontId } from "./types";

interface FontChoice {
  id: FontId;
  label: string;
  /** CSS stack for the UI text. */
  stack: string;
  /** CSS stack for headings; empty = same as the UI text. */
  display?: string;
}

export const FONTS: FontChoice[] = [
  {
    id: "standard",
    label: "Standard",
    stack: '"Segoe UI Variable Text", "Segoe UI", Inter, Cantarell, "Noto Sans", "DejaVu Sans", system-ui, -apple-system, sans-serif',
    display:
      '"Segoe UI Variable Display", "Segoe UI", Inter, Cantarell, "Noto Sans", "DejaVu Sans", system-ui, -apple-system, sans-serif',
  },
  {
    id: "bahnschrift",
    label: "Technisch",
    stack: 'Bahnschrift, "Segoe UI", Inter, Cantarell, "Noto Sans", "DejaVu Sans", system-ui, sans-serif',
  },
  {
    id: "georgia",
    label: "Serif",
    stack: 'Georgia, "Times New Roman", "Liberation Serif", "Noto Serif", serif',
  },
  {
    id: "mono",
    label: "Mono",
    stack: '"Cascadia Mono", Consolas, "JetBrains Mono", "Fira Code", "DejaVu Sans Mono", ui-monospace, monospace',
  },
  {
    id: "pixel",
    label: "Pixel",
    stack: '"Minecraft", "Cascadia Mono", Consolas, "DejaVu Sans Mono", ui-monospace, monospace',
  },
];

export function resolveFont(id: string | undefined): FontChoice {
  return FONTS.find((font) => font.id === id) ?? FONTS[0];
}
