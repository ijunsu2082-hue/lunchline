// staff side: sidebar and insights
import { $, esc, plural, listJoin, LS, schoolLink, D, shortDay, pct, foodTile } from "../util.js";
import { state, school, MEALS } from "../state.js";
import { api } from "../api.js";
import { icon, rateIcon, mark } from "../icons.js";
import { t, setLang } from "../i18n.js";
import { render, toast, registerActions, head, errorBox, skeleton, currentTab, TABS, openSheet, closeSheet } from "../ui.js";
import { setMode, leaveToWelcome, beStudent } from "../session.js";
import { ideasCard } from "./ideas.js";
import { GROUPS, pickGroup, timeline, dayCharts, dayTable, splitBar, tallBar, legend, share, num } from "../charts.js";

const cuisineName = k => (k ? (t("cuisine." + k) !== "cuisine." + k ? t("cuisine." + k) : k.charAt(0).toUpperCase() + k.slice(1)) : "No cuisine set");
const mealName = m => m.charAt(0).toUpperCase() + m.slice(1);

// sidebar
// page layout
export function staffShell(content) {
  const s = state.admin.school, tab = currentTab(), a = state.admin;
  const nav = TABS.admin.map(([k, l, ic]) => `<a href="#${k}" class="side-i${k === tab ? " on" : ""}"${k === tab ? ' aria-current="page"' : ""}>${icon(ic)}<span>${l}</span></a>`).join("");
  return `<div class="app staff">
    <aside class="side" aria-label="Staff navigation">
      <div class="side-brand">${mark(34)}<div><p class="side-name" title="${esc(s.name)}">${esc(s.name)}</p><p class="side-role">${esc(a.role)}</p></div></div>
      <nav class="side-nav">${nav}</nav>
      <div class="side-foot">
        ${a.schools.length > 1 ? `<label class="sr-only" for="switch-school">Switch school</label><select class="input sm" id="switch-school" data-switch-school>${a.schools.map(x => `<option value="${x.school.id}"${x.school.id === s.id ? " selected" : ""}>${esc(x.school.name)}</option>`).join("")}</select>` : ""}
        <button class="side-btn" data-act="as-student">${icon("user")}<span>Student view</span></button>
        <button class="side-btn" data-act="signout">${icon("logout")}<span>Sign out</span></button>
        ${a.email ? `<p class="side-mail" title="${esc(a.email)}">${esc(a.email)}</p>` : ""}
      </div>
    </aside>
    <div class="stage wide"><div class="stage-in">${content}</div></div>
  </div>`;
}

// date ranges and loading
// key for the chosen range
const rangeKey = () => (state.range === "custom" ? `custom:${state.customFrom}:${state.customTo}` : state.range);
// what came before, to compare with. all time has no before
const earlier = data => (state.range !== "all" && data.prev?.total.total ? data.prev : null);
// from and to dates
function rangeDates() {
  const to = state.today;
  if (state.range === "7") return { from: D.add(to, -6), to };
  if (state.range === "30") return { from: D.add(to, -29), to };
  if (state.range === "custom") {
    let end = state.customTo || to, start = state.customFrom || D.add(end, -29);
    if (end > to) end = to;
    if (start > end) start = end;
    if (start < D.add(end, -399)) start = D.add(end, -399);
    return { from: start, to: end };
  }
  const floor = D.add(to, -399);
  let from = D.monday(state.admin.school.created_at.slice(0, 10));
  if (from < floor) from = floor;
  if (from > to) from = to;
  return { from, to };
}

// long lists open up
const moreOpen = k => !!(state.more && state.more[k]);
const moreBtn = (k, total, shown) => (total > shown ? `<button class="btn ghost sm more-btn" data-act="more" data-key="${k}" aria-expanded="${moreOpen(k)}">${moreOpen(k) ? "Show fewer" : `Show all ${total}`}</button>` : "");

