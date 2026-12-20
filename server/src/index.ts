/**
 * OctoClient API on Cloudflare Workers.
 *
 * Same routes, payloads and error codes as the Python service in `api/`, so the
 * launcher only has to point at a different base URL. Two additions:
 *
 *   POST /v1/friends/media        raw image/GIF bytes -> { id, kind, size }
 *   GET  /v1/friends/media/<id>   the stored bytes (unguessable id = capability)
 *   GET  /v1/friends/stream       WebSocket; events only say "look again"
 *
 * Text and the friend graph live in D1, media blobs in Durable Object storage and
 * live connections in the hub. Nothing here needs a paid plan.
 */

import { Hub } from "./hub";
import { MediaObject } from "./media";
import { releasesHandler } from "./releases";
import {
  bearerMatches,
  dashedUuid,
  fail,
  hex,
  iso,
  jsonResponse,
  makeTicket,
  nowSec,
  randomId,
  readTicket,
} from "./util";

export { Hub, MediaObject };

export interface Env {
  DB: D1Database;
  MEDIA: DurableObjectNamespace;
  HUB: DurableObjectNamespace;
  RELEASES: KVNamespace;
  TICKET_SECRET: string;
}

const MAX_BODY = 8 * 1024 * 1024;
const MAX_MESSAGE = 500;
/** Inline base64 stays under D1's 2 MB row limit; bigger media is uploaded. */
const MAX_LEGACY_MEDIA = 1_500_000;
const MAX_MEDIA_BYTES = 5 * 1024 * 1024;
const MAX_NAME = 16;
const MAX_GROUP_NAME = 32;
const MAX_GROUP_MEMBERS = 32;
const MAX_GROUP_SUMMARIES = 90;
const ONLINE_WINDOW = 120;
const TYPING_WINDOW = 8;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

const NAME_RE = /^[A-Za-z0-9_]{2,16}$/;
const MEDIA_DATA_RE = /^data:image\/(png|jpe?g|webp|gif);base64,/i;
const MEDIA_ID_RE = /^[0-9a-f]{32}$/;
const GROUP_NAME_RE = /^[^\u0000-\u001f]{1,32}$/;
const LOADOUT_RE = /^[^|\r\n]{0,120}(\|[^|\r\n]{0,120}){8,31}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Row = Record<string, any>;

interface Player {
  uuid: string;
  name: string;
  secret: string;
  seen: number;
  presence: string;
  detail: string;
}

// ---------------------------------------------------------------- helpers

function preflight(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,DELETE,OPTIONS",
      "access-control-allow-headers": "content-type,x-octo-player,x-octo-secret",
      "access-control-max-age": "86400",
    },
  });
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

async function readJson(request: Request): Promise<Row | null> {
  const text = await request.text();
  if (!text) return {};
  if (text.length > MAX_BODY) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? (parsed as Row) : null;
  } catch {
    return null;
  }
}

async function playerRow(env: Env, uuid: string): Promise<Player | null> {
  return env.DB.prepare(
    "SELECT uuid, name, secret, seen, presence, detail FROM players WHERE uuid = ?",
  )
    .bind(uuid)
    .first<Player>();
}

async function authenticate(request: Request, env: Env): Promise<Player | null> {
  const uuid = dashedUuid(request.headers.get("X-Octo-Player"));
  const secret = request.headers.get("X-Octo-Secret") ?? "";
  if (!uuid || !secret) return null;
  const player = await playerRow(env, uuid);
  if (!player) return null;
  return bearerMatches(secret, player.secret) ? player : null;
}

function statusOf(row: Row, now: number): string {
  if (now - Number(row.seen ?? 0) > ONLINE_WINDOW) return "offline";
  if (row.presence === "offline") return "offline";
  if (row.presence === "away") return "away";
  return row.presence === "ingame" ? "ingame" : "online";
}

function friendView(row: Row, now: number, typing = false): Row {
  return {
    id: row.uuid,
    uuid: row.uuid,
    name: row.name,
    status: statusOf(row, now),
    typing,
    detail: row.detail ? row.detail : null,
    addedAt: iso(Number(row.since ?? 0)),
    lastSeen: Number(row.seen ?? 0) ? iso(Number(row.seen)) : null,
    source: "remote",
  };
}

function previewOf(body: string, kind: string): string {
  if (kind === "gif") return "[GIF]";
  if (kind === "image") return "[Bild]";
  const text = String(body ?? "").replace(/\s+/g, " ").trim();
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
}

function messageJson(row: Row, fromName: string | null = null): Row {
  return {
    id: Number(row.id),
    from: row.sender,
    fromName,
    body: row.body ?? "",
    kind: row.kind || "text",
    media: row.media ?? null,
    edited: Boolean(row.edited),
    sentAt: iso(Number(row.sent ?? 0)),
  };
}

function push(
  env: Env,
  ctx: ExecutionContext,
  to: string[],
  event: Row,
): void {
  const targets = [...new Set(to.filter((value) => UUID_RE.test(value)))];
  if (!targets.length) return;
  const stub = env.HUB.get(env.HUB.idFromName("hub"));
  ctx.waitUntil(
    stub
      .fetch("https://hub/notify", {
        method: "POST",
        body: JSON.stringify({ to: targets, event }),
      })
      .then(() => undefined)
      .catch(() => undefined),
  );
}

type ParsedMessage = { kind: string; body: string; media: string | null } | { error: string };

function parseMessageBody(body: Row): ParsedMessage {
  const text = asString(body.body).trim();
  const media = MEDIA_ID_RE.test(asString(body.media)) ? asString(body.media) : null;
  const requestedKind = asString(body.kind).toLowerCase();

  if (media) {
    if (text.length > MAX_MESSAGE) return { error: "message too long" };
    return { kind: requestedKind === "gif" ? "gif" : "image", body: text, media };
  }
  if (!text) return { error: "empty message" };
  if (MEDIA_DATA_RE.test(text)) {
    if (text.length > MAX_LEGACY_MEDIA) return { error: "media too large" };
    return {
      kind: /^data:image\/gif/i.test(text) ? "gif" : "image",
      body: text,
      media: null,
    };
  }
  if (text.startsWith("data:")) return { error: "unsupported media" };
  if (text.length > MAX_MESSAGE) return { error: "message too long" };
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) {
    return { error: "message contains control characters" };
  }
  return { kind: "text", body: text, media: null };
}

function limitFrom(value: string | null): number {
  const parsed = Number(value ?? DEFAULT_LIMIT);
  if (!Number.isFinite(parsed)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(parsed)));
}

// -------------------------------------------------------------- media

function sniffKind(bytes: Uint8Array): string | null {
  if (bytes.length > 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "png";
  }
  if (bytes.length > 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return "gif";
  }
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }
  if (
    bytes.length > 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "webp";
  }
  return null;
}

