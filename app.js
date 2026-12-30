"use strict";
const $ = (id) => document.getElementById(id);
const NATIVE = window.Native; // present only inside the Android app
/* Stands in for the <audio> element there, so sound keeps playing with the screen off. */
class NativeAudio extends EventTarget {
  paused = true; ended = false; readyState = 1; duration = 0; defaultPlaybackRate = 1; #t = 0; #keep = false;
  set src(url) {
    this.ended = false;
    this.duration = current.duration;
    this.#keep = NATIVE.playing() === current.code; // reopened while this episode is already playing
    this.paused = !this.#keep;
    if (!this.#keep) this.#t = 0;
    NATIVE.load(current.code, current.title, subjectOf(current).name);
    queueMicrotask(() => { this.dispatchEvent(new Event("loadedmetadata")); if (this.#keep) this.dispatchEvent(new Event("play")); this.#keep = false; });
  }
  get currentTime() { return this.#t; }
  set currentTime(t) { if (this.#keep) return; this.#t = t; NATIVE.seek(t); }
  set playbackRate(r) { NATIVE.rate(r); }
  play() { NATIVE.play(); return Promise.resolve(); }
  pause() { NATIVE.pause(); }
  fromNative(type, t) {
    if (type === "next") return $("p-next").click();
    if (type === "error") return toast("This episode could not play. Check your internet, or download it on Wi-Fi first.");
    this.#t = t;
    if (type === "play" || type === "pause") this.paused = type === "pause";
    this.ended = type === "ended";
    this.dispatchEvent(new Event(type));
  }
}
const audio = NATIVE ? new NativeAudio() : $("audio"), view = $("view"), player = $("player");
const SPEEDS = [1, 1.15, 1.25, 1.5, 1.75, 0.85];
const AUDIO_CACHE = "saboot-audio";
const SITE = "https://yashvora29.github.io/sem7/";
const VIDEOS = "https://github.com/yashvora29/sem7/releases/download/videos/"; // too big to bundle, so these are streamed
const APK = "https://github.com/yashvora29/sem7/releases/latest/download/Sem7.apk";

let data, episodes, current = null, saved = new Set(), downloading = new Map();
let filter = 0, query = "", openModules = null, sleepAt = 0, liveLine = -1, seeking = false;

const store = Object.assign(
  { pos: {}, done: {}, known: {}, seen: {}, rate: 1, subject: "M", exam: "2027-01-07", exams: {}, last: null, plans: {} },
  (() => { try { return JSON.parse(localStorage.saboot || "{}"); } catch { return {}; } })());
const persist = () => { try { localStorage.saboot = JSON.stringify(store); } catch { /* storage full or blocked */ } };

/* ---------- helpers ---------- */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "style") for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else if (k.startsWith("aria-")) el.setAttribute(k, v);
    else el[k] = v;
  }
  el.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}
const clock = (s) => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const mins = (s) => `${Math.max(1, Math.round(s / 60))} min`;
const midnight = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const parseDay = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
// "exam" is the Research Methodology date from the first version; the other subjects are in "exams"
const examDate = () => (store.subject === "M" ? store.exam : store.exams[store.subject] || "");
const setExam = (d) => { if (store.subject === "M") store.exam = d; else store.exams[store.subject] = d; };
const daysLeft = () => (examDate() ? Math.round((parseDay(examDate()) - midnight()) / 864e5) : null); // null: no date chosen yet
const subjectOf = (ep) => data.subjects.find((x) => x.s === ep.s);
const mine = () => episodes.filter((e) => e.s === store.subject);
const myModules = () => data.modules.filter((m) => m.s === store.subject);
const byMarks = () => [...myModules()].sort((a, b) => b.marks - a.marks).map((m) => m.n); // highest marks first
function subjectSwitch() {
  return h("div", { className: "subjects", role: "group", "aria-label": "Subject" }, data.subjects.map((x) =>
    h("button", { type: "button", "aria-pressed": String(x.s === store.subject), onclick: () => {
      if (x.s === store.subject) return;
      store.subject = x.s;
      filter = 0; query = ""; shown = "";
      persist();
      render();
    } }, x.name)));
}
const color = (ep) => ({ "--c": `var(--m${ep.m})` });
const byCode = (code) => episodes.find((e) => e.code === code);
const progress = (ep) => store.done[ep.code] ? 100 : ep.duration ? Math.min(100, (store.pos[ep.code] || 0) / ep.duration * 100) : 0;
const plain = (url) => url.split("?")[0];
let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  if ($("toast").showPopover) { if ($("toast").matches(":popover-open")) $("toast").hidePopover(); $("toast").showPopover(); } // stay above open dialogs
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 3200);
}

/* ---------- study plan ---------- */
function schedule() {
  const exam = examDate(), left = daysLeft();
  const todo = byMarks().flatMap((m) => mine().filter((e) => e.m === m && !store.done[e.code])).map((e) => e.code);
  const key = dayKey(midnight());
  // Keep the last day free for revision. Without an exam date, suggest three episodes a day.
  const studyDays = left === null ? Math.max(1, Math.ceil(todo.length / 3)) : Math.max(1, left - 1);
  let today = store.plans[store.subject];
  if (!today || today.key !== key || today.exam !== exam) {
    today = store.plans[store.subject] = { key, exam, codes: todo.slice(0, Math.ceil(todo.length / studyDays)) };
    persist();
  }
  const rest = todo.filter((c) => !today.codes.includes(c)), days = [];
  for (let i = 1; i < studyDays; i++) {
    const n = Math.ceil(rest.length / (studyDays - i));
    days.push({ offset: i, codes: rest.splice(0, n) });
  }
  return { left, days, codes: today.codes };
}

/* ---------- Home ---------- */
const iPhone = /iPhone|iPad|iPod/.test(navigator.userAgent) && !navigator.standalone;
const stories = () => mine().filter((e) => e.story);
const nextStory = () => stories().find((e) => !store.seen[e.code]);
function storyCard(ep) {
  const seen = !!store.seen[ep.code];
  return h("button", { className: "story" + (seen ? " seen" : ""), type: "button", style: color(ep),
    "aria-label": `Watch the story of ${ep.title}${seen ? ", watched" : ""}`, onclick: () => watch(ep, true) },
    h("span", { className: "pic" }, h("img", { src: `${NATIVE ? SITE : ""}thumb-${ep.code}.jpg`, alt: "", loading: "lazy", width: 300, height: 296, onerror: (ev) => ev.target.remove() }),
      h("i", {}, seen ? "Watched" : "")),
    h("strong", {}, ep.title), h("small", {}, ep.code));
}
function listenPage() {
  const { left, codes } = schedule();
  const today = codes.map(byCode).filter(Boolean);
  const resume = byCode(store.last);
  const next = resume && resume.s === store.subject && resume.audio && !store.done[resume.code] ? resume
    : today.find((e) => e.audio && !store.done[e.code]) || mine().find((e) => e.audio && !store.done[e.code]);
  const partway = next && (store.pos[next.code] || 0) > 5;
  const count = left === null ? [h("a", { className: "link", href: "#plan" }, "Set your exam date")]
    : left > 0 ? [h("b", {}, String(left)), h("span", {}, left === 1 ? "day until" : "days until", h("br"), "your exam")]
    : [h("span", {}, left === 0 ? "Your exam is today. All the best!" : "Exam done. Set a new date in Plan.")];
  const heard = mine().filter((e) => store.done[e.code]).length, all = mine().length;
  if (!openModules) openModules = new Set();
  const row = stories(), from = nextStory(), first = from ? row.indexOf(from) : 0;

  return [
    h("section", { className: "today" },
      subjectSwitch(),
      h("div", { className: "count" }, count),
      h("div", { className: "bar", role: "img", "aria-label": `${heard} of ${all} episodes heard` }, h("i", { style: { width: `${heard / all * 100}%` } })),
      h("p", { className: "heard" }, `${heard} of ${all} episodes heard`),
      next && h("button", { className: "continue", type: "button", onclick: () => start(next) },
        h("span", { className: "round" }),
        h("span", {}, h("small", {}, partway ? `Continue from ${clock(store.pos[next.code])}` : heard ? "Play next" : "Start here"), h("strong", {}, next.title)))),
    row.length > 0 && h("div", { className: "row" }, h("h2", {}, "Watch a story"), h("a", { className: "link", href: "#videos" }, `All ${row.length} videos`)),
    row.length > 0 && h("div", { className: "shelf" }, [...row.slice(first), ...row.slice(0, first)].slice(0, 8).map(storyCard)),
    today.length > 0 && [h("div", { className: "row" }, h("h2", {}, today.every((e) => store.done[e.code]) ? "Today is finished" : "Listen today"),
      h("small", {}, `${today.filter((e) => store.done[e.code]).length} of ${today.length} done`)),
      h("div", { className: "card" }, today.map(episodeRow))],
    h("div", { className: "row" }, h("h2", {}, "All episodes")),
    myModules().map(moduleCard),
    iPhone && !store.hint && h("div", { className: "hint" }, h("p", {}, h("strong", {}, "Keep Sem7 on your iPhone"), "In Safari, tap Share, then Add to Home Screen."),
      h("button", { type: "button", onclick: (ev) => { store.hint = 1; persist(); ev.target.closest(".hint").remove(); } }, "Got it")),
    !NATIVE && /Android/.test(navigator.userAgent) && h("a", { className: "primary get", href: APK }, "Get the Android app"),
    h("div", { className: "extras" }, h("button", { type: "button", onclick: downloadAll }, "Download all"),
      h("button", { type: "button", onclick: () => share() }, "Share app")),
  ];
}

function moduleCard(mod) {
  const key = mod.s + mod.n, eps = mine().filter((e) => e.m === mod.n), done = eps.filter((e) => store.done[e.code]).length;
  const box = h("details", { className: "module", open: openModules.has(key), style: { "--c": `var(--m${mod.n})` } },
    h("summary", {}, h("span", { className: "num" }, String(mod.n)),
      h("div", {}, h("h3", {}, mod.name), h("small", {}, `${mod.marks} marks, ${done} of ${eps.length} heard`),
        h("div", { className: "pips" }, eps.map((e) => h("i", { style: { "--p": `${progress(e)}%` } }))))),
    eps.map(episodeRow));
  box.addEventListener("toggle", () => openModules[box.open ? "add" : "delete"](key));
  return box;
}
function statusText(e) {
  const at = store.pos[e.code] || 0;
  const time = !e.audio ? "Coming soon" : store.done[e.code] ? "Heard" : at > 5 ? `${mins(e.duration - at)} left` : mins(e.duration);
  const kept = downloading.has(e.code) ? `, downloading ${downloading.get(e.code)}%` : e.audio && saved.has(plain(e.audio)) ? ", downloaded" : "";
  return `${e.code}, ${time}${kept}`;
}
function episodeRow(e) {
  const info = h("small", {}, statusText(e));
  info.dataset.status = e.code;
  return h("div", { className: "ep" + (current === e ? " now" : ""), style: color(e) },
    playButton(e),
    h("button", { className: "ep-main", type: "button", disabled: !e.audio, onclick: () => start(e) }, h("strong", {}, e.title), info),
    e.story && h("button", { className: "chip", type: "button", "aria-label": `Watch the story of ${e.title}`, onclick: () => watch(e, true) }, "Story"),
    e.audio && h("button", { className: "dots", type: "button", "aria-label": `More for ${e.title}`, onclick: () => more(e) }));
}
/* Everything else for one episode, in a sheet, so the list itself stays simple */
function more(e) {
  const act = (text, fn) => h("button", { type: "button", onclick: () => { $("more").close(); fn(); } }, text);
  $("m-title").textContent = e.title;
  $("m-info").textContent = statusText(e);
  $("m-info").dataset.status = e.code;
  $("m-actions").replaceChildren(...[act("Listen", () => start(e)),
    e.story && act("Watch the story", () => watch(e, true)),
    e.video && act("Watch the full video", () => watch(e)),
    saveButton(e), act("Share", () => share(e))].filter(Boolean));
  $("more").showModal();
}
$("m-close").onclick = () => $("more").close();

/* ---------- Videos ---------- */
function videosPage() {
  const list = stories(), seen = list.filter((e) => store.seen[e.code]).length, next = nextStory();
  const other = data.subjects.find((x) => x.s !== store.subject && episodes.some((e) => e.s === x.s && e.story));
  return [
    h("header", { className: "page-head" }, subjectSwitch(), h("h1", {}, "Story videos"),
      list.length > 0 && h("p", {}, `Each topic as a funny story in under 2 minutes. ${seen} of ${list.length} watched.`)),
    next && seen > 0 && h("button", { className: "primary first", type: "button", onclick: () => watch(next, true) }, `Watch next: ${next.title}`),
    !list.length && h("div", { className: "none" }, h("p", {}, `There are no videos for ${data.subjects.find((x) => x.s === store.subject).name} yet. You can still listen to every episode.`),
      other && h("button", { className: "primary", type: "button", onclick: () => { store.subject = other.s; persist(); shown = ""; render(); } }, `See ${other.name} videos`)),
    myModules().map((m) => {
      const eps = list.filter((e) => e.m === m.n);
      return eps.length > 0 && h("section", { style: { "--c": `var(--m${m.n})` } }, h("h2", { className: "mod" }, h("span", {}, String(m.n)), m.name), h("div", { className: "grid" }, eps.map(storyCard)));
    }),
  ];
}

/* Plays right in the list, without opening the full player */
function playButton(ep) {
  const b = h("button", { className: "round", type: "button", disabled: !ep.audio, onclick: () => {
    if (current === ep) return toggle();
    load(ep);
    play();
  } });
  b.dataset.play = ep.code;
  markPlaying(b);
  return b;
}
function markPlaying(b) {
  const on = !!current && current.code === b.dataset.play && !audio.paused;
  b.classList.toggle("playing", on);
  b.setAttribute("aria-label", `${on ? "Pause" : "Play"} ${byCode(b.dataset.play).title}`);
  b.closest(".ep")?.classList.toggle("now", !!current && current.code === b.dataset.play);
}

/* ---------- sharing ---------- */
function share(ep) {
  const url = ep ? `${SITE}#${ep.code}` : SITE;
  const text = ep ? `${subjectOf(ep).name} podcast: ${ep.title}` : `Sem7 podcast and exam answers: ${data.subjects.map((x) => x.name).join(", ")}`;
  $("s-title").textContent = ep ? `Share ${ep.title}` : "Share the Sem7 app";
  $("s-link").textContent = url;
  $("s-whatsapp").href = `https://wa.me/?text=${encodeURIComponent(`${text}\n${url}`)}`;
  $("share").showModal();
}
$("s-close").onclick = () => $("share").close();
$("s-copy").onclick = async () => {
  try {
    if (NATIVE) NATIVE.copy($("s-link").textContent);
    else await navigator.clipboard.writeText($("s-link").textContent);
    $("share").close();
    toast("Link copied. Paste it in WhatsApp.");
  } catch {
    getSelection().selectAllChildren($("s-link"));
    toast("Press and hold the selected link to copy it.");
  }
};
$("p-share").onclick = () => share(current);

/* ---------- offline downloads ---------- */
function saveButton(ep) {
  const busy = downloading.has(ep.code), have = saved.has(plain(ep.audio));
  const b = h("button", {
    className: "save" + (have ? " saved" : ""), type: "button", disabled: busy,
    onclick: () => (have ? removeDownload(ep) : download(ep)),
  }, busy ? `Downloading ${downloading.get(ep.code)}%` : have ? "Remove download" : "Download");
  b.dataset.save = ep.code;
  b.setAttribute("aria-label", have ? `${ep.title} is saved. Remove download` : `Download ${ep.title}`);
  return b;
}
const refreshSave = (ep) => { refreshStatus(ep); refreshButtons(ep); };
const refreshButtons = (ep) => document.querySelectorAll(`[data-save="${ep.code}"]`).forEach((b) => b.replaceWith(saveButton(ep)));
const refreshStatus = (ep) => document.querySelectorAll(`[data-status="${ep.code}"]`).forEach((x) => { x.textContent = statusText(ep); });

/* Inside the Android app the phone itself downloads and keeps the files. */
const nativeWaiting = new Map();
function nativeDownload(code, pct) { // pct: 0 to 99 while running, 100 when saved, -1 when it failed
  const ep = byCode(code);
  if (pct >= 0 && pct < 100) { downloading.set(code, pct); return refreshSave(ep); }
  downloading.delete(code);
  if (pct === 100) saved.add(plain(ep.audio));
  refreshSave(ep);
  nativeWaiting.get(code)?.(pct === 100);
  nativeWaiting.delete(code);
}
async function download(ep, quiet) {
  if (NATIVE) {
    if (downloading.has(ep.code)) return true;
    downloading.set(ep.code, 0);
    refreshSave(ep);
    const ok = await new Promise((done) => { nativeWaiting.set(ep.code, done); NATIVE.download(ep.code); });
    if (!ok) toast(`${ep.code} did not download. Check your internet or free space, then try again.`);
    else if (!quiet) toast(`${ep.code} is saved. You can play it without internet.`);
    return ok;
  }
  if (!("caches" in window)) { toast("This browser cannot save episodes for offline use."); return false; }
  if (downloading.has(ep.code)) return true;
  downloading.set(ep.code, 0);
  refreshSave(ep);
  try {
    const res = await fetch(ep.audio);
    if (!res.ok) throw new Error(res.status);
    const reader = res.body.getReader(), parts = [];
    let got = 0;
    for (let r; !(r = await reader.read()).done;) {
      parts.push(r.value);
      got += r.value.length;
      const pct = Math.min(99, Math.round(got / ep.size * 100));
      if (pct !== downloading.get(ep.code)) { downloading.set(ep.code, pct); refreshSave(ep); }
    }
    if (got !== ep.size) throw new Error("incomplete");
    const cache = await caches.open(AUDIO_CACHE);
    await cache.put(plain(ep.audio), new Response(new Blob(parts, { type: "audio/mpeg" }),
      { headers: { "Content-Type": "audio/mpeg", "Content-Length": String(got) } }));
    saved.add(plain(ep.audio));
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
    if (!quiet) toast(`${ep.code} is saved. You can play it without internet.`);
    return true;
  } catch {
    toast(`${ep.code} did not download. Check your internet or free space, then try again.`);
    return false;
  } finally {
    downloading.delete(ep.code);
    refreshSave(ep);
  }
}
async function removeDownload(ep) {
  if (!confirm(`Remove the download of "${ep.title}"? You can download it again later.`)) return;
  if (NATIVE) NATIVE.removeDownload(ep.code);
  else await (await caches.open(AUDIO_CACHE)).delete(plain(ep.audio));
  saved.delete(plain(ep.audio));
  refreshSave(ep);
}
async function downloadAll() {
  const list = mine().filter((e) => e.audio && !saved.has(plain(e.audio)));
  if (!list.length) return toast("Every finished episode is already saved.");
  const mb = Math.round(list.reduce((s, e) => s + e.size, 0) / 1e6);
  if (!confirm(`Download ${list.length} episodes (about ${mb} MB)?`)) return;
  for (const ep of list) if (!await download(ep, true)) return;
  toast(`${list.length} episodes saved. You can listen without internet.`);
}

/* ---------- Answers ---------- */
function answersPage() {
  const list = h("div");
  const fill = () => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const found = mine().filter((e) => !filter || e.m === filter).flatMap((e) => e.answers.map((qa, i) => ({ e, qa, i })))
      .filter(({ qa }) => { const t = [qa.q, ...qa.a].join(" ").toLowerCase(); return words.every((w) => t.includes(w)); });
    list.replaceChildren(...(found.length ? found.map(answerCard) : [h("p", { className: "empty" }, "No answer matches that. Try a shorter word.")]));
  };
  const chip = (n, text) => h("button", { type: "button", "aria-label": n ? `Module ${n}` : "All modules", "aria-pressed": String(filter === n), onclick: (ev) => {
    filter = n;
    ev.target.parentNode.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === ev.target)));
    fill();
  } }, text);
  const total = mine().reduce((s, e) => s + e.answers.length, 0);
  fill();
  return [
    h("header", { className: "page-head" }, subjectSwitch(), h("h1", {}, "Exam answers"),
      h("p", {}, `${total} answers, each written for 5 marks or more. Try to write one from memory, then open it to check.`)),
    h("input", { className: "search", type: "search", placeholder: `Search, for example: ${{ M: "t-test", CS: "firewall", ML: "entropy" }[store.subject]}`, value: query, "aria-label": "Search answers",
      oninput: (ev) => { query = ev.target.value; fill(); } }),
    h("div", { className: "filters", role: "group", "aria-label": "Filter by module" }, chip(0, "All"), myModules().map((m) => chip(m.n, String(m.n)))),
    list,
  ];
}
function answerCard({ e, qa, i }) {
  const id = `${e.code}#${i}`;
  const chapter = e.chapters && e.chapters.filter((c) => c.answer)[i];
  const tick = h("em", {}, store.known[id] ? "I know this" : "");
  const know = h("button", { type: "button", className: store.known[id] ? "on" : "", "aria-pressed": String(!!store.known[id]), onclick: () => {
    if (store.known[id]) delete store.known[id]; else store.known[id] = 1;
    persist();
    know.className = store.known[id] ? "on" : "";
    know.setAttribute("aria-pressed", String(!!store.known[id]));
    tick.textContent = store.known[id] ? "I know this" : "";
  } }, "I can write this");
  return h("details", { className: "qa", style: color(e) },
    h("summary", {}, h("span", {}, h("span", { className: "code" }, e.code), qa.q), tick),
    h("div", { className: "body" }, qa.a.map((p) => h("p", {}, p)), qa.n.map((n) => h("pre", {}, n.split(" | ").join("\n"))),
      h("div", { className: "actions" }, know, chapter && h("button", { type: "button", onclick: () => start(e, chapter.t) }, "Listen to this"))));
}

