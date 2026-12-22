import semver from "semver";
import type { ChannelData, OutputManifest } from "./transform.js";

export function releaseManifest(releases: OutputManifest): OutputManifest {
  return {
    channels: {
      lts: releases.channels.lts,
      sts: releases.channels.sts,
    },
  };
}

export function assertChannelProgress(key: "sts" | "lts" | "nightly" | "cjcj", old: ChannelData, next: ChannelData): void {
  if (!old.latest) return;
  if (!next.latest || !next.versions[next.latest] || semver.lt(next.latest, old.latest)) {
    throw new Error(`${key}: latest missing or regressed; refusing to overwrite manifest`);
  }
  const nextVersions = Object.keys(next.versions);
  for (const [version, platforms] of Object.entries(old.versions)) {
    if (!next.versions[version]) {
      // Upstream nightly builds rotate; only the oldest prefix can expire.
      if (key === "nightly" && next.versions[old.latest] && semver.gt(next.latest, old.latest) &&
          nextVersions.every(v => semver.gt(v, version))) continue;
      throw new Error(`${key}: missing previously published version ${version}`);
    }
    for (const platform of Object.keys(platforms)) {
      if (!next.versions[version][platform]) throw new Error(`${key}: missing ${version}/${platform}`);
    }
    const before = old.components?.[version];
    const after = next.components?.[version];
    if ((before?.docs && !after?.docs) || (before?.["stdx-docs"] && !after?.["stdx-docs"]) ||
        Object.keys(before?.stdx ?? {}).some(k => !after?.stdx?.[k])) {
      throw new Error(`${key}: missing previously published component in ${version}`);
    }
  }
}
