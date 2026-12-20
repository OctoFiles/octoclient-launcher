/**
 * End-to-end smoke test against a local `wrangler dev`.
 *
 *   npm run db:local && npm run dev      # in one shell
 *   npm run smoke                        # in another
 *
 * Covers registration, friend requests, text + media chats, groups, loadouts and
 * the WebSocket delivery path.
 */

import { randomFillSync } from "node:crypto";

const BASE = process.env.BASE ?? "http://127.0.0.1:8787";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

let passed = 0;
let failed = 0;

function check(name, ok, detail = "") {
  if (ok) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${name}${detail ? ` – ${detail}` : ""}`);
  }
}

async function call(path, { method = "GET", body, player, secret } = {}) {
  const headers = {};
  if (player) headers["x-octo-player"] = player;
  if (secret) headers["x-octo-secret"] = secret;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  return { status: response.status, data, text };
}

function name(prefix) {
  return `${prefix}${Math.random().toString(36).slice(2, 8)}`;
}

const stamp = Date.now().toString(36).slice(-5);
const a = { uuid: crypto.randomUUID(), name: name("a") };
const b = { uuid: crypto.randomUUID(), name: name("b") };

console.log(`Smoke test against ${BASE}`);

const health = await call("/health");
check("health", health.status === 200 && health.data?.ok === true, health.text);

for (const player of [a, b]) {
  const registered = await call("/v1/friends/register", {
    method: "POST",
    body: { uuid: player.uuid, name: player.name },
  });
  check(`register ${player.name}`, registered.status === 200 && Boolean(registered.data?.secret));
  player.secret = registered.data?.secret ?? "";
}

const request = await call("/v1/friends/request", {
  method: "POST",
  player: a.uuid,
  secret: a.secret,
  body: { name: b.name },
});
check("friend request by name", request.status === 200, request.text);

const accept = await call("/v1/friends/accept", {
  method: "POST",
  player: b.uuid,
  secret: b.secret,
  body: { uuid: a.uuid },
});
check("accept request", accept.status === 200, accept.text);

const overview = await call("/v1/friends", { player: a.uuid, secret: a.secret });
const friendNames = (overview.data?.friends ?? []).map((entry) => entry.name);
check("overview lists the friend", friendNames.includes(b.name), overview.text);
check("overview has me", overview.data?.me?.name === a.name);

const text = `hallo ${stamp}`;
const sent = await call("/v1/friends/messages", {
  method: "POST",
  player: a.uuid,
  secret: a.secret,
  body: { to: b.uuid, body: text },
});
check("send text", sent.status === 200 && Boolean(sent.data?.message?.id), sent.text);

const thread = await call(`/v1/friends/messages?with=${a.uuid}&since=0`, {
  player: b.uuid,
  secret: b.secret,
});
const lastBody = thread.data?.messages?.at(-1)?.body;
check("thread returns the message", lastBody === text, thread.text);

// --- media -------------------------------------------------------------
const upload = await fetch(`${BASE}/v1/friends/media`, {
  method: "POST",
  headers: {
    "x-octo-player": a.uuid,
    "x-octo-secret": a.secret,
    "content-type": "image/png",
  },
  body: PNG,
});
const uploaded = await upload.json();
check("upload media", upload.status === 200 && /^[0-9a-f]{32}$/.test(uploaded?.id ?? ""), JSON.stringify(uploaded));

const fetched = await fetch(`${BASE}/v1/friends/media/${uploaded.id}`);
const fetchedBytes = Buffer.from(await fetched.arrayBuffer());
check(
  "fetch media bytes",
  fetched.status === 200 &&
    fetched.headers.get("content-type") === "image/png" &&
    fetchedBytes.length === PNG.length &&
    fetchedBytes.equals(PNG),
  `${fetched.status} ${fetched.headers.get("content-type")} ${fetchedBytes.length}`,
);

// A real attachment is ~4.2 MB; it must survive as raw bytes (no base64 inflation).
const bigGif = Buffer.alloc(4_200_000);
Buffer.from("GIF89a").copy(bigGif, 0);
randomFillSync(bigGif, 6);
const bigUpload = await fetch(`${BASE}/v1/friends/media`, {
  method: "POST",
  headers: {
    "x-octo-player": a.uuid,
    "x-octo-secret": a.secret,
    "content-type": "image/gif",
  },
  body: bigGif,
});
const bigStored = await bigUpload.json();
check("upload 4.2 MB GIF", bigUpload.status === 200 && bigStored?.kind === "gif", JSON.stringify(bigStored));
const bigFetched = await fetch(`${BASE}/v1/friends/media/${bigStored.id}`);
const bigBytes = Buffer.from(await bigFetched.arrayBuffer());
check(
  "4.2 MB GIF comes back unchanged",
  bigFetched.status === 200 && bigBytes.length === bigGif.length && bigBytes.equals(bigGif),
  `${bigFetched.status} ${bigBytes.length}`,
);
const tooBig = await fetch(`${BASE}/v1/friends/media`, {
  method: "POST",
  headers: {
    "x-octo-player": a.uuid,
    "x-octo-secret": a.secret,
    "content-type": "image/gif",
  },
  body: Buffer.alloc(5_500_000),
});
check("oversized media is refused", tooBig.status === 413, String(tooBig.status));

const mediaMessage = await call("/v1/friends/messages", {
  method: "POST",
  player: a.uuid,
  secret: a.secret,
  body: { to: b.uuid, body: "", media: uploaded.id, kind: "image" },
});
check("send media message", mediaMessage.status === 200, mediaMessage.text);

const mediaThread = await call(`/v1/friends/messages?with=${b.uuid}&since=0`, {
  player: a.uuid,
  secret: a.secret,
});
const mediaEntry = (mediaThread.data?.messages ?? []).find((entry) => entry.media === uploaded.id);
check("thread carries media id", Boolean(mediaEntry), mediaThread.text);

// --- groups ------------------------------------------------------------
const group = await call("/v1/friends/groups", {
  method: "POST",
  player: a.uuid,
  secret: a.secret,
  body: { members: [b.uuid] },
});
const groupId = group.data?.group?.id;
check("create group", group.status === 200 && Number.isFinite(groupId), group.text);

const groupSend = await call("/v1/friends/groups/messages", {
  method: "POST",
  player: b.uuid,
  secret: b.secret,
  body: { group: groupId, body: `gruppe ${stamp}` },
});
check("send group message", groupSend.status === 200, groupSend.text);

const groupThread = await call(`/v1/friends/groups/messages?group=${groupId}&since=0`, {
  player: a.uuid,
  secret: a.secret,
});
check(
  "group thread returns the message",
  (groupThread.data?.messages ?? []).some((entry) => entry.body === `gruppe ${stamp}`),
  groupThread.text,
);

// --- loadouts ----------------------------------------------------------
const loadout = "HAT:fest|CAPE:none|WING:none|SHIELD:none|BOOT:none|BACK:none|HEAD:none|BAND:none|FACE:none";
const stored = await call("/v1/loadouts", {
  method: "POST",
  body: { uuid: a.uuid, name: a.name, loadout },
});
check("store loadout", stored.status === 200, stored.text);
const read = await call(`/v1/loadouts?uuid=${a.uuid}`);
check("read loadout", read.data?.loadouts?.[a.uuid] === loadout, read.text);

// --- websocket ---------------------------------------------------------
if (typeof WebSocket === "undefined") {
  console.log("  skip websocket (this Node has no global WebSocket)");
} else {
  const ticket = await call("/v1/friends/ticket", {
    method: "POST",
    player: b.uuid,
    secret: b.secret,
  });
  const url = ticket.data?.url ?? `${BASE.replace(/^http/, "ws")}/v1/friends/stream?ticket=${ticket.data?.ticket}`;
  const event = await new Promise((resolve) => {
    const socket = new WebSocket(url);
    const timer = setTimeout(() => resolve(null), 4000);
    socket.addEventListener("open", async () => {
      await call("/v1/friends/messages", {
        method: "POST",
        player: a.uuid,
        secret: a.secret,
        body: { to: b.uuid, body: `live ${stamp}` },
      });
    });
    socket.addEventListener("message", (message) => {
      clearTimeout(timer);
      resolve(String(message.data));
      socket.close();
    });
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
  });
  check("websocket delivers a message event", typeof event === "string" && event.includes('"type":"message"'), String(event));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
