import { execFile } from "node:child_process";
import https from "node:https";
import { promisify } from "node:util";
import semver from "semver";
import type {
  ComponentPackage,
  HostPlatform,
  SdkPackage,
  ToolchainKey,
  VersionComponents,
  VersionPackages,
} from "./schema.js";
import type { ChannelData } from "./transform.js";

const execFileAsync = promisify(execFile);

export const CJCJ_MIN_VERSION = "0.0.2";
export const CJCJ_RELEASES_API = "https://api.github.com/repos/cjcj-dev/cjcj/releases";
export const CJCJ_GH_API_PATH = "repos/cjcj-dev/cjcj/releases";

const USER_AGENT = "Mozilla/5.0 (cangjie-version-manifest scraper)";
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 5;
const CJCJ_PER_PAGE = 100;
const CJCJ_MAX_PAGES = 50;
const CHECKSUM_FETCH_CONCURRENCY = 6;

const ARCHIVE_EXTENSIONS = [".tar.gz", ".zip"] as const;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const SIDECAR_LINE_RE = /^([a-f0-9]{64})(?:\s+\*?(.+))?$/i;
const TOKEN_SEGMENT_RE = /^[a-z0-9]+$/;
const PLATFORM_KEY_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const CJCJ_HOST_PATTERNS: ReadonlyArray<{ tokens: readonly string[]; key: HostPlatform }> = [
  { tokens: ["windows", "x64"], key: "win32-x64" },
  { tokens: ["win32", "x64"], key: "win32-x64" },
  { tokens: ["darwin", "arm64"], key: "darwin-arm64" },
  { tokens: ["darwin", "aarch64"], key: "darwin-arm64" },
  { tokens: ["mac", "arm64"], key: "darwin-arm64" },
  { tokens: ["mac", "aarch64"], key: "darwin-arm64" },
  { tokens: ["darwin", "x64"], key: "darwin-x64" },
  { tokens: ["mac", "x64"], key: "darwin-x64" },
  { tokens: ["linux", "aarch64"], key: "linux-arm64" },
  { tokens: ["linux", "arm64"], key: "linux-arm64" },
  { tokens: ["linux", "x64"], key: "linux-x64" },
  { tokens: ["ohos", "aarch64"], key: "ohos-arm64" },
  { tokens: ["ohos", "arm64"], key: "ohos-arm64" },
  { tokens: ["ohos", "x64"], key: "ohos-x64" },
];

const CJCJ_STDX_PLATFORM_MAP: Readonly<Record<string, string>> = {
  "darwin-arm64": "mac-aarch64",
  "darwin-aarch64": "mac-aarch64",
  "mac-arm64": "mac-aarch64",
  "mac-aarch64": "mac-aarch64",
  "darwin-x64": "mac-x64",
  "mac-x64": "mac-x64",
  "linux-aarch64": "linux-aarch64",
  "linux-arm64": "linux-aarch64",
  "linux-x64": "linux-x64",
  "windows-x64": "windows-x64",
  "win32-x64": "windows-x64",
  "ohos-aarch64": "ohos-aarch64",
  "ohos-arm64": "ohos-aarch64",
  "ohos-x64": "ohos-x64",
  wasm: "wasm32-wasi",
  "wasm32-wasi": "wasm32-wasi",
};

export interface CjcjReleaseAsset {
  name: string;
  url: string;
  digest?: string | null;
}

export interface CjcjRelease {
  tag: string;
  draft?: boolean;
  prerelease?: boolean;
  assets: CjcjReleaseAsset[];
}

interface GitHubApiReleaseAsset {
  name?: unknown;
  browser_download_url?: unknown;
  digest?: unknown;
}

interface GitHubApiRelease {
  tag_name?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  assets?: unknown;
}

export type ReadAssetText = (url: string) => Promise<string>;
export type FetchGitHubJson = (url: string, headers: Record<string, string>) => Promise<unknown>;
export type RunGhApiJson = (endpoint: string) => Promise<unknown>;

export interface FetchCjcjReleasesOptions {
  token?: string;
  maxPages?: number;
  fetchJson?: FetchGitHubJson;
  runGhApi?: RunGhApiJson;
}

function compareSemverDesc(a: string, b: string): number {
  return semver.rcompare(a, b) || b.localeCompare(a);
}