// load dashboard numbers
export async function loadInsights() {
  if (state.loading.has("ins")) return;
  state.loading.add("ins");
  const range = rangeKey(), s = state.admin.school;
  if (!state.today) state.today = (await api("GET", `menu?school=${s.id}&from=2026-01-01&to=2026-01-01`).catch(() => ({ today: null }))).today || D.add(new Date().toISOString().slice(0, 10), 0);
  let result;
  for (let attempt = 0; attempt < 2; attempt++) {
    const { from, to } = rangeDates();
    try {
      const data = await api("GET", `insights?school=${s.id}&from=${from}&to=${to}`);
      if (data.today !== state.today && attempt === 0) { state.today = data.today; continue; }
      result = { range, from, to, data };
    } catch (e) {
      if (e.status === 401 || e.status === 403 || (e.status === 404 && /school/i.test(e.message))) {
        state.loading.delete("ins");
        if (state.mode === "admin") adminGone();
        return;
      }
      result = { range, error: e.message };
    }
    break;
  }
  state.loading.delete("ins");
  if (state.mode !== "admin") return;
  state.insights = result;
  if (!result.error) state.lastIns = result; // show the old one while loading, no flash
  if (!state.ob && currentTab() === "insights") render();
}

// school is gone
export function adminGone() {
  LS.del("ll_admin"); LS.del("ll_admin_school"); state.admin = null;
  toast("You were signed out. Sign in again with your email and password.", true);
  if (state.student) setMode("student"); else leaveToWelcome();
}

// the insights page, top to bottom: the score, what to act on, how it changed, what students said, the details

// change since the days before, only when both sides have enough ratings to mean something
const MIN_COMPARE = 8;
const diffOf = (now, before) => (now?.total >= MIN_COMPARE && before?.total >= MIN_COMPARE ? pct(now) - pct(before) : null);
const pts = n => `${Math.abs(n)} ${Math.abs(n) === 1 ? "point" : "points"}`;
// an arrow with words, so it never relies on color
function change(n, text, goodWhen = 1) {
  const cls = n === 0 ? "flat" : Math.sign(n) === goodWhen ? "up-good" : "up-bad";
  return `<span class="chg ${cls}${n < 0 ? " is-down" : ""}">${n === 0 ? "" : icon("arrowUp")}${text}</span>`;
}
const past = ins => `the ${D.span(ins.from, ins.to)} days before`;
const badSaid = st => st.comments.filter(c => c.vote === "bad").length;

// the score and the numbers next to it
function scoreCard(st, prev, ins) {
  const p = pct(st.total), d = prev && diffOf(st.total, prev.total);
  const top = st.loved[0], low = st.needs.find(x => share(x.t, "bad") >= 25), said = badSaid(st);
  const says = [
    top ? `<strong>${esc(top.name)}</strong> is the favorite, ${pct(top.t)}% rated it Good.` : "",
    low ? `<strong>${esc(low.name)}</strong> needs the most work, ${share(low.t, "bad")}% rated it Bad.` : "",
    said ? `<a class="link" href="#insights" data-act="see-bad">${plural(said, "comment")}</a> on Bad ratings ${said === 1 ? "says" : "say"} what went wrong.` : "",
  ].filter(Boolean);
  return `<section class="panel score" aria-label="Summary">
    <div class="score-top"><p class="score-n">${p}<small>%</small></p>
      <div><p class="score-l">of ratings were Good</p>${d === null || d === undefined ? "" : change(d, d === 0 ? `Same as ${past(ins)}` : `${pts(d)} ${d > 0 ? "higher" : "lower"} than ${past(ins)}`)}</div></div>
    ${tallBar(st.total)}${legend(st.total)}
    ${says.length ? `<ul class="says">${says.map(x => `<li>${x}</li>`).join("")}</ul>` : ""}
  </section>`;
}
function statCards(st, prev, ins) {
  const enroll = ins.data.school.enrollment, days = Object.keys(st.byDate).length;
  const more = (now, before, unit) => { const n = now - before; return before >= MIN_COMPARE ? change(n, n === 0 ? `Same as ${past(ins)}` : `${num(Math.abs(n))} ${n > 0 ? "more" : "fewer"} ${unit}`) : ""; };
  const lb = st.waste.days ? st.waste.pounds / st.waste.days : 0, lbWas = prev?.waste.days ? prev.waste.pounds / prev.waste.days : null;
  const off = Math.round(lb - lbWas);
  const card = (ic, k, big, sub, chg = "") => `<div class="stat"><p class="stat-k">${icon(ic)}${k}</p><p class="stat-n">${big}</p><p class="stat-s">${sub}</p>${chg}</div>`;
  return `<section class="panel stats" aria-label="Key numbers">
    ${card("chart", "Ratings", num(st.total.total), `over ${plural(days, "day")}, about ${num(Math.round(st.total.total / Math.max(1, days)))} a day`, prev ? more(st.total.total, prev.total.total, "than before") : "")}
    ${card("users", "Phones that rated", num(st.students), st.participation !== null ? `about ${st.participation}% of ${num(enroll)} students` : `<a class="link" href="#school">Add your enrollment</a> to see what share of students this is`, prev ? more(st.students, prev.students, "than before") : "")}
    ${card("leaf", "Food thrown away", st.waste.days ? `${num(Math.round(lb))}<small> lb a day</small>` : "–", st.waste.days ? `${num(Math.round(st.waste.pounds))} lb over ${plural(st.waste.days, "logged day")}` : "Log it below to see if ratings match the trash", st.waste.days && lbWas !== null ? change(off, off === 0 ? `Same as ${past(ins)}` : `${Math.abs(off)} lb a day ${off > 0 ? "more" : "less"} than before`, -1) : "")}
  </section>`;
}

