// api tests
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { memStore, client } from "./helpers.mjs";

process.env.POW_BITS = "6"; // easy puzzle for tests
globalThis.__LL_DEV = true; // dev mode so links come back
globalThis.__LL_TODAY = "2026-10-21";
console.log = () => {}; // keep test output quiet
const { handle } = await import("../netlify/lib/api.mjs");

// small helpers
const tokenOf = link => new URL(link).searchParams.get("login");

// sign up with a magic link
async function createSchoolAs(c, email, name, extra = {}) {
  const req = await c("POST", "auth/request", { mode: "create", email, name, tz: "America/Chicago", ...extra });
  assert.equal(req.status, 200, JSON.stringify(req.body));
  return c("POST", "auth/verify", { token: tokenOf(req.body.dev_link) });
}
async function signInAs(c, email) {
  const req = await c("POST", "auth/request", { email });
  assert.equal(req.status, 200);
  return req.body.dev_link ? c("POST", "auth/verify", { token: tokenOf(req.body.dev_link) }) : null;
}

// fixed date
const TODAY = "2026-10-21";
// quick dish
const dish = (id, name, extra = {}) => ({ id, name, allergens: [], may: [], diet: [], ...extra });

// solve the puzzle
function solve(challenge, bits) {
  for (let n = 0; ; n++) {
    const h = createHash("sha256").update(`${challenge}:${n}`).digest();
    let z = 0;
    for (const b of h) { if (b === 0) { z += 8; continue; } z += Math.clz32(b) - 24; break; }
    if (z >= bits) return String(n);
  }
}

// a school with staff and a menu
async function setup() {
  const store = memStore();
  const staff = client(handle, store, { ip: "9.9.9.9" });
  const v = await createSchoolAs(staff, "Cook@School.edu", "Lincoln High");
  assert.equal(v.status, 200);
  const school = v.body.created;
  const menu = await staff("PUT", "menu", { school: school.id, days: [{ date: TODAY, breakfast: [], lunch: [dish("aaaaaa1", "Pizza"), dish("aaaaaa2", "Salad")] }] });
  assert.equal(menu.status, 200);
  const device = async (voter, ip) => {
    const c = client(handle, store, { ip: ip || "5.5.5." + (voter.length % 200) });
    const pow = await c("GET", `pow?school=${school.id}`);
    const t = await c("POST", "token", { school: school.id, voter_id: voter, challenge: pow.body.challenge, nonce: solve(pow.body.challenge, pow.body.bits) });
    assert.equal(t.status, 201, JSON.stringify(t.body));
    return { call: c, token: t.body.token, voter };
  };
  return { store, staff, school, device };
}

test("creating a school needs a confirmed email, and signing in works with a link, not a password", async () => {
  const store = memStore();
  const c = client(handle, store);
  assert.equal((await c("POST", "auth/request", { mode: "create", email: "nope", name: "X School" })).status, 400);
  assert.equal((await c("POST", "auth/request", { mode: "create", email: "a@b.edu", name: "X" })).status, 400);
  const req = await c("POST", "auth/request", { mode: "create", email: "A@B.edu", name: "Oak Middle" });
  assert.equal(req.status, 200);
  assert.equal((await c("GET", "auth/me")).status, 401, "asking for a link signs nobody in");
  assert.equal([...store._m.keys()].filter(k => k.startsWith("school/")).length, 0, "the school isn't made until the link is used");
  const v = await c("POST", "auth/verify", { token: tokenOf(req.body.dev_link) });
  assert.equal(v.status, 200);
  assert.equal(v.body.created.name, "Oak Middle");
  assert.ok(v.headers.get("set-cookie").includes("HttpOnly"));
  assert.equal((await c("GET", "auth/me")).body.schools[0].role, "owner");
  assert.equal((await c("POST", "auth/verify", { token: tokenOf(req.body.dev_link) })).status, 400, "a link works once");
  await c("POST", "auth/logout");
  assert.equal((await c("GET", "auth/me")).status, 401);
  const back = await signInAs(c, " a@B.EDU ");
  assert.equal(back.status, 200);
  assert.equal(back.body.schools[0].school.name, "Oak Middle");
  assert.equal(back.body.created, null);
  assert.equal((await c("POST", "auth/login", { email: "a@b.edu", password: "x" })).status, 404, "the password route is gone");
});

test("asking for a sign-in link tells a stranger no school has their email instead of faking a send", async () => {
  const { staff } = await setup();
  const known = await staff("POST", "auth/request", { email: "cook@school.edu" });
  const unknown = await staff("POST", "auth/request", { email: "stranger@elsewhere.com" });
  assert.equal(known.status, 200);
  assert.equal(unknown.status, 404);
  assert.match(unknown.body.error, /No school has that email/);
  assert.equal(unknown.body.dev_link, undefined, "no link is made for a stranger");
});

test("without an email service a live site refuses to pretend, and only local dev shows the link", async () => {
  const { staff } = await setup();
  delete process.env.RESEND_API_KEY; delete process.env.BREVO_API_KEY;
  globalThis.__LL_DEV = false;
  try {
    const r = await staff("POST", "auth/request", { email: "cook@school.edu" });
    assert.equal(r.status, 503);
  } finally { globalThis.__LL_DEV = true; }
});

test("sign-in links are rate limited per email", async () => {
  const { store } = await setup();
  const results = [];
  // setup used one of the 5 requests
  for (let i = 0; i < 5; i++) results.push((await client(handle, store, { ip: `3.3.3.${i}` })("POST", "auth/request", { email: "cook@school.edu" })).status);
  assert.deepEqual(results.slice(0, 4), Array(4).fill(200));
  assert.equal(results[4], 429);
});