/* ---------- Plan ---------- */
function planPage() {
  const { left, days, codes: todays } = schedule(), base = midnight();
  const row = (offset, codes, note) => {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset);
    return h("div", { className: "day" },
      h("time", { dateTime: dayKey(d) }, offset === 0 ? "Today" : d.toLocaleDateString("en-IN", { weekday: "short" }),
        h("small", {}, d.toLocaleDateString("en-IN", { day: "numeric", month: "short" }))),
      note ? h("p", {}, note) : h("ul", {}, codes.map(byCode).filter(Boolean).map((e) => h("li", { style: color(e) },
        h("span", { className: "code" }, e.code), h("span", {}, e.title + (store.done[e.code] ? " (heard)" : ""))))));
  };
  return [
    h("header", { className: "page-head" }, subjectSwitch(), h("h1", {}, "Your plan"),
      h("p", {}, "The modules with the most marks come first. The day before the exam is kept free for revision, and the plan adjusts as you finish episodes.")),
    h("label", { className: "field" }, "Exam date", h("input", { type: "date", value: examDate(), onchange: (ev) => {
      if (ev.target.value) { setExam(ev.target.value); persist(); render(); }
    } })),
    left === null && h("p", { className: "empty" }, "Choose your exam date above to fit the plan to it. Until then, this is three episodes a day."),
    (left === null || left > 0) && row(0, todays),
    (left === null || left > 0) && days.filter((d) => d.codes.length).map((d) => row(d.offset, d.codes)),
    left > 1 && row(left - 1, [], "Revise. Open Answers and write the ones you have not ticked."),
    left !== null && left >= 0 && row(left, [], "Exam day. All the best!"),
    left !== null && left < 0 && h("p", { className: "empty" }, "That date has passed. Pick your next exam date to get a new plan."),
  ];
}