// thank-yous from students and families
function thanksStrip(ins) {
  const { count = 0, before = null } = ins.data.thanks || {};
  if (!count) return "";
  const n = count - before;
  return `<section class="panel thanked" aria-label="Thank-yous"><span class="ty-heart">${icon("heart")}</span>
    <div><p class="thanked-n"><strong>${num(count)}</strong> ${count === 1 ? "thank-you" : "thank-yous"} for your kitchen</p><p class="thanked-s">Sent by students and families in this period. Share it with the team.</p></div>
    ${state.range !== "all" && before && n > 0 ? change(n, `${num(n)} more than before`) : "" /* only good news here */}</section>`;
}

// dishes to act on
function actList(st, prev, kind) {
  const bad = kind === "bad", list = bad ? st.needs.filter(d => d.t.bad) : st.loved;
  const title = bad ? "Fix or swap these" : "Keep making these", sub = bad ? "Most Bad ratings, with what students said" : "The dishes students like most";
  return `<section class="panel act"><div class="panel-h"><div><h2>${icon(bad ? "alert" : "heart")}${title}</h2><p>${sub}</p></div></div>
    ${list.length ? `<ol class="dishes">${list.map(d => {
    const k = bad ? "bad" : "good", diff = prev ? diffOf(d.t, prev.dishes[d.key]) : null;
    const quote = st.comments.find(c => c.vote === k && c.name.trim().toLowerCase() === d.key);
    return `<li>
        ${d.photo ? `<img class="dish-i" src="${esc(d.photo)}" alt="" loading="lazy">` : foodTile(d.name, "dish-i ph")}
        <div class="dish-m"><p class="dish-n">${esc(d.name)}</p>${splitBar(d.t, d.name)}
          <p class="dish-s">${plural(d.t.total, "rating")}${d.t.total < 10 ? ", too few to be sure" : ""}${diff ? ` ${change(diff, `Good is ${diff > 0 ? "up" : "down"} ${pts(diff)}`)}` : ""}</p>
          ${bad && quote ? `<p class="dish-q">“${esc(quote.comment)}”</p>` : ""}</div>
        <div class="dish-e"><p class="dish-p"><strong>${share(d.t, k)}%</strong> ${bad ? "Bad" : "Good"}</p></div>
      </li>`;
  }).join("")}</ol>` : `<p class="none">${bad ? "Nothing stands out as disliked. Nice work." : "Not enough ratings yet."}</p>`}</section>`;
}

