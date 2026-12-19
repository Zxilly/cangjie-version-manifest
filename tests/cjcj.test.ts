import assert from "node:assert/strict";
import test from "node:test";
import {
  assertNonEmptyCjcjChannel,
  buildCjcjChannel,
  fetchCjcjReleases,
  mapCjcjSdkPlatform,
  mapCjcjStdxPlatform,
  parseCjcjReleaseVersion,
  parseSidecarSha256,
  type CjcjRelease,
  type CjcjReleaseAsset,
} from "../src/cjcj.js";
import { ChannelDataSchema, CjcjChannelDataSchema } from "../src/schema.js";

const DOWNLOAD_BASE = "https://github.com/cjcj-dev/cjcj/releases/download";

function fakeHex(seed: number): string {
  return seed.toString(16).padStart(2, "0").repeat(32);
}

function makeArchiveWithSidecar(
  tag: string,
  name: string,
  sha256: string,
  opts: { includeDigest?: boolean; includeSidecar?: boolean } = {},
): { assets: CjcjReleaseAsset[]; sidecarBody?: [string, string] } {
  const includeDigest = opts.includeDigest ?? true;
  const includeSidecar = opts.includeSidecar ?? true;
  const archiveUrl = `${DOWNLOAD_BASE}/${tag}/${name}`;
  const assets: CjcjReleaseAsset[] = [
    {
      name,
      url: archiveUrl,
      digest: includeDigest ? `sha256:${sha256}` : null,
    },
  ];
  let sidecarBody: [string, string] | undefined;
  if (includeSidecar) {
    const sidecarName = `${name}.sha256`;
    const sidecarUrl = `${DOWNLOAD_BASE}/${tag}/${sidecarName}`;
    assets.push({
      name: sidecarName,
      url: sidecarUrl,
      digest: `sha256:${fakeHex(250)}`,
    });
    sidecarBody = [sidecarUrl, `${sha256}  ${name}\n`];
  }
  return { assets, sidecarBody };
}

test("parseCjcjReleaseVersion enforces valid SemVer >= 0.0.2", () => {
  assert.equal(parseCjcjReleaseVersion("v0.0.1"), null);
  assert.equal(parseCjcjReleaseVersion("0.0.1"), null);
  assert.equal(parseCjcjReleaseVersion("v0.0.2-alpha.1"), null);
  assert.equal(parseCjcjReleaseVersion("vv0.0.2"), null);
  assert.equal(parseCjcjReleaseVersion("not-a-version"), null);

  assert.equal(parseCjcjReleaseVersion("v0.0.2"), "0.0.2");
  assert.equal(parseCjcjReleaseVersion("0.0.2"), "0.0.2");
  assert.equal(parseCjcjReleaseVersion("v0.0.3-alpha.1"), "0.0.3-alpha.1");
  assert.equal(parseCjcjReleaseVersion("v1.2.0"), "1.2.0");
});

test("mapCjcjSdkPlatform and mapCjcjStdxPlatform normalize host and cross-target keys", () => {
  assert.equal(mapCjcjSdkPlatform("linux-x64"), "linux-x64");
  assert.equal(mapCjcjSdkPlatform("linux-aarch64"), "linux-arm64");
  assert.equal(mapCjcjSdkPlatform("darwin-arm64"), "darwin-arm64");
  assert.equal(mapCjcjSdkPlatform("darwin-x64"), "darwin-x64");
  assert.equal(mapCjcjSdkPlatform("windows-x64"), "win32-x64");

  assert.equal(mapCjcjSdkPlatform("windows-x64-android"), "win32-x64-android");
  assert.equal(mapCjcjSdkPlatform("windows-x64-ohos"), "win32-x64-ohos");
  assert.equal(mapCjcjSdkPlatform("windows-x64-wasm"), "win32-x64-wasm");
  assert.equal(mapCjcjSdkPlatform("windows-x64-ohos-arm32"), "win32-x64-ohos-arm32");
  assert.equal(mapCjcjSdkPlatform("linux-aarch64-ohos"), "linux-arm64-ohos");
  assert.equal(mapCjcjSdkPlatform("linux-x64-android"), "linux-x64-android");
  assert.equal(mapCjcjSdkPlatform("darwin-arm64-ios"), "darwin-arm64-ios");
  assert.equal(mapCjcjSdkPlatform("darwin-arm64-wasm"), "darwin-arm64-wasm");
  assert.equal(mapCjcjSdkPlatform("docs"), null);

  assert.equal(mapCjcjStdxPlatform("darwin-arm64"), "mac-aarch64");
  assert.equal(mapCjcjStdxPlatform("darwin-x64"), "mac-x64");
  assert.equal(mapCjcjStdxPlatform("linux-aarch64"), "linux-aarch64");
  assert.equal(mapCjcjStdxPlatform("linux-x64"), "linux-x64");
  assert.equal(mapCjcjStdxPlatform("windows-x64"), "windows-x64");
  assert.equal(mapCjcjStdxPlatform("wasm"), "wasm32-wasi");
});