/* ---------- player ---------- */
function load(ep, at) {
  current = ep;
  store.last = ep.code;
  persist();
  const from = at ?? (store.done[ep.code] ? 0 : store.pos[ep.code] || 0);
  audio.src = ep.audio;
  audio.addEventListener("loadedmetadata", () => { audio.currentTime = from; }, { once: true });
  audio.defaultPlaybackRate = audio.playbackRate = store.rate;
  $("mini").hidden = false;
  $("mini-code").textContent = $("p-code").textContent = ep.code;
  $("mini-title").textContent = $("p-title").textContent = ep.title;
  $("p-seek").max = Math.floor(ep.duration);
  $("p-watch").hidden = !ep.video;
  $("p-chapters").replaceChildren(...ep.chapters.map((c) => h("button", { type: "button", onclick: () => jump(c.t) },
    h("span", {}, clock(c.t)), c.title)));
  const names = { A: "Priya", B: "Rohan", Q: "Exam question", X: "Priya" };
  $("p-lines").replaceChildren(...ep.lines.map((l) => h("button", { type: "button", className: `say ${l.who.toLowerCase()}`, onclick: () => jump(l.t) },
    names[l.who] && h("b", {}, names[l.who]), l.who === "P" ? "Your turn to answer" : l.text)));
  $("p-scroll").scrollTop = 0;
  liveLine = -1;
  if (!NATIVE && "mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: ep.title, artist: "Priya and Rohan", album: subjectOf(ep).name,
      artwork: [{ src: "icon-512.png", sizes: "512x512", type: "image/png" }] });
  }
  paint(from);
}
function start(ep, at) {
  if (!ep.audio) return toast(`${ep.code} is not ready yet.`);
  if (current !== ep) load(ep, at);
  else if (at !== undefined) audio.currentTime = at;
  if (!player.open) player.showModal();
  play();
}
const play = () => audio.play().catch((e) => {
  if (e.name !== "AbortError") toast(navigator.onLine ? "This episode could not play. Please try again." : "You are offline and this episode is not downloaded.");
});
const toggle = () => (audio.paused ? play() : audio.pause());
const jump = (t) => { audio.currentTime = Math.max(0, Math.min(t, audio.duration || current.duration)); paint(audio.currentTime); };
function nextEpisode() {
  const i = episodes.indexOf(current);
  return episodes.slice(i + 1).find((e) => e.audio && e.s === current.s);
}
function paint(t) {
  if (!current) return;
  if (!seeking) $("p-seek").value = t;
  $("p-seek").style.setProperty("--p", `${$("p-seek").value / current.duration * 100}%`);
  $("p-now").textContent = clock(t);
  $("p-left").textContent = `${clock(current.duration - t)} left`;
  $("mini-bar").firstElementChild.style.width = `${t / current.duration * 100}%`;
  let i = current.lines.length - 1;
  while (i > 0 && current.lines[i].t > t + 0.05) i--;
  if (i !== liveLine) {
    const rows = $("p-lines").children;
    if (rows[liveLine]) rows[liveLine].classList.remove("live");
    rows[i].classList.add("live");
    liveLine = i;
    if (player.open && i > 0 && Date.now() - lastTouch > 4000) {
      const box = $("p-scroll");
      box.scrollTop = rows[i].offsetTop - box.offsetTop - box.clientHeight * 0.3;
    }
  }
}
let lastTouch = 0, lastSave = 0;
for (const ev of ["wheel", "touchmove"]) $("p-scroll").addEventListener(ev, () => { lastTouch = Date.now(); }, { passive: true });