function mediaStub(env: Env, id: string): DurableObjectStub {
  return env.MEDIA.get(env.MEDIA.idFromName(id.slice(0, 2)));
}

async function uploadMedia(request: Request, env: Env, player: Player): Promise<Response> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > MAX_MEDIA_BYTES) return fail(413, "media too large");
  const buffer = await request.arrayBuffer();
  if (!buffer.byteLength) return fail(400, "empty media");
  if (buffer.byteLength > MAX_MEDIA_BYTES) return fail(413, "media too large");

  const bytes = new Uint8Array(buffer);
  const kind = sniffKind(bytes);
  if (!kind) return fail(400, "unsupported media");

  const id = randomId();
  const url = `https://media/put?id=${id}&kind=${kind}&by=${player.uuid}`;
  const stored = await mediaStub(env, id).fetch(url, { method: "POST", body: buffer });
  if (!stored.ok) return fail(502, "media store failed");
  return jsonResponse(200, { ok: true, id, kind, size: buffer.byteLength });
}

// --------------------------------------------------------------- groups

async function groupSummaries(
  env: Env,
  me: string,
  now: number,
  groupRows: Row[],
): Promise<Row[]> {
  const groups = groupRows.slice(0, MAX_GROUP_SUMMARIES);
  if (!groups.length) return [];
  const ids = groups.map((row) => Number(row.id));
  const marks = ids.map(() => "?").join(",");
  const db = env.DB;

  const [memberResult, unreadResult, lastResult] = await db.batch([
    db
      .prepare(
        `SELECT g.group_id AS group_id, p.uuid, p.name, p.presence, p.seen
           FROM group_members g JOIN players p ON p.uuid = g.uuid
          WHERE g.group_id IN (${marks}) ORDER BY p.name COLLATE NOCASE`,
      )
      .bind(...ids),
    db
      .prepare(
        `SELECT m.group_id AS group_id, COUNT(*) AS unread
           FROM group_messages m
           LEFT JOIN group_read r ON r.group_id = m.group_id AND r.uuid = ?
          WHERE m.group_id IN (${marks}) AND m.sender <> ?
            AND m.id > COALESCE(r.last_id, 0)
          GROUP BY m.group_id`,
      )
      .bind(me, ...ids, me),
    db
      .prepare(
        `SELECT id, group_id, sender, body, kind, media, sent, edited FROM (
           SELECT *, ROW_NUMBER() OVER (PARTITION BY group_id ORDER BY id DESC) AS rn
             FROM group_messages WHERE group_id IN (${marks})
         ) WHERE rn = 1`,
      )
      .bind(...ids),
  ]);

  const members = new Map<number, Row[]>();
  for (const row of memberResult.results as Row[]) {
    const key = Number(row.group_id);
    const list = members.get(key) ?? [];
    list.push(row);
    members.set(key, list);
  }
  const unread = new Map<number, number>();
  for (const row of unreadResult.results as Row[]) {
    unread.set(Number(row.group_id), Number(row.unread));
  }
  const last = new Map<number, Row>();
  for (const row of lastResult.results as Row[]) {
    last.set(Number(row.group_id), row);
  }

  return groups.map((group) => {
    const rows = members.get(Number(group.id)) ?? [];
    const preview = last.get(Number(group.id));
    return {
      id: Number(group.id),
      name: group.name,
      owner: group.owner,
      createdAt: iso(Number(group.created ?? 0)),
      members: rows.map((row) => ({
        uuid: row.uuid,
        name: row.name,
        status: statusOf(row, now),
      })),
      memberCount: rows.length,
      unread: unread.get(Number(group.id)) ?? 0,
      last: preview
        ? {
            id: Number(preview.id),
            from: preview.sender,
            fromName: null,
            body: previewOf(preview.body, preview.kind || "text"),
            kind: preview.kind || "text",
            sentAt: iso(Number(preview.sent ?? 0)),
            edited: Boolean(preview.edited),
          }
        : null,
    };
  });
}

async function groupMembers(env: Env, groupId: number): Promise<string[]> {
  const result = await env.DB.prepare(
    "SELECT uuid FROM group_members WHERE group_id = ?",
  )
    .bind(groupId)
    .all();
  return (result.results as Row[]).map((row) => String(row.uuid));
}

async function isGroupMember(env: Env, groupId: number, uuid: string): Promise<boolean> {
  const row = await env.DB.prepare(
    "SELECT 1 FROM group_members WHERE group_id = ? AND uuid = ?",
  )
    .bind(groupId, uuid)
    .first();
  return Boolean(row);
}

async function singleGroup(env: Env, me: string, groupId: number): Promise<Row | null> {
  const row = await env.DB.prepare(
    "SELECT id, name, owner, created FROM groups WHERE id = ?",
  )
    .bind(groupId)
    .first<Row>();
  if (!row) return null;
  const [summary] = await groupSummaries(env, me, nowSec(), [row]);
  return summary ?? null;
}

// --------------------------------------------------------------- routes

async function overview(env: Env, player: Player): Promise<Response> {
  const now = nowSec();
  const db = env.DB;
  const [friendResult, incomingResult, outgoingResult, unreadResult, typingResult, groupResult] =
    await db.batch([
      db
        .prepare(
          `SELECT p.uuid, p.name, p.presence, p.detail, p.seen, f.since
             FROM friends f JOIN players p ON p.uuid = f.other
            WHERE f.owner = ? AND f.state = 'accepted'
            ORDER BY p.name COLLATE NOCASE`,
        )
        .bind(player.uuid),
      db
        .prepare(
          `SELECT p.uuid, p.name, p.presence, p.detail, p.seen, f.since
             FROM friends f JOIN players p ON p.uuid = f.owner
            WHERE f.other = ? AND f.state = 'pending' ORDER BY f.since DESC`,
        )
        .bind(player.uuid),
      db
        .prepare(
          `SELECT p.uuid, p.name, p.presence, p.detail, p.seen, f.since
             FROM friends f JOIN players p ON p.uuid = f.other
            WHERE f.owner = ? AND f.state = 'pending' ORDER BY f.since DESC`,
        )
        .bind(player.uuid),
      db
        .prepare(
          "SELECT sender, COUNT(*) AS unread FROM messages WHERE recipient = ? AND read = 0 GROUP BY sender",
        )
        .bind(player.uuid),
      db
        .prepare("SELECT owner FROM typing WHERE other = ? AND at > ?")
        .bind(player.uuid, now - TYPING_WINDOW),
      db
        .prepare(
          `SELECT g.id, g.name, g.owner, g.created FROM groups g
             JOIN group_members m ON m.group_id = g.id
            WHERE m.uuid = ? ORDER BY g.id DESC`,
        )
        .bind(player.uuid),
    ]);

  const unread: Record<string, number> = {};
  for (const row of unreadResult.results as Row[]) {
    unread[String(row.sender)] = Number(row.unread);
  }
  const typing = new Set((typingResult.results as Row[]).map((row) => String(row.owner)));

  const groups = await groupSummaries(env, player.uuid, now, groupResult.results as Row[]);

  return jsonResponse(200, {
    ok: true,
    player: { uuid: player.uuid, name: player.name },
    me: {
      uuid: player.uuid,
      name: player.name,
      presence: player.presence,
      status: statusOf(player, now),
    },
    friends: (friendResult.results as Row[]).map((row) =>
      friendView(row, now, typing.has(String(row.uuid))),
    ),
    incoming: (incomingResult.results as Row[]).map((row) => friendView(row, now)),
    outgoing: (outgoingResult.results as Row[]).map((row) => friendView(row, now)),
    unread,
    groups,
  });
}