test("buildCjcjChannel excludes v0.0.1 and drafts, and maps all 15 SDKs + 5 stdx archives for v0.0.2", async () => {
  const sdkSpecs: Array<[string, string]> = [
    ["cjcj-0.0.2-darwin-arm64-android.tar.gz", "darwin-arm64-android"],
    ["cjcj-0.0.2-darwin-arm64-ios.tar.gz", "darwin-arm64-ios"],
    ["cjcj-0.0.2-darwin-arm64-ohos.tar.gz", "darwin-arm64-ohos"],
    ["cjcj-0.0.2-darwin-arm64-wasm.tar.gz", "darwin-arm64-wasm"],
    ["cjcj-0.0.2-darwin-arm64.tar.gz", "darwin-arm64"],
    ["cjcj-0.0.2-darwin-x64.tar.gz", "darwin-x64"],
    ["cjcj-0.0.2-linux-aarch64.tar.gz", "linux-arm64"],
    ["cjcj-0.0.2-linux-x64-android.tar.gz", "linux-x64-android"],
    ["cjcj-0.0.2-linux-x64-ohos.tar.gz", "linux-x64-ohos"],
    ["cjcj-0.0.2-linux-x64-wasm.tar.gz", "linux-x64-wasm"],
    ["cjcj-0.0.2-linux-x64.tar.gz", "linux-x64"],
    ["cjcj-0.0.2-windows-x64-android.zip", "win32-x64-android"],
    ["cjcj-0.0.2-windows-x64-ohos.zip", "win32-x64-ohos"],
    ["cjcj-0.0.2-windows-x64-wasm.zip", "win32-x64-wasm"],
    ["cjcj-0.0.2-windows-x64.zip", "win32-x64"],
  ];

  const stdxSpecs: Array<[string, string]> = [
    ["cjcj-stdx-0.0.2-darwin-arm64.zip", "mac-aarch64"],
    ["cjcj-stdx-0.0.2-darwin-x64.zip", "mac-x64"],
    ["cjcj-stdx-0.0.2-linux-aarch64.zip", "linux-aarch64"],
    ["cjcj-stdx-0.0.2-linux-x64.zip", "linux-x64"],
    ["cjcj-stdx-0.0.2-windows-x64.zip", "windows-x64"],
  ];

  const sidecarBodies = new Map<string, string>();
  const v002Assets: CjcjReleaseAsset[] = [];
  const expectedSdkSha = new Map<string, string>();
  const expectedStdxSha = new Map<string, string>();

  sdkSpecs.forEach(([filename, tuple], idx) => {
    const sha = fakeHex(idx + 1);
    expectedSdkSha.set(tuple, sha);
    const { assets, sidecarBody } = makeArchiveWithSidecar("v0.0.2", filename, sha);
    v002Assets.push(...assets);
    if (sidecarBody) sidecarBodies.set(sidecarBody[0], sidecarBody[1]);
  });

  stdxSpecs.forEach(([filename, stdxKey], idx) => {
    const sha = fakeHex(idx + 101);
    expectedStdxSha.set(stdxKey, sha);
    const { assets, sidecarBody } = makeArchiveWithSidecar("v0.0.2", filename, sha);
    v002Assets.push(...assets);
    if (sidecarBody) sidecarBodies.set(sidecarBody[0], sidecarBody[1]);
  });

  const v001Pair = makeArchiveWithSidecar("v0.0.1", "cjcj-0.0.1-linux-x64.tar.gz", fakeHex(201));
  const draftPair = makeArchiveWithSidecar("v0.0.9", "cjcj-0.0.9-linux-x64.tar.gz", fakeHex(202));

  const releases: CjcjRelease[] = [
    { tag: "v0.0.9", draft: true, prerelease: false, assets: draftPair.assets },
    { tag: "v0.0.2", draft: false, prerelease: false, assets: v002Assets },
    { tag: "v0.0.1", draft: false, prerelease: true, assets: v001Pair.assets },
  ];

  const channel = await buildCjcjChannel(releases, async (url) => {
    const text = sidecarBodies.get(url);
    assert.ok(text, `unexpected sidecar fetch: ${url}`);
    return text;
  });

  assert.doesNotThrow(() => ChannelDataSchema.parse(channel));
  assert.doesNotThrow(() => CjcjChannelDataSchema.parse(channel));
  assert.doesNotThrow(() => assertNonEmptyCjcjChannel(channel));

  assert.equal(channel.latest, "0.0.2");
  assert.deepEqual(Object.keys(channel.versions), ["0.0.2"]);
  assert.equal(channel.versions["0.0.1"], undefined);
  assert.equal(channel.components?.["0.0.1"], undefined);

  const sdkPlatforms = Object.keys(channel.versions["0.0.2"]);
  assert.equal(sdkPlatforms.length, 15);
  assert.deepEqual(sdkPlatforms, sdkSpecs.map(([, tuple]) => tuple).sort());
  for (const [filename, tuple] of sdkSpecs) {
    assert.deepEqual(channel.versions["0.0.2"][tuple], {
      name: filename,
      sha256: expectedSdkSha.get(tuple),
      url: `${DOWNLOAD_BASE}/v0.0.2/${filename}`,
    });
  }

  const stdxMap = channel.components?.["0.0.2"]?.stdx ?? {};
  assert.equal(Object.keys(stdxMap).length, 5);
  assert.deepEqual(Object.keys(stdxMap), stdxSpecs.map(([, key]) => key).sort());
  for (const [filename, stdxKey] of stdxSpecs) {
    assert.deepEqual(stdxMap[stdxKey], {
      name: filename,
      sha256: expectedStdxSha.get(stdxKey),
      url: `${DOWNLOAD_BASE}/v0.0.2/${filename}`,
    });
  }
});

