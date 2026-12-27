// Saves every complete year since 1940 for each capital (data/capitals/index.json), then each
// other major city in data/capitals/major-cities.json (a hand-picked list), to
// data/capitals/<slug>.json, in the same shape as public/history/*.json.
// Run:   node scripts/fetch-capitals.mjs     (skips cities already saved, so rerunning resumes)
// Check: node scripts/fetch-capitals.mjs --check   (validates saved files, no requests)
// One city weighs about 670 API calls and the free allowance is 10,000 a day, so by default a run
// saves at most 14 cities, 10 minutes apart, which is nearly the whole allowance.
// MAX=200 GAP=70 lifts that (GAP is never below 70 seconds).
// Cities are saved to 2025. From 10 January 2027 each run first appends 2026 (about 8 calls a city).
import assert from "node:assert/strict";
import { access, readFile, rename, writeFile } from "node:fs/promises";

const dir = "data/capitals";
const first = 1940, last = 2025; // fixed, so the set stays consistent across New Year
const finalYear = 2026;
// wait until the archive (about 5 days behind) has the whole of the final year
const target = Date.now() >= Date.UTC(finalYear + 1, 0, 10) ? finalYear : last;
const daysBetween = (from, to) => (Date.UTC(to + 1, 0, 1) - Date.UTC(from, 0, 1)) / 864e5;
const max = Number(process.env.MAX || 14);
const gap = Math.max(70, Number(process.env.GAP || 600));
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
const log = (...a) => console.log(new Date().toISOString().slice(0, 19) + "Z", ...a);
const exists = (f) => access(f).then(() => true, () => false);

function validate(d) {
  assert.equal(d.first, first);
  assert.ok(d.last >= last - 1 && d.last <= finalYear, `ends in ${d.last}`);
  const days = daysBetween(first, d.last);
  for (const key of ["temp", "rain", "sun"]) {
    assert.equal(d[key]?.length, days, `${key} length`);
    assert.ok(d[key].filter((v) => v !== null).length > days * 0.9, `${key} is mostly empty`);
  }
}

const list = async (f) => JSON.parse(await readFile(`${dir}/${f}.json`, "utf8"));
const capitals = [...(await list("index")), ...(await list("major-cities"))]; // capitals first
const missing = [];
for (const c of capitals) if (!(await exists(`${dir}/${c.slug}.json`))) missing.push(c);

const read = async (slug) => JSON.parse(await readFile(`${dir}/${slug}.json`, "utf8"));
// write then rename, so an interrupted run never leaves a half file that would be skipped
const save = async (slug, data) => {
  validate(data);
  await writeFile(`${dir}/${slug}.tmp`, JSON.stringify(data));
  await rename(`${dir}/${slug}.tmp`, `${dir}/${slug}.json`);
};

if (process.argv.includes("--check")) {
  let bad = 0, awaiting = 0;
  for (const c of capitals.filter((c) => !missing.includes(c))) {
    try { const d = await read(c.slug); validate(d); if (d.last < finalYear) awaiting++; }
    catch (e) { bad++; console.log("INVALID", c.slug, e.message); }
  }
  console.log(`${capitals.length - missing.length - bad} valid, ${bad} invalid, ${missing.length} missing of ${capitals.length}, ${awaiting} awaiting ${finalYear}`);
  process.exit(bad ? 1 : 0);
}

const stop = (why) => {
  log(why, `\n${capitals.length - missing.length} of ${capitals.length} saved, ${missing.length} left. Next: ${missing[0]?.slug}. Rerun to resume.`);
};
const url = ({ latitude, longitude }, from, to) =>
  `https://archive-api.open-meteo.com/v1/archive?latitude=${latitude}&longitude=${longitude}` +
  `&start_date=${from}-01-01&end_date=${to}-12-31&timezone=auto` +
  `&daily=temperature_2m_mean,precipitation_sum,sunshine_duration`;

// One request, waiting out the minutely and hourly limits. Throws on any other failure.
async function get(city, from, to) {
  for (;;) {
    const res = await fetch(url(city, from, to));
    const body = await res.json();
    const reason = body.reason ?? `status ${res.status}`;
    if (res.status === 429) {
      if (/daily/i.test(reason)) { stop(`Daily limit reached: ${reason}`); process.exit(2); }
      const wait = /minutely/i.test(reason) ? 70 : 750; // otherwise hourly: 10 to 15 minutes
      log(city.slug, reason, `retrying in ${wait}s`);
      await sleep(wait);
      continue;
    }
    assert.ok(res.ok, reason);
    const d = body.daily;
    assert.equal(d.time[0], `${from}-01-01`);
    assert.equal(d.time.length, daysBetween(from, to), "days returned");
    return { temp: d.temperature_2m_mean, rain: d.precipitation_sum, sun: d.sunshine_duration };
  }
}

// Append the years that saved cities don't have yet. Cheap, so it goes first.
for (const c of capitals.filter((c) => !missing.includes(c))) {
  try {
    const old = await read(c.slug);
    if (old.last >= target) continue;
    const add = await get(c, old.last + 1, target);
    assert.notEqual(add.temp.at(-1), null, "the last day is not in the archive yet");
    await save(c.slug, { first, last: target, temp: [...old.temp, ...add.temp], rain: [...old.rain, ...add.rain], sun: [...old.sun, ...add.sun] });
    log(c.slug, "extended to", target);
    await sleep(2);
  } catch (e) {
    log(c.slug, "not extended:", e.cause?.message ?? e.message); // retried next run
  }
}

const failed = [];
let saved = 0;
log(`${missing.length} to fetch, at most ${max} this run, ${gap}s apart`);
run: for (const city of [...missing]) {
  const { slug } = city;
  if (saved >= max) break;
  if (saved) await sleep(gap);
  for (let errors = 0; ; ) {
    try {
      await save(slug, { first, last, ...(await get(city, first, last)) });
      missing.splice(missing.indexOf(city), 1);
      saved++;
      log(slug, "saved,", capitals.length - missing.length, "of", capitals.length);
      break;
    } catch (e) {
      log(slug, "failed:", e.cause?.message ?? e.message);
      if (++errors >= 3) { failed.push(slug); break; }
      if (failed.length >= 3) break run; // several cities failing means the API or network is down
      await sleep(gap);
    }
  }
}
stop(failed.length ? `Run over. Failed: ${failed.join(", ")}` : "Run over.");