async function thread(env: Env, player: Player, url: URL): Promise<Response> {
  const other = dashedUuid(url.searchParams.get("with"));
  if (!other) return fail(400, "invalid uuid");
  if (other === player.uuid) return fail(400, "cannot open your own chat");

  const since = Math.max(0, Number(url.searchParams.get("since") ?? "0") || 0);
  const limit = limitFrom(url.searchParams.get("limit"));
  const pair = "(sender = ? AND recipient = ?) OR (sender = ? AND recipient = ?)";
  const db = env.DB;

  const result =
    since > 0
      ? await db
          .prepare(
            `SELECT id, sender, body, kind, media, sent, edited FROM messages
              WHERE id > ? AND (${pair}) ORDER BY id LIMIT ?`,
          )
          .bind(since, player.uuid, other, other, player.uuid, limit)
          .all()
      : await db
          .prepare(
            `SELECT id, sender, body, kind, media, sent, edited FROM messages
              WHERE ${pair} ORDER BY id DESC LIMIT ?`,
          )
          .bind(player.uuid, other, other, player.uuid, limit)
          .all();

  const rows = (result.results as Row[]).slice();
  if (since <= 0) rows.reverse();
  const last = rows.length ? Number(rows[rows.length - 1].id) : since;

  await db
    .prepare("UPDATE messages SET read = 1 WHERE recipient = ? AND sender = ? AND id <= ?")
    .bind(player.uuid, other, last)
    .run();

  const typingRow = await db
    .prepare("SELECT at FROM typing WHERE owner = ? AND other = ?")
    .bind(other, player.uuid)
    .first<{ at: number }>();

  return jsonResponse(200, {
    messages: rows.map((row) => messageJson(row)),
    last,
    typing: Boolean(typingRow && nowSec() - Number(typingRow.at) <= TYPING_WINDOW),
  });
}

async function groupThread(env: Env, player: Player, url: URL): Promise<Response> {
  const groupId = Number(url.searchParams.get("group") ?? "0");
  if (!groupId) return fail(400, "invalid group");
  if (!(await isGroupMember(env, groupId, player.uuid))) return fail(403, "not a member");

  const since = Math.max(0, Number(url.searchParams.get("since") ?? "0") || 0);
  const limit = limitFrom(url.searchParams.get("limit"));
  const db = env.DB;
  const fields =
    "SELECT m.id, m.sender, p.name, m.body, m.kind, m.media, m.sent, m.edited " +
    "FROM group_messages m LEFT JOIN players p ON p.uuid = m.sender ";

  const result =
    since > 0
      ? await db
          .prepare(`${fields} WHERE m.group_id = ? AND m.id > ? ORDER BY m.id LIMIT ?`)
          .bind(groupId, since, limit)
          .all()
      : await db
          .prepare(`${fields} WHERE m.group_id = ? ORDER BY m.id DESC LIMIT ?`)
          .bind(groupId, limit)
          .all();

  const rows = (result.results as Row[]).slice();
  if (since <= 0) rows.reverse();
  const last = rows.length ? Number(rows[rows.length - 1].id) : since;

  await db
    .prepare(
      `INSERT INTO group_read (group_id, uuid, last_id) VALUES (?, ?, ?)
       ON CONFLICT(group_id, uuid) DO UPDATE SET last_id = excluded.last_id`,
    )
    .bind(groupId, player.uuid, last)
    .run();

  const typingRows = await db
    .prepare(
      `SELECT p.name FROM group_typing t JOIN players p ON p.uuid = t.uuid
        WHERE t.group_id = ? AND t.at > ? AND t.uuid <> ?`,
    )
    .bind(groupId, nowSec() - TYPING_WINDOW, player.uuid)
    .all();

  return jsonResponse(200, {
    messages: rows.map((row) => messageJson(row, row.name ?? null)),
    last,
    typing: (typingRows.results as Row[]).map((row) => String(row.name)),
  });
}