test("buildCjcjChannel selects highest non-prerelease for latest while retaining >= 0.0.2 prereleases", async () => {
  const sha2 = fakeHex(2);
  const sha3 = fakeHex(3);
  const sha4Alpha = fakeHex(4);
  const sha5Flagged = fakeHex(5);

  const releases: CjcjRelease[] = [
    {
      tag: "v0.0.6",
      prerelease: false,
      // Release created before CI uploads SDK assets — must not become latest or an empty version.
      assets: [],
    },
    {
      tag: "v0.0.5",
      prerelease: true,
      assets: makeArchiveWithSidecar("v0.0.5", "cjcj-0.0.5-linux-x64.tar.gz", sha5Flagged, {
        includeSidecar: false,
      }).assets,
    },
    {
      tag: "v0.0.4-alpha.1",
      prerelease: false,
      assets: makeArchiveWithSidecar(
        "v0.0.4-alpha.1",
        "cjcj-0.0.4-alpha.1-windows-x64.zip",
        sha4Alpha,
        { includeSidecar: false },
      ).assets,
    },
    {
      tag: "v0.0.2",
      prerelease: false,
      assets: makeArchiveWithSidecar("v0.0.2", "cjcj-0.0.2-linux-x64.tar.gz", sha2, {
        includeSidecar: false,
      }).assets,
    },
    {
      tag: "v0.0.3",
      prerelease: false,
      assets: makeArchiveWithSidecar("v0.0.3", "cjcj-0.0.3-darwin-arm64.tar.gz", sha3, {
        includeSidecar: false,
      }).assets,
    },
  ];

  const channel = await buildCjcjChannel(releases, async () => {
    throw new Error("no sidecars configured");
  });

  assert.equal(channel.latest, "0.0.3");
  assert.deepEqual(Object.keys(channel.versions), ["0.0.5", "0.0.4-alpha.1", "0.0.3", "0.0.2"]);
  assert.equal(channel.versions["0.0.4-alpha.1"]["win32-x64"]?.sha256, sha4Alpha);
});

