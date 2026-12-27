// Saves every complete year since 1940 for each capital (data/capitals/index.json), then each
// other major city in data/capitals/major-cities.json (a hand-picked list), to
// data/capitals/<slug>.json, in the same shape as public/history/*.json.
// Run:   node scripts/fetch-capitals.mjs     (skips cities already saved, so rerunning resumes)
// Check: node scripts/fetch-capitals.mjs --check   (validates saved files, no requests)
// One city weighs about 670 API calls and the free allowance is 10,000 a day, so by default a run
// saves at most 14 cities, 10 minutes apart, which is nearly the whole allowance.
// MAX=200 GAP=70 lifts that (GAP is never below 70 seconds).
import assert from "node:assert/strict";
import { access, readFile, rename, writeFile } from "node:fs/promises";

const dir = "data/capitals";
const first = 1940, last = 2025; // fixed, so the set stays consistent across New Year
const days = (Date.UTC(last + 1, 0, 1) - Date.UTC(first, 0, 1)) / 864e5;
const max = Number(process.env.MAX || 14);
const gap = Math.max(70, Number(process.env.GAP || 600));
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
const log = (...a) => console.log(new Date().toISOString().slice(0, 19) + "Z", ...a);
const exists = (f) => access(f).then(() => true, () => false);

function validate(d) {
  assert.equal(d.first, first);
  assert.equal(d.last, last);
  for (const key of ["temp", "rain", "sun"]) {
    assert.equal(d[key]?.length, days, `${key} length`);
    assert.ok(d[key].filter((v) => v !== null).length > days * 0.9, `${key} is mostly empty`);
  }
}

const list = async (f) => JSON.parse(await readFile(`${dir}/${f}.json`, "utf8"));
const capitals = [...(await list("index")), ...(await list("major-cities"))]; // capitals first
const missing = [];
for (const c of capitals) if (!(await exists(`${dir}/${c.slug}.json`))) missing.push(c);

if (process.argv.includes("--check")) {
  let bad = 0;
  for (const c of capitals.filter((c) => !missing.includes(c))) {
    try { validate(JSON.parse(await readFile(`${dir}/${c.slug}.json`, "utf8"))); }
    catch (e) { bad++; console.log("INVALID", c.slug, e.message); }
  }
  console.log(`${capitals.length - missing.length - bad} valid, ${bad} invalid, ${missing.length} missing of ${capitals.length}`);
  process.exit(bad ? 1 : 0);
}

const stop = (why) => {
  log(why, `\n${capitals.length - missing.length} of ${capitals.length} saved, ${missing.length} left. Next: ${missing[0]?.slug}. Rerun to resume.`);
};
const failed = [];
let saved = 0;
log(`${missing.length} to fetch, at most ${max} this run, ${gap}s apart`);
run: for (const { slug, latitude, longitude } of [...missing]) {
  if (saved >= max) break;
  if (saved) await sleep(gap);
  const url =
    `https://archive-api.open-meteo.com/v1/archive?latitude=${latitude}&longitude=${longitude}` +
    `&start_date=${first}-01-01&end_date=${last}-12-31&timezone=auto` +
    `&daily=temperature_2m_mean,precipitation_sum,sunshine_duration`;
  for (let errors = 0; ; ) {
    let res, body, reason;
    try {
      res = await fetch(url);
      body = await res.json();
      reason = body.reason ?? `status ${res.status}`;
    } catch (e) {
      reason = e.cause?.message ?? e.message;
    }
    if (res?.status === 429) {
      if (/daily/i.test(reason)) { stop(`Daily limit reached: ${reason}`); process.exit(2); }
      const wait = /minutely/i.test(reason) ? 70 : 750; // otherwise hourly: 10 to 15 minutes
      log(slug, reason, `retrying in ${wait}s`);
      await sleep(wait);
      continue;
    }
    try {
      assert.ok(res?.ok, reason);
      const d = body.daily;
      assert.equal(d.time[0], `${first}-01-01`);
      const data = { first, last, temp: d.temperature_2m_mean, rain: d.precipitation_sum, sun: d.sunshine_duration };
      validate(data);
      // write then rename, so an interrupted run never leaves a half file that would be skipped
      await writeFile(`${dir}/${slug}.tmp`, JSON.stringify(data));
      await rename(`${dir}/${slug}.tmp`, `${dir}/${slug}.json`);
      missing.splice(missing.findIndex((c) => c.slug === slug), 1);
      saved++;
      log(slug, "saved,", capitals.length - missing.length, "of", capitals.length);
      break;
    } catch (e) {
      log(slug, "failed:", e.message);
      if (++errors >= 3) { failed.push(slug); break; }
      if (failed.length >= 3) break run; // several cities failing means the API or network is down
      await sleep(gap);
    }
  }
}
stop(failed.length ? `Run over. Failed: ${failed.join(", ")}` : "Run over.");
