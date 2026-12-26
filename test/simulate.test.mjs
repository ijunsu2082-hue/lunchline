// the made-up demo data
import { test } from "node:test";
import assert from "node:assert/strict";
import { memStore } from "./helpers.mjs";

globalThis.__LL_TODAY = "2026-10-21";
console.log = () => {};
const { createSchool, loadStats } = await import("../netlify/lib/api.mjs");
const { simulate } = await import("../scripts/simulate.mjs");

test("the demo data fills the dashboard, and running it again never touches real ratings", async () => {
  const store = memStore();
  const school = await createSchool(store, { name: "Demo High School", tz: "America/Los_Angeles" });
  const first = await simulate(store, school, { clearOld: true });
  const saved = await store.get(`school/${school.id}`, { type: "json" });
  assert.equal(saved.sim_data, true, "marked as simulated");
  assert.equal(saved.link, "demo-high-school");

  const { stats } = await loadStats(store, saved, "2026-10-15", "2026-10-21");
  assert.ok(stats.total.total > 500 && stats.comments.length > 20 && stats.waste.days >= 5);
  assert.equal(stats.grades.length, 4);

  // a real student's rating and an outdated made-up one
  const [real, stale] = ["real-device-0001", "sim-from-an-older-run"].map(v => `vote/${school.id}/2026-10-21/${v}/aaaaaa1`);
  for (const k of [real, stale]) await store.setJSON(k, { vote: "good" });
  const again = await simulate(store, saved, { clearOld: true });
  assert.equal(again.ratings, first.ratings, "same month every time");
  assert.ok(await store.get(real), "real rating kept");
  assert.equal(await store.get(stale), null, "old made-up rating gone");
  assert.equal([...store._m.keys()].filter(k => k.startsWith("vote/")).length, first.ratings + 1);
});
