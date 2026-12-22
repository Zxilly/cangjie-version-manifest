import assert from "node:assert/strict";
import test from "node:test";
import type { RawRelease } from "../src/components.js";
import { buildNightlyChannel } from "../src/nightly.js";

const BASE = "https://gitcode.com/Cangjie/nightly_build/releases/download";

function asset(tag: string, name: string, type = "attach") {
  return { name, url: `${BASE}/${tag}/${name}`, type };
}

test("buildNightlyChannel persists a published SDK checksum sidecar", async () => {
  const tag = "1.1.0-alpha.20260613020028";
  const version = "1.2.0-alpha.20260613020028";
  const checksum = "566059e22895b8bb6f82de35a7aea109140872ba8ed3f0cfe266c21ddd776d94";
  const release: RawRelease = {
    tag,
    assets: [
      asset(tag, `cangjie-sdk-linux-x64-${version}.tar.gz`),
      asset(tag, `cangjie-sdk-linux-x64-${version}.tar.gz.sha256`),
      asset(tag, `cangjie-sdk-linux-x64-${version}-sanitizer.tar.gz`),
      asset(tag, `cangjie-sdk-windows-x64-${version}.zip`),
      asset(tag, `cangjie-sdk-windows-x64-${version}.zip.sha256`),
      asset(tag, `cangjie-docs-html-${version}.tar.gz`),
      asset(tag, `cangjie-stdx-linux-x64-${version}.1.zip`),
      asset(tag, `cangjie-stdx-docs-html-${version}.1.tar.gz`),
      asset(tag, `${tag}.zip`, "source"),
    ],
  };

  const urls: string[] = [];
  const channel = await buildNightlyChannel([release], async (url) => {
    urls.push(url);
    return checksum;
  });
  assert.deepEqual(urls.sort(), [
    `${BASE}/${tag}/cangjie-sdk-linux-x64-${version}.tar.gz.sha256`,
    `${BASE}/${tag}/cangjie-sdk-windows-x64-${version}.zip.sha256`,
  ]);

  assert.equal(channel.latest, version);
  assert.deepEqual(Object.keys(channel.versions[version]).sort(), ["linux-x64", "win32-x64"]);
  assert.deepEqual(channel.versions[version]["linux-x64"], {
    name: `cangjie-sdk-linux-x64-${version}.tar.gz`,
    sha256: checksum,
    url: `${BASE}/${tag}/cangjie-sdk-linux-x64-${version}.tar.gz`,
  });
  assert.equal(channel.versions[version]["win32-x64"].sha256, checksum);
  assert.equal(channel.components?.[version].docs?.name, `cangjie-docs-html-${version}.tar.gz`);
  assert.equal(channel.components?.[version].stdx?.["linux-x64"].name, `cangjie-stdx-linux-x64-${version}.1.zip`);
  assert.equal(channel.components?.[version]["stdx-docs"]?.name, `cangjie-stdx-docs-html-${version}.1.tar.gz`);
});

test("buildNightlyChannel rejects a malformed published checksum", async () => {
  const tag = "1.2.0-alpha.20260822010033";
  const version = "1.3.0-alpha.20260822010033";
  const sdkName = `cangjie-sdk-windows-x64-ohos-${version}.zip`;
  const release: RawRelease = {
    tag,
    assets: [asset(tag, sdkName), asset(tag, `${sdkName}.sha256`)],
  };

  await assert.rejects(
    buildNightlyChannel([release], async () => "not-a-sha256"),
    /must contain exactly 64 hexadecimal characters/,
  );
});

test("buildNightlyChannel reuses a persisted checksum for the same SDK URL", async () => {
  const tag = "1.2.0-alpha.20260822010033";
  const version = "1.3.0-alpha.20260822010033";
  const checksum = "6fd0169a0214c6baa4c26741a9241249e3a4884a9fe4798f8d1e809f019cb6b7";
  const sdkName = `cangjie-sdk-windows-x64-ohos-arm32-${version}.zip`;
  const sdk = asset(tag, sdkName);
  const release: RawRelease = {
    tag,
    assets: [sdk, asset(tag, `${sdkName}.sha256`)],
  };
  const existing = {
    latest: version,
    versions: {
      [version]: {
        "win32-x64-ohos-arm32": { name: sdkName, url: sdk.url, sha256: checksum },
      },
    },
  };

  const channel = await buildNightlyChannel(
    [release],
    async () => {
      throw new Error("persisted checksum should avoid another sidecar request");
    },
    existing,
  );

  assert.equal(channel.versions[version]["win32-x64-ohos-arm32"].sha256, checksum);
});

test("new Windows builds need a valid official sidecar or an existing checksum for the same URL", async () => {
  const tag = "1.3.0-alpha.20261222001010";
  const name = `cangjie-sdk-windows-x64-${tag}.zip`;
  const sdk = asset(tag, name);
  const withSidecar = [{ tag, assets: [sdk, asset(tag, name + ".sha256")] }];
  const without = [{ tag, assets: [sdk] }];
  await assert.rejects(buildNightlyChannel(without, async () => assert.fail()), /Missing valid Windows/);
  await assert.rejects(buildNightlyChannel(withSidecar, async () => "invalid"), /64 hexadecimal/);
  const result = await buildNightlyChannel(withSidecar, async url => {
    assert.equal(url, sdk.url + ".sha256");
    return "A".repeat(64);
  });
  assert.equal(result.versions[tag]["win32-x64"].sha256, "a".repeat(64));
  assert.deepEqual(await buildNightlyChannel(withSidecar, async () => assert.fail(), result), result);
});

test("historical Windows entries require a verified exact version, name and URL; never fetch old sidecars", async () => {
  const version = "1.3.0-alpha.20260912010037";
  const name = `cangjie-sdk-windows-x64-${version}.zip`;
  const sdk = asset(version, name);
  const rel = [{ tag: version, assets: [sdk, asset(version, name + ".sha256")] }];
  const good = "87436517cb5dac915e13cc6d19246cfef8487be85eb0d0fb4066793f133dd554";
  const existing = (url: string, sha256: string) => ({ latest: version, versions: {
    [version]: { "win32-x64": { name, url, sha256 } },
  } });
  const noRead = async (): Promise<string> => assert.fail("must not read historically broken sidecars");
  const old = existing(sdk.url, good);
  assert.deepEqual(await buildNightlyChannel(rel, noRead, old), old);
  for (const state of [undefined, existing(sdk.url, ""), existing(sdk.url + ".other", good)]) {
    await assert.rejects(buildNightlyChannel(rel, noRead, state), /Missing verified historical/);
  }
});