async function friendsHandler(request: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method;

  if (path === "/v1/friends/register" && method === "POST") return register(request, env);
  if (path === "/v1/friends/lookup" && method === "GET") return lookup(env, url);

  const player = await authenticate(request, env);
  if (!player) {
    return fail(401, "player auth required", "send X-Octo-Player and X-Octo-Secret");
  }
  // Heartbeats arrive every few seconds; one write per minute is enough and
  // keeps D1's write budget free for real messages.
  const now = nowSec();
  await env.DB.prepare("UPDATE players SET seen = ? WHERE uuid = ? AND seen < ?")
    .bind(now, player.uuid, now - 60)
    .run();

  if (path === "/v1/friends/ticket" && method === "POST") {
    const ticket = await makeTicket(env.TICKET_SECRET, player.uuid);
    const origin = new URL(request.url).origin.replace(/^http/, "ws");
    return jsonResponse(200, {
      ticket,
      expiresIn: 120,
      url: `${origin}/v1/friends/stream?ticket=${ticket}`,
    });
  }

  if (path === "/v1/friends/media" && method === "POST") {
    return uploadMedia(request, env, player);
  }

  if (path === "/v1/friends" && method === "GET") return overview(env, player);

  if (path === "/v1/friends/presence" && method === "POST") {
    const body = await readJson(request);
    if (!body) return fail(400, "invalid json");
    let state = asString(body.state).toLowerCase();
    if (!["online", "ingame", "offline", "away"].includes(state)) state = "online";
    const detail = asString(body.detail).slice(0, 120);

    // Only a real change may notify the friends. Without this check every
    // heartbeat woke the other launchers, which answered with their own
    // heartbeat: two clients kept each other (and D1) busy forever.
    const changed = player.presence !== state || player.detail !== detail;
    if (!changed) return jsonResponse(200, { ok: true, presence: state });

    await env.DB.prepare(
      "UPDATE players SET presence = ?, detail = ?, seen = ? WHERE uuid = ?",
    )
      .bind(state, detail, nowSec(), player.uuid)
      .run();
    const friends = await env.DB.prepare(
      "SELECT other AS uuid FROM friends WHERE owner = ? AND state = 'accepted' " +
        "UNION SELECT owner AS uuid FROM friends WHERE other = ? AND state = 'accepted'",
    )
      .bind(player.uuid, player.uuid)
      .all();
    push(
      env,
      ctx,
      (friends.results as Row[]).map((row) => String(row.uuid)),
      { type: "presence", uuid: player.uuid, status: state, detail: detail || null },
    );
    return jsonResponse(200, { ok: true, presence: state });
  }

  if (path === "/v1/friends/request" && method === "POST") {
    return friendRequest(request, env, ctx, player);
  }
  if (path === "/v1/friends/accept" && method === "POST") {
    return friendAccept(request, env, ctx, player);
  }
  if (path === "/v1/friends/remove" && method === "POST") {
    return friendRemove(request, env, ctx, player);
  }

  if (path === "/v1/friends/messages" && method === "POST") {
    return sendMessage(request, env, ctx, player);
  }
  if (path === "/v1/friends/messages" && method === "GET") return thread(env, player, url);
  if (path === "/v1/friends/messages/edit" && method === "POST") {
    return editMessage(request, env, ctx, player, false);
  }
  if (path === "/v1/friends/messages/delete" && method === "POST") {
    return deleteMessage(request, env, ctx, player, false);
  }
  if (path === "/v1/friends/typing" && method === "POST") {
    const body = await readJson(request);
    if (!body) return fail(400, "invalid json");
    const to = dashedUuid(body.to);
    if (!to) return fail(400, "invalid recipient");
    await env.DB.prepare(
      `INSERT INTO typing (owner, other, at) VALUES (?, ?, ?)
       ON CONFLICT(owner, other) DO UPDATE SET at = excluded.at`,
    )
      .bind(player.uuid, to, nowSec())
      .run();
    push(env, ctx, [to], { type: "typing", scope: "dm", from: player.uuid });
    return jsonResponse(200, { ok: true });
  }
  if (path === "/v1/friends/inbox" && method === "GET") {
    const since = Math.max(0, Number(url.searchParams.get("since") ?? "0") || 0);
    const limit = limitFrom(url.searchParams.get("limit"));
    const rows = await env.DB.prepare(
      "SELECT m.id, m.sender, p.name, m.body, m.kind, m.media, m.sent FROM messages m " +
        "JOIN players p ON p.uuid = m.sender WHERE m.recipient = ? AND m.id > ? " +
        "ORDER BY m.id LIMIT ?",
    )
      .bind(player.uuid, since, limit)
      .all();
    const items = (rows.results as Row[]).map((row) => messageJson(row, row.name ?? null));
    return jsonResponse(200, {
      messages: items,
      last: items.length ? items[items.length - 1].id : since,
    });
  }

  if (path === "/v1/friends/groups" && method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT g.id, g.name, g.owner, g.created FROM groups g JOIN group_members m ON m.group_id = g.id " +
        "WHERE m.uuid = ? ORDER BY g.id DESC",
    )
      .bind(player.uuid)
      .all();
    return jsonResponse(200, {
      groups: await groupSummaries(env, player.uuid, nowSec(), rows.results as Row[]),
    });
  }
  if (path === "/v1/friends/groups" && method === "POST") {
    return createGroup(request, env, ctx, player);
  }
  if (path === "/v1/friends/groups/rename" && method === "POST") {
    return renameGroup(request, env, ctx, player);
  }
  if (path === "/v1/friends/groups/add" && method === "POST") {
    return addGroupMember(request, env, ctx, player);
  }
  if (path === "/v1/friends/groups/leave" && method === "POST") {
    return leaveGroup(request, env, ctx, player);
  }
  if (path === "/v1/friends/groups/messages" && method === "POST") {
    return sendGroupMessage(request, env, ctx, player);
  }
  if (path === "/v1/friends/groups/messages" && method === "GET") {
    return groupThread(env, player, url);
  }
  if (path === "/v1/friends/groups/messages/edit" && method === "POST") {
    return editMessage(request, env, ctx, player, true);
  }
  if (path === "/v1/friends/groups/messages/delete" && method === "POST") {
    return deleteMessage(request, env, ctx, player, true);
  }
  if (path === "/v1/friends/groups/typing" && method === "POST") {
    const body = await readJson(request);
    if (!body) return fail(400, "invalid json");
    const groupId = Number(body.group ?? 0);
    if (!groupId) return fail(400, "invalid group");
    if (!(await isGroupMember(env, groupId, player.uuid))) return fail(403, "not a member");
    await env.DB.prepare(
      `INSERT INTO group_typing (group_id, uuid, at) VALUES (?, ?, ?)
       ON CONFLICT(group_id, uuid) DO UPDATE SET at = excluded.at`,
    )
      .bind(groupId, player.uuid, nowSec())
      .run();
    push(env, ctx, await groupMembers(env, groupId), {
      type: "typing",
      scope: "group",
      group: groupId,
      from: player.uuid,
    });
    return jsonResponse(200, { ok: true });
  }

  return fail(404, "not found");
}

// ------------------------------------------------------------ friends

async function register(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request);
  if (!body) return fail(400, "invalid json");
  const uuid = dashedUuid(body.uuid);
  if (!uuid) return fail(400, "invalid uuid");
  const name = asString(body.name).trim();
  if (!NAME_RE.test(name)) return fail(400, "names use 2-16 letters, numbers or _");

  const existing = await playerRow(env, uuid);
  if (existing) {
    const secret = request.headers.get("X-Octo-Secret") ?? "";
    if (secret && bearerMatches(secret, existing.secret)) {
      const taken = await env.DB.prepare(
        "SELECT 1 FROM players WHERE lname = ? AND uuid <> ?",
      )
        .bind(name.toLowerCase(), uuid)
        .first();
      if (taken) return fail(409, "name taken");
      await env.DB.prepare("UPDATE players SET name = ?, lname = ?, seen = ? WHERE uuid = ?")
        .bind(name, name.toLowerCase(), nowSec(), uuid)
        .run();
      return jsonResponse(200, { ok: true, uuid, name, secret: existing.secret });
    }
    if (!body.reclaim) {
      return fail(
        401,
        "name already registered",
        'send X-Octo-Secret, or {"reclaim": true} to start over',
      );
    }
    await env.DB.batch([
      env.DB.prepare("DELETE FROM friends WHERE owner = ? OR other = ?").bind(uuid, uuid),
      env.DB.prepare("DELETE FROM messages WHERE sender = ? OR recipient = ?").bind(uuid, uuid),
      env.DB.prepare("DELETE FROM typing WHERE owner = ? OR other = ?").bind(uuid, uuid),
      env.DB.prepare("DELETE FROM group_members WHERE uuid = ?").bind(uuid),
      env.DB.prepare("DELETE FROM players WHERE uuid = ?").bind(uuid),
    ]);
  }

  const taken = await env.DB.prepare("SELECT 1 FROM players WHERE lname = ?")
    .bind(name.toLowerCase())
    .first();
  if (taken) return fail(409, "name taken");

  const secret = hex(crypto.getRandomValues(new Uint8Array(24)));
  const now = nowSec();
  await env.DB.prepare(
    "INSERT INTO players (uuid, name, lname, secret, created, seen) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(uuid, name, name.toLowerCase(), secret, now, now)
    .run();
  return jsonResponse(200, { ok: true, uuid, name, secret });
}