// ratings and waste over time
function daysPanel(st, ins) {
  const group = pickGroup(D.span(ins.from, ins.to), state.group || "auto"), rows = timeline(st, ins.from, ins.to, group), table = !!state.dayTable;
  const form = `<form class="waste-log" data-form="waste">
      <label for="waste-lb">${icon("leaf")}Thrown away today, in pounds</label>
      <input class="input sm" id="waste-lb" type="number" inputmode="decimal" min="0" max="5000" step="0.1" placeholder="e.g. 42" required>
      <button class="btn secondary sm" type="submit">Log it</button></form>`;
  return `<section class="panel wide"><div class="panel-h"><div><h2>How it changed</h2><p>${table ? "Every number behind the charts" : "Line up good and bad days with what ended up in the trash"}</p></div>
      <div class="panel-t"><div class="seg mini" role="group" aria-label="Group by">${GROUPS.map(([k, l]) => `<button data-act="group" data-group="${k}" aria-pressed="${group === k}">${l}</button>`).join("")}</div>
      <button class="btn ghost xs" data-act="day-table" aria-pressed="${table}">${table ? "Show charts" : "Show table"}</button></div></div>
    ${table ? dayTable(rows) + form : dayCharts(rows, form)}</section>`;
}

// comments
const FILTERS = [["all", "All", () => true], ["good", "Good", c => c.vote === "good"], ["mid", "Mid", c => c.vote === "mid"], ["bad", "Bad", c => c.vote === "bad"]];
function commentRow(c, hidden) {
  const at = `data-date="${c.date}" data-id="${c.item_id}" data-cid="${c.cid}"`;
  return `<li><span class="say-v c-${c.vote}">${icon(rateIcon(c.vote))}<span class="sr-only">${t("rate." + c.vote)}</span></span>
    <div class="say-m"><p class="say-q">${esc(c.comment)}</p><p class="say-s">${esc(c.name)} · ${mealName(c.meal)} · ${shortDay(c.date)}</p>
      <p class="say-a">${hidden ? `<button class="link" data-act="unhide-comment" ${at}>Show again</button>`
    : `<button class="link" data-act="hide-comment" ${at}>Hide</button>`}</p></div></li>`;
}
function commentsPanel(st) {
  const on = FILTERS.find(([k]) => k === state.say) || FILTERS[0], list = st.comments.filter(on[2]), hid = st.hiddenComments || [], open = moreOpen("comments");
  return `<section class="panel says-panel" id="comments"><div class="panel-h"><div><h2>${icon("message")}What students said</h2><p>Comments are anonymous. Only your team can read them.</p></div></div>
    ${st.comments.length ? `<div class="chips-row" role="group" aria-label="Filter comments">${FILTERS.map(([k, l, f]) => `<button class="fchip" data-act="say" data-say="${k}" aria-pressed="${on[0] === k}">${l} <span>${st.comments.filter(f).length}</span></button>`).join("")}</div>
      ${list.length ? `<ul class="say">${list.slice(0, open ? 300 : 6).map(c => commentRow(c)).join("")}</ul>${moreBtn("comments", Math.min(list.length, 300), 6)}` : `<p class="none">No comments like that in this period.</p>`}`
    : '<p class="none">No written comments in this period.</p>'}
    ${hid.length ? `<button class="link hid" data-act="toggle-hidden" aria-expanded="${!!state.showHidden}">${state.showHidden ? "Close" : "See"} ${plural(hid.length, "hidden comment")}</button>${state.showHidden ? `<ul class="say is-hid">${hid.map(c => commentRow(c, true)).join("")}</ul>` : ""}` : ""}</section>`;
}