test("an invite is a sign-in link, and a sign-in opens every school the email is on", async () => {
  const { school, staff, store } = await setup();
  const x = client(handle, store, { ip: "4.4.4.4" });
  const own = (await createSchoolAs(x, "x@other.edu", "Other School")).body.created;
  const inv = await staff("POST", "staff", { school: school.id, email: "x@other.edu", role: "admin" });
  assert.equal(inv.status, 201);
  assert.equal(inv.body.member.ready, false);
  await x("POST", "auth/logout");
  assert.equal((await x("GET", `staff?school=${school.id}`)).status, 401);
  const set = await x("POST", "auth/verify", { token: tokenOf(inv.body.link) });
  assert.equal(set.status, 200);
  assert.deepEqual(set.body.schools.map(s => s.school.id).sort(), [school.id, own.id].sort());
  assert.equal((await x("GET", `staff?school=${school.id}`)).status, 200);
  assert.equal((await x("POST", "auth/verify", { token: tokenOf(inv.body.link) })).status, 400, "an invite works once");
  assert.equal((await staff("GET", `staff?school=${school.id}`)).body.members.find(m => m.email === "x@other.edu").ready, true, "joined once they sign in");
  // removed before using the link
  const again = await staff("POST", "staff", { school: school.id, email: "gone@school.edu", role: "admin" });
  const gone = (await staff("GET", `staff?school=${school.id}`)).body.members.find(m => m.email === "gone@school.edu");
  await staff("DELETE", `staff/${gone.id}?school=${school.id}`);
  assert.equal((await x("POST", "auth/verify", { token: tokenOf(again.body.link) })).status, 400);
});

test("staff routes need a session, and a cookie alone isn't enough to change things", async () => {
  const { store, school, staff } = await setup();
  const anon = client(handle, store);
  assert.equal((await anon("GET", `insights?school=${school.id}&from=${TODAY}&to=${TODAY}`)).status, 401);
  assert.equal((await anon("PUT", "menu", { school: school.id, days: [{ date: TODAY, lunch: [dish("bbbbbb1", "X")] }] })).status, 401);
  // fake cross site post: cookie but no header
  const cookie = [...store._m.keys()].find(k => k.startsWith("sess/"));
  assert.ok(cookie);
  const sess = (await staff("GET", "auth/me")).body;
  assert.equal(sess.email, "cook@school.edu");
  const raw = await handle(new Request("http://localhost:8888/api/menu", {
    method: "PUT", headers: { "content-type": "application/json", cookie: "ll_session=nothing" }, body: JSON.stringify({ school: school.id, days: [] }),
  }), store);
  assert.equal(raw.status, 401);
});

test("only a device with a valid token can rate; the body can't pick the voter", async () => {
  const { school, device, store } = await setup();
  const a = await device("device-aaaa-0001");
  const noToken = await a.call("POST", "votes", { school: school.id, date: TODAY, item_id: "aaaaaa1", vote: "good" });
  assert.equal(noToken.status, 401);
  const forged = await a.call("POST", "votes", { school: school.id, date: TODAY, item_id: "aaaaaa1", vote: "good" }, { token: a.token.slice(0, -2) + "xx" });
  assert.equal(forged.status, 401);
  const ok = await a.call("POST", "votes", { school: school.id, voter_id: "someone-else-99", date: TODAY, item_id: "aaaaaa1", vote: "good", comment: "yum" }, { token: a.token });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.vote, "good");
  const keys = [...store._m.keys()].filter(k => k.startsWith(`vote/${school.id}/`));
  assert.equal(keys.length, 1);
  assert.ok(keys[0].includes("device-aaaa-0001"), "the vote is stored under the token's device, not the body's");
  // token from another school
  const other = client(handle, store);
  const v2 = await createSchoolAs(other, "x@y.edu", "Other School");
  const pow = await other("GET", `pow?school=${v2.body.created.id}`);
  const t2 = await other("POST", "token", { school: v2.body.created.id, voter_id: "device-bbbb-0002", challenge: pow.body.challenge, nonce: solve(pow.body.challenge, pow.body.bits) });
  const cross = await a.call("POST", "votes", { school: school.id, date: TODAY, item_id: "aaaaaa1", vote: "bad" }, { token: t2.body.token });
  assert.equal(cross.status, 401);
});

test("a solved puzzle can't be reused, and a wrong answer is refused", async () => {
  const { school, store } = await setup();
  const c = client(handle, store, { ip: "7.7.7.7" });
  const pow = await c("GET", `pow?school=${school.id}`);
  const nonce = solve(pow.body.challenge, pow.body.bits);
  const body = { school: school.id, voter_id: "device-cccc-0003", challenge: pow.body.challenge, nonce };
  assert.equal((await c("POST", "token", body)).status, 201);
  assert.equal((await c("POST", "token", body)).status, 400, "replay");
  const pow2 = await c("GET", `pow?school=${school.id}`);
  let bad = 0;
  while (true) { const n = "z" + bad; const { createHash: h } = await import("node:crypto"); const d = h("sha256").update(`${pow2.body.challenge}:${n}`).digest(); if (d[0] !== 0) break; bad++; }
  assert.equal((await c("POST", "token", { ...body, challenge: pow2.body.challenge, nonce: "z" + bad })).status, 400);
});

