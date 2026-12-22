import assert from "node:assert/strict";
import test from "node:test";
import type { OutputManifest } from "../src/transform.js";
import { assertChannelProgress, releaseManifest } from "../src/manifest-update.js";

function channel(version: string) {
  return {
    latest: version,
    versions: {
      [version]: {
        "linux-x64": { name: `${version}.tar.gz`, sha256: "", url: `https://example/${version}` },
      },
    },
  };
}

test("releaseManifest keeps versions.json limited to reviewed release channels", () => {
  const reviewed: OutputManifest = {
    channels: {
      lts: channel("1.0.5"),
      sts: channel("1.1.0"),
      nightly: channel("1.2.0-alpha.2"),
    },
  };

  const updated = releaseManifest(reviewed);

  assert.equal(updated.channels.lts.latest, "1.0.5");
  assert.equal(updated.channels.sts.latest, "1.1.0");
  assert.equal(updated.channels.nightly, undefined);
});


test("missing stable data fails closed; nightly can rotate only its oldest builds", () => {
  const sdk = {name: "sdk", url: "https://example.org/sdk", sha256: ""};
  const pack = {"linux-x64":sdk};
  const old = {latest:"1.0.2",versions:{"1.0.1":pack,"1.0.2":pack}};
  const rotated = {latest:"1.0.3",versions:{"1.0.2":pack,"1.0.3":pack}};
  assert.doesNotThrow(() => assertChannelProgress("nightly", old, rotated));
  assert.throws(() => assertChannelProgress("nightly", old, channel("1.0.3")), /missing previously/);
  assert.throws(() => assertChannelProgress("cjcj", old, rotated), /missing previously/);
  assert.throws(() => assertChannelProgress("sts", old, rotated), /missing previously/);
  assert.throws(() => assertChannelProgress("nightly", old, {latest:"1.0.1",versions:old.versions}), /regressed/);
  assert.throws(() => assertChannelProgress("lts", old, {...old,versions:{...old.versions,"1.0.1":{}}}), /linux-x64/);
  assert.throws(() => assertChannelProgress("lts", {...old,components:{"1.0.2":{docs:sdk}}}, old), /component/);
});
