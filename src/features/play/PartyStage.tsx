import { useEffect, useRef, useState, type CSSProperties } from "react";

import { errorMessage, invoke } from "../../lib/bridge";
import { friendsApi, type PublishedSkin } from "../../lib/friends";
import type { PerformanceMode, SkinModel } from "../../lib/types";
import { useLauncher } from "../../state/LauncherProvider";
import { PlayerStage } from "./PlayerStage";
import { COSMETIC_IDS_BY_MODULE, cosmeticItemById } from "./minecraft/cosmetics";

/** The local player's stage configuration, owned by the Play view. */
export interface SelfStage {
  skinId: string;
  skinModel: SkinModel;
  capeId: string;
  accessoryId: string;
  headId: string;
  bandanaId: string;
  wingId: string;
  shieldId: string;
  skinDataUrlSrc?: string | null;
  name: string;
  /** Synced character size, 1 = normal. */
  playerScale: number;
}

interface PartyServer {
  /** `host:port` as the game reported it. */
  address: string;
  name: string;
}

interface PartyFigure {
  uuid: string;
  name: string;
  /** Bundled launcher skin id, or `null` to use the Mojang account skin. */
  skinId: string | null;
  skinModel: SkinModel;
  /** Skin exactly as that member's launcher draws it, if published. */
  published: PublishedSkin | null;
  capeId: string;
  accessoryId: string;
  headId: string;
  bandanaId: string;
  wingId: string;
  /** Synced character size, 1 = normal. */
  playerScale: number;
  /** Server this member is playing on right now. */
  server: PartyServer | null;
}

interface PartyStageProps {
  self: SelfStage;
  performance: PerformanceMode;
  reduceMotion: boolean;
}

/** You plus three friends: two slots per side keep your character centred. */
const MAX_MEMBERS = 3;
/** Mojang asks cost a request each, so account skins refresh once a minute. */
const SKIN_REFRESH_MS = 60_000;
/** Presence detail that carries the server a member is playing on. */
const SERVER_DETAIL_PREFIX = "Spielt|";

function moduleId(name: string | undefined): string {
  if (!name) return "none";
  return COSMETIC_IDS_BY_MODULE.get(name) ?? "none";
}

/**
 * Reads the skin a member published with the loadout.
 *
 * Launchers write `sk:<id>:<model>` when a bundled launcher skin is selected;
 * everything else is the account's own Mojang skin, resolved by UUID.
 */
function skinDescriptor(raw: string | undefined): { skinId: string | null; skinModel: SkinModel } {
  const value = (raw ?? "").split("|")[14] ?? "";
  if (value.startsWith("sk:")) {
    const [id, model] = value.slice(3).split(":");
    if (id) return { skinId: id, skinModel: model === "slim" ? "slim" : "classic" };
  }
  return { skinId: null, skinModel: "classic" };
}

/**
 * Reads the character size a launcher published. Index 15 is the launcher's
 * own trailing field, so older launch loads simply fall back to normal.
 */
function scaleDescriptor(raw: string | undefined): number {
  const value = Number((raw ?? "").split("|")[15]);
  return Number.isFinite(value) && value > 0 ? Math.min(2, Math.max(0.5, value)) : 1;
}

/** Splits the presence detail `Spielt|<host:port>|<name>` into its parts. */
function serverDescriptor(detail: string | null | undefined): PartyServer | null {
  if (!detail || !detail.startsWith(SERVER_DETAIL_PREFIX)) return null;
  const [address, name] = detail.slice(SERVER_DETAIL_PREFIX.length).split("|");
  if (!address) return null;
  return { address, name: name?.trim() || address };
}

/**
 * Maps a published loadout onto the launcher's preview cosmetic ids.
 *
 * Launchers publish the exact catalogue ids in the `catalogSelection` field, so
 * the figure wears precisely what the member picked; loads written by the game
 * only carry display names, which fall back to the module-name mapping.
 */