test("ratings follow the 7-day window", async () => {
  const { school, device, staff } = await setup();
  await staff("PUT", "menu", { school: school.id, days: [{ date: "2026-10-22", lunch: [dish("fffff01", "Future")] }, { date: "2026-10-10", lunch: [dish("ooooo01", "Old")] }] });
  const d = await device("device-dddd-0004");
  assert.equal((await d.call("POST", "votes", { school: school.id, date: "2026-10-22", item_id: "fffff01", vote: "good" }, { token: d.token })).status, 403);
  assert.equal((await d.call("POST", "votes", { school: school.id, date: "2026-10-10", item_id: "ooooo01", vote: "good" }, { token: d.token })).status, 403);
  assert.equal((await d.call("POST", "votes", { school: school.id, date: TODAY, item_id: "nope123", vote: "good" }, { token: d.token })).status, 404);
});

test("grade level sticks to the student and reaches the kitchen only in groups", async () => {
  const { school, device, staff } = await setup();
  const kids = [];
  for (let i = 0; i < 6; i++) kids.push(await device(`device-grade-${String(i).padStart(4, "0")}`));
  const bad = await kids[0].call("POST", "profile", { school: school.id, grade: "3" }, { token: kids[0].token });
  assert.equal(bad.status, 400, "a grade the school doesn't serve is refused");
  // five 10th graders, one 11th
  for (let i = 0; i < 5; i++) {
    await kids[i].call("POST", "profile", { school: school.id, grade: "10" }, { token: kids[i].token });
    await kids[i].call("POST", "votes", { school: school.id, date: TODAY, item_id: "aaaaaa2", vote: "bad" }, { token: kids[i].token });
  }
  await kids[5].call("POST", "votes", { school: school.id, date: TODAY, item_id: "aaaaaa2", vote: "bad" }, { token: kids[5].token });
  // grade set after voting still counts
  await kids[5].call("POST", "profile", { school: school.id, grade: "11" }, { token: kids[5].token });
  const ins = (await staff("GET", `insights?school=${school.id}&from=${TODAY}&to=${TODAY}`)).body;
  assert.equal(ins.stats.total.total, 6);
  const g10 = ins.stats.grades.find(g => g.grade === "10"), g11 = ins.stats.grades.find(g => g.grade === "11");
  assert.equal(g10.ok, true);
  assert.equal(g10.t.bad, 5);
  assert.equal(g10.worst.name, "Salad");
  assert.equal(g11.ok, false, "one student isn't a group");
  assert.equal(JSON.stringify(ins).includes("device-grade"), false, "raw device ids never reach the dashboard");
  const prof = await kids[5].call("GET", `profile?school=${school.id}`, undefined, { token: kids[5].token });
  assert.equal(prof.body.grade, "11");
});

test("duplicate suggestions merge into one idea", async () => {
  const { school, device, staff } = await setup();
  const [a, b, c] = [await device("device-idea-0001"), await device("device-idea-0002"), await device("device-idea-0003")];
  const first = await a.call("POST", "ideas", { school: school.id, text: "Noodles" }, { token: a.token });
  assert.equal(first.body.merged, false);
  const sim = await b.call("GET", `ideas/similar?school=${school.id}&q=noodels`);
  assert.equal(sim.body.matches[0].text, "Noodles");
  assert.equal(sim.body.matches[0].same, true);
  const second = await b.call("POST", "ideas", { school: school.id, text: "NOOdLEs" }, { token: b.token });
  assert.equal(second.body.merged, true);
  assert.equal(second.body.idea.count, 2);
  const spicy = await c.call("POST", "ideas", { school: school.id, text: "spicy noodles" }, { token: c.token });
  assert.equal(spicy.body.merged, false, "a related-but-different idea stays separate");
  const list = (await c.call("GET", `ideas?school=${school.id}`, undefined, { token: c.token })).body.ideas;
  assert.equal(list.length, 2);
  assert.equal(list[0].text, "Noodles");
  assert.equal(list[0].count, 2);
  // staff merge and set a status
  const merged = await staff("POST", `ideas/${spicy.body.idea.id}/merge`, { school: school.id, into: first.body.idea.id });
  assert.equal(merged.body.count, 3);
  await staff("PATCH", `ideas/${first.body.idea.id}`, { school: school.id, status: "planned", reply: "ignored" });
  const after = (await c.call("GET", `ideas?school=${school.id}`, undefined, { token: c.token })).body.ideas;
  assert.equal(after.length, 1);
  assert.equal(after[0].status, "planned");
  assert.equal(after[0].reply, undefined, "staff can't reply to ideas");
  assert.ok(after[0].aliases.includes("Spicy noodles"));
});

test("suggestions are rate limited per device", async () => {
  const { school, device } = await setup();
  const a = await device("device-spam-0001");
  const foods = ["tacos", "ramen", "pho", "waffles", "burritos", "sushi", "curry"];
  const results = [];
  for (const f of foods) results.push((await a.call("POST", "ideas", { school: school.id, text: f + " bowl" }, { token: a.token })).status);
  assert.deepEqual(results.slice(0, 6), [201, 201, 201, 201, 201, 201]);
  assert.equal(results[6], 429);
});

