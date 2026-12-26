// the charts on the staff insights page: plain HTML and SVG, no library
import { esc, D, shortDay, pct } from "./util.js";
import { state } from "./state.js";

export const RATE_NAMES = [["good", "Good"], ["mid", "Mid"], ["bad", "Bad"]];
export const share = (t, k) => (t && t.total ? Math.round((100 * t[k]) / t.total) : 0);
const round1 = n => Math.round(n * 10) / 10;
export const num = n => n.toLocaleString("en-US");

// three shares that add up to 100, with Good the same number as the headline
function shares(t) {
  const good = share(t, "good"), rest = 100 - good, others = t.mid + t.bad;
  const mid = others ? Math.round((rest * t.mid) / others) : 0;
  return [good, mid, rest - mid];
}

// good, mid and bad as one bar
const barLabel = (t, name) => `${name ? name + ": " : ""}${t.good} Good, ${t.mid} Mid, ${t.bad} Bad`;
export const splitBar = (t, name) => `<div class="split" role="img" aria-label="${esc(barLabel(t, name))}" title="${esc(barLabel(t))}">${
  RATE_NAMES.map(([k]) => (t[k] ? `<i class="c-${k}" style="flex-grow:${t[k]}"></i>` : "")).join("")}</div>`;
export function tallBar(t) {
  const p = shares(t);
  return `<div class="tall" role="img" aria-label="${esc(barLabel(t, "All ratings"))}">${
    RATE_NAMES.map(([k, name], i) => (t[k] ? `<i class="c-${k}" style="flex-grow:${t[k]}" title="${name}: ${num(t[k])} ratings, ${p[i]}%">${p[i] >= 9 ? `${p[i]}%` : ""}</i>` : "")).join("")}</div>`;
}
export const legend = (t = null) => `<ul class="key">${RATE_NAMES.map(([k, name]) => `<li><i class="c-${k}"></i>${name}${t ? ` <span>${num(t[k])}</span>` : ""}</li>`).join("")}</ul>`;

// group days into weeks or months
export const GROUPS = [["day", "Day"], ["week", "Week"], ["month", "Month"]];
export const pickGroup = (span, want = "auto") => {
  const g = want === "auto" ? (span <= 31 ? "day" : span <= 150 ? "week" : "month") : want;
  return g === "day" && span > 62 ? "week" : g;
};
function bucketKeys(from, to, group, has) {
  const out = [];
  if (group === "day") {
    for (let d = from; d <= to; d = D.add(d, 1)) if (!D.isWeekend(d) || has(d)) out.push(d);
  } else if (group === "week") {
    for (let w = D.monday(from); w <= to; w = D.add(w, 7)) out.push(w);
  } else {
    for (let m = from.slice(0, 7); m <= to.slice(0, 7);) {
      out.push(m);
      const [y, mo] = m.split("-").map(Number);
      m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
    }
  }
  return out.slice(-36);
}
const keyOf = (d, group) => (group === "day" ? d : group === "week" ? D.monday(d) : d.slice(0, 7));
const longName = (k, group) => (group === "day" ? shortDay(k) : group === "week" ? `Week of ${D.fmt(k, { month: "short", day: "numeric" })}` : D.fmt(k + "-01", { month: "long", year: "numeric" }));
const shortName = (k, group, few) => (group === "month" ? D.fmt(k + "-01", { month: "short" }) : group === "day" && few ? D.fmt(k, { weekday: "short" }) : D.fmt(k, { month: "numeric", day: "numeric" }));

// one row per day, week or month, with everything the charts and the table need
export function timeline(st, from, to, group) {
  const rows = {};
  const row = k => rows[k] ||= { good: 0, mid: 0, bad: 0, total: 0, waste: null };
  for (const [d, t] of Object.entries(st.byDate)) { const r = row(keyOf(d, group)); for (const k of ["good", "mid", "bad", "total"]) r[k] += t[k]; }
  for (const [d, lb] of Object.entries(st.waste.byDate)) { const r = row(keyOf(d, group)); r.waste = (r.waste || 0) + lb; }
  const keys = bucketKeys(from, to, group, d => !!rows[d]);
  return keys.map(k => ({ good: 0, mid: 0, bad: 0, total: 0, waste: null, ...rows[k], key: k, name: longName(k, group), x: shortName(k, group, keys.length <= 7), now: k === keyOf(state.today, group) }));
}