async function lookup(env: Env, url: URL): Promise<Response> {
  const name = (url.searchParams.get("name") ?? "").trim();
  if (!name) return fail(400, "name required");
  const row = await env.DB.prepare("SELECT uuid, name FROM players WHERE lname = ?")
    .bind(name.toLowerCase())
    .first<Row>();
  if (!row) return fail(404, "unknown player");
  return jsonResponse(200, { player: { uuid: row.uuid, name: row.name } });
}

async function friendRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  player: Player,
): Promise<Response> {
  const body = await readJson(request);
  if (!body) return fail(400, "invalid json");
  let other = dashedUuid(body.uuid);
  if (!other && body.name) {
    const row = await env.DB.prepare("SELECT uuid FROM players WHERE lname = ?")
      .bind(asString(body.name).trim().toLowerCase())
      .first<{ uuid: string }>();
    other = row ? row.uuid : null;
  }
  if (!other) return fail(404, "unknown player");
  if (other === player.uuid) return fail(400, "cannot add yourself");

  const target = await env.DB.prepare("SELECT 1 FROM players WHERE uuid = ?").bind(other).first();
  if (!target) return fail(404, "unknown player");

  const accepted = await env.DB.prepare(
    "SELECT 1 FROM friends WHERE state = 'accepted' AND " +
      "((owner = ? AND other = ?) OR (owner = ? AND other = ?))",
  )
    .bind(player.uuid, other, other, player.uuid)
    .first();
  if (accepted) return fail(409, "already friends");

  const pending = await env.DB.prepare(
    "SELECT 1 FROM friends WHERE owner = ? AND other = ? AND state = 'pending'",
  )
    .bind(player.uuid, other)
    .first();
  if (pending) return fail(409, "request already sent");

  const reverse = await env.DB.prepare(
    "SELECT 1 FROM friends WHERE owner = ? AND other = ? AND state = 'pending'",
  )
    .bind(other, player.uuid)
    .first();
  const now = nowSec();
  if (reverse) {
    await env.DB.batch([
      env.DB.prepare("UPDATE friends SET state = 'accepted' WHERE owner = ? AND other = ?")
        .bind(other, player.uuid),
      env.DB.prepare(
        "INSERT OR REPLACE INTO friends (owner, other, state, since) VALUES (?, ?, 'accepted', ?)",
      ).bind(player.uuid, other, now),
    ]);
    push(env, ctx, [other, player.uuid], { type: "friends" });
    return jsonResponse(200, { ok: true, accepted: true });
  }

  await env.DB.prepare(
    "INSERT OR REPLACE INTO friends (owner, other, state, since) VALUES (?, ?, 'pending', ?)",
  )
    .bind(player.uuid, other, now)
    .run();
  push(env, ctx, [other], { type: "friends" });
  return jsonResponse(200, { ok: true, requested: true });
}

async function friendAccept(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  player: Player,
): Promise<Response> {
  const body = await readJson(request);
  if (!body) return fail(400, "invalid json");
  const other = dashedUuid(body.uuid);
  if (!other) return fail(400, "invalid uuid");

  const row = await env.DB.prepare(
    "SELECT 1 FROM friends WHERE owner = ? AND other = ? AND state = 'pending'",
  )
    .bind(other, player.uuid)
    .first();
  if (!row) return fail(404, "no open request from that player");

  const now = nowSec();
  await env.DB.batch([
    env.DB.prepare("UPDATE friends SET state = 'accepted' WHERE owner = ? AND other = ?")
      .bind(other, player.uuid),
    env.DB.prepare(
      "INSERT OR REPLACE INTO friends (owner, other, state, since) VALUES (?, ?, 'accepted', ?)",
    ).bind(player.uuid, other, now),
  ]);
  push(env, ctx, [other, player.uuid], { type: "friends" });
  return jsonResponse(200, { ok: true });
}

async function friendRemove(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  player: Player,
): Promise<Response> {
  const body = await readJson(request);
  if (!body) return fail(400, "invalid json");
  const other = dashedUuid(body.uuid);
  if (!other) return fail(400, "invalid uuid");
  await env.DB.prepare(
    "DELETE FROM friends WHERE (owner = ? AND other = ?) OR (owner = ? AND other = ?)",
  )
    .bind(player.uuid, other, other, player.uuid)
    .run();
  push(env, ctx, [other, player.uuid], { type: "friends" });
  return jsonResponse(200, { ok: true });
}

