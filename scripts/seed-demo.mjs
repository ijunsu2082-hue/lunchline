// makes a demo school on this computer so you can see what staff see: npm run seed
// your own school's name works too: npm run seed -- "Lincoln High School"
// local only, it never touches the live site
import { getStore } from "@netlify/blobs";
import { BlobsServer } from "@netlify/blobs/server";
import { addDays, sha, slug, listKeys, getAll } from "../netlify/lib/util.mjs";
import { createSchool, ensureMigrated, buildWeeklyReport, loadStats } from "../netlify/lib/api.mjs";
import { addMember, markJoined, createMagic, INVITE_TTL } from "../netlify/lib/staff.mjs";
import { simulate, stamp } from "./simulate.mjs";

const NAME = process.argv.slice(2).join(" ").trim() || "Irvine High School";
const SITE = `http://localhost:${process.env.PORT || 8888}`;
// .example addresses can't belong to anyone
const TEAM = [["manager@lunchline.example", "owner"], ["office@lunchline.example", "admin"], ["cook@lunchline.example", "admin"]];
const [OWNER, ADMIN, COOK] = TEAM.map(([email]) => email);

// same folder the dev server uses
const server = new BlobsServer({ directory: process.env.LL_DATA || ".netlify/dev-blobs", token: "dev" });
const { port } = await server.start();
const edge = `http://localhost:${port}`;
globalThis.netlifyBlobsContext = Buffer.from(JSON.stringify({ edgeURL: edge, uncachedEdgeURL: edge, siteID: "dev-site", token: "dev" })).toString("base64");
const store = getStore({ name: "lunchline", consistency: "strong" });
await ensureMigrated(store);

// find or make the school. never write fake data over a school that isn't a demo
let school = (await getAll(store, await listKeys(store, "school/"))).find(s => slug(s.name) === slug(NAME));
if (school && !school.sim_data) {
  console.error(`"${school.name}" already exists here and isn't a demo school, so nothing was changed. Pick another name: npm run seed -- "Demo High School"`);
  await server.stop();
  process.exit(1);
}
if (!school) {
  school = { ...(await createSchool(store, { name: NAME, tz: "America/Los_Angeles" })), sim_data: true };
  await store.setJSON(`school/${school.id}`, school);
}
console.log(`Filling ${school.name} with two months of made-up activity...`);

// the team
for (const [email, role] of TEAM) { await addMember(store, school.id, email, role, OWNER); await markJoined(store, email); }

// ratings, comments, waste and ideas
const { today, weekdays, ratings } = await simulate(store, school, { daysBack: 60, clearOld: true });
// "All time" on the stats page starts when the school joined, so say it joined before its first rating
school.created_at = stamp(weekdays[0], 8 * 60, 0);
await store.setJSON(`school/${school.id}`, { ...(await store.get(`school/${school.id}`, { type: "json" })), created_at: school.created_at });
const last = n => weekdays[Math.max(0, weekdays.length - 1 - n)];

// notes on the waste log
for (const [n, note] of [[1, "Mostly salad and fruit cups"], [3, "Ran out of trays, short lunch"], [6, "Assembly day, fewer students"]]) {
  const key = `waste/${school.id}/${last(n)}`;
  const row = await store.get(key, { type: "json" });
  if (row) await store.setJSON(key, { ...row, note });
}

// saved menus
const menu = await store.get(`day/${school.id}/${last(0)}`, { type: "json" });
const bare = ({ id, reply, ...it }) => it;
const meals = { breakfast: menu.breakfast.map(bare), snack: menu.snack.map(bare), lunch: menu.lunch.map(bare) };
for (const [name, kind, data] of [["Student favorites day", "day", meals], [`${meals.lunch[0].name} (saved dish)`.slice(0, 50), "item", meals.lunch[0]]]) {
  const id = sha(`demo-preset-${kind}`).slice(0, 10);
  await store.setJSON(`preset/${school.id}/${id}`, { id, name, kind, data, created_by: COOK, created_at: stamp(last(8), 9 * 60, 0) });
}

// recent activity
const LOG = [
  [12, OWNER, "created the school"], [12, OWNER, `added ${ADMIN} as admin`], [11, ADMIN, `added ${COOK} as admin`],
  [8, COOK, "saved the day preset “Student favorites day”"], [5, ADMIN, "set enrollment"],
  [3, COOK, `marked a suggestion "Orange chicken with fried rice" as planned`], [1, COOK, `edited the menu for ${last(0)}`],
];
for (const [i, [n, by, action]] of LOG.entries()) {
  const at = stamp(last(n), 9 * 60 + i, 0);
  await store.setJSON(`audit/${school.id}/${at}-dem${i}`, { at, by, action });
}

// a weekly report for each finished week, built by the real report code
const realToday = globalThis.__LL_TODAY;
for (const friday of weekdays.filter(d => new Date(d + "T00:00:00Z").getUTCDay() === 5 && d >= addDays(weekdays[0], 7))) {
  globalThis.__LL_TODAY = friday;
  await buildWeeklyReport(store, school);
}
globalThis.__LL_TODAY = realToday;
// open the whole range once so the dashboard loads fast the first time
await loadStats(store, school, weekdays[0], today);

// how to get in
const signIn = async email => `${SITE}/?login=${await createMagic(store, { email, purpose: "login" }, INVITE_TTL)}`;
console.log(`
Done: ${ratings} made-up ratings through ${today}. The dashboard says they're simulated.

  Students   ${SITE}/s/${school.link}
  Families   ${SITE}/s/${school.link}/family
  Staff      ${SITE}/s/${school.link}/staff

Sign in on the staff page with one of these. With no email service set up, the page shows the link instead of emailing it.
  ${TEAM.map(([email, role]) => `${email.padEnd(28)} ${role}`).join("\n  ")}

Or open the dashboard right now as the owner (works once):
  ${await signIn(OWNER)}
`);
await server.stop();
process.exit(0);