function assertHttpsUrl(rawUrl: string, assetName: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid download URL for cjcj asset ${assetName}: ${rawUrl}`);
  }
  if (parsed.protocol !== "https:" || !parsed.host) {
    throw new Error(`cjcj asset ${assetName} download URL must use HTTPS: ${rawUrl}`);
  }
}

export function parseCjcjReleaseVersion(tag: string): string | null {
  const normalized = tag.trim().replace(/^v/i, "");
  if (!/^\d/.test(normalized)) return null;
  if (!semver.valid(normalized) || semver.parse(normalized) === null) return null;
  if (semver.lt(normalized, CJCJ_MIN_VERSION)) return null;
  return normalized;
}

function stripArchiveExtension(filename: string): string | null {
  const lower = filename.toLowerCase();
  if (lower.includes("-sanitizer.")) return null;
  for (const ext of ARCHIVE_EXTENSIONS) {
    if (lower.endsWith(ext)) {
      return filename.slice(0, -ext.length);
    }
  }
  return null;
}

export function mapCjcjSdkPlatform(archiveKey: string): ToolchainKey | null {
  const normalized = archiveKey.toLowerCase().replaceAll("_", "-");
  if (!PLATFORM_KEY_RE.test(normalized)) return null;
  const parts = normalized.split("-");

  for (const host of CJCJ_HOST_PATTERNS) {
    if (
      parts.length >= host.tokens.length &&
      host.tokens.every((token, index) => parts[index] === token)
    ) {
      const targetParts = parts.slice(host.tokens.length);
      if (targetParts.length === 0) return host.key;
      if (!targetParts.every((part) => TOKEN_SEGMENT_RE.test(part))) return null;
      return `${host.key}-${targetParts.join("-")}`;
    }
  }

  return null;
}

export function mapCjcjStdxPlatform(rawPlatform: string): string | null {
  const normalized = rawPlatform.toLowerCase().replaceAll("_", "-");
  if (!PLATFORM_KEY_RE.test(normalized)) return null;
  const mapped = CJCJ_STDX_PLATFORM_MAP[normalized];
  if (mapped) return mapped;
  if (normalized.endsWith("-arm64")) {
    return `${normalized.slice(0, -"-arm64".length)}-aarch64`;
  }
  return normalized;
}

export function parseCjcjSdkAssetPlatform(assetName: string, version: string): ToolchainKey | null {
  const prefix = `cjcj-${version}-`;
  if (!assetName.startsWith(prefix)) return null;
  const stem = stripArchiveExtension(assetName);
  if (stem === null) return null;
  const archiveKey = stem.slice(prefix.length);
  return archiveKey ? mapCjcjSdkPlatform(archiveKey) : null;
}

export function parseCjcjStdxAssetPlatform(assetName: string, version: string): string | null {
  const prefix = `cjcj-stdx-${version}-`;
  if (!assetName.startsWith(prefix)) return null;
  const stem = stripArchiveExtension(assetName);
  if (stem === null) return null;
  const rawPlatform = stem.slice(prefix.length);
  return rawPlatform ? mapCjcjStdxPlatform(rawPlatform) : null;
}

export function parseApiDigestSha256(
  digest: string | null | undefined,
  assetName: string,
): string | undefined {
  if (digest === null || digest === undefined) return undefined;
  const trimmed = digest.trim();
  if (trimmed === "") return undefined;

  const colonIndex = trimmed.indexOf(":");
  if (colonIndex <= 0) {
    throw new Error(`Invalid GitHub API digest format for ${assetName}: ${digest}`);
  }
  const algorithm = trimmed.slice(0, colonIndex).toLowerCase();
  const value = trimmed.slice(colonIndex + 1);
  if (algorithm !== "sha256") return undefined;
  if (!SHA256_HEX_RE.test(value)) {
    throw new Error(`GitHub API sha256 digest for ${assetName} must contain 64 hex characters`);
  }
  return value.toLowerCase();
}

export function parseSidecarSha256(
  content: string,
  sidecarName: string,
  expectedAssetName?: string,
): string {
  const cleaned = content.replace(/^\uFEFF/, "").trim();
  const lines = cleaned.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length !== 1) {
    throw new Error(`cjcj checksum sidecar ${sidecarName} must contain exactly one checksum line`);
  }
  const match = SIDECAR_LINE_RE.exec(lines[0]);
  if (!match) {
    throw new Error(`cjcj checksum sidecar ${sidecarName} must contain a 64-character hex SHA-256 digest`);
  }
  const [, hex, recordedPath] = match;
  if (recordedPath && expectedAssetName) {
    const recordedName = recordedPath.trim().replaceAll("\\", "/").split("/").pop();
    if (recordedName !== expectedAssetName) {
      throw new Error(
        `cjcj checksum sidecar ${sidecarName} references ${recordedName ?? recordedPath}, expected ${expectedAssetName}`,
      );
    }
  }
  return hex.toLowerCase();
}

interface PendingSidecar {
  asset: CjcjReleaseAsset;
  sidecar: CjcjReleaseAsset;
}

async function resolveSidecarChecksums(
  pendingSidecars: PendingSidecar[],
  readAssetText: ReadAssetText,
): Promise<Map<string, string>> {
  const resolved = new Map<string, string>();
  for (const item of pendingSidecars) {
    assertHttpsUrl(item.sidecar.url, item.sidecar.name);
  }

  let next = 0;
  const worker = async () => {
    while (next < pendingSidecars.length) {
      const { asset, sidecar } = pendingSidecars[next++];
      const raw = await readAssetText(sidecar.url);
      resolved.set(sidecar.url, parseSidecarSha256(raw, sidecar.name, asset.name));
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(CHECKSUM_FETCH_CONCURRENCY, pendingSidecars.length) }, () =>
      worker(),
    ),
  );

  return resolved;
}

function resolveAssetSha256(
  asset: CjcjReleaseAsset,
  sidecar: CjcjReleaseAsset | undefined,
  sidecarChecksums: ReadonlyMap<string, string>,
): string | undefined {
  const apiSha = parseApiDigestSha256(asset.digest, asset.name);
  const sidecarSha = sidecar ? sidecarChecksums.get(sidecar.url) : undefined;
  if (apiSha && sidecarSha && apiSha !== sidecarSha) {
    throw new Error(
      `SHA-256 mismatch for ${asset.name}: GitHub API digest ${apiSha} !== sidecar ${sidecarSha}`,
    );
  }
  return apiSha ?? sidecarSha;
}

interface ParsedCandidateRelease {
  version: string;
  prerelease: boolean;
  release: CjcjRelease;
  sdkAssets: Array<{ platform: ToolchainKey; asset: CjcjReleaseAsset }>;
  stdxAssets: Array<{ platform: string; asset: CjcjReleaseAsset }>;
  sidecarByTargetName: Map<string, CjcjReleaseAsset>;
}

export async function buildCjcjChannel(
  releases: CjcjRelease[],
  readAssetText: ReadAssetText,
): Promise<ChannelData> {
  const candidates: ParsedCandidateRelease[] = [];
  const seenVersions = new Set<string>();
  const pendingSidecars: PendingSidecar[] = [];

  for (const release of releases) {
    if (release.draft) continue;
    const version = parseCjcjReleaseVersion(release.tag);
    if (!version) continue;
    if (seenVersions.has(version)) {
      throw new Error(`Duplicate cjcj release version ${version} (tag ${release.tag})`);
    }

    const sidecarByTargetName = new Map<string, CjcjReleaseAsset>();
    for (const asset of release.assets) {
      if (asset.name.endsWith(".sha256")) {
        const targetName = asset.name.slice(0, -".sha256".length);
        sidecarByTargetName.set(targetName, asset);
      }
    }

    const sdkAssets: Array<{ platform: ToolchainKey; asset: CjcjReleaseAsset }> = [];
    const stdxAssets: Array<{ platform: string; asset: CjcjReleaseAsset }> = [];
    const seenSdkPlatforms = new Set<string>();
    const seenStdxPlatforms = new Set<string>();

    for (const asset of release.assets) {
      if (asset.name.endsWith(".sha256")) continue;

      const stdxPlatform = parseCjcjStdxAssetPlatform(asset.name, version);
      if (stdxPlatform !== null) {
        assertHttpsUrl(asset.url, asset.name);
        if (seenStdxPlatforms.has(stdxPlatform)) {
          throw new Error(`Duplicate cjcj stdx platform ${stdxPlatform} in release ${release.tag}`);
        }
        seenStdxPlatforms.add(stdxPlatform);
        stdxAssets.push({ platform: stdxPlatform, asset });
        continue;
      }

      const sdkPlatform = parseCjcjSdkAssetPlatform(asset.name, version);
      if (sdkPlatform !== null) {
        assertHttpsUrl(asset.url, asset.name);
        if (seenSdkPlatforms.has(sdkPlatform)) {
          throw new Error(`Duplicate cjcj SDK platform ${sdkPlatform} in release ${release.tag}`);
        }
        seenSdkPlatforms.add(sdkPlatform);
        sdkAssets.push({ platform: sdkPlatform, asset });
      }
    }

    if (sdkAssets.length === 0) continue;

    seenVersions.add(version);
    for (const { asset } of [...sdkAssets, ...stdxAssets]) {
      const sidecar = sidecarByTargetName.get(asset.name);
      if (sidecar) pendingSidecars.push({ asset, sidecar });
    }

    candidates.push({
      version,
      prerelease: Boolean(release.prerelease) || semver.prerelease(version) !== null,
      release,
      sdkAssets,
      stdxAssets,
      sidecarByTargetName,
    });
  }

  candidates.sort((a, b) => compareSemverDesc(a.version, b.version));

  const sidecarChecksums = await resolveSidecarChecksums(pendingSidecars, readAssetText);

  const versions: Record<string, VersionPackages> = {};
  const components: Record<string, VersionComponents> = {};
  const stableVersions: string[] = [];

  for (const candidate of candidates) {
    const sortedSdk = [...candidate.sdkAssets].sort((a, b) => a.platform.localeCompare(b.platform));
    const packages: VersionPackages = {};
    for (const { platform, asset } of sortedSdk) {
      const sidecar = candidate.sidecarByTargetName.get(asset.name);
      const sha256 = resolveAssetSha256(asset, sidecar, sidecarChecksums);
      if (!sha256) {
        throw new Error(`Missing SHA-256 digest and .sha256 sidecar for cjcj SDK asset ${asset.name}`);
      }
      packages[platform] = {
        name: asset.name,
        sha256,
        url: asset.url,
      } satisfies SdkPackage;
    }
    versions[candidate.version] = packages;
    if (!candidate.prerelease) {
      stableVersions.push(candidate.version);
    }

    if (candidate.stdxAssets.length > 0) {
      const sortedStdx = [...candidate.stdxAssets].sort((a, b) =>
        a.platform.localeCompare(b.platform),
      );
      const stdxMap: Record<string, ComponentPackage> = {};
      for (const { platform, asset } of sortedStdx) {
        const sidecar = candidate.sidecarByTargetName.get(asset.name);
        const sha256 = resolveAssetSha256(asset, sidecar, sidecarChecksums);
        if (!sha256) {
          throw new Error(
            `Missing SHA-256 digest and .sha256 sidecar for cjcj stdx asset ${asset.name}`,
          );
        }
        stdxMap[platform] = { name: asset.name, url: asset.url, sha256 };
      }
      components[candidate.version] = { stdx: stdxMap };
    }
  }

  const latest = stableVersions.sort(compareSemverDesc)[0] ?? null;
  return {
    latest,
    versions,
    ...(Object.keys(components).length > 0 ? { components } : {}),
  };
}

export function assertNonEmptyCjcjChannel(channel: ChannelData): void {
  if (channel.latest === null || Object.keys(channel.versions).length === 0) {
    throw new Error(
      "cjcj manifest has no valid >= 0.0.2 stable releases — refusing to overwrite output",
    );
  }
}

export function fetchGitHubJson(
  url: string,
  headers: Record<string, string>,
  redirectsLeft = MAX_REDIRECTS,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const currentUrl = new URL(url);
    if (currentUrl.protocol !== "https:") {
      reject(new Error(`GitHub API request requires HTTPS: ${url}`));
      return;
    }
    const req = https.get(
      url,
      {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          ...headers,
        },
        timeout: REQUEST_TIMEOUT_MS,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error(`Too many redirects fetching ${url}`));
            return;
          }
          const nextUrl = new URL(res.headers.location, url);
          if (nextUrl.protocol !== "https:") {
            reject(new Error(`GitHub API redirect requires HTTPS: ${nextUrl}`));
            return;
          }
          const nextHeaders = { ...headers };
          if (nextUrl.host !== currentUrl.host) {
            delete nextHeaders.Authorization;
          }
          fetchGitHubJson(nextUrl.toString(), nextHeaders, redirectsLeft - 1).then(resolve, reject);
          return;
        }

        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`HTTP ${status} fetching ${url}`));
          return;
        }

        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch (error) {
            reject(new Error(`Invalid JSON from ${url}: ${(error as Error).message}`));
          }
        });
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error(`Request timeout: ${url}`)));
    req.on("error", reject);
  });
}

export async function runGhApiJson(endpoint: string): Promise<unknown> {
  const { stdout } = await execFileAsync(
    "gh",
    ["api", "-H", "Accept: application/vnd.github+json", endpoint],
    { maxBuffer: 32 * 1024 * 1024, timeout: REQUEST_TIMEOUT_MS },
  );
  return JSON.parse(stdout);
}

export function normalizeGitHubCjcjReleases(body: unknown, source: string): CjcjRelease[] {
  if (!Array.isArray(body)) {
    throw new Error(`Expected an array of releases from ${source}`);
  }
  return (body as GitHubApiRelease[]).map((rel) => {
    const rawAssets = Array.isArray(rel.assets) ? (rel.assets as GitHubApiReleaseAsset[]) : [];
    const assets: CjcjReleaseAsset[] = rawAssets
      .filter(
        (asset): asset is GitHubApiReleaseAsset & { browser_download_url: string } =>
          typeof asset.browser_download_url === "string" && asset.browser_download_url.length > 0,
      )
      .map((asset) => ({
        name:
          typeof asset.name === "string" && asset.name.length > 0
            ? asset.name
            : new URL(asset.browser_download_url).pathname.split("/").pop() ?? "",
        url: asset.browser_download_url,
        digest: typeof asset.digest === "string" ? asset.digest : null,
      }));
    return {
      tag: typeof rel.tag_name === "string" ? rel.tag_name : "",
      draft: Boolean(rel.draft),
      prerelease: Boolean(rel.prerelease),
      assets,
    };
  });
}

function isRateLimitHttpError(error: unknown): boolean {
  return error instanceof Error && /^HTTP (?:403|429)\b/.test(error.message);
}

function resolveGitHubToken(explicitToken?: string): string {
  if (explicitToken !== undefined) {
    return explicitToken.trim();
  }
  const ghToken = process.env.GITHUB_TOKEN?.trim();
  if (ghToken) return ghToken;
  return process.env.GH_TOKEN?.trim() ?? "";
}

export async function fetchCjcjReleases(
  options: FetchCjcjReleasesOptions = {},
): Promise<CjcjRelease[]> {
  const token = resolveGitHubToken(options.token);
  const maxPages = options.maxPages ?? CJCJ_MAX_PAGES;
  const fetchJsonImpl = options.fetchJson ?? fetchGitHubJson;
  const runGhApiImpl = options.runGhApi ?? runGhApiJson;
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

  console.error(`Fetching cjcj releases from ${CJCJ_RELEASES_API}…`);
  const all: CjcjRelease[] = [];
  let useGhCliFallback = false;

  for (let page = 1; page <= maxPages; page++) {
    const query =
      page === 1
        ? `per_page=${CJCJ_PER_PAGE}`
        : `per_page=${CJCJ_PER_PAGE}&page=${page}`;
    const url = `${CJCJ_RELEASES_API}?${query}`;
    const ghEndpoint = `${CJCJ_GH_API_PATH}?${query}`;

    let body: unknown;
    let source = url;
    if (useGhCliFallback) {
      source = `gh api ${ghEndpoint}`;
      body = await runGhApiImpl(ghEndpoint);
    } else {
      try {
        body = await fetchJsonImpl(url, headers);
      } catch (error) {
        if (!token && isRateLimitHttpError(error)) {
          console.error("  unauthenticated GitHub API rate-limited; falling back to gh api…");
          useGhCliFallback = true;
          source = `gh api ${ghEndpoint}`;
          try {
            body = await runGhApiImpl(ghEndpoint);
          } catch (ghError) {
            throw new Error(
              `${(error as Error).message}; gh api fallback failed: ${(ghError as Error).message}`,
            );
          }
        } else {
          throw error;
        }
      }
    }

    const pageReleases = normalizeGitHubCjcjReleases(body, source);
    all.push(...pageReleases);
    if (pageReleases.length < CJCJ_PER_PAGE) break;
    if (page === maxPages) {
      throw new Error(
        `Exceeded maximum pagination limit (${maxPages} pages) fetching cjcj releases`,
      );
    }
  }

  console.error(`  found ${all.length} cjcj release(s)`);
  return all;
}
