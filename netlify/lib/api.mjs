// the whole api, one router
import { timingSafeEqual } from "node:crypto";
import {
  ALLERGENS, CUISINES, DIETS, MEALS, RATINGS, ROLES, IDEA_STATUSES, RATE_DAYS, COMMENT_MAX, IDEA_MAX, NOTE_MAX,
  PHOTO_MAX, PHOTO_TYPES, ID, VOTER,
} from "./vocab.mjs";
import {
  HttpError, fail, json, body, str, text, pick, sha, randomId, randomCode, normCode, slug, normEmail, validEmail, emailHash,
  cleanProfanity, validTz, todayIn, validDate, addDays, daysBetween, range, eachDate, BATCH, getAll, listKeys, deleteAll,
  loadSchool, publicSchool, normDay,
} from "./util.mjs";
import { getSecret, makeChallenge, checkChallenge, powSolved, POW_BITS, makeVoterToken, readVoterToken, makeDeviceCookie, readDeviceCookie, DEVICE_COOKIE } from "./tokens.mjs";
import { clientIp, ipHash, limit } from "./ratelimit.mjs";
import { findSimilar, similarity, SAME, tidyText } from "./similarity.mjs";
import { computeInsights, pastSummary } from "./insights.mjs";
import { sendMail, mailConfigured, inviteEmail, magicLinkEmail } from "./mail.mjs";
import { logoPng } from "./logo.mjs";
import { SAMPLE_PLAN as IRVINE_PLAN } from "./irvine-menu.mjs";
import { autoLink, changeLink, schoolIdByLink, linkKeys, backfillLinks } from "./links.mjs";
import { weeklySummary, reportData, weekWindow } from "./reports.mjs";
import {
  createMagic, consumeMagic, startSession, sessionCookie, endSession, addMember, removeMember, listMembers,
  schoolsFor, membershipsFor, requireStaff, whoAmI, roleRank, roleOf, markJoined, readCookie, INVITE_TTL, COOKIE,
} from "./staff.mjs";

