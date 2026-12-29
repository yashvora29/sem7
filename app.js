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
    NATIVE.load(current.code, current.title);
    queueMicrotask(() => { this.dispatchEvent(new Event("loadedmetadata")); if (this.#keep) this.dispatchEvent(new Event("play")); this.#keep = false; });
  }
  get currentTime() { return this.#t; }
  set currentTime(t) { if (this.#keep) return; this.#t = t; NATIVE.seek(t); }
  set playbackRate(r) { NATIVE.rate(r); }
  play() { NATIVE.play(); return Promise.resolve(); }
  pause() { NATIVE.pause(); }
  fromNative(type, t) {
    if (type === "next") return $("p-next").click();
    if (type === "error") return toast("This episode could not play. Please try again.");
    this.#t = t;
    if (type === "play" || type === "pause") this.paused = type === "pause";
    this.ended = type === "ended";
    this.dispatchEvent(new Event(type));
  }
}
const audio = NATIVE ? new NativeAudio() : $("audio"), view = $("view"), player = $("player");
const ORDER = [3, 4, 1, 2, 5, 6]; // highest marks first
const SPEEDS = [1, 1.15, 1.25, 1.5, 1.75, 0.85];
const AUDIO_CACHE = "saboot-audio";
const SITE = "https://yashvora29.github.io/sem7/";
const APK = "https://github.com/yashvora29/sem7/releases/latest/download/Sem7.apk";

let data, episodes, current = null, saved = new Set(), downloading = new Map();
let filter = 0, query = "", openModules = null, sleepAt = 0, liveLine = -1, seeking = false;

const store = Object.assign(
  { pos: {}, done: {}, known: {}, rate: 1, exam: "2027-01-07", last: null, today: null },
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
const daysLeft = () => Math.round((parseDay(store.exam) - midnight()) / 864e5);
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
  const left = daysLeft(), studyDays = Math.max(1, left - 1); // keep the last day free for revision
  const todo = ORDER.flatMap((m) => episodes.filter((e) => e.m === m && !store.done[e.code])).map((e) => e.code);
  const key = dayKey(midnight());
  if (!store.today || store.today.key !== key || store.today.exam !== store.exam) {
    store.today = { key, exam: store.exam, codes: todo.slice(0, Math.ceil(todo.length / studyDays)) };
    persist();
  }
  const rest = todo.filter((c) => !store.today.codes.includes(c)), days = [];
  for (let i = 1; i < studyDays; i++) {
    const n = Math.ceil(rest.length / (studyDays - i));
    days.push({ offset: i, codes: rest.splice(0, n) });
  }
  return { left, days };
}

/* ---------- Listen ---------- */
function listenPage() {
  const { left } = schedule();
  const today = store.today.codes.map(byCode).filter(Boolean);
  const resume = byCode(store.last);
  const next = resume && resume.audio && !store.done[resume.code] ? resume
    : today.find((e) => e.audio && !store.done[e.code]) || episodes.find((e) => e.audio && !store.done[e.code]);
  const partway = next && (store.pos[next.code] || 0) > 5;
  const count = left > 0 ? [h("b", {}, String(left)), h("span", {}, left === 1 ? "day until" : "days until", h("br"), "your exam")]
    : [h("span", {}, left === 0 ? "Your exam is today. All the best!" : "Exam done. Set a new date in Plan.")];
  if (!openModules) openModules = new Set([next ? next.m : 3]);

  return [
    h("section", { className: "today" },
      h("h1", {}, "Research Methodology"),
      h("div", { className: "count" }, count),
      today.length > 0 && h("h2", {}, today.every((e) => store.done[e.code]) ? "Today's episodes are finished" : "Listen today"),
      h("ul", {}, today.map((e) => h("li", {}, h("button", { type: "button", onclick: () => start(e) },
        h("span", { className: "code" }, e.code), h("span", { className: store.done[e.code] ? "done" : "" }, e.title))))),
      next && h("button", { className: "primary", type: "button", onclick: () => start(next) },
        partway ? `Continue ${next.code} from ${clock(store.pos[next.code])}` : `Play ${next.code}`)),
    h("div", { className: "row" }, h("h2", {}, "All episodes"),
      h("div", {}, h("button", { className: "link", type: "button", onclick: () => share() }, "Share app"), " ",
        !NATIVE && h("button", { className: "link", type: "button", onclick: downloadAll }, "Download all"))),
    !NATIVE && /Android/.test(navigator.userAgent) && h("a", { className: "primary get", href: APK }, "Get the Android app"),
    data.modules.map(moduleCard),
  ];
}

function moduleCard(mod) {
  const eps = episodes.filter((e) => e.m === mod.n), done = eps.filter((e) => store.done[e.code]).length;
  const box = h("details", { className: "module", open: openModules.has(mod.n), style: { "--c": `var(--m${mod.n})` } },
    h("summary", {}, h("span", { className: "num" }, String(mod.n)),
      h("div", {}, h("h3", {}, mod.name), h("small", {}, `${mod.marks} marks, ${done} of ${eps.length} heard`),
        h("div", { className: "pips" }, eps.map((e) => h("i", { style: { "--p": `${progress(e)}%` } }))))),
    eps.map((e) => {
      const at = store.pos[e.code] || 0;
      const status = !e.audio ? "Coming soon" : store.done[e.code] ? `${mins(e.duration)}, heard`
        : at > 5 ? `${mins(e.duration - at)} left` : mins(e.duration);
      return h("div", { className: "ep" + (current === e ? " now" : "") },
        playButton(e),
        h("button", { className: "ep-main", type: "button", disabled: !e.audio, onclick: () => start(e) },
          h("strong", {}, e.title), h("small", {}, `${e.code}, ${status}`)),
        e.audio && h("div", { className: "ep-tools" }, !NATIVE && saveButton(e),
          h("button", { className: "save", type: "button", "aria-label": `Share ${e.title}`, onclick: () => share(e) }, "Share")));
    }));
  box.addEventListener("toggle", () => openModules[box.open ? "add" : "delete"](mod.n));
  return box;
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
  const text = ep ? `Research Methodology podcast: ${ep.title}` : "Research Methodology podcast and exam answers";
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
  }, busy ? `${downloading.get(ep.code)}%` : have ? "Saved" : "Download");
  b.dataset.save = ep.code;
  b.setAttribute("aria-label", have ? `${ep.title} is saved. Remove download` : `Download ${ep.title}`);
  return b;
}
const refreshSave = (ep) => document.querySelectorAll(`[data-save="${ep.code}"]`).forEach((b) => b.replaceWith(saveButton(ep)));

async function download(ep, quiet) {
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
  await (await caches.open(AUDIO_CACHE)).delete(plain(ep.audio));
  saved.delete(plain(ep.audio));
  refreshSave(ep);
}
async function downloadAll() {
  const list = episodes.filter((e) => e.audio && !saved.has(plain(e.audio)));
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
    const found = episodes.filter((e) => !filter || e.m === filter).flatMap((e) => e.answers.map((qa, i) => ({ e, qa, i })))
      .filter(({ qa }) => { const t = [qa.q, ...qa.a].join(" ").toLowerCase(); return words.every((w) => t.includes(w)); });
    list.replaceChildren(...(found.length ? found.map(answerCard) : [h("p", { className: "empty" }, "No answer matches that. Try a shorter word, such as sampling.")]));
  };
  const chip = (n, text) => h("button", { type: "button", "aria-label": n ? `Module ${n}` : "All modules", "aria-pressed": String(filter === n), onclick: (ev) => {
    filter = n;
    ev.target.parentNode.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === ev.target)));
    fill();
  } }, text);
  const total = episodes.reduce((s, e) => s + e.answers.length, 0);
  fill();
  return [
    h("header", { className: "page-head" }, h("h1", {}, "Exam answers"),
      h("p", {}, `${total} answers, each written for 5 marks or more. Try to write one from memory, then open it to check.`)),
    h("input", { className: "search", type: "search", placeholder: "Search, for example: t-test", value: query, "aria-label": "Search answers",
      oninput: (ev) => { query = ev.target.value; fill(); } }),
    h("div", { className: "filters", role: "group", "aria-label": "Filter by module" }, chip(0, "All"), data.modules.map((m) => chip(m.n, String(m.n)))),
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
  const { left, days } = schedule(), base = midnight();
  const row = (offset, codes, note) => {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset);
    return h("div", { className: "day" },
      h("time", { dateTime: dayKey(d) }, offset === 0 ? "Today" : d.toLocaleDateString("en-IN", { weekday: "short" }),
        h("small", {}, d.toLocaleDateString("en-IN", { day: "numeric", month: "short" }))),
      note ? h("p", {}, note) : h("ul", {}, codes.map(byCode).filter(Boolean).map((e) => h("li", { style: color(e) },
        h("span", { className: "code" }, e.code), h("span", {}, e.title + (store.done[e.code] ? " (heard)" : ""))))));
  };
  return [
    h("header", { className: "page-head" }, h("h1", {}, "Your plan"),
      h("p", {}, "The 20-mark modules come first. The day before the exam is kept free for revision, and the plan adjusts as you finish episodes.")),
    h("label", { className: "field" }, "Exam date", h("input", { type: "date", value: store.exam, onchange: (ev) => {
      if (ev.target.value) { store.exam = ev.target.value; persist(); render(); }
    } })),
    left > 0 && row(0, store.today.codes),
    left > 0 && days.filter((d) => d.codes.length).map((d) => row(d.offset, d.codes)),
    left > 1 && row(left - 1, [], "Revise. Open Answers and write the ones you have not ticked."),
    left >= 0 && row(left, [], "Exam day. All the best!"),
    left < 0 && h("p", { className: "empty" }, "That date has passed. Pick your next exam date to get a new plan."),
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
  $("p-chapters").replaceChildren(...ep.chapters.map((c) => h("button", { type: "button", onclick: () => jump(c.t) },
    h("span", {}, clock(c.t)), c.title)));
  const names = { A: "Priya", B: "Rohan", Q: "Exam question", X: "Priya" };
  $("p-lines").replaceChildren(...ep.lines.map((l) => h("button", { type: "button", className: `say ${l.who.toLowerCase()}`, onclick: () => jump(l.t) },
    names[l.who] && h("b", {}, names[l.who]), l.who === "P" ? "Your turn to answer" : l.text)));
  $("p-scroll").scrollTop = 0;
  liveLine = -1;
  if (!NATIVE && "mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: ep.title, artist: "Priya and Rohan", album: "Research Methodology",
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
  return episodes.slice(i + 1).find((e) => e.audio);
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

/* Android back button: close what is open first. Returns false when the app itself should close. */
function backPressed() {
  for (const box of [$("share"), player]) if (box.open) { box.close(); return true; }
  if (shown !== "listen") { location.hash = "listen"; return true; }
  return false;
}

/* ---------- start ---------- */
const PAGES = { listen: listenPage, answers: answersPage, plan: planPage };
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
    openModules = (openModules || new Set()).add(linked.m);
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
  episodes = data.modules.flatMap((m) => m.episodes.map((e) => ({ ...e, m: m.n })));
  if (!NATIVE && "caches" in window) {
    const keys = await (await caches.open(AUDIO_CACHE)).keys();
    saved = new Set(keys.map((r) => new URL(r.url).pathname.split("/").slice(-2).join("/")));
  }
  showRate();
  const last = byCode(store.last);
  if (last && last.audio) load(last);
  render();
})();