// the same score split by meal, cuisine or grade
const SPLITS = [["meal", "Meal"], ["cuisine", "Cuisine"], ["grade", "Grade"]];
function splitPanel(st) {
  const by = SPLITS.some(([k]) => k === state.splitBy) ? state.splitBy : "meal";
  const line = (name, tt, extra = "") => `<li><p class="sp-n">${esc(name)}</p>${splitBar(tt, name)}<p class="sp-p"><strong>${pct(tt)}%</strong><span class="sr-only"> Good</span></p>${extra}</li>`;
  let rows = "", note = "";
  if (by === "meal") rows = MEALS.filter(m => st.byMeal[m]?.total).map(m => line(mealName(m), st.byMeal[m])).join("");
  if (by === "cuisine") rows = Object.entries(st.byCuisine).filter(([, x]) => x.total).sort((a, b) => pct(b[1]) - pct(a[1]) || b[1].total - a[1].total).slice(0, 10).map(([c, x]) => line(cuisineName(c), x)).join("");
  if (by === "grade") {
    const small = st.grades.filter(g => !g.ok).map(g => gradeName(g.grade));
    rows = st.grades.filter(g => g.ok).map(g => line(gradeName(g.grade), g.t, g.best || g.worst ? `<p class="sp-x">${[g.best ? `Likes ${esc(g.best.name)}` : "", g.worst ? `${g.best ? "dislikes" : "Dislikes"} ${esc(g.worst.name)}` : ""].filter(Boolean).join(", ")}</p>` : "")).join("");
    note = !st.grades.length ? "Nobody has shared a grade yet. Students can pick one under Me, but they never have to."
      : `Only from students who chose to share a grade.${small.length ? ` ${listJoin(small)} ${small.length === 1 ? "is" : "are"} hidden until 5 students are in the group.` : ""}`;
  }
  return `<section class="panel"><div class="panel-h"><div><h2>Who likes what</h2><p>Share rated Good</p></div><div class="panel-t"><div class="seg mini" role="group" aria-label="Split by">${SPLITS.map(([k, l]) => `<button data-act="split-by" data-by="${k}" aria-pressed="${by === k}">${l}</button>`).join("")}</div></div></div>
    ${rows ? `<ul class="sp">${rows}</ul>${legend()}` : ""}${note ? `<p class="fine left">${icon("lock")}${note}</p>` : ""}</section>`;
}
const gradeName = g => (g === "other" ? "Other" : "Grade " + g);

// every dish in a table you can search and sort
const SORTS = {
  name: (a, b) => a.name.localeCompare(b.name), good: (a, b) => pct(b.t) - pct(a.t) || b.t.total - a.t.total,
  bad: (a, b) => share(b.t, "bad") - share(a.t, "bad") || b.t.total - a.t.total, total: (a, b) => b.t.total - a.t.total || pct(b.t) - pct(a.t),
};
function dishRows(st, prev) {
  const q = (state.dishQ || "").trim().toLowerCase(), by = SORTS[state.dishSort] ? state.dishSort : "total";
  const list = st.dishes.filter(d => !q || d.key.includes(q)).sort(SORTS[by]);
  if (state.dishFlip) list.reverse();
  const shown = list.slice(0, moreOpen("dishes") || q ? 500 : 10);
  return `<div class="tbl-wrap"><table class="tbl dish-t"><thead><tr>${[["name", "Dish"], ["good", "Good"], ["bad", "Bad"], ["total", "Ratings"]].map(([k, l]) =>
    `<th scope="col" class="t-${k}" aria-sort="${by !== k ? "none" : (k === "name") !== !!state.dishFlip ? "ascending" : "descending"}"><button data-act="dish-sort" data-sort="${k}">${l}${by === k ? icon("chevD", (k === "name") !== !!state.dishFlip ? "flip" : "") : ""}</button></th>`).join("")}<th scope="col" class="t-chg">Since before</th></tr></thead>
    <tbody>${shown.map(d => { const n = prev ? diffOf(d.t, prev.dishes[d.key]) : null; return `<tr><th scope="row">${esc(d.name)}<span>${d.meals.map(mealName).join(" and ")}</span></th>
      <td class="t-good"><div class="t-bar">${splitBar(d.t, d.name)}<b>${pct(d.t)}%</b></div></td><td class="t-bad">${share(d.t, "bad")}%</td><td class="t-total">${num(d.t.total)}</td><td class="t-chg">${n === null ? "–" : change(n, n === 0 ? "Same" : pts(n))}</td></tr>`; }).join("")}</tbody></table></div>
    ${shown.length ? "" : '<p class="none">No dish matches that.</p>'}${q ? "" : moreBtn("dishes", list.length, 10)}`;
}