// defaults
const GRADE_LIST = ["K", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"];
const DEFAULT_GRADES = ["9", "10", "11", "12"];
const DEFAULT_COLOR = "#FF5A1F";
const HEX = /^#[0-9a-fA-F]{6}$/;

// old pages get told to reload
const updated = () => fail(410, "LunchLine was just updated. Reload this page to continue.", { code: "update" });

// figure out which route this is
export async function handle(req, store) {
  try {
    await ensureMigrated(store);
    const url = new URL(req.url);
    const parts = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
    const [resource, id, action] = parts;
    const m = req.method;
    const q = url.searchParams;

    switch (resource) {
      // schools
      case "schools":
        if (m === "GET" && !id) return json(await findSchools(store, q));
        if (m === "GET" && id && !action) return json({ school: publicSchool(await loadSchool(store, id)) });
        if (m === "PATCH" && id && !action) return json(await updateSchool(store, req, id));
        if (m === "DELETE" && id && !action) return json(await deleteSchool(store, req, id));
        if (m === "POST" && id && action === "retire-key") return json(await retireKey(store, req, id));
        break;

      // thanking the kitchen
      case "thanks":
        if (m === "GET" && !id) return json(await getThanks(store, q));
        if (m === "POST" && !id) return json(await sendThanks(store, req));
        break;

      // signing in
      case "auth":
        if (m === "POST" && id === "request") return json(await authRequest(store, req));
        if (m === "POST" && id === "verify") return await authVerify(store, req);
        if (m === "GET" && id === "me") return json(await authMe(store, req));
        if (m === "POST" && id === "logout") { await endSession(store, req); return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", req, 0) }); }
        break;

      // old staff key sign in
      case "session":
        if (m === "POST" && !id) return json(await authMe(store, req));
        break;

      // team members
      case "staff":
        if (m === "GET" && !id) return json(await getStaff(store, req, q));
        if (m === "POST" && !id) return json(await inviteStaff(store, req), 201);
        if (m === "POST" && id && action === "link") return json(await memberLink(store, req, id, q));
        if (m === "PATCH" && id === "me") updated();
        if (m === "DELETE" && id && !action) return json(await dropStaff(store, req, id, q));
        break;

      // student device setup
      case "pow":
        if (m === "GET" && !id) return json(await getPow(store, req, q));
        break;
      case "token":
        if (m === "POST" && !id) return await issueToken(store, req);
        break;
      case "profile":
        if (m === "GET" && !id) return json(await getProfile(store, req, q));
        if (m === "POST" && !id) return json(await setProfile(store, req));
        break;

      // menus
      case "menu":
        if (m === "GET" && !id) return json(await getMenu(store, q));
        if (m === "PUT" && !id) return json(await putMenu(store, req));
        break;

      // logo for emails
      case "logo.png": {
        const c = "#" + String(q.get("c") || "FF5A1F").replace(/[^0-9a-fA-F]/g, "").padEnd(6, "0").slice(0, 6);
        return new Response(logoPng(c), { headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=31536000, immutable" } });
      }

      // saved menus
      case "presets":
        if (m === "GET" && !id) return json(await listPresets(store, req, q));
        if (m === "POST" && !id) return json(await savePreset(store, req), 201);
        if (m === "DELETE" && id) return json(await deletePreset(store, req, id, q));
        break;

      // ratings
      case "votes":
        if (m === "GET" && !id) return json(await getMyVotes(store, req, q));
        if (m === "POST" && !id) return json(await castVote(store, req));
        if (m === "POST" && id === "hide") return json(await hideComment(store, req));
        break;

      // dashboard numbers
      case "insights":
        if (m === "GET" && !id) return json(await getInsights(store, req, q));
        break;
      // food thrown away
      case "waste":
        if (m === "PUT" && !id) return json(await putWaste(store, req));
        break;

      // suggestions
      case "ideas":
        if (m === "GET" && !id) return json(await listIdeas(store, req, q));
        if (m === "GET" && id === "similar") return json(await similarIdeas(store, q));
        if (m === "GET" && id === "dupes") return json(await dupeIdeas(store, req, q));
        if (m === "POST" && !id) return json(await addIdea(store, req), 201);
        if (m === "POST" && id && action === "vote") return json(await voteIdea(store, req, id));
        if (m === "POST" && id && action === "merge") return json(await mergeIdea(store, req, id));
        if (m === "PATCH" && id && !action) return json(await patchIdea(store, req, id));
        if (m === "DELETE" && id && !action) return json(await deleteIdea(store, req, id, q));
        break;

      // dish photos
      case "photos":
        if (m === "POST" && !id) return json(await uploadPhoto(store, req, q), 201);
        if (m === "GET" && id && action) return await getPhoto(store, id, action);
        break;

      // weekly reports
      case "reports":
        if (m === "GET" && !id) return json(await getReports(store, req, q));
        if (m === "POST" && id === "build") return json(await buildReportNow(store, req));
        if (m === "POST" && id === "send") updated();
        break;

      // change history
      case "audit":
        if (m === "GET" && !id) return json(await getAudit(store, req, q));
        break;
    }
    return json({ error: "Not found" }, 404);
  } catch (e) {
    if (e instanceof HttpError) {
      const headers = e.extra?.retryAfter ? { "Retry-After": String(e.extra.retryAfter) } : {};
      return json({ error: e.message, ...(e.extra?.code ? { code: e.extra.code } : {}) }, e.status, headers);
    }
    console.error(e);
    return json({ error: "Something went wrong on our side. Try again." }, 500);
  }
}

// change history
async function audit(store, schoolId, by, action) {
  const at = new Date().toISOString();
  await store.setJSON(`audit/${schoolId}/${at}-${randomId(4)}`, { at, by: by || "staff key", action });
}

// last 25 changes
async function getAudit(store, req, q) {
  const { school } = await requireStaff(store, req, q.get("school"), "admin");
  const keys = (await listKeys(store, `audit/${school.id}/`)).sort().reverse().slice(0, 25);
  return { entries: await getAll(store, keys) };
}

// school info for staff
const staffSchool = s => ({ ...publicSchool(s), enrollment: s.enrollment || 0, ...(s.sim_data ? { sim_data: true } : {}) });

// setting up new schools
export async function createSchool(store, { name, tz, email, color, id, grades, demo }) {
  name = str(name, 60);
  if (name.length < 2) fail(400, "School name must be at least 2 characters");
  tz = typeof tz === "string" && validTz(tz) ? tz : "America/Chicago";

  // pick a join code nobody has
  let code;
  for (let i = 0; i < 8 && !code; i++) {
    const c = randomCode(6);
    if (!(await store.get(`code/${c}`))) code = c;
  }
  if (!code) fail(500, "Couldn't make a join code. Try again.");

  id = id || randomId(12);
  const school = {
    id, name, code, link: await autoLink(store, name, id), tz, created_at: new Date().toISOString(),
    theme: { color: HEX.test(color || "") ? color.toUpperCase() : DEFAULT_COLOR }, grades: grades ? [...grades] : [...DEFAULT_GRADES], enrollment: 0,
    ...(demo ? { demo } : {}),
  };
  await store.setJSON(`school/${id}`, school);
  await Promise.all([
    store.setJSON(`code/${code}`, { school: id }),
    store.set(`name/${slug(name) || "school"}/${id}`, "1"),
    email ? addMember(store, id, email, "owner", "setup") : null,
  ]);
  return school;
}

// search for schools
async function findSchools(store, q) {
  if (q.has("code")) {
    const code = normCode(q.get("code"));
    if (code.length !== 6) fail(400, "Join codes are 6 characters");
    const ref = await store.get(`code/${code}`, { type: "json" });
    if (!ref) fail(404, "No school uses that code. Check it with your cafeteria.");
    return { school: publicSchool(await loadSchool(store, ref.school)) };
  }
  if (q.has("link")) return { school: publicSchool(await loadSchool(store, await schoolIdByLink(store, q.get("link")))) };
  const keys = await listKeys(store, "name/");
  if (q.get("all") === "1") {
    const all = keys.map(k => k.split("/")).sort(([, a], [, b]) => a.localeCompare(b)).slice(0, 60).map(([, , id]) => `school/${id}`);
    return { schools: (await getAll(store, all)).map(publicSchool) };
  }
  const term = slug(q.get("q"));
  if (term.length < 2) return { schools: [] };
  const ids = keys
    .map(k => k.split("/"))
    .filter(([, s]) => s.includes(term))
    .sort(([, a], [, b]) => (a.startsWith(term) ? 0 : 1) - (b.startsWith(term) ? 0 : 1) || a.localeCompare(b))
    .slice(0, 8)
    .map(([, , id]) => `school/${id}`);
  return { schools: (await getAll(store, ids)).map(publicSchool) };
}

// changing school settings
async function updateSchool(store, req, id) {
  const { school, user } = await requireStaff(store, req, id, "admin");
  const b = await body(req);
  let next = { ...school };
  const notes = [];

  if (b.name !== undefined) {
    const name = str(b.name, 60);
    if (name.length < 2) fail(400, "School name must be at least 2 characters");
    if (name !== school.name) {
      await Promise.all([store.delete(`name/${slug(school.name) || "school"}/${id}`), store.set(`name/${slug(name) || "school"}/${id}`, "1")]);
      next.name = name; notes.push("renamed the school");
    }
  }
  if (b.theme !== undefined) {
    const color = b.theme && b.theme.color;
    if (typeof color !== "string" || !HEX.test(color)) fail(400, "Pick a color like #1F7A4D");
    next.theme = { color: color.toUpperCase() }; notes.push("changed the school color");
  }
  if (b.grades !== undefined) {
    const g = GRADE_LIST.filter(x => Array.isArray(b.grades) && b.grades.includes(x));
    if (!g.length) fail(400, "Choose at least one grade");
    next.grades = g; notes.push("changed the grades served");
  }
  if (b.enrollment !== undefined) {
    const n = Math.round(Number(b.enrollment));
    if (!Number.isFinite(n) || n < 0 || n > 20000) fail(400, "Enrollment must be between 0 and 20,000");
    next.enrollment = n; notes.push("set enrollment");
  }
  if (b.tz !== undefined) {
    if (typeof b.tz !== "string" || !validTz(b.tz)) fail(400, "Unknown time zone");
    next.tz = b.tz; notes.push("changed the time zone");
  }
  // last, so a bad field above can't leave a claimed link behind
  if (b.link !== undefined) {
    next = await changeLink(store, next, b.link);
    if (next.link !== school.link) notes.push(`changed the school link to /s/${next.link}`);
  }
  await store.setJSON(`school/${id}`, next);
  if (notes.length) await audit(store, id, user.email, notes.join(", "));
  return { school: staffSchool(next) };
}

// turn off the old staff key
async function retireKey(store, req, id) {
  const { school, user } = await requireStaff(store, req, id, "owner");
  if (user.via !== "email") fail(400, "Sign in with your email first, then retire the old key.");
  if (school.admin_hash) {
    await store.delete(`admin/${school.admin_hash}`);
    await store.setJSON(`school/${id}`, { ...school, admin_hash: null });
    await audit(store, id, user.email, "retired the old staff key");
  }
  return { retired: true };
}

// wipe everything for a school
async function purgeSchool(store, school) {
  const members = await listMembers(store, school.id);
  const prefixes = ["day", "vote", "votecache", "thanks", "profile", "idea", "ideavote", "waste", "report", "audit", "photo", "staff", "preset"];
  const keys = (await Promise.all(prefixes.map(p => listKeys(store, `${p}/${school.id}/`)))).flat();
  keys.push(`code/${school.code}`, `name/${slug(school.name) || "school"}/${school.id}`, `school/${school.id}`, ...linkKeys(school));
  if (school.admin_hash) keys.push(`admin/${school.admin_hash}`);
  for (const mem of members) keys.push(`member/${mem.id}/${school.id}`);
  await deleteAll(store, keys);
}

// deleting a school
async function deleteSchool(store, req, id) {
  const { school, user } = await requireStaff(store, req, id, "owner");
  await purgeSchool(store, school);
  console.log(`school ${school.id} deleted by ${user.email || "staff key"}`);
  return { deleted: true };
}

// one time cleanup of the old demo schools
const MIGRATION = "migrate/no-demo-v1";
const migrated = new WeakSet();
// run the cleanup once
export async function ensureMigrated(store) {
  if (migrated.has(store)) return;
  if (await store.get(MIGRATION)) { await fixBoscoPhotos(store); await backfillLinks(store); migrated.add(store); return; }
  await store.setJSON(MIGRATION, { at: Date.now() });
  const schools = await getAll(store, await listKeys(store, "school/"));
  for (const school of schools.filter(x => x.demo)) {
    if (slug(school.name) === slug("Irvine High School")) {
      await store.setJSON(`school/${school.id}`, { ...school, demo: undefined });
      await fillIrvineMenu(store, school);
    } else await purgeSchool(store, school);
  }
  await fixBoscoPhotos(store);
  await backfillLinks(store);
  migrated.add(store);
}

// fix the bosco stick photos
const BOSCO_PHOTOS = { "pizza bosco sticks": "/samples/pizza-bosco-sticks.jpg", "cheesy bosco sticks": "/samples/cheesy-bosco-sticks.jpg" };
async function fixBoscoPhotos(store) {
  if (await store.get("migrate/bosco-photos-v1")) return;
  await store.setJSON("migrate/bosco-photos-v1", { at: Date.now() });
  for (const school of await getAll(store, await listKeys(store, "school/"))) {
    if (slug(school.name) !== slug("Irvine High School")) continue;
    for (const day of await getAll(store, await listKeys(store, `day/${school.id}/`))) {
      let changed = false;
      for (const m of MEALS) for (const it of day[m] || []) {
        const want = BOSCO_PHOTOS[String(it.name).trim().toLowerCase()];
        if (want && it.photo === "/samples/cheesy-pull-aparts.jpg") { it.photo = want; changed = true; }
      }
      if (changed) await store.setJSON(`day/${school.id}/${day.date}`, day);
    }
  }
}

// fill in irvine's menu for days nobody saved
export async function fillIrvineMenu(store, school, back = 14, ahead = 56) {
  const today = todayIn(school.tz);
  for (let n = -back; n <= ahead; n++) {
    const date = addDays(today, n), dow = new Date(date + "T00:00:00Z").getUTCDay();
    if (dow === 0 || dow === 6 || await store.get(`day/${school.id}/${date}`)) continue;
    const plan = IRVINE_PLAN[dow - 1];
    const day = { date };
    for (const meal of MEALS) day[meal] = (plan[meal] || []).map((it, i) => ({ ...it, id: sha(`${date}:${meal}:${i}`).slice(0, 10) }));
    await store.setJSON(`day/${school.id}/${date}`, cleanDay(day, school.id));
  }
}

// dev links point back to localhost
const originOf = req => (!globalThis.__LL_DEV && process.env.SITE_URL) || new URL(req.url).origin;

// start a session after signing in
async function signedIn(store, req, email, schools, created = null) {
  const mine = await schoolsFor(store, email, schools);
  const session = await startSession(store, email, schools);
  return json({
    email,
    schools: mine.map(({ school, role }) => ({ school: staffSchool(school), role })),
    created: created ? staffSchool(created) : null,
  }, 200, { "Set-Cookie": sessionCookie(session, req) });
}

// build a sign in link
const loginLink = async (store, req, data, ttl) => `${originOf(req)}/?login=${await createMagic(store, data, ttl)}`;

// send the link, or show it in dev
async function deliver(to, msg, link) {
  if (mailConfigured()) { await sendMail({ to, ...msg }); return {}; }
  if (globalThis.__LL_DEV) { console.log(`\n--- email to ${to} ---\n${msg.subject}\n${link}\n--- end email ---\n`); return { dev_link: link }; }
  fail(503, "Sign-in emails aren't set up on this site yet.");
}

// asking for a sign in link
async function authRequest(store, req) {
  const secret = await getSecret(store);
  const b = await body(req);
  const email = normEmail(b.email);
  if (!validEmail(email)) fail(400, "That doesn't look like an email address.");
  await limit(store, `reqip/${ipHash(secret, clientIp(req))}`, 30, 3600, "sign-in emails from this network");
  await limit(store, `reqmail/${sha(email).slice(0, 16)}`, 5, 900, "sign-in emails for that address");
  if (b.mode === "create") {
    const name = str(b.name, 60);
    if (name.length < 2) fail(400, "School name must be at least 2 characters");
    const data = {
      email, purpose: "create", name,
      color: HEX.test(b.color || "") ? b.color.toUpperCase() : DEFAULT_COLOR,
      tz: typeof b.tz === "string" && validTz(b.tz) ? b.tz : "America/Chicago",
    };
    const link = await loginLink(store, req, data);
    return { sent: true, ...(await deliver(email, magicLinkEmail({ link, purpose: "create", schoolName: name, color: data.color }), link)) };
  }
  // say so if email isn't set up
  if (!mailConfigured() && !globalThis.__LL_DEV) fail(503, "Sign-in emails aren't set up on this site yet.");
  const mine = await membershipsFor(store, email);
  if (mine.length) {
    const link = await loginLink(store, req, { email, purpose: "login" });
    return { sent: true, ...(await deliver(email, magicLinkEmail({ link, purpose: "login", color: mine[0].school.theme?.color }), link)) };
  }
  fail(404, "No school has that email on its team. Check the spelling, ask your admin to add you, or use the New school tab to start one.");
}

// using a link
async function authVerify(store, req) {
  const secret = await getSecret(store);
  await limit(store, `verify/${ipHash(secret, clientIp(req))}`, 60, 3600, "attempts");
  const b = await body(req);
  const row = await consumeMagic(store, b.token);
  let created = null;
  if (row.purpose === "create") {
    created = await createSchool(store, { name: row.name, email: row.email, color: row.color, tz: row.tz });
    await audit(store, created.id, row.email, "created the school");
  } else if (row.purpose !== "login") fail(400, "That sign-in link isn't valid. Ask for a new one.");
  const members = await membershipsFor(store, row.email);
  if (!members.length) fail(400, "You're not on a school's team anymore. Ask your admin to add you again.");
  await markJoined(store, row.email);
  return signedIn(store, req, row.email, null, created);
}

// who am i
async function authMe(store, req) {
  const who = await whoAmI(store, req);
  if (!who) fail(401, "Please sign in.");
  return { email: who.email, via: who.via, schools: who.schools.map(({ school, role }) => ({ school: staffSchool(school), role })) };
}

// list the team
async function getStaff(store, req, q) {
  const { school, user } = await requireStaff(store, req, q.get("school"), "admin");
  const members = await listMembers(store, school.id);
  const me = user.email ? emailHash(user.email) : "";
  // ready = signed in at least once
  return { members: members.map(m => ({ id: m.id, email: m.email, role: m.role, added_at: m.added_at, ready: !!m.joined_at, me: m.id === me })), legacy_key: !!school.admin_hash, me_role: user.role };
}

// email if we can, don't fail if not
async function tryEmail(to, msg) {
  if (!mailConfigured()) return false;
  try { await sendMail({ to, ...msg }); return true; }
  catch (e) { console.error("invite email failed", e.message); return false; }
}

// inviting someone
async function inviteStaff(store, req) {
  const b = await body(req);
  const { school, user } = await requireStaff(store, req, b.school, "admin");
  const email = normEmail(b.email);
  if (!validEmail(email)) fail(400, "That doesn't look like an email address.");
  const role = ROLES.includes(b.role) ? b.role : "admin";
  if (roleRank(role) > roleRank(user.role)) fail(403, "You can't give someone a higher role than your own.");
  // adding someone who's already here changes their role, so owners are protected the same way as when removing
  const now = await store.get(`staff/${school.id}/${emailHash(email)}`, { type: "json" });
  if (now?.role === "owner" && role !== "owner") {
    if (user.role !== "owner") fail(403, "Only an owner can change another owner's role.");
    if ((await listMembers(store, school.id)).filter(m => m.role === "owner").length <= 1) fail(400, "A school needs at least one owner.");
  }
  const mem = await addMember(store, school.id, email, role, user.email);
  await audit(store, school.id, user.email, `added ${email} as ${role}`);
  // invite is a week long link
  const link = await loginLink(store, req, { email, purpose: "login" }, INVITE_TTL);
  const emailed = await tryEmail(email, inviteEmail({ link, schoolName: school.name, role, by: user.email || "Your school's admin", color: school.theme?.color }));
  return { member: { id: mem.id, email, role, ready: !!mem.joined_at }, link, emailed };
}

// new link for a teammate
async function memberLink(store, req, eh, q) {
  const { school, user } = await requireStaff(store, req, q.get("school"), "admin");
  if (!/^[a-f0-9]{20}$/.test(eh)) fail(404, "That person isn't on your team.");
  const target = await store.get(`staff/${school.id}/${eh}`, { type: "json" });
  if (!target) fail(404, "That person isn't on your team.");
  if (roleRank(roleOf(target)) > roleRank(user.role)) fail(403, "You can't reset someone with a higher role.");
  const link = await loginLink(store, req, { email: target.email, purpose: "login" }, INVITE_TTL);
  await audit(store, school.id, user.email, `made a sign-in link for ${target.email}`);
  const emailed = await tryEmail(target.email, inviteEmail({ link, schoolName: school.name, role: roleOf(target), by: user.email || "Your school's admin", color: school.theme?.color }));
  return { email: target.email, link, emailed };
}

// removing someone
async function dropStaff(store, req, eh, q) {
  const { school, user } = await requireStaff(store, req, q.get("school"), "admin");
  const target = await store.get(`staff/${school.id}/${eh}`, { type: "json" });
  if (!target) fail(404, "That person isn't on your team.");
  if (roleRank(roleOf(target)) > roleRank(user.role)) fail(403, "You can't remove someone with a higher role.");
  if (target.role === "owner") {
    const owners = (await listMembers(store, school.id)).filter(m => m.role === "owner");
    if (owners.length <= 1) fail(400, "A school needs at least one owner.");
  }
  await removeMember(store, school.id, eh);
  await audit(store, school.id, user.email, `removed ${target.email}`);
  return { removed: true };
}

// student device setup: puzzle, token, grade
async function getPow(store, req, q) {
  const school = await loadSchool(store, q.get("school"));
  const secret = await getSecret(store);
  await limit(store, `powip/${ipHash(secret, clientIp(req))}`, 8000, 3600, "requests");
  return { challenge: makeChallenge(secret, school.id), bits: POW_BITS };
}

// hand out a device token
async function issueToken(store, req) {
  const b = await body(req);
  const school = await loadSchool(store, b.school);
  const secret = await getSecret(store);
  // the cookie wins, so clearing the page's saved data doesn't make this a new device
  const voter = readDeviceCookie(secret, readCookie(req, DEVICE_COOKIE)) || b.voter_id || "";
  if (!VOTER.test(voter)) fail(400, "Invalid device id");
  if (!checkChallenge(secret, b.challenge, school.id)) fail(400, "That check expired. Reload and try again.");
  if (!powSolved(b.challenge, b.nonce)) fail(400, "That check wasn't solved correctly.");
  const spent = `used/${sha(b.challenge).slice(0, 32)}`;
  if (await store.get(spent)) fail(400, "That check was already used. Reload and try again.");
  // whole schools share an ip, so these limits are big
  await limit(store, `tokip/${ipHash(secret, clientIp(req))}`, 5000, 3600, "new devices from this network");
  await limit(store, `toksch/${school.id}`, 8000, 3600, "new devices for this school");
  await store.set(spent, "1");
  return json({ token: makeVoterToken(secret, school.id, voter), voter_id: voter }, 201, { "Set-Cookie": makeDeviceCookie(secret, voter, req) });
}

// who is rating, from the token
async function voterFrom(store, req, schoolId, { optional = false } = {}) {
  const secret = await getSecret(store);
  const v = readVoterToken(secret, req.headers.get("x-ll-token") || "", schoolId);
  if (!v && !optional) fail(401, "This device needs to be verified again.", { code: "token" });
  return v;
}

// student grade
async function getProfile(store, req, q) {
  const school = await loadSchool(store, q.get("school"));
  const voter = await voterFrom(store, req, school.id);
  const p = await store.get(`profile/${school.id}/${voter}`, { type: "json" });
  return { grade: p?.grade || "" };
}

// save a grade
async function setProfile(store, req) {
  const b = await body(req);
  const school = await loadSchool(store, b.school);
  const voter = await voterFrom(store, req, school.id);
  await limit(store, `profile/${voter}`, 30, 3600, "profile changes");
  const grade = b.grade === "" || b.grade == null ? "" : String(b.grade);
  if (grade && grade !== "other" && !(school.grades || DEFAULT_GRADES).includes(grade)) fail(400, "That grade isn't offered at this school.");
  if (grade) await store.setJSON(`profile/${school.id}/${voter}`, { grade, updated_at: new Date().toISOString() });
  else await store.delete(`profile/${school.id}/${voter}`);
  const today = todayIn(school.tz);
  // update still open ratings too
  const dates = eachDate(addDays(today, -(RATE_DAYS - 1)), today);
  const keys = (await Promise.all(dates.map(d => listKeys(store, `vote/${school.id}/${d}/${voter}/`)))).flat();
  const rows = await getAll(store, keys);
  await Promise.all(rows.map(r => store.setJSON(`vote/${school.id}/${r.date}/${voter}/${r.item_id}`, { ...r, grade })));
  return { grade };
}

// nutrition number or null
const nutrient = (v, max) => {
  if (v === "" || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n * 10) / 10 : null;
};

// clean up one dish
function cleanItem(raw, schoolId) {
  if (!raw || typeof raw !== "object") fail(400, "Invalid dish");
  const id = ID.test(raw.id || "") ? raw.id : randomId(10);
  const name = str(raw.name, 80);
  if (!name) fail(400, "Every dish needs a name");
  const allergens = pick(raw.allergens, ALLERGENS);
  const cuisine = CUISINES.includes(raw.cuisine) ? raw.cuisine : "";
  const cal = Number(raw.calories);
  // uploaded photo or one of ours
  const photo = typeof raw.photo === "string" && (new RegExp(`^/api/photos/${schoolId}/[a-z0-9]{6,24}$`).test(raw.photo) || /^\/samples\/[a-z0-9-]{1,60}\.jpg$/.test(raw.photo)) ? raw.photo : "";
  return {
    id, name,
    desc: str(raw.desc, 200),
    ingredients: text(raw.ingredients, 800),
    allergens,
    allergens_other: str(raw.allergens_other, 100),
    may: pick(raw.may, ALLERGENS).filter(a => !allergens.includes(a)),
    may_other: str(raw.may_other, 100),
    diet: pick(raw.diet, DIETS),
    cuisine,
    cuisine_other: cuisine === "other" ? str(raw.cuisine_other, 40) : "",
    calories: Number.isFinite(cal) && cal > 0 && cal <= 5000 ? Math.round(cal) : null,
    protein: nutrient(raw.protein, 500), fat: nutrient(raw.fat, 500), sat_fat: nutrient(raw.sat_fat, 300),
    carbs: nutrient(raw.carbs, 1000), fiber: nutrient(raw.fiber, 200), sodium: nutrient(raw.sodium, 10000),
    photo,
    reply: cleanProfanity(str(raw.reply, NOTE_MAX)), // note to students
  };
}

// clean up one day
function cleanDay(raw, schoolId) {
  if (!raw || !validDate(raw.date)) fail(400, "Each day needs a valid date");
  const day = { date: raw.date };
  const seen = new Set();
  for (const meal of MEALS) {
    const items = Array.isArray(raw[meal]) ? raw[meal] : [];
    if (items.length > 25) fail(400, "Up to 25 dishes per meal");
    day[meal] = items.map(i => cleanItem(i, schoolId)).map(i => {
      while (seen.has(i.id)) i.id = randomId(10);
      seen.add(i.id);
      return i;
    });
  }
  return day;
}

// read the menu
async function getMenu(store, q) {
  const school = await loadSchool(store, q.get("school"));
  const { from, to } = range(q, 62);
  const dates = eachDate(from, to);
  const days = await Promise.all(dates.map(d => store.get(`day/${school.id}/${d}`, { type: "json" })));
  const today = todayIn(school.tz);
  const out = {};
  days.forEach(d => { if (d) out[d.date] = normDay(d); });
  return { days: out, today };
}

// save the menu
async function putMenu(store, req) {
  const b = await body(req);
  const { school, user } = await requireStaff(store, req, b.school, "admin");
  if (!Array.isArray(b.days) || !b.days.length || b.days.length > 40) fail(400, "Send 1–40 days");
  const days = b.days.map(d => cleanDay(d, school.id));
  await Promise.all(days.map(d =>
    MEALS.some(m => d[m].length)
      ? store.setJSON(`day/${school.id}/${d.date}`, d)
      : store.delete(`day/${school.id}/${d.date}`)));
  const out = {};
  days.forEach(d => { out[d.date] = d; });
  if (days.length <= 5) await audit(store, school.id, user.email, `edited the menu for ${days.map(d => d.date).join(", ")}`);
  else await audit(store, school.id, user.email, `loaded ${days.length} days of menu`);
  return { days: out };
}

// presets: one dish, a day or a week
const PRESET_KINDS = ["item", "day", "week"];
const PRESET_MAX = 60;
const stripId = i => ({ ...i, id: "" });
// clean up a preset
function cleanPreset(raw, schoolId) {
  const kind = raw.kind;
  if (!PRESET_KINDS.includes(kind)) fail(400, "Presets are for a dish, a day or a week.");
  const asDay = d => {
    const day = cleanDay({ date: "2000-01-03", ...Object.fromEntries(MEALS.map(m => [m, (Array.isArray(d?.[m]) ? d[m] : []).map(stripId)])) }, schoolId);
    delete day.date;
    for (const m of MEALS) day[m] = day[m].map(({ id, reply, ...rest }) => rest);
    return day;
  };
  if (kind === "item") { const { id, reply, ...it } = cleanItem(stripId(raw.data), schoolId); return { kind, data: it }; }
  if (kind === "day") return { kind, data: asDay(raw.data) };
  const days = Array.isArray(raw.data?.days) ? raw.data.days.slice(0, 5) : [];
  if (!days.length) fail(400, "That week has no days in it.");
  return { kind, data: { days: days.map(asDay) } };
}

// list presets
async function listPresets(store, req, q) {
  const { school } = await requireStaff(store, req, q.get("school"), "admin");
  const rows = await getAll(store, await listKeys(store, `preset/${school.id}/`));
  return { presets: rows.sort((a, b) => b.created_at.localeCompare(a.created_at)) };
}

// save a preset
async function savePreset(store, req) {
  const b = await body(req);
  const { school, user } = await requireStaff(store, req, b.school, "admin");
  const name = str(b.name, 50);
  if (name.length < 2) fail(400, "Give the preset a name.");
  const keys = await listKeys(store, `preset/${school.id}/`);
  if (keys.length >= PRESET_MAX) fail(400, `You can keep up to ${PRESET_MAX} presets. Delete one first.`);
  const id = randomId(10);
  const row = { id, name, ...cleanPreset(b, school.id), created_by: user.email, created_at: new Date().toISOString() };
  await store.setJSON(`preset/${school.id}/${id}`, row);
  await audit(store, school.id, user.email, `saved the ${row.kind} preset “${name}”`);
  return { preset: row };
}

// delete a preset
async function deletePreset(store, req, id, q) {
  const { school, user } = await requireStaff(store, req, q.get("school"), "admin");
  if (!ID.test(id)) fail(404, "That preset is gone.");
  const row = await store.get(`preset/${school.id}/${id}`, { type: "json" });
  if (!row) fail(404, "That preset is gone.");
  await store.delete(`preset/${school.id}/${id}`);
  await audit(store, school.id, user.email, `deleted the preset “${row.name}”`);
  return { deleted: true };
}

// a student's own ratings
async function getMyVotes(store, req, q) {
  const school = await loadSchool(store, q.get("school"));
  const voter = await voterFrom(store, req, school.id);
  const { from, to } = range(q, 14);
  const keys = (await Promise.all(eachDate(from, to).map(d => listKeys(store, `vote/${school.id}/${d}/${voter}/`)))).flat();
  const rows = await getAll(store, keys);
  return { votes: rows.map(({ voter_id, hidden, kitchen_reply, ...row }) => row), today: todayIn(school.tz) };
}

// rating a dish. one rating per dish per device, rating it again changes it
async function castVote(store, req) {
  const b = await body(req);
  const school = await loadSchool(store, b.school);
  const voter = await voterFrom(store, req, school.id);
  const secret = await getSecret(store);
  if (!RATINGS.includes(b.vote)) fail(400, "Vote must be good, mid, or bad");
  if (!ID.test(b.item_id || "")) fail(400, "Invalid dish id");

  const today = todayIn(school.tz);
  if (!validDate(b.date)) fail(400, "Invalid date");
  // can't rate early or after a week
  if (b.date > today) fail(403, "You can rate this after it's served.");
  if (b.date < addDays(today, -(RATE_DAYS - 1))) fail(403, `Rating closed. Dishes can be rated for ${RATE_DAYS} days after they're served.`);

  await limit(store, `vote/${voter}`, 150, 3600, "ratings from this phone");
  await limit(store, `voteip/${ipHash(secret, clientIp(req))}`, 40000, 3600, "ratings from this network");

  const day = normDay(await store.get(`day/${school.id}/${b.date}`, { type: "json" }));
  const meal = day && MEALS.find(ml => day[ml].some(i => i.id === b.item_id));
  if (!meal) fail(404, "That dish isn't on the menu for that day.");

  const [profile, prev] = await Promise.all([
    store.get(`profile/${school.id}/${voter}`, { type: "json" }),
    store.get(`vote/${school.id}/${b.date}/${voter}/${b.item_id}`, { type: "json" }),
  ]);
  const comment = cleanProfanity(text(b.comment, COMMENT_MAX));
  const row = {
    voter_id: voter, date: b.date, meal, item_id: b.item_id, vote: b.vote, comment,
    updated_at: new Date().toISOString(), grade: profile?.grade || "",
    // hidden comments stay hidden unless rewritten
    hidden: !!prev && prev.comment === comment && !!prev.hidden,
  };
  await store.setJSON(`vote/${school.id}/${b.date}/${voter}/${b.item_id}`, row);
  const { voter_id, hidden, ...out } = row;
  return out;
}

// thank-yous: one per device per day, only ever shown as a count
async function countThanks(store, school, from, to) {
  const days = await Promise.all(eachDate(from, to).map(d => listKeys(store, `thanks/${school.id}/${d}/`)));
  return days.reduce((n, keys) => n + keys.length, 0);
}
const weekThanks = (store, school, today) => countThanks(store, school, addDays(today, -6), today);
async function getThanks(store, q) {
  const school = await loadSchool(store, q.get("school")), today = todayIn(school.tz);
  return { count: await weekThanks(store, school, today), today };
}
async function sendThanks(store, req) {
  const b = await body(req);
  const school = await loadSchool(store, b.school);
  const voter = await voterFrom(store, req, school.id);
  await limit(store, `thanks/${voter}`, 30, 3600, "thank-yous from this phone");
  const today = todayIn(school.tz);
  const { modified } = await store.setJSON(`thanks/${school.id}/${today}/${voter}`, 1, { onlyIfNew: true });
  return { count: await weekThanks(store, school, today), today, counted: modified };
}

// hide or unhide a comment
async function hideComment(store, req) {
  const b = await body(req);
  const { school, user } = await requireStaff(store, req, b.school, "admin");
  if (!validDate(b.date) || !ID.test(b.item_id || "") || typeof b.cid !== "string") fail(400, "Invalid comment");
  const keys = (await listKeys(store, `vote/${school.id}/${b.date}/`)).filter(k => k.endsWith("/" + b.item_id));
  for (const row of await getAll(store, keys)) {
    if (commentId(school, row) !== b.cid) continue;
    const hide = b.hidden !== false;
    await store.setJSON(`vote/${school.id}/${row.date}/${row.voter_id}/${row.item_id}`, { ...row, hidden: hide });
    await store.delete(`votecache/${school.id}/${b.date}`);
    await audit(store, school.id, user.email, `${hide ? "hid" : "unhid"} a comment on ${b.date}`);
    return { hidden: hide };
  }
  fail(404, "That comment is gone.");
}

// staff get a different id for every comment, so two comments can't be traced to one student
const commentId = (school, v) => sha([school.id, v.voter_id, v.date, v.item_id].join("|")).slice(0, 16);

// short version of a vote. `who` is only for counting and never leaves the server
const compact = (school, v) => ({
  cid: commentId(school, v), date: v.date, item_id: v.item_id, vote: v.vote, comment: v.comment || "", updated_at: v.updated_at,
  who: sha(school.id + v.voter_id).slice(0, 12), grade: v.grade || "", hidden: !!v.hidden,
});

// votes for one day
async function ratingRows(store, school, date, closed) {
  const cacheKey = `votecache/${school.id}/${date}`;
  if (closed) {
    const cached = await store.get(cacheKey, { type: "json" });
    if (cached && (!cached.length || cached[0].cid)) return cached; // older copies have no comment ids
  }
  const rows = (await getAll(store, await listKeys(store, `vote/${school.id}/${date}/`))).map(v => compact(school, v));
  if (closed) await store.setJSON(cacheKey, rows);
  return rows;
}

// dashboard numbers for a date range
export async function loadStats(store, school, from, to) {
  const today = todayIn(school.tz);
  const inRange = k => { const d = k.split("/")[2]; return d >= from && d <= to; };
  const [dayKeys, wasteKeys] = await Promise.all([listKeys(store, `day/${school.id}/`), listKeys(store, `waste/${school.id}/`)]);
  const [dayList, waste] = await Promise.all([getAll(store, dayKeys.filter(inRange)), getAll(store, wasteKeys.filter(inRange))]);
  const days = {};
  dayList.forEach(d => { days[d.date] = normDay(d); });
  const closedBefore = addDays(today, -(RATE_DAYS - 1));
  const dates = Object.keys(days), votes = [];
  for (let i = 0; i < dates.length; i += BATCH) {
    const chunk = await Promise.all(dates.slice(i, i + BATCH).map(d => ratingRows(store, school, d, d < closedBefore)));
    chunk.forEach(rows => votes.push(...rows));
  }
  const stats = computeInsights({ days, votes, waste, enrollment: school.enrollment || 0, today });
  return { stats, waste };
}

// dashboard endpoint
async function getInsights(store, req, q) {
  const { school } = await requireStaff(store, req, q.get("school"), "admin");
  const { from, to } = range(q, 400);
  // the same number of days just before, to compare with
  const span = daysBetween(from, to) + 1;
  const [{ stats, waste }, before, thanks, thanksBefore] = await Promise.all([
    loadStats(store, school, from, to),
    span <= 62 ? loadStats(store, school, addDays(from, -span), addDays(from, -1)) : null,
    countThanks(store, school, from, to),
    span <= 62 ? countThanks(store, school, addDays(from, -span), addDays(from, -1)) : null,
  ]);
  const ideas = (await ideaList(store, school, null)).slice(0, 5);
  const wasteLog = waste.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 14).map(({ date, pounds, note }) => ({ date, pounds, note: note || "" }));
  return { today: todayIn(school.tz), from, to, stats, prev: before ? pastSummary(before.stats) : null, thanks: { count: thanks, before: thanksBefore }, ideas, waste_log: wasteLog, school: staffSchool(school) };
}

// log food thrown away
async function putWaste(store, req) {
  const b = await body(req);
  const { school, user } = await requireStaff(store, req, b.school, "admin");
  if (!validDate(b.date)) fail(400, "Invalid date");
  if (b.date > todayIn(school.tz)) fail(400, "You can log waste for today or earlier.");
  const pounds = Math.round(Number(b.pounds) * 10) / 10;
  if (!Number.isFinite(pounds) || pounds < 0 || pounds > 5000) fail(400, "Pounds must be between 0 and 5,000");
  const row = { date: b.date, pounds, note: str(b.note, 140), by: user.email, updated_at: new Date().toISOString() };
  await store.setJSON(`waste/${school.id}/${b.date}`, row);
  return { waste: { date: row.date, pounds: row.pounds, note: row.note } };
}

// suggestions
const ideaSim = (q, idea) => Math.max(similarity(q, idea.text), ...(idea.aliases || []).map(a => similarity(q, a)));

// all ideas with vote counts
async function ideaList(store, school, voter) {
  const [ideaKeys, voteKeys] = await Promise.all([listKeys(store, `idea/${school.id}/`), listKeys(store, `ideavote/${school.id}/`)]);
  const counts = {}, mine = new Set();
  for (const k of voteKeys) {
    const [, , ideaId, who] = k.split("/");
    counts[ideaId] = (counts[ideaId] || 0) + 1;
    if (voter && who === voter) mine.add(ideaId);
  }
  const me = voter ? sha(school.id + voter) : "";
  const ideas = (await getAll(store, ideaKeys)).map(i => ({
    id: i.id, text: i.text, created_at: i.created_at.slice(0, 10), aliases: i.aliases || [],
    status: i.status || "new", served_on: i.served_on || "",
    count: counts[i.id] || 0, voted: mine.has(i.id), own: !!me && i.by === me,
  }));
  ideas.sort((a, b) => b.count - a.count || b.created_at.localeCompare(a.created_at));
  return ideas;
}

// link ideas to the dish on the menu
async function attachDishes(store, school, ideas) {
  const dates = [...new Set(ideas.filter(i => i.status === "on_menu" && i.served_on).map(i => i.served_on))];
  if (!dates.length) return ideas;
  const days = Object.fromEntries((await Promise.all(dates.map(async d => [d, normDay(await store.get(`day/${school.id}/${d}`, { type: "json" }))]))));
  for (const i of ideas) {
    const day = days[i.served_on];
    if (i.status !== "on_menu" || !day) continue;
    const best = MEALS.flatMap(ml => day[ml]).map(it => ({ it, s: ideaSim(it.name, i) })).sort((a, b) => b.s - a.s)[0];
    if (best && best.s >= 0.6) i.dish = { date: day.date, item_id: best.it.id, name: best.it.name };
  }
  return ideas;
}

// list ideas
async function listIdeas(store, req, q) {
  const school = await loadSchool(store, q.get("school"));
  const voter = await voterFrom(store, req, school.id, { optional: true });
  const ideas = await attachDishes(store, school, await ideaList(store, school, voter));
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
  return { ideas: ideas.map(i => ({ ...i, fresh: i.created_at >= weekAgo })) };
}

// did you mean
async function similarIdeas(store, q) {
  const school = await loadSchool(store, q.get("school"));
  const query = str(q.get("q"), IDEA_MAX);
  if (query.length < 3) return { matches: [] };
  const ideas = await ideaList(store, school, null);
  const matches = ideas
    .map(i => ({ idea: i, score: ideaSim(query, i) }))
    .filter(x => x.score >= 0.6)
    .sort((a, b) => b.score - a.score || b.idea.count - a.idea.count)
    .slice(0, 3)
    .map(({ idea, score }) => ({ id: idea.id, text: idea.text, count: idea.count, score, same: score >= SAME }));
  return { matches };
}

// ideas that look the same
async function dupeIdeas(store, req, q) {
  const { school } = await requireStaff(store, req, q.get("school"), "admin");
  const ideas = (await ideaList(store, school, null)).slice(0, 150);
  const pairs = [];
  for (let i = 0; i < ideas.length; i++) {
    for (let j = i + 1; j < ideas.length; j++) {
      const score = Math.max(ideaSim(ideas[i].text, ideas[j]), ideaSim(ideas[j].text, ideas[i]));
      if (score >= 0.6) pairs.push({ a: ideas[i].id, b: ideas[j].id, score });
    }
  }
  pairs.sort((x, y) => y.score - x.score);
  return { pairs: pairs.slice(0, 20) };
}

// new idea
async function addIdea(store, req) {
  const b = await body(req);
  const school = await loadSchool(store, b.school);
  const voter = await voterFrom(store, req, school.id);
  const secret = await getSecret(store);
  await limit(store, `idea/${voter}`, 6, 86400, "suggestions today");
  await limit(store, `ideaip/${ipHash(secret, clientIp(req))}`, 4000, 3600, "suggestions from this network");

  const raw = str(b.text, IDEA_MAX);
  if (raw.length < 2) fail(400, "Write a little more about your idea");
  const t = tidyText(cleanProfanity(raw));
  const existing = await ideaList(store, school, voter);
  const dup = existing.map(i => ({ i, s: ideaSim(t, i) })).filter(x => x.s >= 0.9).sort((a, b) => b.s - a.s)[0];
  if (dup) {
    // same idea already there, count it as a vote
    if (!dup.i.voted) await store.set(`ideavote/${school.id}/${dup.i.id}/${voter}`, "1");
    return { merged: true, idea: { ...dup.i, voted: true, count: dup.i.count + (dup.i.voted ? 0 : 1) } };
  }
  const idea = { id: randomId(10), text: t, created_at: new Date().toISOString(), by: sha(school.id + voter), status: "new" };
  await store.setJSON(`idea/${school.id}/${idea.id}`, idea);
  await store.set(`ideavote/${school.id}/${idea.id}/${voter}`, "1");
  return { merged: false, idea: { id: idea.id, text: idea.text, created_at: idea.created_at, status: "new", served_on: "", count: 1, voted: true, own: true, fresh: true } };
}

// upvote an idea
async function voteIdea(store, req, ideaId) {
  const b = await body(req);
  const school = await loadSchool(store, b.school);
  const voter = await voterFrom(store, req, school.id);
  if (!ID.test(ideaId)) fail(400, "Invalid idea id");
  await limit(store, `ideavote/${voter}`, 120, 86400, "votes today");
  if (!(await store.get(`idea/${school.id}/${ideaId}`))) fail(404, "That idea was removed");
  const key = `ideavote/${school.id}/${ideaId}/${voter}`;
  if (b.on) await store.set(key, "1"); else await store.delete(key);
  const count = (await listKeys(store, `ideavote/${school.id}/${ideaId}/`)).length;
  return { id: ideaId, voted: !!b.on, count };
}

// staff change an idea's status
async function patchIdea(store, req, ideaId) {
  const b = await body(req);
  const { school, user } = await requireStaff(store, req, b.school, "admin");
  if (!ID.test(ideaId)) fail(400, "Invalid idea id");
  const idea = await store.get(`idea/${school.id}/${ideaId}`, { type: "json" });
  if (!idea) fail(404, "That idea was removed");
  if (b.status !== undefined) {
    if (!IDEA_STATUSES.includes(b.status)) fail(400, "Unknown status");
    idea.status = b.status;
  }
  if (b.served_on !== undefined) {
    if (b.served_on && !validDate(b.served_on)) fail(400, "Invalid date");
    idea.served_on = b.served_on || "";
  }
  if (idea.status !== "on_menu") idea.served_on = idea.served_on || "";
  await store.setJSON(`idea/${school.id}/${ideaId}`, idea);
  await audit(store, school.id, user.email, `marked a suggestion "${idea.text}" as ${idea.status}`);
  return { id: ideaId, status: idea.status, served_on: idea.served_on || "" };
}

// merge two ideas
async function mergeIdea(store, req, fromId) {
  const b = await body(req);
  const { school, user } = await requireStaff(store, req, b.school, "admin");
  const intoId = b.into;
  if (!ID.test(fromId) || !ID.test(intoId || "") || fromId === intoId) fail(400, "Pick two different suggestions");
  const [from, into] = await Promise.all([store.get(`idea/${school.id}/${fromId}`, { type: "json" }), store.get(`idea/${school.id}/${intoId}`, { type: "json" })]);
  if (!from || !into) fail(404, "One of those suggestions was removed");
  const voteKeys = await listKeys(store, `ideavote/${school.id}/${fromId}/`);
  await Promise.all(voteKeys.map(k => store.set(`ideavote/${school.id}/${intoId}/${k.split("/")[3]}`, "1")));
  into.aliases = [...new Set([...(into.aliases || []), from.text, ...(from.aliases || [])])].slice(0, 20);
  await store.setJSON(`idea/${school.id}/${intoId}`, into);
  await deleteAll(store, [`idea/${school.id}/${fromId}`, ...voteKeys]);
  await audit(store, school.id, user.email, `merged "${from.text}" into "${into.text}"`);
  const count = (await listKeys(store, `ideavote/${school.id}/${intoId}/`)).length;
  return { merged: intoId, count };
}

// delete an idea
async function deleteIdea(store, req, ideaId, q) {
  const { school, user } = await requireStaff(store, req, q.get("school"), "admin");
  if (!ID.test(ideaId)) fail(400, "Invalid idea id");
  const keys = [`idea/${school.id}/${ideaId}`, ...(await listKeys(store, `ideavote/${school.id}/${ideaId}/`))];
  await deleteAll(store, keys);
  await audit(store, school.id, user.email, "removed a suggestion");
  return { deleted: true };
}

// dish photos
async function uploadPhoto(store, req, q) {
  const { school } = await requireStaff(store, req, q.get("school"), "admin");
  const type = (req.headers.get("content-type") || "").split(";")[0].trim();
  if (!PHOTO_TYPES.includes(type)) fail(415, "Photos must be JPEG, PNG, or WebP");
  const data = await req.arrayBuffer();
  if (!data.byteLength) fail(400, "Empty photo");
  if (data.byteLength > PHOTO_MAX) fail(413, "Photo is too large (max 3 MB)");
  const id = randomId(16);
  await store.set(`photo/${school.id}/${id}`, data, { metadata: { type } });
  return { url: `/api/photos/${school.id}/${id}` };
}

// serve a photo
async function getPhoto(store, schoolId, photoId) {
  if (!ID.test(schoolId) || !ID.test(photoId)) fail(404, "Not found");
  const r = await store.getWithMetadata(`photo/${schoolId}/${photoId}`, { type: "arrayBuffer" });
  if (!r) fail(404, "Not found");
  return new Response(r.data, {
    headers: { "Content-Type": r.metadata?.type || "image/jpeg", "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" },
  });
}

// weekly reports
export async function buildWeeklyReport(store, school) {
  const today = todayIn(school.tz);
  const w = weekWindow(today);
  const [{ stats }, { stats: prev }] = await Promise.all([loadStats(store, school, w.from, w.to), loadStats(store, school, w.prevFrom, w.prevTo)]);
  const ideas = await ideaList(store, school, null);
  const data = reportData(school, stats, prev, ideas.filter(i => i.status === "new" || i.status === "planned"));
  const report = { date: today, from: w.from, to: w.to, ...data, summary: weeklySummary(data) };
  await store.setJSON(`report/${school.id}/${today}`, report);
  return report;
}

// past reports
async function getReports(store, req, q) {
  const { school } = await requireStaff(store, req, q.get("school"), "admin");
  const keys = (await listKeys(store, `report/${school.id}/`)).sort().reverse().slice(0, 8);
  return { reports: await getAll(store, keys) };
}

// make a report right now
async function buildReportNow(store, req) {
  const b = await body(req);
  const { school } = await requireStaff(store, req, b.school, "admin");
  await limit(store, `reportnow/${school.id}`, 6, 3600, "reports");
  return { report: await buildWeeklyReport(store, school) };
}
