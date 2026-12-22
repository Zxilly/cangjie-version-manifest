import assert from "node:assert/strict";
import test from "node:test";
import { fetchAllReleases, RateLimited, withRateLimitRetry } from "../src/component-fetcher.js";

test("429 honors Retry-After before a successful retry", async () => {
  let calls = 0;
  const delays: number[] = [];
  const result = await withRateLimitRetry(async () => {
    if (!calls++) throw new RateLimited("nightly", "60");
    return "ok";
  }, async ms => { delays.push(ms); });
  assert.deepEqual([result, calls, delays], ["ok", 2, [60000]]);
});

test("429 retries are bounded; a long Retry-After or non-429 is not retried", async () => {
  for (const [error, expected] of [
    [new RateLimited("nightly"), [15000, 30000]],
    [new RateLimited("nightly", "121"), []],
    [new Error("HTTP 403"), []],
  ] as const) {
    const delays: number[] = [];
    await assert.rejects(withRateLimitRetry(async () => { throw error; }, async ms => { delays.push(ms); }), error);
    assert.deepEqual(delays, expected);
  }
});

test("full final page fails closed instead of publishing partial release history", async () => {
  const page = Array.from({ length: 50 }, () => ({tag_name:"fixture",assets:[]}));
  await assert.rejects(fetchAllReleases("https://example.org", {}, async () => page), /Incomplete release list/);
  let calls = 0;
  assert.equal((await fetchAllReleases("https://example.org", {}, async () => calls++ ? [] : page)).length, 50);
});