export function viewInsights() {
  const s = state.admin.school;
  state.more ||= {};
  const key = rangeKey(), cr = rangeDates();
  const fresh = state.insights && state.insights.range === key ? state.insights : null;
  const ins = fresh || state.lastIns; // keep the last numbers on screen, dimmed, while new ones load
  const ranges = [["7", "7 days"], ["30", "30 days"], ["all", "All time"], ["custom", "Custom"]];
  const day = d => D.fmt(d, { month: "short", day: "numeric" });
  const top = `${head("", "Insights", `What students thought of the food, ${day(cr.from)} to ${day(cr.to)}.`,
    `<div class="page-tools"><button class="btn secondary sm" data-act="export-ins" aria-label="Download as a spreadsheet">${icon("download")}<span>Spreadsheet</span></button><button class="icon-btn outlined" data-act="refresh-ins" aria-label="Refresh" title="Refresh">${icon("refresh")}</button></div>`)}
    <div class="seg narrow" role="group" aria-label="Time range">${ranges.map(([k, l]) => `<button data-act="range" data-range="${k}" aria-pressed="${state.range === k}">${l}</button>`).join("")}</div>
    ${state.range === "custom" ? `<form class="custom-range" data-form="custom-range"><label>From <input class="input sm" type="date" id="cr-from" value="${cr.from}" max="${state.today}" required></label><label>To <input class="input sm" type="date" id="cr-to" value="${cr.to}" max="${state.today}" required></label><button class="btn secondary sm" type="submit">Apply</button></form>` : ""}
    ${s.sim_data ? `<p class="sim-note">${icon("info")}These ratings, comments and ideas are simulated, to show how a real month looks.</p>` : ""}`;
  if (!fresh) loadInsights();
  if (!ins) return top + skeleton(4, "bento");
  if (ins.error) return top + errorBox(ins.error, "refresh-ins");
  const st = ins.data.stats, prev = earlier(ins.data), ideas = ins.data.ideas;
  const wrap = inner => `${top}<div class="ins${fresh ? "" : " is-loading"}"${fresh ? "" : ' aria-busy="true"'}>${inner}</div>`;
  if (!st.total.total) {
    return wrap(`${thanksStrip(ins)}<div class="empty big">
      <p><strong>${state.range === "all" ? "Nobody has rated anything yet." : "There are no ratings in this time range."}</strong><br>Once you put the QR poster up where students line up, ratings will start showing here. It only takes them one scan and one tap.</p>
      <div class="row-btns center"><button class="btn primary" data-act="poster-open" data-kind="letter">${icon("qr")}Print the QR poster</button>
      <button class="btn secondary" data-act="copy" data-text="${esc(schoolLink(s))}" data-label="Invite link">${icon("link")}Copy invite link</button></div>
      <p class="big-code">${esc(s.code)}</p></div>
      ${st.waste.days ? daysTableOnly(st, ins) : ""}${ideas.length ? ideasCard(ideas) : ""}`);
  }
  return wrap(`${scoreCard(st, prev, ins)}${statCards(st, prev, ins)}${thanksStrip(ins)}
    ${actList(st, prev, "bad")}${actList(st, prev, "good")}
    ${daysPanel(st, ins)}
    ${commentsPanel(st)}<div class="ins-side">${splitPanel(st)}${ideas.length ? ideasCard(ideas) : ""}</div>
    <section class="panel wide"><div class="panel-h"><div><h2>Every dish</h2><p>${plural(st.dishes.length, "dish", "dishes")} rated in this period</p></div>
      <label class="find">${icon("search")}<span class="sr-only">Find a dish</span><input class="input sm" type="search" id="dish-q" placeholder="Find a dish" value="${esc(state.dishQ || "")}" autocomplete="off"></label></div>
      <div id="dish-rows">${dishRows(st, prev)}</div></section>
    <p class="ins-foot">${icon("shield")}<span>Everything students do is anonymous, so nobody can see who rated or wrote something. Each phone counts once per dish.${st.flagged ? ` ${plural(st.flagged, "rating")} that looked automated ${st.flagged === 1 ? "is" : "are"} not counted here.` : ""}</span></p>`);
}
// waste can be logged before anyone rates
const daysTableOnly = (st, ins) => `<section class="panel wide"><div class="panel-h"><h2>Food thrown away</h2></div>${dayTable(timeline(st, ins.from, ins.to, pickGroup(D.span(ins.from, ins.to))))}</section>`;

// searching dishes redraws only the table, so typing isn't interrupted
document.addEventListener("input", e => {
  if (e.target.id !== "dish-q") return;
  state.dishQ = e.target.value;
  drawDishes();
});
function drawDishes(focus) {
  const d = (state.insights || state.lastIns)?.data, box = $("#dish-rows");
  if (!d || !box) return;
  box.innerHTML = dishRows(d.stats, earlier(d));
  if (focus) box.querySelector(focus)?.focus();
}

