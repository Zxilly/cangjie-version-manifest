import { getAllJsUrls, fetchUrl } from "./fetcher.js";
import { fetchDocsReleases, fetchStdxReleases } from "./component-fetcher.js";
import { readManifest, writeManifest } from "./manifest-file.js";
import { assertChannelProgress, releaseManifest } from "./manifest-update.js";
import { tryParseVersionScript } from "./parser.js";
import { attachComponents, transformVersionData } from "./transform.js";
import type { VersionMap } from "./schema.js";

async function findVersionMap(jsUrls: string[]): Promise<{ url: string; map: VersionMap }> {
  for (const url of jsUrls) {
    console.error(`Probing ${url}`);
    let content: string;
    try {
      content = await fetchUrl(url);
    } catch (e) {
      console.error(`  fetch failed: ${(e as Error).message}`);
      continue;
    }
    const map = tryParseVersionScript(content);
    if (map) {
      console.error("  matched version data");
      return { url, map };
    }
  }
  throw new Error(`No version data found in ${jsUrls.length} script(s)`);
}

async function main(): Promise<void> {
  const jsUrls = await getAllJsUrls();
  if (jsUrls.length === 0) throw new Error("No <script src> tags found on download page");

  const { url, map } = await findVersionMap(jsUrls);
  console.error(`Source: ${url}`);
  console.error(`Versions: ${Object.keys(map).join(", ") || "(none)"}`);

  const manifest = transformVersionData(map);
  const stsCount = Object.keys(manifest.channels.sts.versions).length;
  const ltsCount = Object.keys(manifest.channels.lts.versions).length;
  console.error(`STS: ${stsCount}, LTS: ${ltsCount}`);

  if (stsCount === 0 && ltsCount === 0) {
    throw new Error("Transformed manifest is empty — refusing to overwrite output");
  }

  // A failed component source is not evidence that existing assets disappeared.
  const [stdxReleases, docsReleases] = await Promise.all([fetchStdxReleases(), fetchDocsReleases()]);
  attachComponents(manifest, stdxReleases, docsReleases);
  const existing = await readManifest();
  for (const key of ["lts", "sts"] as const) {
    assertChannelProgress(key, existing.channels[key], manifest.channels[key]);
  }

  await writeManifest(releaseManifest(manifest));
}

main().catch((e: Error) => {
  console.error(`Fatal: ${e.message}`);
  process.exit(1);
});