// a round number at or above n
const niceTop = n => { const p = 10 ** Math.floor(Math.log10(Math.max(n, 1))); return [1, 1.5, 2, 3, 4, 5, 6, 8, 10].map(m => m * p).find(v => v >= n); };
const plot = (cls, ticks, lo, hi, inner) => `<div class="tl-plot ${cls}">${ticks.map(v => `<span class="tl-y" style="bottom:${(100 * (v - lo)) / (hi - lo)}%" aria-hidden="true">${typeof v === "number" ? num(v) : v}${cls === "is-line" ? "%" : ""}</span><i class="tl-grid" style="bottom:${(100 * (v - lo)) / (hi - lo)}%"></i>`).join("")}${inner}</div>`;
const columns = (rows, val, top, cls) => `<div class="tl-cols">${rows.map((r, i) => `<span data-i="${i}">${val(r) ? `<i class="${cls}" style="height:${Math.max(2, (100 * val(r)) / top)}%"></i>` : ""}</span>`).join("")}</div>`;

// % Good as a line
function goodLine(rows) {
  const n = rows.length, pts = rows.map((r, i) => (r.total ? { x: (100 * (i + .5)) / n, v: pct(r), i } : null));
  const vals = pts.filter(Boolean).map(p => p.v);
  let lo = Math.max(0, Math.floor((Math.min(...vals) - 5) / 10) * 10), hi = Math.min(100, Math.ceil((Math.max(...vals) + 5) / 10) * 10);
  while (hi - lo < 40) { if (hi < 100) hi += 10; if (hi - lo < 40 && lo > 0) lo -= 10; }
  if ((hi - lo) % 20) { if (hi < 100) hi += 10; else lo -= 10; }
  const y = v => 100 - (100 * (v - lo)) / (hi - lo);
  // a day with no ratings leaves a gap instead of a made-up value
  let path = "", pen = false;
  for (const p of pts) { if (!p) { pen = false; continue; } path += `${pen ? "L" : "M"}${p.x.toFixed(2)} ${y(p.v).toFixed(2)}`; pen = true; }
  const last = [...pts].reverse().find(Boolean);
  const dots = pts.filter(p => p && (n <= 12 || p === last)).map(p => `<i class="tl-dot" data-i="${p.i}" style="left:${p.x}%;top:${y(p.v)}%"></i>`).join("");
  return plot("is-line", [lo, (lo + hi) / 2, hi], lo, hi, `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d="${path}"/></svg>${dots}`);
}

// three small charts on one timeline, so a bad day lines up with what got thrown away
export function dayCharts(rows, wasteForm) {
  const every = Math.ceil(rows.length / 12), rated = rows.filter(r => r.total), weighed = rows.filter(r => r.waste);
  const topR = niceTop(Math.max(1, ...rows.map(r => r.total))), topW = niceTop(Math.max(1, ...rows.map(r => r.waste || 0)));
  const best = rated.length > 1 ? rated.reduce((a, b) => (pct(b) > pct(a) ? b : a)) : null, worst = best ? rated.reduce((a, b) => (pct(b) < pct(a) ? b : a)) : null;
  const tips = rows.map(r => [r.name, r.total ? pct(r) : null, r.total, r.waste === null ? null : round1(r.waste)]);
  const row = (title, note, chart) => `<div class="tl-row"><p class="tl-h"><strong>${title}</strong>${note ? `<span>${note}</span>` : ""}</p>${chart}</div>`;
  return `<div class="tl" data-tl="${esc(JSON.stringify(tips))}" tabindex="0" role="group" aria-label="Ratings and waste over time. Use the left and right arrow keys to read each one, or open the table." style="--n:${rows.length}">
      ${row("Rated Good", best && pct(best) !== pct(worst) ? `Best ${esc(best.name)} (${pct(best)}%), lowest ${esc(worst.name)} (${pct(worst)}%)` : "", goodLine(rows))}
      ${row("Number of ratings", "", plot("is-cols", [0, topR], 0, topR, columns(rows, r => r.total, topR, "c-count")))}
      ${row("Food thrown away, in pounds", weighed.length ? "" : "Nothing logged in this period", weighed.length ? plot("is-cols", [0, topW], 0, topW, columns(rows, r => r.waste, topW, "c-waste")) : "")}
      <div class="tl-x" aria-hidden="true">${rows.map((r, i) => { const back = rows.length - 1 - i; return `<span class="${r.now ? "now" : ""}${rows.length > 7 && (back / every) % 2 ? " alt" : ""}">${back % every ? "" : esc(r.x)}</span>`; }).join("")}</div>
      <i class="tl-cross" hidden></i><div class="tl-tip" role="status" hidden></div>
    </div>${wasteForm}`;
}