async function sendMessage(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  player: Player,
): Promise<Response> {
  const body = await readJson(request);
  if (!body) return fail(400, "invalid json");
  const to = dashedUuid(body.to);
  if (!to) return fail(400, "invalid recipient", "use the uuid from /v1/friends/lookup");
  const parsed = parseMessageBody(body);
  if ("error" in parsed) return fail(400, parsed.error);
  if (to === player.uuid) return fail(400, "cannot message yourself");

  const friends = await env.DB.prepare(
    "SELECT 1 FROM friends WHERE state = 'accepted' AND " +
      "((owner = ? AND other = ?) OR (owner = ? AND other = ?))",
  )
    .bind(player.uuid, to, to, player.uuid)
    .first();
  if (!friends) return fail(403, "not friends");

  const now = nowSec();
  const inserted = await env.DB.prepare(
    "INSERT INTO messages (sender, recipient, body, media, sent, kind) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(player.uuid, to, parsed.body, parsed.media, now, parsed.kind)
    .run();

  const message = {
    id: Number(inserted.meta.last_row_id ?? 0),
    from: player.uuid,
    fromName: player.name,
    body: parsed.body,
    kind: parsed.kind,
    media: parsed.media,
    edited: false,
    sentAt: iso(now),
  };
  push(env, ctx, [to, player.uuid], {
    type: "message",
    scope: "dm",
    id: message.id,
    from: player.uuid,
    to,
  });
  return jsonResponse(200, { ok: true, message });
}

async function editMessage(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  player: Player,
  group: boolean,
): Promise<Response> {
  const body = await readJson(request);
  if (!body) return fail(400, "invalid json");
  const id = Number(body.id ?? 0);
  if (!id) return fail(400, "invalid message");
  const parsed = parseMessageBody(body);
  if ("error" in parsed) return fail(400, parsed.error);

  const table = group ? "group_messages" : "messages";
  const row = await env.DB.prepare(`SELECT sender, group_id FROM ${table} WHERE id = ?`)
    .bind(id)
    .first<Row>();
  if (!row) return fail(404, "unknown message");
  if (row.sender !== player.uuid) return fail(403, "not your message");

  await env.DB.prepare(
    `UPDATE ${table} SET body = ?, media = ?, kind = ?, edited = 1 WHERE id = ?`,
  )
    .bind(parsed.body, parsed.media, parsed.kind, id)
    .run();

  if (group) {
    const groupId = Number(row.group_id);
    push(env, ctx, await groupMembers(env, groupId), {
      type: "message",
      scope: "group",
      group: groupId,
      id,
    });
  } else {
    const other = await env.DB.prepare(
      "SELECT CASE WHEN sender = ? THEN recipient ELSE sender END AS other FROM messages WHERE id = ?",
    )
      .bind(player.uuid, id)
      .first<{ other: string }>();
    push(env, ctx, [other?.other ?? "", player.uuid], { type: "message", scope: "dm", id });
  }

  return jsonResponse(200, {
    ok: true,
    message: {
      id,
      body: parsed.body,
      kind: parsed.kind,
      media: parsed.media,
      edited: true,
    },
  });
}

async function deleteMessage(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  player: Player,
  group: boolean,
): Promise<Response> {
  const body = await readJson(request);
  if (!body) return fail(400, "invalid json");
  const id = Number(body.id ?? 0);
  if (!id) return fail(400, "invalid message");

  const table = group ? "group_messages" : "messages";
  const row = await env.DB.prepare(`SELECT sender, group_id FROM ${table} WHERE id = ?`)
    .bind(id)
    .first<Row>();
  if (!row) return jsonResponse(200, { ok: true });
  if (row.sender !== player.uuid) return fail(403, "not your message");

  await env.DB.prepare(`DELETE FROM ${table} WHERE id = ?`).bind(id).run();

  if (group) {
    const groupId = Number(row.group_id);
    push(env, ctx, await groupMembers(env, groupId), {
      type: "message",
      scope: "group",
      group: groupId,
      id,
      deleted: true,
    });
  } else {
    const other = await env.DB.prepare(
      "SELECT CASE WHEN sender = ? THEN recipient ELSE sender END AS other FROM messages WHERE id = ?",
    )
      .bind(player.uuid, id)
      .first<{ other: string }>();
    push(env, ctx, [other?.other ?? "", player.uuid], { type: "message", scope: "dm", id, deleted: true });
  }
  return jsonResponse(200, { ok: true });
}

// -------------------------------------------------------------- groups

async function createGroup(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  player: Player,
): Promise<Response> {
  const body = await readJson(request);
  if (!body) return fail(400, "invalid json");
  let name = asString(body.name).trim();
  const raw = Array.isArray(body.members) ? body.members : null;
  if (!raw) return fail(400, "members required", "pass a list of friend uuids");

  const wanted: string[] = [];
  for (const value of raw.slice(0, MAX_GROUP_MEMBERS)) {
    const other = dashedUuid(value);
    if (other && other !== player.uuid && !wanted.includes(other)) wanted.push(other);
  }
  if (!wanted.length) return fail(400, "members required", "choose at least one friend");

  const acceptedRows = await env.DB.prepare(
    "SELECT other AS uuid FROM friends WHERE owner = ? AND state = 'accepted' " +
      "UNION SELECT owner AS uuid FROM friends WHERE other = ? AND state = 'accepted'",
  )
    .bind(player.uuid, player.uuid)
    .all();
  const accepted = new Set((acceptedRows.results as Row[]).map((row) => String(row.uuid)));
  let allowed = wanted.filter((uuid) => accepted.has(uuid));
  if (!allowed.length) return fail(403, "not friends");
  if (allowed.length > MAX_GROUP_MEMBERS - 1) allowed = allowed.slice(0, MAX_GROUP_MEMBERS - 1);

  const marks = allowed.map(() => "?").join(",");
  const names = await env.DB.prepare(
    `SELECT name FROM players WHERE uuid IN (${marks}) ORDER BY name COLLATE NOCASE`,
  )
    .bind(...allowed)
    .all();
  const nameRows = names.results as Row[];
  if (!name) {
    const labels = nameRows.slice(0, 2).map((row) => String(row.name));
    name = (labels.join(", ") || "Gruppe") + (nameRows.length > 2 ? " +" : "");
  }
  if (!GROUP_NAME_RE.test(name) || name.length > MAX_GROUP_NAME) {
    return fail(400, "invalid group name", "use 1-32 characters without control codes");
  }

  const now = nowSec();
  const created = await env.DB.prepare(
    "INSERT INTO groups (name, owner, created) VALUES (?, ?, ?)",
  )
    .bind(name, player.uuid, now)
    .run();
  const groupId = Number(created.meta.last_row_id ?? 0);

  const inserts = [player.uuid, ...allowed].map((uuid) =>
    env.DB.prepare("INSERT INTO group_members (group_id, uuid, joined) VALUES (?, ?, ?)").bind(
      groupId,
      uuid,
      now,
    ),
  );
  await env.DB.batch(inserts);

  const group = await singleGroup(env, player.uuid, groupId);
  push(env, ctx, allowed, { type: "friends" });
  return jsonResponse(200, { ok: true, group });
}

async function renameGroup(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  player: Player,
): Promise<Response> {
  const body = await readJson(request);
  if (!body) return fail(400, "invalid json");
  const groupId = Number(body.group ?? 0);
  if (!groupId) return fail(400, "invalid group");
  const name = asString(body.name).trim();
  if (!GROUP_NAME_RE.test(name) || name.length > MAX_GROUP_NAME) {
    return fail(400, "invalid group name", "use 1-32 characters without control codes");
  }
  const row = await env.DB.prepare("SELECT owner FROM groups WHERE id = ?")
    .bind(groupId)
    .first<{ owner: string }>();
  if (!row) return fail(404, "unknown group");
  if (row.owner !== player.uuid) return fail(403, "not group owner");
  await env.DB.prepare("UPDATE groups SET name = ? WHERE id = ?").bind(name, groupId).run();
  push(env, ctx, await groupMembers(env, groupId), { type: "friends" });
  return jsonResponse(200, { ok: true, name });
}

async function addGroupMember(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  player: Player,
): Promise<Response> {
  const body = await readJson(request);
  if (!body) return fail(400, "invalid json");
  const groupId = Number(body.group ?? 0);
  const other = dashedUuid(body.uuid);
  if (!groupId) return fail(400, "invalid group");
  if (!other) return fail(400, "invalid uuid");

  const group = await env.DB.prepare("SELECT 1 FROM groups WHERE id = ?").bind(groupId).first();
  if (!group) return fail(404, "unknown group");
  if (!(await isGroupMember(env, groupId, player.uuid))) return fail(403, "not a member");
  if (await isGroupMember(env, groupId, other)) return fail(409, "already a member");

  const friend = await env.DB.prepare(
    "SELECT 1 FROM friends WHERE state = 'accepted' AND " +
      "((owner = ? AND other = ?) OR (owner = ? AND other = ?))",
  )
    .bind(player.uuid, other, other, player.uuid)
    .first();
  if (!friend) return fail(403, "not friends");

  const count = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM group_members WHERE group_id = ?",
  )
    .bind(groupId)
    .first<{ count: number }>();
  if (Number(count?.count ?? 0) >= MAX_GROUP_MEMBERS) return fail(400, "group full");

  await env.DB.prepare("INSERT INTO group_members (group_id, uuid, joined) VALUES (?, ?, ?)")
    .bind(groupId, other, nowSec())
    .run();
  push(env, ctx, [...(await groupMembers(env, groupId))], { type: "friends" });
  return jsonResponse(200, { ok: true });
}

