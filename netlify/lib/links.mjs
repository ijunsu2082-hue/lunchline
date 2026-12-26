// school links: lunchline.../s/irvine-high-school
// blobs: link/{link} -> { school }. a school keeps its old links so printed ones don't break
import { fail, listKeys, getAll } from "./util.mjs";

const LINK = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const OLD_LINKS_MAX = 10;
const BACKFILL = "migrate/school-links-v1";

// "José Martí High" -> "jose-marti-high"
export const toLink = s => String(s || "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").slice(0, 40).replace(/^-+|-+$/g, "");

// take a link if nobody else has it
async function claim(store, link, schoolId) {
  const key = `link/${link}`;
  const res = await store.setJSON(key, { school: schoolId }, { onlyIfNew: true });
  if (res?.modified !== false) return true;
  return (await store.get(key, { type: "json" }))?.school === schoolId;
}

// first link for a school, made from its name
export async function autoLink(store, name, schoolId) {
  let base = toLink(name);
  if (base.length < 3) base = `school-${base}`.replace(/-$/, "");
  for (let n = 1; n <= 50; n++) {
    const end = n === 1 ? "" : `-${n}`;
    const link = base.slice(0, 40 - end.length).replace(/-+$/, "") + end;
    if (await claim(store, link, schoolId)) return link;
  }
  const link = `school-${schoolId}`;
  await claim(store, link, schoolId);
  return link;
}

// staff picked a new link
export async function changeLink(store, school, raw) {
  const link = toLink(raw);
  if (!LINK.test(link)) fail(400, "Links are 3 to 40 letters, numbers and dashes.");
  if (link === school.link) return school;
  const old = [...new Set([...(school.old_links || []), school.link].filter(l => l && l !== link))];
  if (old.length > OLD_LINKS_MAX) fail(400, "This school has changed its link too many times. Pick one you used before.");
  if (!(await claim(store, link, school.id))) fail(409, "Another school already uses that link. Try a different one.");
  return { ...school, link, old_links: old };
}

// which school is this link for
export async function schoolIdByLink(store, raw) {
  const link = toLink(raw);
  const ref = LINK.test(link) ? await store.get(`link/${link}`, { type: "json" }) : null;
  if (!ref) fail(404, "No school uses that link. Check it with your cafeteria, or enter your school code.");
  return ref.school;
}

// blob keys to delete with the school
export const linkKeys = school => [school.link, ...(school.old_links || [])].filter(Boolean).map(l => `link/${l}`);

// give older schools a link, once
export async function backfillLinks(store) {
  if (await store.get(BACKFILL)) return;
  const schools = await getAll(store, await listKeys(store, "school/"));
  schools.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  for (const s of schools) if (!s.link) await store.setJSON(`school/${s.id}`, { ...s, link: await autoLink(store, s.name, s.id) });
  await store.setJSON(BACKFILL, { at: Date.now() });
}