audio.addEventListener("timeupdate", () => {
  if (!current || audio.readyState < 1) return;
  paint(audio.currentTime);
  if (Date.now() - lastSave > 3000 && !audio.paused) { lastSave = Date.now(); store.pos[current.code] = Math.floor(audio.currentTime); persist(); }
  if (sleepAt && Date.now() > sleepAt) { audio.pause(); sleepAt = 0; $("p-sleep").textContent = "Sleep timer"; }
});
for (const ev of ["play", "pause"]) audio.addEventListener(ev, () => {
  for (const b of [$("p-play"), $("mini-play")]) { b.classList.toggle("playing", !audio.paused); b.setAttribute("aria-label", audio.paused ? "Play" : "Pause"); }
  document.querySelectorAll("[data-play]").forEach(markPlaying);
  if (audio.paused && current && !audio.ended) { store.pos[current.code] = Math.floor(audio.currentTime); persist(); }
});
audio.addEventListener("ended", () => {
  store.done[current.code] = 1;
  delete store.pos[current.code];
  persist();
  const next = nextEpisode();
  if (next && !sleepAt) { load(next); play(); }
  render();
});

$("p-play").onclick = $("mini-play").onclick = toggle;
$("mini-open").onclick = () => player.showModal();
$("p-close").onclick = () => player.close();
player.addEventListener("close", render);
$("p-back").onclick = () => jump(audio.currentTime - 15);
$("p-fwd").onclick = () => jump(audio.currentTime + 15);
$("p-next").onclick = () => { const n = nextEpisode(); if (n) { load(n); play(); } else toast("This is the last finished episode."); };
$("p-seek").oninput = (ev) => { seeking = true; $("p-now").textContent = clock(ev.target.value); };
$("p-seek").onchange = (ev) => { seeking = false; jump(Number(ev.target.value)); };
const showRate = () => { $("p-speed").textContent = `${store.rate}x`; };
$("p-speed").onclick = () => {
  store.rate = SPEEDS[(SPEEDS.indexOf(store.rate) + 1) % SPEEDS.length];
  audio.defaultPlaybackRate = audio.playbackRate = store.rate;
  persist();
  showRate();
};
const SLEEP = [0, 15, 30, 45];
let sleepStep = 0;
$("p-sleep").onclick = () => {
  sleepStep = (sleepAt ? sleepStep + 1 : 1) % SLEEP.length;
  sleepAt = SLEEP[sleepStep] ? Date.now() + SLEEP[sleepStep] * 6e4 : 0;
  $("p-sleep").textContent = sleepAt ? `Stops in ${SLEEP[sleepStep]} min` : "Sleep timer";
};
if (!NATIVE && "mediaSession" in navigator) {
  const on = (name, fn) => { try { navigator.mediaSession.setActionHandler(name, fn); } catch { /* not supported */ } };
  on("play", play);
  on("pause", () => audio.pause());
  on("seekbackward", () => jump(audio.currentTime - 15));
  on("seekforward", () => jump(audio.currentTime + 15));
  on("nexttrack", () => $("p-next").click());
}