async function leaveGroup(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  player: Player,
): Promise<Response> {
  const body = await readJson(request);
  if (!body) return fail(400, "invalid json");
  const groupId = Number(body.group ?? 0);
  if (!groupId) return fail(400, "invalid group");

  const group = await env.DB.prepare("SELECT owner FROM groups WHERE id = ?")
    .bind(groupId)
    .first<{ owner: string }>();
  if (!group) return jsonResponse(200, { ok: true });
  if (!(await isGroupMember(env, groupId, player.uuid))) return fail(404, "not a member");

  const remaining = await env.DB.prepare(
    "SELECT uuid FROM group_members WHERE group_id = ? AND uuid <> ? ORDER BY joined",
  )
    .bind(groupId, player.uuid)
    .all();
  const rest = (remaining.results as Row[]).map((row) => String(row.uuid));

  const statements = [
    env.DB.prepare("DELETE FROM group_members WHERE group_id = ? AND uuid = ?").bind(
      groupId,
      player.uuid,
    ),
    env.DB.prepare("DELETE FROM group_read WHERE group_id = ? AND uuid = ?").bind(
      groupId,
      player.uuid,
    ),
    env.DB.prepare("DELETE FROM group_typing WHERE group_id = ? AND uuid = ?").bind(
      groupId,
      player.uuid,
    ),
  ];
  if (!rest.length) {
    statements.push(
      env.DB.prepare("DELETE FROM group_messages WHERE group_id = ?").bind(groupId),
      env.DB.prepare("DELETE FROM group_read WHERE group_id = ?").bind(groupId),
      env.DB.prepare("DELETE FROM group_typing WHERE group_id = ?").bind(groupId),
      env.DB.prepare("DELETE FROM groups WHERE id = ?").bind(groupId),
    );
  } else if (group.owner === player.uuid) {
    statements.push(
      env.DB.prepare("UPDATE groups SET owner = ? WHERE id = ?").bind(rest[0], groupId),
    );
  }
  await env.DB.batch(statements);
  push(env, ctx, rest, { type: "friends" });
  return jsonResponse(200, { ok: true });
}

async function sendGroupMessage(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  player: Player,
): Promise<Response> {
  const body = await readJson(request);
  if (!body) return fail(400, "invalid json");
  const groupId = Number(body.group ?? 0);
  if (!groupId) return fail(400, "invalid group");
  const parsed = parseMessageBody(body);
  if ("error" in parsed) return fail(400, parsed.error);
  if (!(await isGroupMember(env, groupId, player.uuid))) return fail(403, "not a member");

  const now = nowSec();
  const inserted = await env.DB.prepare(
    "INSERT INTO group_messages (group_id, sender, body, media, sent, kind) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(groupId, player.uuid, parsed.body, parsed.media, now, parsed.kind)
    .run();
  const messageId = Number(inserted.meta.last_row_id ?? 0);
  await env.DB.prepare(
    `INSERT INTO group_read (group_id, uuid, last_id) VALUES (?, ?, ?)
     ON CONFLICT(group_id, uuid) DO UPDATE SET last_id = excluded.last_id`,
  )
    .bind(groupId, player.uuid, messageId)
    .run();

  push(env, ctx, await groupMembers(env, groupId), {
    type: "message",
    scope: "group",
    group: groupId,
    id: messageId,
    from: player.uuid,
  });

  return jsonResponse(200, {
    ok: true,
    message: {
      id: messageId,
      group: groupId,
      from: player.uuid,
      fromName: player.name,
      body: parsed.body,
      kind: parsed.kind,
      media: parsed.media,
      edited: false,
      sentAt: iso(now),
    },
  });
}

// ------------------------------------------------- loadouts & skins

function uuidList(url: URL): string[] {
  const out: string[] = [];
  for (const value of url.searchParams.getAll("uuid")) {
    const uuid = dashedUuid(value);
    if (uuid && !out.includes(uuid)) out.push(uuid);
    if (out.length >= 100) break;
  }
  return out;
}

async function loadouts(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method === "GET") {
    const wanted = uuidList(url);
    if (!wanted.length) return jsonResponse(200, { loadouts: {} });
    const marks = wanted.map(() => "?").join(",");
    const rows = await env.DB.prepare(
      `SELECT uuid, loadout FROM loadouts WHERE uuid IN (${marks})`,
    )
      .bind(...wanted)
      .all();
    const map: Record<string, string> = {};
    for (const row of rows.results as Row[]) map[String(row.uuid)] = String(row.loadout);
    return jsonResponse(200, { loadouts: map });
  }

  const body = await readJson(request);
  if (!body) return fail(400, "invalid json");
  const uuid = dashedUuid(body.uuid);
  const name = asString(body.name).slice(0, 32);
  const loadout = asString(body.loadout);
  if (!uuid) return fail(400, "invalid uuid");
  if (loadout.length > 1024 || !LOADOUT_RE.test(loadout)) return fail(400, "invalid loadout");
  await env.DB.prepare(
    `INSERT INTO loadouts (uuid, name, loadout, updated) VALUES (?, ?, ?, ?)
     ON CONFLICT(uuid) DO UPDATE SET name = excluded.name,
       loadout = excluded.loadout, updated = excluded.updated`,
  )
    .bind(uuid, name, loadout, nowSec())
    .run();
  return jsonResponse(200, { ok: true });
}