test("buildCjcjChannel resolves sidecar-only checksums and rejects digest/sidecar mismatches", async () => {
  const sha = fakeHex(42);
  const sidecarOnly = makeArchiveWithSidecar("v0.0.2", "cjcj-0.0.2-linux-x64.tar.gz", sha, {
    includeDigest: false,
    includeSidecar: true,
  });

  const resolved = await buildCjcjChannel(
    [{ tag: "v0.0.2", assets: sidecarOnly.assets }],
    async (url) => {
      assert.equal(url, sidecarOnly.sidecarBody?.[0]);
      return `${sha.toUpperCase()} *cjcj-0.0.2-linux-x64.tar.gz\r\n`;
    },
  );
  assert.equal(resolved.versions["0.0.2"]["linux-x64"]?.sha256, sha);

  const mismatched = makeArchiveWithSidecar("v0.0.2", "cjcj-0.0.2-linux-x64.tar.gz", sha);
  await assert.rejects(
    buildCjcjChannel([{ tag: "v0.0.2", assets: mismatched.assets }], async () => fakeHex(99)),
    /SHA-256 mismatch/,
  );

  assert.throws(
    () => parseSidecarSha256(`${sha}  wrong-file.tar.gz`, "test.sha256", "right-file.tar.gz"),
    /references wrong-file\.tar\.gz, expected right-file\.tar\.gz/,
  );
});

test("empty or pre-0.0.2-only responses trigger fail-safe guard instead of overwriting cjcj.json", async () => {
  const emptyChannel = await buildCjcjChannel([], async () => "");
  assert.equal(emptyChannel.latest, null);
  assert.deepEqual(emptyChannel.versions, {});
  assert.throws(() => assertNonEmptyCjcjChannel(emptyChannel), /refusing to overwrite output/);

  const onlyV001 = await buildCjcjChannel(
    [
      {
        tag: "v0.0.1",
        prerelease: true,
        assets: makeArchiveWithSidecar("v0.0.1", "cjcj-0.0.1-linux-x64.tar.gz", fakeHex(1), {
          includeSidecar: false,
        }).assets,
      },
    ],
    async () => "",
  );
  assert.equal(onlyV001.latest, null);
  assert.throws(() => assertNonEmptyCjcjChannel(onlyV001), /refusing to overwrite output/);

  const onlyPrerelease = await buildCjcjChannel(
    [
      {
        tag: "v0.0.3-alpha.1",
        prerelease: true,
        assets: makeArchiveWithSidecar(
          "v0.0.3-alpha.1",
          "cjcj-0.0.3-alpha.1-linux-x64.tar.gz",
          fakeHex(7),
          { includeSidecar: false },
        ).assets,
      },
    ],
    async () => "",
  );
  assert.equal(onlyPrerelease.latest, null);
  assert.throws(() => assertNonEmptyCjcjChannel(onlyPrerelease), /refusing to overwrite output/);
});