function cosmeticIds(raw: string | undefined) {
  const parts = (raw ?? "").split("|");
  const ids = {
    bandanaId: "none",
    wingId: "none",
    headId: "none",
    accessoryId: "none",
    capeId: "none",
  };
  for (const entry of (parts[13] ?? "").split(",")) {
    const item = cosmeticItemById(entry.trim());
    if (!item || item.id === "none") continue;
    switch (item.category) {
      case "capes":
        ids.capeId = item.id;
        break;
      case "accessories":
      case "shields":
        ids.accessoryId = item.id;
        break;
      case "heads":
        ids.headId = item.id;
        break;
      case "bandanas":
        ids.bandanaId = item.id;
        break;
      case "wings":
        ids.wingId = item.id;
        break;
      default:
        break;
    }
  }
  if (ids.bandanaId === "none") ids.bandanaId = moduleId(parts[0]);
  if (ids.wingId === "none") ids.wingId = moduleId(parts[1]);
  if (ids.accessoryId === "none") ids.accessoryId = moduleId(parts[10]);
  if (ids.headId === "none") ids.headId = moduleId(parts[11]);
  if (ids.headId === "none" && parts[4] === "1") ids.headId = moduleId("Halo");
  // Game-written loads name capes by file, which the catalogue cannot resolve.
  return ids;
}

interface ResolvedSkin {
  url: string;
  model: SkinModel;
}

/**
 * The big stage: your character in the middle and every party member beside it
 * at the same scale, wearing their own skin and cosmetics. Alone, this is just
 * the normal single stage.
 */