// the same numbers as a table
export const dayTable = rows => `<div class="tbl-wrap"><table class="tbl"><thead><tr><th scope="col">When</th><th scope="col">Good</th><th scope="col">Mid</th><th scope="col">Bad</th><th scope="col">Ratings</th><th scope="col">Thrown away</th></tr></thead>
  <tbody>${[...rows].reverse().map(r => `<tr><th scope="row">${esc(r.name)}</th>${["good", "mid", "bad"].map(k => `<td>${r.total ? share(r, k) + "%" : "–"}</td>`).join("")}<td>${num(r.total)}</td><td>${r.waste === null ? "–" : `${round1(r.waste)} lb`}</td></tr>`).join("")}</tbody></table></div>`;

// pointing at a day, or using the arrow keys, shows its numbers
function showTip(el, i) {
  const rows = JSON.parse(el.dataset.tl), tip = el.querySelector(".tl-tip"), cross = el.querySelector(".tl-cross");
  if (!rows.length) return;
  i = Math.min(rows.length - 1, Math.max(0, i));
  if (+el.dataset.at === i && !tip.hidden) return;
  el.dataset.at = i;
  const [name, good, total, waste] = rows[i];
  const line = (cls, value, label) => {
    const p = document.createElement("p"), k = document.createElement("i"), b = document.createElement("strong");
    k.className = cls; b.textContent = value; p.append(k, b, " " + label);
    return p;
  };
  const h = document.createElement("p"); h.className = "tl-tip-h"; h.textContent = name;
  tip.replaceChildren(h, ...(total ? [line("c-good", `${good}%`, "rated Good"), line("c-count", num(total), total === 1 ? "rating" : "ratings")] : [line("c-count", "No", "ratings")]), ...(waste === null ? [] : [line("c-waste", `${waste} lb`, "thrown away")]));
  tip.hidden = cross.hidden = false;
  const base = el.querySelector(".tl-plot").getBoundingClientRect(), box = el.getBoundingClientRect();
  const x = base.left - box.left + (base.width * (i + .5)) / rows.length;
  cross.style.left = x + "px";
  tip.style.left = Math.min(box.width - tip.offsetWidth, Math.max(0, x + (x > box.width / 2 ? -tip.offsetWidth - 12 : 12))) + "px";
  el.querySelectorAll("[data-i]").forEach(m => m.classList.toggle("is-on", +m.dataset.i === i));
}
function hideTip(el) {
  el.querySelector(".tl-tip").hidden = el.querySelector(".tl-cross").hidden = true;
  el.querySelectorAll(".is-on").forEach(m => m.classList.remove("is-on"));
}
// listen once on the page, since the charts are redrawn often
const chartAt = e => e.target.closest?.("[data-tl]");
for (const type of ["pointermove", "pointerdown"]) document.addEventListener(type, e => {
  const el = chartAt(e);
  document.querySelectorAll("[data-tl]").forEach(x => { if (x !== el && !x.matches(":focus-visible")) hideTip(x); });
  if (!el) return;
  const r = el.querySelector(".tl-plot").getBoundingClientRect(), n = JSON.parse(el.dataset.tl).length;
  showTip(el, Math.floor(((e.clientX - r.left) / r.width) * n));
});
document.addEventListener("focusin", e => { const el = chartAt(e); if (el && el.matches(":focus-visible")) showTip(el, el.dataset.at === undefined ? Infinity : +el.dataset.at); });
document.addEventListener("focusout", e => { const el = chartAt(e); if (el) hideTip(el); });
document.addEventListener("keydown", e => {
  const el = e.target.matches?.("[data-tl]") ? e.target : null, step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (!el) return;
  if (e.key === "Escape") hideTip(el);
  if (step) { e.preventDefault(); showTip(el, (el.dataset.at === undefined ? JSON.parse(el.dataset.tl).length - 1 : +el.dataset.at) + step); }
});