async function deleteLoadout(env: Env, uuid: string): Promise<Response> {
  const result = await env.DB.prepare("DELETE FROM loadouts WHERE uuid = ?").bind(uuid).run();
  return jsonResponse(200, { ok: Number(result.meta.changes ?? 0) > 0 });
}

async function skins(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method === "GET") {
    const wanted = uuidList(url);
    if (!wanted.length) return jsonResponse(200, { skins: {} });
    const marks = wanted.map(() => "?").join(",");
    const rows = await env.DB.prepare(
      `SELECT uuid, skin, model FROM skins WHERE uuid IN (${marks})`,
    )
      .bind(...wanted)
      .all();
    const map: Record<string, { skin: string; model: string }> = {};
    for (const row of rows.results as Row[]) {
      map[String(row.uuid)] = { skin: String(row.skin), model: String(row.model) };
    }
    return jsonResponse(200, { skins: map });
  }

  const body = await readJson(request);
  if (!body) return fail(400, "invalid json");
  const uuid = dashedUuid(body.uuid);
  if (!uuid) return fail(400, "invalid uuid");
  const skin = asString(body.skin).trim();
  const model = asString(body.model) === "slim" ? "slim" : "classic";
  if (skin && (!skin.startsWith("data:image/png;base64,") || skin.length > 1_500_000)) {
    return fail(400, "invalid skin");
  }
  await env.DB.prepare(
    `INSERT INTO skins (uuid, skin, model, updated) VALUES (?, ?, ?, ?)
     ON CONFLICT(uuid) DO UPDATE SET skin = excluded.skin,
       model = excluded.model, updated = excluded.updated`,
  )
    .bind(uuid, skin, model, nowSec())
    .run();
  return jsonResponse(200, { ok: true });
}

async function launcherLoadout(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  if (request.method === "GET") {
    const uuid = dashedUuid(url.searchParams.get("uuid"));
    if (!uuid) return fail(400, "invalid uuid");
    const row = await env.DB.prepare(
      "SELECT uuid, modules, selection, updated FROM launcher_loadouts WHERE uuid = ?",
    )
      .bind(uuid)
      .first<Row>();
    if (!row) return jsonResponse(200, { loadout: null });
    let modules: unknown = [];
    let selection: unknown = [];
    try {
      modules = JSON.parse(String(row.modules));
    } catch {
      modules = [];
    }
    try {
      selection = JSON.parse(String(row.selection));
    } catch {
      selection = [];
    }
    return jsonResponse(200, {
      loadout: { uuid: row.uuid, modules, selection, updated: row.updated },
    });
  }

  const player = await authenticate(request, env);
  if (!player) return fail(401, "player auth required");
  const body = await readJson(request);
  if (!body) return fail(400, "invalid json");
  const clean = (values: unknown, max = 64): string[] => {
    if (!Array.isArray(values)) return [];
    const out: string[] = [];
    for (const value of values) {
      const text = asString(value).trim();
      if (!text || text.length > 120 || text.includes("|") || /[\u0000-\u001f]/.test(text)) continue;
      if (!out.includes(text)) out.push(text);
      if (out.length >= max) break;
    }
    return out;
  };
  const modules = clean(body.modules);
  const selection = clean(body.selection);
  await env.DB.prepare(
    `INSERT INTO launcher_loadouts (uuid, modules, selection, updated) VALUES (?, ?, ?, ?)
     ON CONFLICT(uuid) DO UPDATE SET modules = excluded.modules,
       selection = excluded.selection, updated = excluded.updated`,
  )
    .bind(player.uuid, JSON.stringify(modules), JSON.stringify(selection), nowSec())
    .run();
  return jsonResponse(200, { ok: true, count: modules.length });
}

// --------------------------------------------------------------- health

async function health(env: Env): Promise<Response> {
  const [players, messages, groups] = await env.DB.batch([
    env.DB.prepare("SELECT COUNT(*) AS count FROM players"),
    env.DB.prepare("SELECT COUNT(*) AS count FROM messages"),
    env.DB.prepare("SELECT COUNT(*) AS count FROM groups"),
  ]);
  return jsonResponse(200, {
    ok: true,
    players: Number((players.results as Row[])[0]?.count ?? 0),
    messages: Number((messages.results as Row[])[0]?.count ?? 0),
    groups: Number((groups.results as Row[])[0]?.count ?? 0),
    server: "cloudflare",
  });
}

// ------------------------------------------------------------- websocket

async function stream(request: Request, env: Env): Promise<Response> {
  if (request.headers.get("Upgrade") !== "websocket") {
    return fail(426, "websocket required");
  }
  const url = new URL(request.url);
  let uuid: string | null = null;
  const player = await authenticate(request, env);
  if (player) {
    uuid = player.uuid;
  } else {
    const ticket = url.searchParams.get("ticket") ?? "";
    if (ticket) uuid = await readTicket(env.TICKET_SECRET, ticket);
  }
  if (!uuid) return fail(401, "player auth required");

  const stub = env.HUB.get(env.HUB.idFromName("hub"));
  return stub.fetch(
    new Request(`https://hub/ws?u=${uuid}`, {
      headers: request.headers,
    }),
  );
}

// ---------------------------------------------------------------- entry

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method;

    if (method === "OPTIONS") return preflight();

    try {
      if (path === "/health" && method === "GET") return await health(env);

      if (path.startsWith("/v1/updates")) {
        const release = await releasesHandler(request, url, env);
        if (release) return release;
      }

      if (path === "/v1/friends/stream" && method === "GET") return await stream(request, env);

      const mediaMatch = path.match(/^\/v1\/friends\/media\/([0-9a-f]{32})$/);
      if (mediaMatch && method === "GET") {
        const id = mediaMatch[1];
        return mediaStub(env, id).fetch(`https://media/get?id=${id}`);
      }

      if (path.startsWith("/v1/friends")) return await friendsHandler(request, env, ctx, url);

      if (path === "/v1/loadouts") return await loadouts(request, env, url);
      if (path.startsWith("/v1/loadouts/") && method === "DELETE") {
        const uuid = dashedUuid(path.slice("/v1/loadouts/".length));
        if (!uuid) return fail(400, "invalid uuid");
        return await deleteLoadout(env, uuid);
      }
      if (path === "/v1/skins") return await skins(request, env, url);
      if (path === "/v1/launcher/loadout") return await launcherLoadout(request, env, url);

      return fail(404, "not found");
    } catch (error) {
      return fail(500, "internal error", String(error instanceof Error ? error.message : error));
    }
  },
};
