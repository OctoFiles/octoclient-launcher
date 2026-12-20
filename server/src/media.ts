/**
 * Media store: one Durable Object per id prefix (256 shards).
 *
 * Images and GIFs arrive as raw bytes – never as base64 JSON – so uploading a
 * 4 MB animation stays I/O instead of CPU. The free plan allows 5 GB of
 * Durable Object storage in total and 8 MB per object, which is well above the
 * launcher's 4.2 MB attachment limit.
 */

interface MediaRow {
  kind: string;
  data: ArrayBuffer;
}

function mimeFor(kind: string): string {
  switch (kind) {
    case "gif":
      return "image/gif";
    case "png":
      return "image/png";
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    default:
      return "application/octet-stream";
  }
}

function answer(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export class MediaObject {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState) {
    this.sql = ctx.storage.sql;
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS media (
         id      TEXT PRIMARY KEY,
         kind    TEXT NOT NULL,
         size    INTEGER NOT NULL,
         created INTEGER NOT NULL,
         data    BLOB NOT NULL
       )`,
    );
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const id = url.searchParams.get("id") ?? "";
    if (!/^[0-9a-f]{32}$/.test(id)) return answer({ error: "invalid id" }, 400);

    if (url.pathname === "/put" && request.method === "POST") {
      const data = await request.arrayBuffer();
      if (!data.byteLength) return answer({ error: "empty media" }, 400);
      const kind = url.searchParams.get("kind") ?? "bin";
      this.sql.exec(
        "INSERT OR REPLACE INTO media (id, kind, size, created, data) VALUES (?, ?, ?, ?, ?)",
        id,
        kind,
        data.byteLength,
        Date.now(),
        data,
      );
      return answer({ ok: true, id, kind, size: data.byteLength });
    }

    if (url.pathname === "/get") {
      const rows = this.sql
        .exec("SELECT kind, data FROM media WHERE id = ?", id)
        .toArray() as unknown as MediaRow[];
      const row = rows[0];
      if (!row) return new Response("not found", { status: 404 });
      return new Response(row.data, {
        headers: {
          "content-type": mimeFor(row.kind),
          "content-length": String(row.data.byteLength),
          "cache-control": "public, max-age=31536000, immutable",
          "access-control-allow-origin": "*",
        },
      });
    }

    if (url.pathname === "/delete" && request.method === "POST") {
      this.sql.exec("DELETE FROM media WHERE id = ?", id);
      return answer({ ok: true });
    }

    if (url.pathname === "/stats") {
      const rows = this.sql
        .exec("SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS bytes FROM media")
        .toArray() as unknown as { count: number; bytes: number }[];
      return answer(rows[0] ?? { count: 0, bytes: 0 });
    }

    return answer({ error: "not found" }, 404);
  }
}
