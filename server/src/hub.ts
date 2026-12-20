/**
 * Realtime hub: every signed-in launcher keeps one WebSocket here.
 *
 * The Worker computes who has to hear about an event and asks the hub to fan it
 * out. Connections use the hibernation API, so an idle hub costs no duration.
 * Events never carry message bodies – they only say "look again", and the client
 * fetches the delta through the normal API. That keeps the socket cheap and makes
 * a reconnect harmless.
 */

interface Attachment {
  uuid?: string;
}

export class Hub {
  private ctx: DurableObjectState;

  constructor(ctx: DurableObjectState) {
    this.ctx = ctx;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.headers.get("Upgrade") === "websocket") {
      const uuid = url.searchParams.get("u") ?? "";
      if (!/^[0-9a-f-]{36}$/.test(uuid)) {
        return new Response("missing player", { status: 400 });
      }
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ uuid } satisfies Attachment);
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/notify" && request.method === "POST") {
      const payload = (await request.json()) as { to?: string[]; event?: unknown };
      const targets = new Set(payload.to ?? []);
      const text = JSON.stringify(payload.event ?? {});
      let sent = 0;
      for (const socket of this.ctx.getWebSockets()) {
        const attachment = socket.deserializeAttachment() as Attachment | null;
        if (!attachment?.uuid || !targets.has(attachment.uuid)) continue;
        try {
          socket.send(text);
          sent += 1;
        } catch {
          /* socket went away between getWebSockets and send */
        }
      }
      return json({ ok: true, sent });
    }

    if (url.pathname === "/online") {
      const uuids = this.ctx
        .getWebSockets()
        .map((socket) => (socket.deserializeAttachment() as Attachment | null)?.uuid)
        .filter((uuid): uuid is string => Boolean(uuid));
      return json({ online: [...new Set(uuids)] });
    }

    return json({ error: "not found" }, 404);
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    // The client sends "ping" as a cheap keep-alive; everything else is ignored.
    if (message === "ping") {
      try {
        socket.send("pong");
      } catch {
        /* already closed */
      }
    }
  }

  async webSocketClose(socket: WebSocket): Promise<void> {
    try {
      socket.close();
    } catch {
      /* already closed */
    }
  }

  async webSocketError(socket: WebSocket): Promise<void> {
    try {
      socket.close();
    } catch {
      /* already closed */
    }
  }
}

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