// clicks
registerActions({
  range(el) {
    state.range = el.dataset.range;
    if (state.range === "custom" && !state.customTo) { state.customTo = state.today; state.customFrom = D.add(state.today, -29); }
    render(); document.querySelector(`[data-act="range"][data-range="${state.range}"]`)?.focus();
  },
  group(el) { state.group = el.dataset.group; render(); document.querySelector(`[data-act="group"][data-group="${state.group}"]`)?.focus(); },
  "day-table"() { state.dayTable = !state.dayTable; render(); document.querySelector('[data-act="day-table"]')?.focus(); },
  "split-by"(el) { state.splitBy = el.dataset.by; render(); document.querySelector(`[data-act="split-by"][data-by="${state.splitBy}"]`)?.focus(); },
  say(el) { state.say = el.dataset.say; if (state.more) state.more.comments = false; render(); document.querySelector(`[data-act="say"][data-say="${state.say}"]`)?.focus(); },
  "see-bad"(el, e) { e.preventDefault(); state.say = "bad"; render(); $("#comments")?.scrollIntoView({ block: "start" }); document.querySelector('[data-say="bad"]')?.focus({ preventScroll: true }); },
  "dish-sort"(el) {
    const k = el.dataset.sort, was = SORTS[state.dishSort] ? state.dishSort : "total";
    state.dishFlip = was === k ? !state.dishFlip : false; state.dishSort = k;
    drawDishes(`[data-sort="${k}"]`);
  },
  more(el) { state.more ||= {}; state.more[el.dataset.key] = !state.more[el.dataset.key]; render(); document.querySelector(`[data-act="more"][data-key="${el.dataset.key}"]`)?.focus(); },
  "export-ins"() {
    const st = state.insights?.data?.stats;
    if (!st || !st.dishes) { toast("Nothing to export yet", true); return; }
    const cell = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = [["Dish", "Meals", "Good", "Mid", "Bad", "Ratings", "Percent good"], ...st.dishes.map(d => [d.name, d.meals.join(" & "), d.t.good, d.t.mid, d.t.bad, d.t.total, pct(d.t)])];
    const url = URL.createObjectURL(new Blob([rows.map(r => r.map(cell).join(",")).join("\n")], { type: "text/csv" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `${school().name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-ratings-${state.range || "7d"}.csv` });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast("Spreadsheet downloaded");
  },
  "refresh-ins"() { state.insights = null; render(); document.querySelector('[data-act="refresh-ins"]')?.focus(); },
  async "hide-comment"(el) {
    try {
      await api("POST", "votes/hide", { school: school().id, date: el.dataset.date, item_id: el.dataset.id, cid: el.dataset.cid });
      state.insights = null; render(); toast("Comment hidden. You can unhide it under the comments.");
    } catch (e) { toast(e.message, true); }
  },
  async "unhide-comment"(el) {
    try {
      await api("POST", "votes/hide", { school: school().id, date: el.dataset.date, item_id: el.dataset.id, cid: el.dataset.cid, hidden: false });
      state.insights = null; render(); toast("Comment is showing again.");
    } catch (e) { toast(e.message, true); }
  },
  "toggle-hidden"() { state.showHidden = !state.showHidden; render(); },
  "as-student"() {
    if (state.student?.school.id !== state.admin.school.id) beStudent(state.admin.school);
    setMode("student");
  },
});

// forms
export async function submitStaffForm(f) {
  if (f.dataset.form === "custom-range") {
    const from = $("#cr-from").value, to = $("#cr-to").value;
    if (!from || !to) return;
    state.customFrom = from <= to ? from : to; state.customTo = from <= to ? to : from;
    state.insights = null; render();
    return;
  }
  if (f.dataset.form === "waste") {
    const lb = Number($("#waste-lb").value);
    try {
      await api("PUT", "waste", { school: school().id, date: state.today, pounds: lb });
      state.insights = null; render(); toast(`Logged ${lb} lb for today`);
    } catch (e) { toast(e.message, true); }
  }
}