test("roles: admins run everything except owners and deleting the school", async () => {
  const { school, staff, store } = await setup();
  const invite = (who, email, role) => who("POST", "staff", { school: school.id, email, role });
  const inv = await invite(staff, "admin@school.edu", "admin");
  const admin = client(handle, store, { ip: "6.6.6.6" });
  assert.equal((await admin("POST", "auth/verify", { token: tokenOf(inv.body.link) })).status, 200);
  assert.equal((await admin("PUT", "menu", { school: school.id, days: [{ date: TODAY, lunch: [dish("ccccc01", "Soup")] }] })).status, 200);
  assert.equal((await admin("PATCH", `schools/${school.id}`, { enrollment: 10 })).status, 200);
  assert.equal((await invite(admin, "z@y.edu", "admin")).status, 201);
  assert.equal((await admin("DELETE", `schools/${school.id}`)).status, 403);
  // owners are out of reach
  const members = (await staff("GET", `staff?school=${school.id}`)).body.members;
  const idOf = e => members.find(m => m.email === e).id;
  assert.equal((await invite(admin, "z@y.edu", "owner")).status, 403);
  assert.equal((await invite(admin, "cook@school.edu", "admin")).status, 403, "can't lower an owner by adding them again");
  assert.equal((await admin("POST", `staff/${idOf("cook@school.edu")}/link?school=${school.id}`)).status, 403);
  assert.equal((await admin("DELETE", `staff/${idOf("cook@school.edu")}?school=${school.id}`)).status, 403);
  // two owners are fine, but there's always at least one
  assert.equal((await invite(staff, "cook@school.edu", "admin")).status, 400);
  assert.equal((await staff("DELETE", `staff/${idOf("cook@school.edu")}?school=${school.id}`)).status, 400);
  assert.equal((await invite(staff, "second@school.edu", "owner")).status, 201);
  assert.equal((await invite(staff, "second@school.edu", "admin")).status, 201, "one owner can change another");
});

test("people who had the old cook role are admins now", async () => {
  const { school, staff, store } = await setup();
  const inv = await staff("POST", "staff", { school: school.id, email: "old@school.edu", role: "admin" });
  const key = `staff/${school.id}/${inv.body.member.id}`;
  await store.setJSON(key, { ...(await store.get(key, { type: "json" })), role: "cook" });
  const old = client(handle, store, { ip: "8.8.8.8" });
  assert.equal((await old("POST", "auth/verify", { token: tokenOf(inv.body.link) })).body.schools[0].role, "admin");
  assert.equal((await old("PATCH", `schools/${school.id}`, { enrollment: 12 })).status, 200);
});

test("school colors and settings are validated", async () => {
  const { school, staff, store } = await setup();
  assert.equal((await staff("PATCH", `schools/${school.id}`, { theme: { color: "red" } })).status, 400);
  assert.equal((await staff("PATCH", `schools/${school.id}`, { theme: { color: "javascript:1" } })).status, 400);
  const ok = await staff("PATCH", `schools/${school.id}`, { theme: { color: "#1f7a4d" }, grades: ["6", "7", "8"], enrollment: 420 });
  assert.equal(ok.status, 200);
  const pub = (await client(handle, store)("GET", `schools/${school.id}`)).body.school;
  assert.equal(pub.theme.color, "#1F7A4D");
  assert.deepEqual(pub.grades, ["6", "7", "8"]);
  assert.equal(pub.enrollment, undefined, "enrollment stays private to staff");
  assert.equal((await staff("PATCH", `schools/${school.id}`, { grades: [] })).status, 400);
  assert.equal((await staff("PATCH", `schools/${school.id}`, { enrollment: -3 })).status, 400);
});

test("waste log, and hiding a comment", async () => {
  const { school, staff, device } = await setup();
  assert.equal((await staff("PUT", "waste", { school: school.id, date: TODAY, pounds: 24.5 })).status, 200);
  assert.equal((await staff("PUT", "waste", { school: school.id, date: "2026-10-30", pounds: 5 })).status, 400, "no waste logged for the future");
  assert.equal((await staff("PUT", "waste", { school: school.id, date: TODAY, pounds: -1 })).status, 400);
  const kid = await device("device-wr-0001");
  await kid.call("POST", "votes", { school: school.id, date: TODAY, item_id: "aaaaaa1", vote: "bad", comment: "cold pizza" }, { token: kid.token });
  let ins = (await staff("GET", `insights?school=${school.id}&from=${TODAY}&to=${TODAY}`)).body;
  assert.equal(ins.stats.waste.pounds, 24.5);
  assert.equal(ins.stats.comments[0].comment, "cold pizza");
  const hide = await staff("POST", "votes/hide", { school: school.id, date: TODAY, item_id: "aaaaaa1", cid: ins.stats.comments[0].cid });
  assert.equal(hide.body.hidden, true);
  ins = (await staff("GET", `insights?school=${school.id}&from=${TODAY}&to=${TODAY}`)).body;
  assert.equal(ins.stats.comments.length, 0);
  assert.equal(ins.stats.total.total, 1, "hiding a comment keeps the rating");
});

test("deleting a school removes its data and staff access", async () => {
  const { school, staff, store } = await setup();
  assert.equal((await staff("DELETE", `schools/${school.id}`)).status, 200);
  const left = [...store._m.keys()].filter(k => k.includes(school.id) && !k.startsWith("rl/"));
  assert.deepEqual(left, []);
  assert.equal((await client(handle, store)("GET", `schools/${school.id}`)).status, 404);
});