test("fetchCjcjReleases passes Bearer token and falls back to gh api when unauthenticated rate-limited", async () => {
  let capturedHeaders: Record<string, string> = {};
  const authed = await fetchCjcjReleases({
    token: "ghs_test_token",
    fetchJson: async (_url, headers) => {
      capturedHeaders = headers;
      return [{ tag_name: "v0.0.2", draft: false, prerelease: false, assets: [] }];
    },
    runGhApi: async () => {
      throw new Error("should not invoke gh api when HTTP fetch succeeds");
    },
  });
  assert.equal(capturedHeaders.Authorization, "Bearer ghs_test_token");
  assert.equal(authed.length, 1);
  assert.equal(authed[0].tag, "v0.0.2");

  let ghEndpointCalled = "";
  const fallback = await fetchCjcjReleases({
    token: "",
    fetchJson: async () => {
      throw new Error("HTTP 403 fetching https://api.github.com/repos/cjcj-dev/cjcj/releases?per_page=100");
    },
    runGhApi: async (endpoint) => {
      ghEndpointCalled = endpoint;
      return [{ tag_name: "v0.0.2", draft: false, prerelease: false, assets: [] }];
    },
  });
  assert.equal(ghEndpointCalled, "repos/cjcj-dev/cjcj/releases?per_page=100");
  assert.equal(fallback.length, 1);
});

test("buildCjcjChannel rejects missing SDK or stdx checksums", async () => {
  await assert.rejects(
    buildCjcjChannel(
      [
        {
          tag: "v0.0.2",
          assets: [
            {
              name: "cjcj-0.0.2-linux-x64.tar.gz",
              url: `${DOWNLOAD_BASE}/v0.0.2/cjcj-0.0.2-linux-x64.tar.gz`,
              digest: null,
            },
          ],
        },
      ],
      async () => "",
    ),
    /Missing SHA-256 digest and \.sha256 sidecar for cjcj SDK asset/,
  );

  await assert.rejects(
    buildCjcjChannel(
      [
        {
          tag: "v0.0.2",
          assets: [
            {
              name: "cjcj-0.0.2-linux-x64.tar.gz",
              url: `${DOWNLOAD_BASE}/v0.0.2/cjcj-0.0.2-linux-x64.tar.gz`,
              digest: `sha256:${fakeHex(1)}`,
            },
            {
              name: "cjcj-stdx-0.0.2-linux-x64.zip",
              url: `${DOWNLOAD_BASE}/v0.0.2/cjcj-stdx-0.0.2-linux-x64.zip`,
              digest: null,
            },
          ],
        },
      ],
      async () => "",
    ),
    /Missing SHA-256 digest and \.sha256 sidecar for cjcj stdx asset/,
  );
});

test("fetchCjcjReleases paginates multiple pages, fails on cap exhaustion, and ignores blank GITHUB_TOKEN", async () => {
  const fullPage = Array.from({ length: 100 }, (_, i) => ({
    tag_name: `v0.1.${i}`,
    draft: false,
    prerelease: false,
    assets: [],
  }));

  const urlsFetched: string[] = [];
  const multiPage = await fetchCjcjReleases({
    token: "ghs_multi",
    maxPages: 3,
    fetchJson: async (url) => {
      urlsFetched.push(url);
      if (urlsFetched.length === 1) return fullPage;
      return [{ tag_name: "v0.2.0", draft: false, prerelease: false, assets: [] }];
    },
  });
  assert.equal(multiPage.length, 101);
  assert.deepEqual(urlsFetched, [
    "https://api.github.com/repos/cjcj-dev/cjcj/releases?per_page=100",
    "https://api.github.com/repos/cjcj-dev/cjcj/releases?per_page=100&page=2",
  ]);

  await assert.rejects(
    fetchCjcjReleases({
      token: "ghs_cap",
      maxPages: 1,
      fetchJson: async () => fullPage,
    }),
    /Exceeded maximum pagination limit \(1 pages\)/,
  );

  const prevGitHubToken = process.env.GITHUB_TOKEN;
  const prevGhToken = process.env.GH_TOKEN;
  try {
    process.env.GITHUB_TOKEN = "   ";
    process.env.GH_TOKEN = "ghp_fallback_token";
    let authHeader = "";
    await fetchCjcjReleases({
      fetchJson: async (_url, headers) => {
        authHeader = headers.Authorization ?? "";
        return [];
      },
    });
    assert.equal(authHeader, "Bearer ghp_fallback_token");
  } finally {
    if (prevGitHubToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = prevGitHubToken;
    if (prevGhToken === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = prevGhToken;
  }
});