/* ---------- video ---------- */
function addVideos(codes) {
  const fresh = codes.map(byCode).filter((e) => e && e.audio && !e.video);
  for (const e of fresh) e.video = `${VIDEOS}${e.code}.mp4`;
  return fresh.length > 0;
}
/* Story videos are short, with their own narration, so they do not share the episode's place. */
function addStories(codes) {
  const fresh = codes.map(byCode).filter((e) => e && !e.story);
  for (const e of fresh) e.story = `${VIDEOS}story-${e.code}.mp4`;
  return fresh.length > 0;
}
/* A video has the same sound and timing as its episode, so the place is carried over both ways. */
const video = $("w-video");
let videoSaved = 0, story = null; // story: the episode whose story is on screen
async function watch(ep, asStory = false) {
  story = asStory ? ep : null;
  const from = current === ep ? audio.currentTime : store.done[ep.code] ? 0 : store.pos[ep.code] || 0;
  if (current) audio.pause();
  if (!story && current !== ep) load(ep); // a story leaves your place in the episodes alone
  $("w-title").textContent = ep.title;
  $("w-next").hidden = !story || !storyAfter(ep);
  if (!$("watch").open) $("watch").showModal();
  try {
    video.poster = story ? `${NATIVE ? SITE : ""}thumb-${ep.code}.jpg` : "";
    video.src = story ? ep.story : ep.video;
    video.addEventListener("loadedmetadata", () => { video.currentTime = !story && from < ep.duration - 2 ? from : 0; }, { once: true });
    video.defaultPlaybackRate = video.playbackRate = story ? 1 : store.rate;
    await video.play();
  } catch (e) {
    if ($("watch").open && e.name !== "AbortError" && e.name !== "NotAllowedError") toast(navigator.onLine ? "This video could not play. Please try again." : "This video needs internet. The audio works without it.");
  }
}
const storyAfter = (ep) => { const all = stories(); return all[all.indexOf(ep) + 1]; };
$("w-next").onclick = () => watch(storyAfter(story), true);
video.addEventListener("play", () => { if (current) audio.pause(); });
audio.addEventListener("play", () => video.pause()); // for example from the lock screen
video.addEventListener("timeupdate", () => {
  if (story || !$("watch").open || video.paused || Date.now() - videoSaved < 3000) return;
  videoSaved = Date.now();
  store.pos[current.code] = Math.floor(video.currentTime);
  persist();
});
video.addEventListener("ended", () => {
  if (story) {
    store.seen[story.code] = 1;
    persist();
    const next = storyAfter(story);
    if (next) return watch(next, true);
  }
  $("watch").close();
});
document.addEventListener("visibilitychange", () => { if (document.hidden) video.pause(); });
$("watch").addEventListener("close", () => {
  const at = video.currentTime, ended = video.ended, loaded = video.readyState > 0;
  video.pause();
  video.removeAttribute("src");
  video.load();
  if (loaded && !story) {
    if (ended) { store.done[current.code] = 1; delete store.pos[current.code]; } else store.pos[current.code] = Math.floor(at);
    persist();
    jump(ended ? 0 : at);
  }
  render();
});
$("w-close").onclick = () => $("watch").close();
$("p-watch").onclick = () => watch(current);

