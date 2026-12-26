// fakes a month of school activity: ratings, comments, waste and ideas. every row is marked sim
import { addDays, sha, listKeys, deleteAll, todayIn } from "../netlify/lib/util.mjs";
import { fillIrvineMenu } from "../netlify/lib/api.mjs";

// seeded random so every run makes the same month
let seed;
const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pickOne = list => list[Math.floor(rnd() * list.length)];
export const pool = async (tasks, size = 24) => { for (let i = 0; i < tasks.length; i += size) await Promise.all(tasks.slice(i, i + size).map(f => f())); };

// which dishes people like
const LIKED = /pizza|tender|burrito|taco|burger|fries|bagel|donut|pancake|mac|chicken|teriyaki|orange|bosco|muffin|cinni|waffle|nugget/i;
const MEH = /salad|tofu|vegetable|fruit|yogurt|cereal|oatmeal|soup|cracker/i;
const appeal = name => Math.min(.9, Math.max(.18, .42 + ((parseInt(sha(name).slice(0, 4), 16) % 40) / 100) * .8 + (LIKED.test(name) ? .12 : 0) - (MEH.test(name) ? .16 : 0)));
// comment templates
const GOOD = ["Honestly the best thing on the line today.", "{d} was actually good. More of this please.", "Hot and fresh, no complaints.", "{d} hit different today.", "Big portion and it tasted great.", "Would eat {d} every day."];
const MID = ["{d} was fine, nothing special.", "It was okay. Needed more seasoning.", "Decent but a little dry.", "{d} was alright, the line was too long though."];
const BAD = ["{d} was cold in the middle.", "Way too salty today.", "{d} was dry and kind of hard.", "Please fix the sauce on {d}.", "Soggy. Not great.", "Got to the front and they ran out of {d}, then gave me something else.", "{d} tasted burnt."];
// lunch time as a timestamp
export const stamp = (date, minutes, seconds) => {
  const offset = new Date(date + "T12:00:00Z").getUTCMonth() >= 2 && new Date(date + "T12:00:00Z").getUTCMonth() <= 9 ? 7 : 8;
  const t = Date.parse(date + "T00:00:00Z") + (minutes + offset * 60) * 60000 + seconds * 1000;
  return new Date(t).toISOString();
};

// student ideas
const IDEAS = [
  ["Orange chicken with fried rice", 142, "planned"],
  ["Birria tacos", 118, "new"],
  ["More vegetarian bowls", 97, "on_menu"],
  ["Chicken caesar wrap", 64, "new"],
  ["Hot breakfast sandwiches every day", 41, "new"],
  ["Sushi", 33, "not_now"],
  ["Chicken tenders on Fridays", 29, "new"],
  ["Fresh fruit at every lunch", 22, "new"],
];

