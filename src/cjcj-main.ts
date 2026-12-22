import { fetchText } from "./component-fetcher.js";
import {
  assertNonEmptyCjcjChannel,
  buildCjcjChannel,
  fetchCjcjReleases,
} from "./cjcj.js";
import { assertChannelProgress } from "./manifest-update.js";
import { readCjcjManifest, writeCjcjManifest } from "./manifest-file.js";

async function main(): Promise<void> {
  const releases = await fetchCjcjReleases();
  const cjcj = await buildCjcjChannel(releases, fetchText);
  assertNonEmptyCjcjChannel(cjcj);

  const existing = await readCjcjManifest();
  if (existing) assertChannelProgress("cjcj", existing, cjcj);
  await writeCjcjManifest(cjcj);
  console.error(`cjcj: ${Object.keys(cjcj.versions).length}, latest ${cjcj.latest}`);
}

main().catch((error: Error) => {
  console.error(`Fatal: ${error.message}`);
  process.exit(1);
});