/* Android back button: close what is open first. Returns false when the app itself should close. */
function backPressed() {
  for (const box of [$("share"), $("more"), $("watch"), player]) if (box.open) { box.close(); return true; }
  if (shown !== "listen") { location.hash = "listen"; return true; }
  return false;
}

/* ---------- start ---------- */
const PAGES = { listen: listenPage, videos: videosPage, answers: answersPage, plan: planPage };
let shown = "";
function render() {
  const linked = byCode(location.hash.slice(1)); // a shared link such as #M3-E1
  if (linked) {
    history.replaceState(null, "", "#listen");
    if (!linked.audio) toast(`${linked.code} is not ready yet.`);
    else {
      if (current !== linked) { audio.pause(); load(linked); }
      if (!player.open) player.showModal();
    }
    store.subject = linked.s;
    persist();
    openModules = (openModules || new Set()).add(linked.s + linked.m);
  }
  const name = PAGES[location.hash.slice(1)] ? location.hash.slice(1) : "listen";
  if (name === shown && name === "answers") return; // keep open answers and typed search as they are
  const keep = name === shown ? scrollY : 0;
  view.replaceChildren(...PAGES[name]().flat(2).filter(Boolean));
  document.querySelectorAll("nav a").forEach((a) => (a.hash === `#${name}` ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  shown = name;
  scrollTo(0, keep);
}
addEventListener("hashchange", render);

(async () => {
  if (!NATIVE && "serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  try {
    const res = await fetch("data.json");
    if (!res.ok) throw new Error(res.status);
    data = await res.json();
  } catch {
    view.replaceChildren(h("p", { className: "empty" }, "The episodes could not load. Check your internet and open the app again."));
    return;
  }
  if (!data.subjects.some((x) => x.s === store.subject)) store.subject = "M";
  episodes = data.modules.flatMap((m) => m.episodes.map((e) => ({ ...e, s: m.s, m: m.n })));
  if (NATIVE) {
    const have = new Set(NATIVE.downloads().split(","));
    for (const e of episodes) {
      if (e.audio && have.has(e.code)) saved.add(plain(e.audio));
      if (e.video) e.video = `${VIDEOS}${e.code}.mp4`; // nothing is bundled in the Android app
    }
  } else if ("caches" in window) {
    const keys = await (await caches.open(AUDIO_CACHE)).keys();
    saved = new Set(keys.map((r) => new URL(r.url).pathname.split("/").slice(-2).join("/")));
  }
  try { addStories(JSON.parse(localStorage.sem7stories || "[]")); } catch { /* list is fetched again below */ }
  try { addVideos(JSON.parse(localStorage.sem7videos || "[]")); } catch { /* list is fetched again below */ }
  // The list on the website can grow without an app update.
  fetch(`${SITE}videos.json`, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : [])).then((codes) => {
    if (!codes.length) return;
    try { localStorage.sem7videos = JSON.stringify(codes); } catch { /* storage full or blocked */ }
    if (addVideos(codes) && ["listen", "videos"].includes(shown)) render();
    if (current) $("p-watch").hidden = !current.video;
  }).catch(() => {});
  fetch(`${SITE}stories.json`, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : [])).then((codes) => {
    if (!codes.length) return;
    try { localStorage.sem7stories = JSON.stringify(codes); } catch { /* storage full or blocked */ }
    if (addStories(codes) && ["listen", "videos"].includes(shown)) render();
  }).catch(() => {});
  showRate();
  const last = byCode(store.last);
  if (last && last.audio) load(last);
  render();
})();