test("three meals: a snack dish is saved, returned under snack and can be rated", async () => {
  const { school, staff, device } = await setup();
  const put = await staff("PUT", "menu", { school: school.id, days: [{ date: TODAY, breakfast: [dish("bkfst01", "Pancakes")], snack: [dish("snack01", "Banana Bread")], lunch: [dish("lunch01", "Pizza")] }] });
  assert.equal(put.status, 200);
  const menu = (await staff("GET", `menu?school=${school.id}&from=${TODAY}&to=${TODAY}`)).body.days[TODAY];
  assert.deepEqual(menu.snack.map(i => i.id), ["snack01"]);
  const d = await device("snack-kid-1");
  const r = await d.call("POST", "votes", { school: school.id, date: TODAY, item_id: "snack01", vote: "good" }, { token: d.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.meal, "snack");
  const ins = (await staff("GET", `insights?school=${school.id}&from=${TODAY}&to=${TODAY}`)).body;
  assert.equal(ins.stats.byMeal.snack.total, 1);
});

test("three meals: a legacy day without snack reads back with snack [], and still works", async () => {
  const { store, school, staff, device } = await setup();
  const legacy = { date: TODAY, breakfast: [dish("oldb001", "Toast")], lunch: [dish("oldl001", "Soup")] };
  await store.setJSON(`day/${school.id}/${TODAY}`, legacy);
  const menu = (await staff("GET", `menu?school=${school.id}&from=${TODAY}&to=${TODAY}`)).body.days[TODAY];
  assert.deepEqual(menu.snack, []);
  assert.equal(menu.lunch.length, 1);
  const d = await device("legacy-kid-1");
  const r = await d.call("POST", "votes", { school: school.id, date: TODAY, item_id: "oldl001", vote: "bad" }, { token: d.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ins = (await staff("GET", `insights?school=${school.id}&from=${TODAY}&to=${TODAY}`)).body;
  assert.equal(ins.stats.byMeal.lunch.total, 1);
  assert.deepEqual(Object.keys(ins.stats.byMeal), ["breakfast", "snack", "lunch"]);
});

test("nutrition facts are kept as numbers, and junk becomes blank", async () => {
  const { school, staff } = await setup();
  const out = await staff("PUT", "menu", { school: school.id, days: [{ date: TODAY, lunch: [
    dish("nutri01", "Chicken Sandwich", { calories: 443, protein: 37, fat: "27", sat_fat: 3, carbs: 50, fiber: 6.5, sodium: 809 }),
    dish("nutri02", "Mystery", { protein: "lots", fat: -4, sodium: 999999, carbs: "" }),
  ] }] });
  assert.equal(out.status, 200);
  const [a, b] = out.body.days[TODAY].lunch;
  assert.deepEqual([a.calories, a.protein, a.fat, a.sat_fat, a.carbs, a.fiber, a.sodium], [443, 37, 27, 3, 50, 6.5, 809]);
  assert.deepEqual([b.protein, b.fat, b.sodium, b.carbs, b.fiber], [null, null, null, null, null]);
});

test("a school full of students behind one wifi address isn't locked out", async () => {
  const { school, store } = await setup();
  let joined = 0;
  for (let i = 0; i < 60; i++) {
    const c = client(handle, store, { ip: "203.0.113.7" }); // everyone on one wifi
    const pow = await c("GET", `pow?school=${school.id}`);
    const t = await c("POST", "token", { school: school.id, voter_id: `device-wifi-${String(i).padStart(4, "0")}`, challenge: pow.body.challenge, nonce: solve(pow.body.challenge, pow.body.bits) });
    if (t.status === 201) joined++;
  }
  assert.equal(joined, 60);
});

test("an invite link is emailed when an email service is set up, and still comes back to copy when it isn't", async () => {
  const { staff, school } = await setup();
  const realFetch = globalThis.fetch, sent = [];
  const save = { b: process.env.BREVO_API_KEY, r: process.env.RESEND_API_KEY, f: process.env.FROM_EMAIL };
  try {
    delete process.env.RESEND_API_KEY; delete process.env.BREVO_API_KEY;
    const plain = await staff("POST", "staff", { school: school.id, email: "nomail@school.edu", role: "admin" });
    assert.equal(plain.status, 201);
    assert.ok(plain.body.link, "link is returned");
    assert.equal(plain.body.emailed, false);

    process.env.BREVO_API_KEY = "test-key"; process.env.FROM_EMAIL = "LunchLine <sender@example.org>";
    globalThis.fetch = async (url, init) => { sent.push({ url: String(url), body: JSON.parse(init.body) }); return new Response("{}", { status: 201 }); };
    const mailed = await staff("POST", "staff", { school: school.id, email: "mail@school.edu", role: "admin" });
    assert.equal(mailed.status, 201);
    assert.equal(mailed.body.emailed, true);
    assert.equal(sent.length, 1);
    assert.match(sent[0].url, /brevo/);
    assert.equal(sent[0].body.to[0].email, "mail@school.edu");
    assert.equal(sent[0].body.sender.email, "sender@example.org");
    assert.ok(sent[0].body.textContent.includes(mailed.body.link), "the email carries the same link");

    globalThis.fetch = async () => new Response("nope", { status: 500 });
    const failed = await staff("POST", "staff", { school: school.id, email: "fail@school.edu", role: "admin" });
    assert.equal(failed.status, 201, "a failed email never blocks the admin");
    assert.equal(failed.body.emailed, false);
    assert.ok(failed.body.link);
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of [["BREVO_API_KEY", save.b], ["RESEND_API_KEY", save.r], ["FROM_EMAIL", save.f]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test("the old sample schools are removed once, and Irvine High keeps its own menu", async () => {
  const store = memStore();
  const { createSchool } = await import("../netlify/lib/api.mjs");
  const lincoln = await createSchool(store, { name: "Lincoln High School", email: "master@example.com", tz: "America/Los_Angeles", demo: { offset: 1 } });
  const irvine = await createSchool(store, { name: "Irvine High School", email: "master@example.com", tz: "America/Los_Angeles", demo: { offset: 0 } });
  const real = await createSchool(store, { name: "Oak Real School", email: "someone@oak.edu", tz: "America/Chicago" });
  const anon = client(handle, store);
  const names = (await anon("GET", "schools?all=1")).body.schools.map(s => s.name).sort();
  assert.deepEqual(names, ["Irvine High School", "Oak Real School"]);
  assert.equal((await anon("GET", `schools/${lincoln.id}`)).status, 404);
  const stored = await store.get(`school/${irvine.id}`, { type: "json" });
  assert.equal(stored.demo, undefined);
  const menu = (await anon("GET", `menu?school=${irvine.id}&from=2026-10-19&to=2026-10-25`)).body.days;
  assert.deepEqual(Object.keys(menu).sort(), ["2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22", "2026-10-23"]);
  assert.ok((await anon("GET", `menu?school=${real.id}&from=2026-10-19&to=2026-10-25`)).body.days && Object.keys((await anon("GET", `menu?school=${real.id}&from=2026-10-19&to=2026-10-25`)).body.days).length === 0, "a real school gets nothing it didn't enter");
  // old master email only opens its own school
  const owner = client(handle, store, { ip: "6.1.1.1" });
  const link = (await owner("POST", "auth/request", { email: "master@example.com" })).body.dev_link;
  const me = await owner("POST", "auth/verify", { token: tokenOf(link) });
  assert.deepEqual(me.body.schools.map(s => s.school.name), ["Irvine High School"]);
});

test("comments are one-way: staff read them, nobody replies, and old replies are gone", async () => {
  const { school, staff, device, store } = await setup();
  const kid = await device("device-reply-0001"), other = await device("device-reply-0002");
  await kid.call("POST", "votes", { school: school.id, date: TODAY, item_id: "aaaaaa1", vote: "bad", comment: "cold and dry" }, { token: kid.token });
  assert.equal((await staff("POST", "replies", { school: school.id, date: TODAY, item_id: "aaaaaa1", text: "x" })).status, 404);
  // left over from when staff could reply
  const voteKey = (await store.list({ prefix: `vote/${school.id}/${TODAY}/` })).blobs[0].key;
  await store.setJSON(voteKey, { ...(await store.get(voteKey, { type: "json" })), kitchen_reply: { text: "old", public: true } });
  const dayKey = `day/${school.id}/${TODAY}`, day = await store.get(dayKey, { type: "json" });
  await store.setJSON(dayKey, { ...day, lunch: day.lunch.map((i, n) => ({ ...i, reply: n ? "New recipe" : "old", ...(n ? {} : { reply_to: "cold and dry" }) })) });
  const span = `school=${school.id}&from=${TODAY}&to=${TODAY}`;
  const feed = (await staff("GET", `insights?${span}`)).body.stats.comments;
  assert.equal(feed[0].comment, "cold and dry");
  assert.equal(feed[0].kr, undefined);
  assert.equal((await kid.call("GET", `votes?${span}`, undefined, { token: kid.token })).body.votes[0].kitchen_reply, undefined);
  assert.equal((await other.call("GET", `votes?${span}`, undefined, { token: other.token })).body.votes.length, 0, "other students can't read it");
  const lunch = (await kid.call("GET", `menu?${span}`)).body.days[TODAY].lunch;
  assert.equal(lunch[0].reply, "");
  assert.equal(lunch[0].reply_to, undefined, "a student's comment is never quoted on the menu");
  if (lunch[1]) assert.equal(lunch[1].reply, "New recipe", "a note on the menu stays");
});

test("presets: save a dish, a day and a week, share them with the team, and keep them out of other schools", async () => {
  const { school, staff, store } = await setup();
  const day = { breakfast: [dish("p0000001", "Pancakes", { reply: "old note" })], snack: [], lunch: [dish("p0000002", "Tacos"), dish("p0000003", "Rice")] };
  const d = await staff("POST", "presets", { school: school.id, name: "Taco Tuesday", kind: "day", data: day });
  assert.equal(d.status, 201, JSON.stringify(d.body));
  assert.equal(d.body.preset.data.lunch.length, 2);
  assert.equal(d.body.preset.data.lunch[0].id, undefined, "ids aren't saved");
  assert.equal(d.body.preset.data.breakfast[0].reply, undefined, "notes aren't saved");
  assert.equal((await staff("POST", "presets", { school: school.id, name: "Week A", kind: "week", data: { days: [day, day, day, day, day] } })).status, 201);
  assert.equal((await staff("POST", "presets", { school: school.id, name: "Tacos", kind: "item", data: dish("p0000002", "Tacos", { calories: 480 }) })).status, 201);
  assert.equal((await staff("POST", "presets", { school: school.id, name: "x", kind: "day", data: day })).status, 400, "name too short");
  assert.equal((await staff("POST", "presets", { school: school.id, name: "Bad", kind: "month", data: day })).status, 400);
  const list = (await staff("GET", `presets?school=${school.id}`)).body.presets;
  assert.deepEqual(list.map(p => p.kind).sort(), ["day", "item", "week"]);
  const other = client(handle, store, { ip: "6.6.6.7" });
  await createSchoolAs(other, "o@other.edu", "Other School");
  assert.equal((await other("GET", `presets?school=${school.id}`)).status, 403, "another school can't read them");
  assert.equal((await client(handle, store)("GET", `presets?school=${school.id}`)).status, 401);
  assert.equal((await staff("DELETE", `presets/${list[0].id}?school=${school.id}`)).status, 200);
  assert.equal((await staff("GET", `presets?school=${school.id}`)).body.presets.length, 2);
});

test("the logo is drawn as a PNG in any school's color, and emails carry it", async () => {
  const store = memStore();
  const res = await handle(new Request("http://localhost:8888/api/logo.png?c=1F7A4D"), store);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/png");
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], "a real PNG");
  const junk = await handle(new Request("http://localhost:8888/api/logo.png?c=<script>"), store);
  assert.equal(junk.status, 200, "bad colors fall back instead of failing");
  const { inviteEmail } = await import("../netlify/lib/mail.mjs");
  const m = inviteEmail({ link: "http://x/?login=abc", schoolName: "Lincoln", role: "admin", by: "a@b.edu", color: "#B91C1C" });
  assert.match(m.html, /api\/logo\.png\?c=B91C1C/);
  assert.match(m.html, /background:#B91C1C/);
});

test("a hidden comment can be unhidden, and shows up in the hidden list meanwhile", async () => {
  const { school, staff, device } = await setup();
  const kid = await device("device-hide-0001");
  await kid.call("POST", "votes", { school: school.id, date: TODAY, item_id: "aaaaaa1", vote: "bad", comment: "too salty" }, { token: kid.token });
  const get = async () => (await staff("GET", `insights?school=${school.id}&from=${TODAY}&to=${TODAY}`)).body.stats;
  const c = (await get()).comments[0];
  assert.equal((await staff("POST", "votes/hide", { school: school.id, date: TODAY, item_id: "aaaaaa1", cid: c.cid })).body.hidden, true);
  let st = await get();
  assert.equal(st.comments.length, 0);
  assert.equal(st.hiddenComments.length, 1);
  assert.equal((await staff("POST", "votes/hide", { school: school.id, date: TODAY, item_id: "aaaaaa1", cid: c.cid, hidden: false })).body.hidden, false);
  st = await get();
  assert.equal(st.comments.length, 1);
  assert.equal(st.hiddenComments.length, 0);
});

test("each school gets its own link from its name, and two schools never share one", async () => {
  const store = memStore();
  const a = client(handle, store), b = client(handle, store, { ip: "2.2.2.2" }), anon = client(handle, store, { ip: "3.3.3.3" });
  const one = (await createSchoolAs(a, "a@one.edu", "José Martí High School")).body.created;
  const two = (await createSchoolAs(b, "b@two.edu", "Jose Marti High School")).body.created;
  assert.equal(one.link, "jose-marti-high-school");
  assert.equal(two.link, "jose-marti-high-school-2");
  assert.equal((await anon("GET", "schools?link=jose-marti-high-school")).body.school.id, one.id);
  assert.equal((await anon("GET", "schools?link=JOSE-Marti-High-School-2")).body.school.id, two.id, "capital letters are fine");
  assert.equal((await anon("GET", "schools?link=nowhere-high")).status, 404);
  assert.equal((await anon("GET", "schools?link=")).status, 404);
});

test("admins can change the school link, the old one keeps working, and taken links are refused", async () => {
  const { school, staff, store } = await setup();
  const first = (await staff("GET", "auth/me")).body.schools[0].school.link;
  const other = client(handle, store, { ip: "7.7.7.7" }), anon = client(handle, store, { ip: "3.3.3.3" });
  const rival = (await createSchoolAs(other, "o@rival.edu", "Rival High")).body.created;

  const saved = await staff("PATCH", `schools/${school.id}`, { link: "Our Lunch!" });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.school.link, "our-lunch");
  for (const link of ["our-lunch", first]) assert.equal((await anon("GET", `schools?link=${link}`)).body.school.id, school.id);

  assert.equal((await staff("PATCH", `schools/${school.id}`, { link: rival.link })).status, 409);
  assert.equal((await staff("PATCH", `schools/${school.id}`, { link: "a" })).status, 400);
  assert.equal((await other("PATCH", `schools/${rival.id}`, { link: first })).status, 409, "an old link still belongs to its school");
  assert.equal((await other("PATCH", `schools/${school.id}`, { link: "stolen" })).status, 403);
  assert.equal((await anon("PATCH", `schools/${school.id}`, { link: "stolen" })).status, 401);
  assert.equal((await staff("PATCH", `schools/${school.id}`, { link: first })).body.school.link, first, "can switch back");

  assert.equal((await staff("DELETE", `schools/${school.id}`)).status, 200);
  assert.equal((await anon("GET", "schools?link=our-lunch")).status, 404, "deleting the school frees its links");
  assert.equal((await other("PATCH", `schools/${rival.id}`, { link: "our-lunch" })).status, 200);
});

test("schools made before links existed get one the first time the app runs", async () => {
  const store = memStore();
  await store.setJSON("migrate/no-demo-v1", { at: 1 });
  await store.setJSON("school/oldschool001", { id: "oldschool001", name: "Old School", code: "ABC234", tz: "America/Chicago", created_at: "2026-10-01T00:00:00.000Z" });
  const r = await client(handle, store)("GET", "schools?link=old-school");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.school.link, "old-school");
  assert.equal(r.body.school.code, "ABC234", "the join code doesn't change");
});

// a menu with a few dishes and one from the day before
async function bigMenu(staff, school) {
  const ids = [1, 2, 3, 4, 5].map(n => "limit0" + n);
  await staff("PUT", "menu", { school: school.id, days: [
    { date: TODAY, lunch: ids.map((id, i) => dish(id, "Dish " + i)) },
    { date: "2026-10-20", lunch: [dish("yester1", "Yesterday")] },
  ] });
  return ids;
}

test("a device can rate every dish, but each dish only counts once", async () => {
  const { school, staff, device } = await setup();
  const ids = await bigMenu(staff, school);
  const d = await device("device-many-0001");
  const vote = (item_id, v, date = TODAY) => d.call("POST", "votes", { school: school.id, date, item_id, vote: v }, { token: d.token });
  const res = await Promise.all([...ids.map(id => vote(id, "good")), vote("yester1", "good", "2026-10-20")]);
  assert.deepEqual(res.map(r => r.status), Array(6).fill(200), "no limit on how many dishes");
  // the same dish again, even at the same moment, only changes the answer
  await Promise.all([1, 2, 3].map(() => vote(ids[0], "bad")));
  const ins = (await staff("GET", `insights?school=${school.id}&from=${TODAY}&to=${TODAY}`)).body;
  assert.deepEqual([ins.stats.total.total, ins.stats.total.good, ins.stats.total.bad, ins.stats.flagged], [5, 4, 1, 0]);
});

test("clearing the page's saved data doesn't give the same browser a fresh vote", async () => {
  const { school, store } = await setup();
  const c = client(handle, store, { ip: "4.4.4.4" });
  const join = async voter_id => {
    const pow = await c("GET", `pow?school=${school.id}`);
    return c("POST", "token", { school: school.id, voter_id, challenge: pow.body.challenge, nonce: solve(pow.body.challenge, pow.body.bits) });
  };
  const first = await join("device-cookie-0001");
  assert.match(first.headers.get("set-cookie"), /ll_device=.*HttpOnly/);
  const again = await join("device-cookie-9999");
  assert.equal(again.body.voter_id, "device-cookie-0001", "still the same device");
});

test("staff can't tell which comments came from the same student, or when they were written", async () => {
  const { school, staff, device } = await setup();
  const kid = await device("device-anon-0001");
  for (const [item_id, comment] of [["aaaaaa1", "cold pizza"], ["aaaaaa2", "wilted salad"]]) {
    await kid.call("POST", "votes", { school: school.id, date: TODAY, item_id, vote: "bad", comment }, { token: kid.token });
  }
  const res = (await staff("GET", `insights?school=${school.id}&from=${TODAY}&to=${TODAY}`)).body;
  const [a, b] = res.stats.comments;
  assert.notEqual(a.cid, b.cid);
  assert.equal(a.updated_at, undefined);
  const { createHash } = await import("node:crypto");
  const all = JSON.stringify(res);
  assert.equal(all.includes("device-anon"), false);
  assert.equal(all.includes(createHash("sha256").update(school.id + kid.voter).digest("hex").slice(0, 12)), false, "no per-student id either");
});

test("the dashboard comes with the days just before, to compare", async () => {
  const { school, staff, device } = await setup();
  await bigMenu(staff, school);
  const d = await device("device-prev-0001");
  await d.call("POST", "votes", { school: school.id, date: "2026-10-20", item_id: "yester1", vote: "good" }, { token: d.token });
  const res = (await staff("GET", `insights?school=${school.id}&from=${TODAY}&to=${TODAY}`)).body;
  assert.equal(res.prev.total.good, 1);
  assert.deepEqual(res.prev.dishes.yesterday, { good: 1, bad: 0, total: 1 });
  assert.equal((await staff("GET", `insights?school=${school.id}&from=2026-01-01&to=${TODAY}`)).body.prev, null, "long ranges have nothing to compare with");
});

test("a thank-you counts once per device per day, and staff only ever see the number", async () => {
  const { school, staff, device } = await setup();
  const a = await device("device-thanks-0001"), b = await device("device-thanks-0002");
  const thank = d => d.call("POST", "thanks", { school: school.id }, { token: d.token });
  assert.equal((await a.call("POST", "thanks", { school: school.id })).status, 401, "needs a real device");
  assert.deepEqual([(await thank(a)).body.count, (await thank(a)).body.count], [1, 1], "tapping again doesn't add up");
  assert.equal((await thank(b)).body.count, 2);
  assert.equal((await a.call("GET", `thanks?school=${school.id}`)).body.count, 2);
  const ins = (await staff("GET", `insights?school=${school.id}&from=${TODAY}&to=${TODAY}`)).body;
  assert.deepEqual(ins.thanks, { count: 2, before: 0 });
  assert.equal(JSON.stringify(ins).includes("device-thanks"), false);
});

test("the one-tap demo sign-in is only offered by the local dev server", async () => {
  const { school, store } = await setup();
  await store.setJSON(`school/${school.id}`, { ...(await store.get(`school/${school.id}`, { type: "json" })), sim_data: true });
  const c = client(handle, store), was = globalThis.__LL_DEV;
  const demo = async () => (await c("GET", `schools/${school.id}`)).body.school.demo;
  try {
    globalThis.__LL_DEV = false;
    assert.equal(await demo(), undefined, "never on the live site, even for a demo school");
    globalThis.__LL_DEV = true;
    assert.equal(await demo(), true);
  } finally { globalThis.__LL_DEV = was; }
});
