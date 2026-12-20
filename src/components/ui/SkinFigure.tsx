import { useEffect, useMemo, useState } from "react";

import { canonicalSkinDataUrl, getSkin, skinDataUrl } from "../../features/play/minecraft/skin";
import { PART_LAYOUT, SLIM_ARM_LAYOUT } from "../../features/play/minecraft/skinLayout";

interface SkinFigureProps {
  skinId: string;
  /** Real skin from the signed-in account or the saved list. */
  skinDataUrlSrc?: string | null;
  /** Height in px; the width follows the 16:32 front view. */
  height?: number;
  model?: "classic" | "slim";
  className?: string;
}

interface FigurePart {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Top-left texel of the face this part shows. */
  u: number;
  v: number;
}

/**
 * Front view of a whole skin — head, body, arms and legs in the same ratio as
 * the game model. Picking a skin by its face alone hides the outfit, so the
 * Play-screen skin widget uses this instead of the raw PNG.
 */
export function SkinFigure({
  skinId,
  skinDataUrlSrc,
  height = 64,
  model = "classic",
  className,
}: SkinFigureProps) {
  const rawUrl = useMemo(
    () => skinDataUrlSrc ?? skinDataUrl(getSkin(skinId).id),
    [skinDataUrlSrc, skinId],
  );
  // HD and legacy skins are normalised to the 64×64 grid the texel offsets below
  // assume, exactly like the head avatar does.
  const [url, setUrl] = useState(rawUrl);
  useEffect(() => {
    let alive = true;
    setUrl(rawUrl);
    canonicalSkinDataUrl(rawUrl)
      .then((normalized) => {
        if (alive) setUrl(normalized);
      })
      .catch(() => {
        /* keep the unnormalised image as a fallback */
      });
    return () => {
      alive = false;
    };
  }, [rawUrl]);

  const slim = model === "slim";
  const arm = slim ? SLIM_ARM_LAYOUT : PART_LAYOUT;
  const armW = slim ? 3 : 4;
  // Centre the narrower slim body instead of pinning it to the left edge.
  const left = slim ? 1 : 0;
  const baseWidth = armW * 2 + 8;
  const scale = height / 32;

  const parts: FigurePart[] = [
    {
      key: "arm-right",
      x: left,
      y: 8,
      w: armW,
      h: 12,
      u: arm.armRight.front.x,
      v: arm.armRight.front.y,
    },
    {
      key: "leg-right",
      x: left + armW,
      y: 20,
      w: 4,
      h: 12,
      u: PART_LAYOUT.legRight.front.x,
      v: PART_LAYOUT.legRight.front.y,
    },
    {
      key: "body",
      x: left + armW,
      y: 8,
      w: 8,
      h: 12,
      u: PART_LAYOUT.body.front.x,
      v: PART_LAYOUT.body.front.y,
    },
    {
      key: "leg-left",
      x: left + armW + 4,
      y: 20,
      w: 4,
      h: 12,
      u: PART_LAYOUT.legLeft.front.x,
      v: PART_LAYOUT.legLeft.front.y,
    },
    {
      key: "arm-left",
      x: left + armW + 8,
      y: 8,
      w: armW,
      h: 12,
      u: arm.armLeft.front.x,
      v: arm.armLeft.front.y,
    },
    {
      key: "head",
      x: left + armW,
      y: 0,
      w: 8,
      h: 8,
      u: PART_LAYOUT.head.front.x,
      v: PART_LAYOUT.head.front.y,
    },
    {
      key: "hat",
      x: left + armW,
      y: 0,
      w: 8,
      h: 8,
      u: PART_LAYOUT.hat.front.x,
      v: PART_LAYOUT.hat.front.y,
    },
  ];

  return (
    <span
      className={["skin-figure", className].filter(Boolean).join(" ")}
      style={{
        position: "relative",
        display: "inline-block",
        width: Math.round(baseWidth * scale),
        height,
        imageRendering: "pixelated",
        overflow: "hidden",
      }}
      aria-hidden="true"
    >
      <span
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: baseWidth,
          height: 32,
          transform: `scale(${scale})`,
          transformOrigin: "top left",
        }}
      >
        {parts.map((part) => (
          <span
            key={part.key}
            style={{
              position: "absolute",
              left: part.x,
              top: part.y,
              width: part.w,
              height: part.h,
              backgroundImage: `url(${url})`,
              backgroundSize: "64px 64px",
              backgroundRepeat: "no-repeat",
              backgroundPosition: `-${part.u}px -${part.v}px`,
            }}
          />
        ))}
      </span>
    </span>
  );
}