// fill a school with simulated activity through today
// clearOld drops made-up ratings left from an earlier run, never real ones
export async function simulate(store, school, { daysBack = 30, clearOld = false } = {}) {
  seed = 20261023;
  const today = todayIn(school.tz);

  // menus for the past month and ahead
  await fillIrvineMenu(store, school, daysBack + 3, 56);

  // 380 fake students. picking a grade is optional, so only some of them did
  const STUDENTS = Array.from({ length: 380 }, (_, i) => ({ id: "sim-" + sha("irvine-student-" + i).slice(0, 24), shared: rnd() < .45, grade: rnd() < .29 ? "9" : rnd() < .36 ? "10" : rnd() < .5 ? "11" : "12" }));
  await pool(STUDENTS.filter(s => s.shared).map(s => () => store.setJSON(`profile/${school.id}/${s.id}`, { grade: s.grade, updated_at: new Date().toISOString(), sim: true })));

  const sample = (n, k) => { const a = [...Array(n).keys()]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, k); };

  // school days only
  const weekdays = [];
  for (let n = -daysBack; n <= 0; n++) { const d = addDays(today, n), dow = new Date(d + "T00:00:00Z").getUTCDay(); if (dow !== 0 && dow !== 6) weekdays.push(d); }

  // fake ratings, comments and waste
  const votes = [], wasteRows = [], commentRefs = [];
  let weekIdx = 0;
  for (const date of weekdays) {
    weekIdx = Math.floor((weekdays.indexOf(date)) / 5);
    const day = await store.get(`day/${school.id}/${date}`, { type: "json" });
    if (!day) continue;
    const active = STUDENTS.filter(() => rnd() < .30 + (weekIdx * .015));
    let good = 0, total = 0;
    for (const s of active) {
      let left = 3; // most students only bother with a few
      let clock = 11 * 60 + 35 + Math.floor(rnd() * 100), sec = Math.floor(rnd() * 50);
      for (const [meal, chance, max] of [["lunch", 1, 3], ["breakfast", .22, 2], ["snack", .12, 1]]) {
        if (!left || rnd() > chance || !(day[meal] || []).length) continue;
        const items = day[meal], howMany = Math.min(items.length, left, 1 + Math.floor(rnd() * max));
        left -= howMany;
        for (const k of sample(items.length, howMany)) {
          const it = items[k];
          let p = appeal(it.name) + weekIdx * .015 + (s.grade === "12" ? -.05 : s.grade === "9" ? .04 : 0) + (rnd() - .5) * .12;
          const r = rnd(), vote = r < p * .9 ? "good" : r < p * .9 + (1 - p) * .42 ? "mid" : "bad";
          let comment = "";
          if (rnd() < .075) comment = pickOne(vote === "good" ? GOOD : vote === "mid" ? MID : BAD).replace("{d}", it.name);
          sec += 25 + Math.floor(rnd() * 70); clock += Math.floor(sec / 60); sec %= 60;
          const row = { voter_id: s.id, date, meal, item_id: it.id, vote, comment, updated_at: stamp(date, clock, sec), grade: s.shared ? s.grade : "", hidden: false, sim: true };
          votes.push(row); total++; if (vote === "good") good++;
          if (comment && vote === "bad") commentRefs.push(row);
        }
      }
    }
    const rate = total ? good / total : .5;
    wasteRows.push({ date, pounds: Math.round((55 - rate * 22 - weekIdx * 1.6 + (rnd() - .5) * 9) * 10) / 10, note: "", by: "kitchen", updated_at: stamp(date, 14 * 60, 5), sim: true });
  }

  // some students thank the kitchen, a few more each week. picked by hash so the ratings above stay the same
  const thanks = weekdays.flatMap((date, i) => STUDENTS.filter(s => parseInt(sha("thanks" + date + s.id).slice(0, 4), 16) / 65536 < .05 + i * .001).map(s => `thanks/${school.id}/${date}/${s.id}`));
  await pool(thanks.map(k => () => store.setJSON(k, 1)), 30);

  commentRefs.sort(() => rnd() - .5);
  // hide a couple comments so unhide has something to show
  commentRefs.slice(7, 9).forEach(row => { row.hidden = true; });

  // write everything
  console.log(`Writing ${votes.length} ratings, ${wasteRows.length} trash logs...`);
  const voteKey = v => `vote/${school.id}/${v.date}/${v.voter_id}/${v.item_id}`;
  if (clearOld) {
    const keep = new Set(votes.map(voteKey));
    await deleteAll(store, (await listKeys(store, `vote/${school.id}/`)).filter(k => k.split("/")[3].startsWith("sim-") && !keep.has(k)));
  }
  await pool(votes.map(v => () => store.setJSON(voteKey(v), v)), 30);
  await pool(wasteRows.map(w => () => store.setJSON(`waste/${school.id}/${w.date}`, w)));
  // clear cached days so new ratings show
  await Promise.all((await listKeys(store, `votecache/${school.id}/`)).map(k => store.delete(k)));

  for (const [i, [text, count, status]] of IDEAS.entries()) {
    const id = sha("irvine-idea-" + text).slice(0, 10);
    await store.setJSON(`idea/${school.id}/${id}`, { id, text, created_at: stamp(addDays(today, -26 + i * 3), 12 * 60, 3), by: sha(school.id + STUDENTS[i].id), status, sim: true });
    const voters = sample(STUDENTS.length, Math.min(count, STUDENTS.length));
    await pool(voters.map(v => () => store.set(`ideavote/${school.id}/${id}/${STUDENTS[v].id}`, "1")));
  }

  // mark the school as having simulated data
  await store.setJSON(`school/${school.id}`, { ...school, enrollment: school.enrollment || 1850, sim_data: true });
  return { today, weekdays, students: STUDENTS, ratings: votes.length };
}
