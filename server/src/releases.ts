/**
 * Launcher releases and the OctoClient mod jar.
 *
 * The installers and the jar are assets of the GitHub releases in
 * `OctoFiles/octoclient-launcher`; the small manifests (`latest.json`,
 * `mod/latest.json`) live in the KV namespace bound as `RELEASES`.
 * `scripts/publish-release.mjs` writes both.
 *
 * The launcher reads `/v1/updates/latest`, then downloads the file built for
 * its platform from `/v1/updates/files/<name>` — that route redirects to the
 * release asset, so an installed client needs no change. The mod comes from
 * `/v1/updates/mod/latest` and `/v1/updates/mod/files/<name>`. Nothing here
 * needs auth: every asset is public and the launcher checks the SHA-256 from
 * the manifest.
 */

import { fail } from "./util";

interface ReleaseEnv {
  RELEASES: KVNamespace;
}

interface ManifestFile {
  file?: string;
  sha256?: string;
  size?: number;
  kind?: string;
  /** Absolute download URL of the release asset. */
  url?: string;
}

interface Manifest {
  version?: string;
  files?: Record<string, ManifestFile>;
  /** The mod manifest has a single file instead of a platform map. */
  file?: string;
  url?: string;
}

const LATEST_KEY = "latest.json";
const MOD_LATEST_KEY = "mod/latest.json";
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,180}$/;
const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "access-control-allow-origin": "*",
  "cache-control": "public, max-age=60",
};

async function readManifest(env: ReleaseEnv, key: string): Promise<Manifest | null> {
  const text = await env.RELEASES.get(key, "text");
  if (!text) return null;
  try {
    return JSON.parse(text) as Manifest;
  } catch {
    return null;
  }
}

async function latest(request: Request, env: ReleaseEnv, key: string): Promise<Response> {
  const text = await env.RELEASES.get(key, "text");
  if (!text) {
    return new Response(
      JSON.stringify({ error: key === LATEST_KEY ? "no release published" : "no mod published" }),
      {
        status: 404,
        headers: { ...JSON_HEADERS, "cache-control": "no-store" },
      },
    );
  }
  return new Response(request.method === "HEAD" ? null : text, { headers: JSON_HEADERS });
}

/** The manifest entry that describes `name`, if this manifest holds it. */
function entryFor(manifest: Manifest, name: string): ManifestFile | undefined {
  if (manifest.file === name) return manifest;
  return Object.values(manifest.files ?? {}).find((entry) => entry.file === name);
}

async function file(
  request: Request,
  env: ReleaseEnv,
  manifestKey: string,
  rawName: string,
): Promise<Response> {
  let name = rawName;
  try {
    name = decodeURIComponent(rawName);
  } catch {
    return fail(400, "invalid file name");
  }
  if (!FILE_RE.test(name)) return fail(400, "invalid file name");

  const manifest = await readManifest(env, manifestKey);
  const entry = manifest ? entryFor(manifest, name) : undefined;
  // Only URLs from a manifest we published are followed, never a client input.
  if (!entry?.url || !/^https:\/\/github\.com\//.test(entry.url)) {
    return fail(404, "unknown file");
  }

  return new Response(null, {
    status: 302,
    headers: {
      location: entry.url,
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
    },
  });
}

/** Returns `null` for a path this module does not own. */
export async function releasesHandler(
  request: Request,
  url: URL,
  env: ReleaseEnv,
): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return null;

  if (url.pathname === "/v1/updates/latest") {
    return latest(request, env, LATEST_KEY);
  }
  if (url.pathname === "/v1/updates/mod/latest") {
    return latest(request, env, MOD_LATEST_KEY);
  }

  const modMatch = url.pathname.match(/^\/v1\/updates\/mod\/files\/([^/]+)$/);
  if (modMatch) {
    return file(request, env, MOD_LATEST_KEY, modMatch[1]);
  }

  const match = url.pathname.match(/^\/v1\/updates\/files\/([^/]+)$/);
  if (match) {
    return file(request, env, LATEST_KEY, match[1]);
  }
  return null;
}