export function PartyStage({ self, performance, reduceMotion }: PartyStageProps) {
  const { launch, pushToast } = useLauncher();
  const [figures, setFigures] = useState<PartyFigure[]>([]);
  const [skins, setSkins] = useState<Record<string, ResolvedSkin>>({});
  const [joining, setJoining] = useState<string | null>(null);
  /** Member UUID → when the account skin was last resolved from Mojang. */
  const requested = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    let active = true;

    const load = async () => {
      try {
        const snapshot = await friendsApi.overview();
        const party = snapshot.groups.find(
          (group) => group.name.trim().toLowerCase() === "party",
        );
        if (!party) {
          if (active) setFigures([]);
          return;
        }
        const uuids = party.members.map((member) => member.uuid);
        const [loadouts, published] = await Promise.all([
          friendsApi.loadouts(uuids).catch(() => ({}) as Record<string, string>),
          friendsApi.skins(uuids).catch(() => ({}) as Record<string, PublishedSkin>),
        ]);
        if (!active) return;
        setFigures(
          party.members.map((member) => {
            const raw = loadouts[member.uuid];
            const friend = snapshot.friends.find((entry) => entry.uuid === member.uuid);
            return {
              uuid: member.uuid,
              name: member.name,
              published: published[member.uuid] ?? null,
              ...skinDescriptor(raw),
              ...cosmeticIds(raw),
              playerScale: scaleDescriptor(raw),
              server: serverDescriptor(friend?.detail),
            };
          }),
        );
      } catch {
        /* signed out or the friends server is unreachable: show nothing */
      }
    };

    void load();
    // Cosmetics changes have to show up for the whole party while it waits in
    // the launcher, so poll at conversation speed instead of a slow heartbeat.
    const timer = window.setInterval(() => void load(), 4_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  // Account skins are fetched once per member and cached, so polling only
  // refreshes data; bundled skins need no request at all.
  useEffect(() => {
    const now = Date.now();
    for (const figure of figures) {
      if (figure.name === self.name || figure.skinId || figure.published) continue;
      const fetched = requested.current.get(figure.uuid) ?? 0;
      if (now - fetched < SKIN_REFRESH_MS) continue;
      requested.current.set(figure.uuid, now);
      const apply = (skin: { skinDataUrl: string; model: string } | null) => {
        if (!skin?.skinDataUrl) return;
        setSkins((current) => ({
          ...current,
          [figure.uuid]: {
            url: skin.skinDataUrl,
            model: skin.model === "slim" ? "slim" : "classic",
          },
        }));
      };
      // The UUID is always right; the name is only a fallback for accounts the
      // profile lookup does not know by id.
      void invoke<{ skinDataUrl: string; model: string }>("resolve_minecraft_skin", {
        query: figure.uuid,
      })
        .then(apply)
        .catch(() =>
          invoke<{ skinDataUrl: string; model: string }>("resolve_minecraft_skin", {
            query: figure.name,
          })
            .then(apply)
            .catch(() => {
              /* unknown skin: the launcher's default skin stays */
            }),
        );
    }
  }, [figures, self.name]);

  /** Joins the server a party member is on, starting the game if needed. */
  async function joinServer(figure: PartyFigure) {
    if (!figure.server || joining) return;
    const { address, name } = figure.server;
    const [host, portText] = address.split(":");
    const port = Number(portText) || 25565;
    setJoining(figure.uuid);
    try {
      const presence = await invoke<{ running: boolean }>("request_game_join", {
        host,
        port,
        name,
      });
      if (presence.running) {
        pushToast("info", `Minecraft verbindet mit ${name} …`);
      } else {
        await launch({ server: address, announce: false });
      }
    } catch (error) {
      pushToast("error", errorMessage(error));
    } finally {
      setJoining(null);
    }
  }

  const members = figures.filter((figure) => figure.name !== self.name).slice(0, MAX_MEMBERS);
  // Figures fill the stage from the outside in, alternating sides, so two skins
  // never sit shoulder to shoulder: one friend shares a three-column row with
  // you, two friends take the far edges, a third takes the free slot beside you.
  const columns = members.length >= 3 ? 5 : 3;
  const selfColumn = (columns - 1) / 2;
  const slotOrder: number[] = [];
  for (let step = 0; step < columns - 1; step += 1) {
    // Right side first: a single friend stands on the right, a second one on
    // the left, so two figures are always on opposite sides of the stage.
    slotOrder.push(step % 2 === 0 ? columns - 1 - step / 2 : (step - 1) / 2);
  }
  const slots: (PartyFigure | undefined)[] = new Array(columns).fill(undefined);
  slotOrder.forEach((column, index) => {
    slots[column] = members[index];
  });

  const selfStage = (
    <PlayerStage
      skinId={self.skinId}
      skinModel={self.skinModel}
      capeId={self.capeId}
      accessoryId={self.accessoryId}
      headId={self.headId}
      bandanaId={self.bandanaId}
      wingId={self.wingId}
      shieldId={self.shieldId}
      skinDataUrlSrc={self.skinDataUrlSrc}
      name={self.name}
      performance={performance}
      reduceMotion={reduceMotion}
    />
  );

  const selfSlot = (
    <div
      className="stage-row__slot"
      style={{ "--figure-scale": self.playerScale } as CSSProperties}
    >
      {selfStage}
    </div>
  );

  if (members.length === 0) {
    return <div className="stage-row stage-row--solo">{selfSlot}</div>;
  }

  const figureStage = (member: PartyFigure | undefined, key: string) => {
    if (!member) return <span className="stage-row__empty" key={key} aria-hidden="true" />;
    const skin = skins[member.uuid];
    const published = member.published;
    // Precedence: the skin the member's launcher published (instant, also for
    // custom PNGs), then a bundled launcher skin, then the Mojang account skin.
    const skinModel = published
      ? published.model === "slim"
        ? "slim"
        : "classic"
      : member.skinId
        ? member.skinModel
        : (skin?.model ?? "classic");
    return (
      <div
        key={`${key}-${member.uuid}`}
        className="stage-row__slot"
        style={{ "--figure-scale": member.playerScale } as CSSProperties}
      >
        <PlayerStage
          skinId={member.skinId ?? "frost"}
          skinModel={skinModel}
          capeId={member.capeId}
          accessoryId={member.accessoryId}
          headId={member.headId}
          bandanaId={member.bandanaId}
          wingId={member.wingId}
          shieldId="none"
          skinDataUrlSrc={published ? published.skin : member.skinId ? null : (skin?.url ?? null)}
          name={member.name}
          performance={performance}
          reduceMotion={reduceMotion}
          initialYaw={0}
          className="stage-figure"
        />
        {member.server ? (
          <div className="stage-row__server" title={member.server.name}>
            <span className="stage-row__server-name">{member.server.address}</span>
            <button
              type="button"
              className="stage-row__join"
              disabled={joining !== null}
              onClick={() => void joinServer(member)}
            >
              {joining === member.uuid ? "Joint …" : "Join"}
            </button>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className={`stage-row stage-row--party stage-row--party-${columns}`}>
      {slots.map((member, column) =>
        column === selfColumn ? (
          <div key="self" className="stage-row__self">
            {selfSlot}
          </div>
        ) : (
          figureStage(member, `slot-${column}`)
        ),
      )}
    </div>
  );
}
