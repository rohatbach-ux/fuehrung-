import {
  ROLE, GOALS, PHASES, WEEKLY_REVIEW, MODULES, moduleById, IMPULSES, impulseById, CARDS, TYPE_LABEL, DEEPEN, PROJECT_PROMPT, NOTEBOOK_NAME, COPILOT_NOTEBOOK_PROMPT, AGENDA_PAGE, APP_URL,
} from "./content.js";
import { md, stripEmoji } from "./md.js";

// ---------- Speicher (nur lokal auf diesem Gerät) ----------
const KEY = "fk-state-v1";
const DEFAULT_START = "2027-01-01";

function defaultState() {
  return {
    v: 1,
    roleStart: DEFAULT_START,
    speed: 1.5,
    context: "",
    workMail: "",       // dienstliche Adresse für Copilot-Mails
    plain: false,       // Corporate-Stil: Emojis in aufbereiteten Texten ausblenden
    ownCards: [],       // eigene Lernkarten aus Notizen { id, q, a, mod, from, ts }
    daily: null,        // { date, ids: [] }
    seen: {},           // impulsId -> Datum zuletzt gezeigt
    down: {},           // impulsId -> true (nicht relevant)
    starred: {},        // impulsId -> Zeitstempel
    journal: [],        // { id, ts, kind: notiz|why|reflexion|merker|copilot, text, ref }
    experiments: [],    // { id, title, plan, ref, start, due, status: aktiv|fertig|verworfen, review }
    inbox: [],          // { id, url, title, note, mod, status: neu|verarbeitet|archiv, added, src }
    posts: [],          // aufbereitete eigene Posts (Ergebnis aus dem Claude-Projekt)
    read: {},           // gelesene Post-/Recherche-IDs -> Zeitstempel
    cards: {},          // cardId -> { box, due }
    newCards: null,     // { date, n }
    listen: {},         // episodeId -> { pos, dur, done, ts }
    current: null,      // episodeId im Player
    agendaSent: null,   // Zeitstempel des letzten Agenda-Updates an Copilot
    done: {},           // "t:id" -> Zeitstempel, wenn per Button als fertig gelesen markiert (read = nur geöffnet)
  };
}
function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...defaultState(), ...JSON.parse(raw) };
  } catch (e) { /* privater Modus o. ä. */ }
  return defaultState();
}
let state = load();
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { toast("Speichern nicht möglich"); }
}

const ui = { tab: "heute", lern: "module", inbox: "neu", feed: "alle", pod: "alle", journal: "experimente", zfQ: "", zfMod: "", zfSt: "alle" };
let podData = null; // geladene data/podcasts.json
let rxData = null;  // geladene data/impulse.json (tägliche Recherche)
let zfData = null;  // data/zusammenfassungen.json
let podDe = null;   // data/podcasts-de.json: deutsche Titel/Beschreibungen englischer Folgen

// ---------- Helfer ----------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nl2br = (s) => esc(s).replace(/\n/g, "<br>");
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parseIso = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const today = () => iso(new Date());
const fmtD = (s) => parseIso(s).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
const fmtShort = (ts) => new Date(ts).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
const daysBetween = (a, b) => Math.round((parseIso(b) - parseIso(a)) / 864e5);
function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}
function fmtDur(sec) {
  if (!sec) return "";
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), 2400);
}

// ---------- Phase ----------
function roleDay() { return daysBetween(state.roleStart, today()) + 1; } // 1 = Antrittstag
function currentPhase() {
  const d = roleDay();
  return PHASES.find((p) => d >= p.from && d <= p.to) || PHASES[0];
}
function phaseLine() {
  const p = currentPhase();
  const d = roleDay();
  return d < 1
    ? `Phase ${p.nr} · ${p.name} – noch ${1 - d} ${1 - d === 1 ? "Tag" : "Tage"} bis zum Start am ${fmtD(state.roleStart)}`
    : `Tag ${d} · Phase ${p.nr} · ${p.name}`;
}

// ---------- Impuls-Auswahl ----------
function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function rng(seed) { // mulberry32
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function weightOf(imp, phase) {
  let w;
  if (imp.phase) w = imp.phase === phase.id ? 5 : 0.2;
  else w = moduleById(imp.mod).w[phase.nr];
  if (state.down[imp.id]) w *= 0.1;
  const last = state.seen[imp.id];
  if (!last) w *= 1.6;
  else {
    const ago = daysBetween(last, today());
    if (ago < 21) w *= 0.03;
    else if (ago < 60) w *= 0.5;
  }
  return w;
}
function pickWeighted(pool, n, rand, phase) {
  const picked = [];
  const items = pool.map((imp) => ({ imp, w: weightOf(imp, phase) })).filter((x) => x.w > 0);
  while (picked.length < n && items.length) {
    const total = items.reduce((s, x) => s + x.w, 0);
    let r = rand() * total, i = 0;
    for (; i < items.length - 1; i++) { r -= items[i].w; if (r <= 0) break; }
    const [x] = items.splice(i, 1);
    // Abwechslung: nicht zweimal dasselbe Modul hintereinander
    if (picked.length && x.imp.mod && picked.some((p) => p.mod === x.imp.mod) && items.length > 3) continue;
    picked.push(x.imp);
  }
  return picked;
}
function drawSet(rand, exclude) {
  const phase = currentPhase();
  const pool = IMPULSES.filter((x) => !exclude.has(x.id));
  const slots = [
    pool.filter((x) => x.type === "wissen" || x.type === "phase"),
    pool.filter((x) => x.type === "frage"),
    pool.filter((x) => x.type === "praxis"),
  ];
  const out = [];
  for (const s of slots) {
    const [p] = pickWeighted(s.filter((x) => !out.some((o) => o.id === x.id || (o.mod && o.mod === x.mod))), 1, rand, phase);
    if (p) out.push(p);
  }
  return out;
}
function dailyImpulses() {
  const d = today();
  if (!state.daily || state.daily.date !== d) {
    const set = drawSet(rng(hashSeed(d)), new Set());
    state.daily = { date: d, ids: set.map((x) => x.id) };
    set.forEach((x) => (state.seen[x.id] = d));
    save();
  }
  return state.daily.ids.map(impulseById).filter(Boolean);
}
function moreImpulses() {
  const set = drawSet(Math.random, new Set(state.daily.ids));
  set.forEach((x) => { state.daily.ids.push(x.id); state.seen[x.id] = today(); });
  save(); render();
  toast(`${set.length} weitere Impulse`);
}

// ---------- Referenzen (Impuls, Inbox, Episode, Eintrag, Phase) ----------
// Übersetzung einblenden: title/desc auf Deutsch, Original bleibt in orig_title/orig_desc
function withDe(e, p) {
  const de = podDe?.folgen?.[e.id];
  return de ? { ...e, pod: p, title: de.titel || e.title, desc: de.desc || e.desc, orig_title: e.title, orig_desc: e.desc, translated: true } : { ...e, pod: p };
}
function findEpisode(id) {
  if (!podData) return null;
  for (const p of podData.podcasts) {
    const e = p.episodes.find((x) => x.id === id);
    if (e) return withDe(e, p);
  }
  return null;
}
function refInfo(ref) {
  if (!ref) return null;
  if (ref.t === "imp") {
    const x = impulseById(ref.id);
    if (!x) return null;
    const m = x.mod && moduleById(x.mod);
    const ph = x.phase && PHASES.find((p) => p.id === x.phase);
    return {
      label: x.type === "wissen" || x.type === "phase" ? x.title : `${m ? m.title : ""}: ${x.title}`,
      text: x.text,
      source: x.quelle || (m ? `Modul „${m.title}“` : ph ? `Phase „${ph.name}“` : ""),
      short: x.type === "wissen" || x.type === "phase" ? x.title : x.text,
    };
  }
  if (ref.t === "inbox") {
    const x = state.inbox.find((i) => i.id === ref.id);
    if (!x) return null;
    return { label: inboxLabel(x), text: x.note || "(noch keine Kernaussage notiert)", source: `gespeicherter Beitrag ${x.url}`, short: inboxLabel(x) };
  }
  if (ref.t === "ep") {
    const e = findEpisode(ref.id);
    const label = e ? `${e.pod.name} – ${e.title}` : (ref.label || "Podcast-Folge");
    return { label, text: ref.time != null ? `Stelle bei ${fmtTime(ref.time)}` : "", source: "Podcast", short: label };
  }
  if (ref.t === "entry") {
    const j = state.journal.find((x) => x.id === ref.id);
    return j ? { label: KIND[j.kind]?.label || "Notiz", text: j.text, source: "mein Journal", short: j.text.slice(0, 60) } : null;
  }
  if (ref.t === "zf") {
    const z = zfById(ref.id);
    if (!z) return null;
    return { label: `Zusammenfassung: ${z.titel}`, text: `${z.kernthese}`, source: `${z.autoren} – ${z.titel} (${z.jahr})`, short: z.titel };
  }
  if (ref.t === "post" || ref.t === "rx") {
    const x = feedItem(ref.t, ref.id);
    if (!x) return null;
    return {
      label: x.titel,
      text: `${x.kernaussage}${x.deutsch ? ` Inhalt: ${x.deutsch.length > 500 ? x.deutsch.slice(0, 497) + "…" : x.deutsch}` : ""}`,
      source: ref.t === "post" ? `Instagram-Post${x.autor ? ` von ${x.autor}` : ""}` : `${isLib(x) ? "Fachbuch: " : ""}${x.quelle?.name || "Recherche"}${x.quelle?.url ? `, ${x.quelle.url}` : ""}`,
      short: x.titel,
    };
  }
  if (ref.t === "phase") {
    const p = PHASES.find((x) => x.id === ref.id) || currentPhase();
    return { label: `Leitfrage der Phase „${p.name}“`, text: p.leitfrage, source: "Phasenfokus", short: p.leitfrage };
  }
  return null;
}
const refAttrs = (ref) => `data-rt="${esc(ref.t)}" data-rid="${esc(ref.id || "")}"${ref.time != null ? ` data-time="${Math.floor(ref.time)}"` : ""}`;
const readRef = (el) => ({ t: el.dataset.rt, id: el.dataset.rid, ...(el.dataset.time ? { time: +el.dataset.time } : {}) });
const sameRef = (a, b) => a && b && a.t === b.t && a.id === b.id;
const notesFor = (ref) => state.journal.filter((j) => sameRef(j.ref, ref) && (j.kind === "notiz" || j.kind === "why"));

// ---------- Rendering ----------
const TITLES = { heute: "Heute", lernen: "Lernen", inbox: "Entdecken", hoeren: "Hören", journal: "Journal" };

function render() {
  $("#view-title").textContent = TITLES[ui.tab];
  document.querySelectorAll(".tabbar button").forEach((b) => b.setAttribute("aria-current", b.dataset.tab === ui.tab ? "page" : "false"));
  const v = $("#view");
  v.innerHTML = { heute: renderHeute, lernen: renderLernen, inbox: renderInbox, hoeren: renderHoeren, journal: renderJournal }[ui.tab]();
  renderPlayer();
}

function impulseCard(imp) {
  const ref = { t: "imp", id: imp.id };
  const m = imp.mod && moduleById(imp.mod);
  const ph = imp.phase && PHASES.find((p) => p.id === imp.phase);
  const notes = notesFor(ref);
  const starred = !!state.starred[imp.id];
  const down = !!state.down[imp.id];
  return `
    <article class="card imp ${down ? "dim" : ""}">
      <div class="tags">
        <span class="tag t-${imp.type}">${TYPE_LABEL[imp.type]}</span>
        ${m ? `<button class="tag link" data-act="open-module" data-id="${m.id}">${m.icon} ${esc(m.title)}</button>` : ""}
        ${ph ? `<span class="tag">Phase ${ph.nr} · ${esc(ph.name)}</span>` : ""}
      </div>
      ${imp.type === "wissen" || imp.type === "phase" ? `<h3>${esc(imp.title)}</h3>` : ""}
      <p class="${imp.type === "frage" ? "question" : ""}">${esc(imp.text)}</p>
      ${imp.quelle ? `<p class="src">${esc(imp.quelle)}</p>` : ""}
      ${notes.map((n) => `<div class="mynote">✍️ ${nl2br(n.text)}</div>`).join("")}
      ${actionRow(ref, { starId: imp.id, starred, downId: imp.id, down })}
    </article>`;
}
const FEED_STAR = ["post", "rx", "zf"];
const starKey = (ref) => `${ref.t}:${ref.id}`;
function starredItems() {
  return Object.entries(state.starred).sort((a, b) => b[1] - a[1]).map(([key, ts]) => {
    const m = key.match(/^(post|rx|zf):(.+)$/);
    if (!m) { const obj = impulseById(key); return obj ? { key, ts, kind: "imp", obj } : null; }
    const [, kind, id] = m;
    const obj = kind === "zf" ? zfById(id) : feedItem(kind, id);
    return obj ? { key, ts, kind, obj } : null;
  }).filter(Boolean);
}
function actionRow(ref, opt = {}) {
  if (!opt.starId && ref && FEED_STAR.includes(ref.t)) opt = { ...opt, starId: starKey(ref), starred: !!state.starred[starKey(ref)] };
  return `
    <div class="acts">
      ${opt.starId ? `<button data-act="star" data-id="${opt.starId}" aria-pressed="${opt.starred}" title="Merken">${opt.starred ? "★" : "☆"}<span>Merken</span></button>` : ""}
      <button data-act="note-new" ${refAttrs(ref)} title="Notiz">✍️<span>Notiz</span></button>
      <button data-act="exp-new" ${refAttrs(ref)} title="Ausprobieren">🧪<span>Testen</span></button>
      <button data-act="copilot" ${refAttrs(ref)} title="Mit Copilot vertiefen">📤<span>Copilot</span></button>
      ${opt.downId ? `<button data-act="down" data-id="${opt.downId}" aria-pressed="${opt.down}" title="Passt gerade nicht">👎<span>Weniger</span></button>` : ""}
    </div>`;
}

// ----- Heute -----
function renderHeute() {
  const ph = currentPhase();
  const imps = dailyImpulses();
  const due = dueCards();
  const active = state.experiments.filter((e) => e.status === "aktiv");
  const open = state.inbox.filter((i) => i.status === "neu");
  const wd = new Date().getDay(); // 0 So, 5 Fr, 6 Sa
  const weekStart = iso(addDays(new Date(), -((wd + 6) % 7)));
  const reviewed = state.journal.some((j) => j.kind === "reflexion" && iso(new Date(j.ts)) >= weekStart);
  const fresh = freshEpisodes();

  return `
    <div class="banner">
      <div class="b-line">${esc(phaseLine())}</div>
      <div>${esc(ph.fokus)}</div>
      <button class="leit" data-act="note-new" ${refAttrs({ t: "phase", id: ph.id })}>❓ ${esc(ph.leitfrage)}</button>
    </div>

    ${agendaDue() ? `
      <div class="card accent">
        <b>🗺️ Agenda „${esc(AGENDA_PAGE)}“ aktualisieren</b>
        <p class="hint">${state.agendaSent ? `Letztes Update: ${fmtShort(state.agendaSent)}. ` : "Noch kein Agenda-Paket verschickt – damit baut Copilot die erste Fassung. "}Dein Gesamtstand mit Links geht an Copilot, der daraus deine A4-Seite fortschreibt.</p>
        <button class="btn primary block" data-act="agenda">Agenda-Paket öffnen</button>
      </div>` : ""}

    ${[5, 6, 0].includes(wd) && !reviewed ? `
      <div class="card accent">
        <b>📓 Wochenrückblick</b>
        <p class="hint">Vier Fragen, fünf Minuten. Daraus entsteht dein Lernprotokoll.</p>
        <button class="btn primary block" data-act="weekly">Jetzt reflektieren</button>
      </div>` : ""}

    <div class="section-title">Impulse für heute</div>
    ${imps.map(impulseCard).join("")}
    <button class="btn block" data-act="more-imp">↻ Mehr Impulse</button>

    ${active.length ? `<div class="section-title">Laufende Experimente</div>${active.map(expCard).join("")}` : ""}

    <div class="section-title">Dranbleiben</div>
    <div class="card list-group">
      <button class="row" data-act="stack"><span>📚 Lesestapel</span><b>${stackCount()} offen</b></button>
      <button class="row" data-act="practice"><span>🃏 Lernkarten</span><b>${due.length ? `${due.length} fällig` : "alles wiederholt"}</b></button>
      <button class="row" data-act="tab" data-tab="inbox"><span>✨ Entdecken: Posts, Recherche & Bibliothek</span><b>${feedItems().filter((x) => !isRead(x)).length}</b></button>
      ${open.length ? `<button class="row" data-act="inbox-next"><span>🔗 Gespeicherte Links</span><b>${open.length}</b></button>` : ""}
      <button class="row" data-act="tab" data-tab="lernen"><span>📚 Module</span><b>${MODULES.length}</b></button>
    </div>

    ${(() => { const nu = feedItems().filter((x) => !isRead(x)).slice(0, 3); return nu.length ? `<div class="section-title">Neu entdeckt</div>${nu.map(feedCard).join("")}` : ""; })()}

    ${fresh.length ? `<div class="section-title">Neu im Ohr</div><div class="card list-group">${fresh.map(epRow).join("")}</div>` : ""}
  `;
}

// ----- Lernen -----
function renderLernen() {
  const due = dueCards();
  const chips = `
    <div class="chips">
      ${[["module", "Module"], ["gemerkt", `Gemerkt (${Object.keys(state.starred).length})`], ["karten", "Lernkarten"]]
        .map(([k, l]) => `<button data-act="lern-sub" data-k="${k}" aria-pressed="${ui.lern === k}">${l}</button>`).join("")}
    </div>`;
  if (ui.lern === "gemerkt") {
    const list = starredItems();
    const card = (it) => (it.kind === "imp" ? impulseCard(it.obj) : it.kind === "zf" ? zfCard(it.obj) : feedCard({ ...it.obj, t: it.kind }));
    return chips + `<p class="hint">Gemerkte Impulse, Beiträge, Buchteile und Zusammenfassungen. Sie gehen ins Wochen- und ins Agenda-Paket – Copilot nutzt sie für „Wissen griffbereit“.</p>`
      + (list.length ? list.map(card).join("") : `<div class="empty">Noch nichts gemerkt. Tippe bei einem Impuls oder Beitrag auf ☆ Merken.</div>`);
  }
  if (ui.lern === "karten") {
    const sure = allCards().filter((c) => (state.cards[c.id]?.box || 0) >= 4).length;
    const seen = allCards().filter((c) => state.cards[c.id]).length;
    return chips + `
      <div class="card">
        <div class="stats">
          <div class="stat"><b>${due.length}</b><span>heute fällig</span></div>
          <div class="stat"><b>${seen}/${allCards().length}</b><span>begonnen</span></div>
          <div class="stat"><b>${sure}</b><span>sicher</span></div>
        </div>
        <p><button class="btn primary block" data-act="practice" ${due.length ? "" : "disabled"}>Fällige Karten üben</button></p>
        <button class="btn block" data-act="practice" data-mix="1">Zehn zufällige Karten</button>
        ${(state.ownCards || []).length ? `<p><button class="btn block" data-act="practice" data-own="1">🃏 Eigene Karten üben (${state.ownCards.length})</button></p>` : ""}
        <p class="hint">Wiederholung in wachsenden Abständen (1, 2, 4, 8, 16, 32 Tage). Pro Tag kommen bis zu fünf neue Karten dazu.</p>
      </div>
      ${(state.ownCards || []).length ? `<div class="section-title">Eigene Karten</div>${state.ownCards.map((c) => `
        <div class="card own-card"><p class="q"><b>${esc(c.q)}</b></p><p class="hint">${esc(c.a)}</p>
          <div class="acts"><button data-act="card-edit" data-id="${c.id}">✏️<span>Bearbeiten</span></button><button data-act="card-del" data-id="${c.id}">🗑<span>Entfernen</span></button></div></div>`).join("")}
        <div class="section-title">Nach Modul</div>` : `<p class="hint">Eigene Karten legst du im Journal an: bei einer Notiz auf 🃏 tippen.</p>`}
      ${MODULES.map((m) => {
        const cs = allCards().filter((c) => c.mod === m.id);
        const ok = cs.filter((c) => (state.cards[c.id]?.box || 0) >= 4).length;
        return `<button class="card mod-row" data-act="practice" data-mod="${m.id}"><span class="mi">${m.icon}</span><span class="mb"><b>${esc(m.title)}</b><small>${ok}/${cs.length} sicher</small></span><span class="chev">›</span></button>`;
      }).join("")}`;
  }
  const ph = currentPhase();
  const sorted = [...MODULES].sort((a, b) => b.w[ph.nr] - a.w[ph.nr]);
  return chips + `
    <p class="hint">Sortiert nach Bedeutung für deine aktuelle Phase „${esc(ph.name)}“.</p>
    ${sorted.map((m) => {
      const cs = allCards().filter((c) => c.mod === m.id);
      const ok = cs.filter((c) => (state.cards[c.id]?.box || 0) >= 4).length;
      const hot = m.w[ph.nr] >= 2.5;
      return `
        <button class="card mod-row" data-act="open-module" data-id="${m.id}">
          <span class="mi">${m.icon}</span>
          <span class="mb"><b>${esc(m.title)}</b><small>${esc(m.kurz)}</small>
            <small class="meta">${hot ? '<span class="tag t-phase">jetzt wichtig</span> ' : ""}${ok}/${cs.length} Karten sicher</small></span>
          <span class="chev">›</span>
        </button>`;
    }).join("")}`;
}

function openModule(id) {
  const m = moduleById(id);
  const imps = IMPULSES.filter((x) => x.mod === id);
  const block = (type) => imps.filter((x) => x.type === type);
  showSheet(`${m.icon} ${m.title}`, () => `
    <p class="lead">${esc(m.kern)}</p>
    <div class="banner small"><b>Bezug zur IH Hagen</b><br>${esc(m.hagen)}</div>
    <div class="section-title">Modelle & Wissen</div>
    ${block("wissen").map((x) => `
      <details class="card model">
        <summary><b>${esc(x.title)}</b> ${state.starred[x.id] ? "★" : ""}</summary>
        <p>${esc(x.text)}</p>
        <p class="src">${esc(x.quelle)}</p>
        ${notesFor({ t: "imp", id: x.id }).map((n) => `<div class="mynote">✍️ ${nl2br(n.text)}</div>`).join("")}
        ${actionRow({ t: "imp", id: x.id }, { starId: x.id, starred: !!state.starred[x.id] })}
      </details>`).join("")}
    <div class="section-title">Für deinen Alltag</div>
    ${block("praxis").map((x) => `
      <div class="card">
        <p>${esc(x.text)}</p>
        ${actionRow({ t: "imp", id: x.id }, { starId: x.id, starred: !!state.starred[x.id] })}
      </div>`).join("")}
    <div class="section-title">Fragen zum Nachdenken</div>
    ${block("frage").map((x) => `
      <div class="card">
        <p class="question">${esc(x.text)}</p>
        ${notesFor({ t: "imp", id: x.id }).map((n) => `<div class="mynote">✍️ ${nl2br(n.text)}</div>`).join("")}
        ${actionRow({ t: "imp", id: x.id }, { starId: x.id, starred: !!state.starred[x.id] })}
      </div>`).join("")}
    <p><button class="btn primary block" data-act="practice" data-mod="${m.id}">🃏 Lernkarten dieses Moduls üben</button></p>
    <div class="section-title">Zum Weiterlesen</div>
    <ul class="refs">${m.quellen.map((q) => `<li>${esc(q)}</li>`).join("")}</ul>
  `);
}

// ----- Lernkarten -----
const INTERVALS = [0, 1, 2, 4, 8, 16, 32];
function dueCards() {
  const d = today();
  const scheduled = allCards().filter((c) => state.cards[c.id] && state.cards[c.id].due <= d);
  const usedNew = state.newCards?.date === d ? state.newCards.n : 0;
  const fresh = allCards().filter((c) => !state.cards[c.id]).slice(0, Math.max(0, 5 - usedNew));
  return [...scheduled, ...fresh];
}
function practice({ mod, mix, own } = {}) {
  let deck;
  if (own) deck = ownCards();
  else if (mod) deck = allCards().filter((c) => c.mod === mod);
  else if (mix) deck = [...allCards()].sort(() => Math.random() - 0.5).slice(0, 10);
  else deck = dueCards();
  if (!deck.length) { toast("Heute ist nichts fällig 👍"); return; }
  const session = { deck: [...deck], i: 0, shown: false, ok: 0 };
  const view = () => {
    if (session.i >= session.deck.length) {
      return `<div class="empty"><div style="font-size:40px">🎉</div><p><b>${session.ok} von ${session.deck.length}</b> gewusst.</p>
        <button class="btn primary block" data-act="sheet-close">Fertig</button></div>`;
    }
    const c = session.deck[session.i];
    const m = moduleById(c.mod) || { icon: "✨", title: "" };
    return `
      <p class="hint">${session.i + 1} / ${session.deck.length} · ${m.icon} ${esc(c.src || m.title)}</p>
      <div class="card flash"><p class="q">${esc(c.q)}</p>
        ${session.shown ? `<hr><p class="a">${esc(c.a)}</p>` : ""}</div>
      ${session.shown
        ? `<div class="btn-row"><button class="btn" data-act="card-rate" data-ok="0">Noch nicht</button><button class="btn primary" data-act="card-rate" data-ok="1">Wusste ich</button></div>`
        : `<button class="btn primary block" data-act="card-show">Antwort zeigen</button>`}`;
  };
  practice.session = session;
  showSheet("Lernkarten", view);
}
function rateCard(ok) {
  const s = practice.session;
  const c = s.deck[s.i];
  const d = today();
  const prev = state.cards[c.id];
  if (!prev) {
    state.newCards = { date: d, n: (state.newCards?.date === d ? state.newCards.n : 0) + 1 };
  }
  const box = ok ? Math.min(6, (prev?.box || 0) + 1) : 1;
  state.cards[c.id] = { box, due: iso(addDays(new Date(), ok ? INTERVALS[box] : 1)) };
  if (ok) s.ok++;
  s.i++; s.shown = false;
  save(); refreshSheet();
}

// ----- Inbox -----
function normUrl(u) {
  try {
    const x = new URL(u.trim());
    if (!/^https?:$/.test(x.protocol)) return null;
    if (x.hostname.endsWith("instagram.com")) { x.hostname = "www.instagram.com"; x.search = ""; x.hash = ""; }
    return x.toString();
  } catch (e) { return null; }
}
const isInsta = (u) => /instagram\.com/.test(u);
function inboxLabel(x) {
  if (x.title) return x.title.startsWith("@") || !isInsta(x.url) ? x.title : `@${x.title}`;
  if (isInsta(x.url)) return /\/reel\//.test(x.url) ? "Instagram-Reel" : "Instagram-Post";
  try { return new URL(x.url).hostname.replace(/^www\./, ""); } catch (e) { return x.url; }
}
function addToInbox(items) {
  let n = 0;
  const have = new Set(state.inbox.map((i) => i.url));
  for (const it of items) {
    const url = normUrl(it.url);
    if (!url || have.has(url)) continue;
    have.add(url);
    state.inbox.unshift({ id: uid(), url, title: it.title || "", note: it.note || "", mod: "", status: "neu", added: it.ts || Date.now(), src: isInsta(url) ? "instagram" : "link" });
    n++;
  }
  save();
  return n;
}
function extractUrls(text) {
  return [...new Set((text.replace(/\\\//g, "/").match(/https?:\/\/[^\s"'<>\\)\]]+/g) || []))];
}
function parseInstagramExport(text) {
  const found = [];
  try {
    const data = JSON.parse(text);
    const walk = (node, title) => {
      if (Array.isArray(node)) { node.forEach((n) => walk(n, title)); return; }
      if (node && typeof node === "object") {
        const t = typeof node.title === "string" && node.title ? node.title : title;
        if (typeof node.href === "string" && isInsta(node.href)) {
          found.push({ url: node.href, title: t, ts: node.timestamp ? node.timestamp * 1000 : undefined });
        }
        for (const k in node) if (k !== "href") walk(node[k], t);
      } else if (typeof node === "string" && /instagram\.com\/(p|reel|tv)\//.test(node)) {
        found.push({ url: node, title });
      }
    };
    walk(data, "");
  } catch (e) { /* kein JSON → HTML oder Text */ }
  if (!found.length) extractUrls(text).forEach((url) => found.push({ url }));
  return found.filter((f) => !isInsta(f.url) || /instagram\.com\/(p|reel|tv)\//.test(f.url));
}

function renderLinks() {
  const counts = { neu: 0, verarbeitet: 0, archiv: 0 };
  state.inbox.forEach((i) => counts[i.status]++);
  const list = state.inbox.filter((i) => i.status === ui.inbox);
  return `
    <div class="card">
      <div class="add-row">
        <input type="url" id="in-url" placeholder="Link einfügen (Instagram, Artikel …)" inputmode="url" autocomplete="off">
        <button class="btn" data-act="inbox-paste" title="Aus Zwischenablage">📋</button>
        <button class="btn primary" data-act="inbox-add">+</button>
      </div>
      <p class="hint">Links sind dein Merkzettel. Verarbeitet werden Posts über Screenshots (oben „📸 Post verarbeiten“). Viele Links auf einmal: <button class="btn ghost small" data-act="inbox-import">Sammelimport / Instagram-Export</button></p>
    </div>
    <div class="chips sub">
      ${[["neu", "Neu"], ["verarbeitet", "Verarbeitet"], ["archiv", "Archiv"]]
        .map(([k, l]) => `<button data-act="inbox-filter" data-k="${k}" aria-pressed="${ui.inbox === k}">${l} (${counts[k]})</button>`).join("")}
    </div>
    ${list.length ? list.map(inboxCard).join("") : `<div class="empty">${ui.inbox === "neu" ? "Keine neuen Beiträge. Speichere relevante Instagram-Posts per Link oder importiere deinen Export." : "Hier ist noch nichts."}</div>`}
  `;
}
function inboxCard(x) {
  const m = x.mod && moduleById(x.mod);
  return `
    <button class="card inbox-item" data-act="inbox-open" data-id="${x.id}">
      <span class="src-ico">${x.src === "instagram" ? "📸" : "🔗"}</span>
      <span class="mb"><b>${esc(inboxLabel(x))}</b>
        <small>${x.note ? esc(x.note) : "Kernaussage fehlt – tippen zum Ergänzen"}</small>
        <small class="meta">${fmtShort(x.added)}${m ? ` · ${m.icon} ${esc(m.title)}` : ""}</small></span>
      <span class="chev">›</span>
    </button>`;
}
function openInboxItem(id) {
  const x = state.inbox.find((i) => i.id === id);
  if (!x) return;
  showSheet(inboxLabel(x), () => `
    <p><a class="btn block" href="${esc(x.url)}" target="_blank" rel="noopener">${x.src === "instagram" ? "📸 In Instagram öffnen" : "🔗 Link öffnen"}</a></p>
    <p class="hint">Kernaussage in einem Satz – was nimmst du mit?</p>
    <textarea id="ib-note" placeholder="z. B. „Probleme werden kleiner, wenn man sie früh benennt.“">${esc(x.note)}</textarea>
    <p class="hint">Passt zu Modul</p>
    <select id="ib-mod"><option value="">– ohne –</option>${MODULES.map((m) => `<option value="${m.id}" ${x.mod === m.id ? "selected" : ""}>${m.icon} ${esc(m.title)}</option>`).join("")}</select>
    <p><button class="btn primary block" data-act="inbox-save" data-id="${x.id}">Speichern</button></p>
    <p><button class="btn block" data-act="post-new" data-link="${x.id}">📸 Screenshots dieses Posts verarbeiten</button></p>
    ${actionRow({ t: "inbox", id: x.id })}
    <div class="btn-row" style="margin-top:14px">
      <button class="btn small" data-act="inbox-archive" data-id="${x.id}">${x.status === "archiv" ? "↩︎ Zurückholen" : "🗄 Archivieren"}</button>
      <button class="btn small danger" data-act="inbox-remove" data-id="${x.id}">Entfernen</button>
    </div>
    <p class="hint">Gespeichert am ${fmtShort(x.added)} · ${esc(x.url)}</p>
  `);
}
function saveInboxItem(id, silent) {
  const x = state.inbox.find((i) => i.id === id);
  const sheet = $("#sheet");
  const note = $("#ib-note", sheet)?.value.trim();
  if (note == null) return;
  x.note = note;
  x.mod = $("#ib-mod", sheet).value;
  if (x.status === "neu" && x.note) x.status = "verarbeitet";
  save();
  if (!silent) { closeSheet(); render(); toast("Gespeichert"); }
}
function openImport() {
  showSheet("Sammelimport", () => `
    <p class="hint">Mehrere Links einfügen (eine Zeile pro Link oder beliebiger Text – Links werden erkannt):</p>
    <textarea id="imp-text" rows="5" placeholder="https://www.instagram.com/p/…"></textarea>
    <p><button class="btn primary block" data-act="import-text">Links übernehmen</button></p>
    <div class="section-title">Instagram-Export</div>
    <ol class="steps">
      <li>Instagram → Profil → ☰ → <i>Kontenübersicht</i> → <i>Deine Informationen und Berechtigungen</i> → <i>Deine Informationen herunterladen</i>.</li>
      <li>Nur <i>Gespeicherte Inhalte</i> auswählen, Format <b>JSON</b>, Zeitraum nach Bedarf.</li>
      <li>Wenn die Datei da ist (kann dauern): ZIP in der Dateien-App antippen → entpackt sich.</li>
      <li>Hier die Datei <b>saved_posts.json</b> wählen. Bereits vorhandene Beiträge werden übersprungen.</li>
    </ol>
    <label class="btn block">📂 Datei wählen<input type="file" id="imp-file" accept=".json,.html,.txt,application/json,text/html,text/plain" hidden></label>
    <p class="hint">Instagram gibt keinen Zugriff auf Bilder und Texte der Posts frei. Die App speichert deshalb Link und Konto – die Kernaussage notierst du selbst. Genau das festigt das Gelernte.</p>
  `);
  $("#imp-file").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const n = addToInbox(parseInstagramExport(await f.text()));
    closeSheet(); ui.tab = "inbox"; ui.feed = "links"; ui.inbox = "neu"; render();
    toast(n ? `${n} Beiträge importiert` : "Keine neuen Beiträge gefunden");
  });
}

// ----- Entdecken: eigene Posts (Screenshots) + tägliche Recherche -----
const idb = {
  _db: null,
  open() {
    if (this._db) return Promise.resolve(this._db);
    return new Promise((res, rej) => {
      const r = indexedDB.open("fk-bilder", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("img");
      r.onsuccess = () => { this._db = r.result; res(r.result); };
      r.onerror = () => rej(r.error);
    });
  },
  async run(mode, fn) {
    const db = await this.open();
    return new Promise((res, rej) => {
      const tx = db.transaction("img", mode);
      const req = fn(tx.objectStore("img"));
      tx.oncomplete = () => res(req?.result);
      tx.onerror = () => rej(tx.error);
    });
  },
  put(k, v) { return this.run("readwrite", (s) => s.put(v, k)); },
  get(k) { return this.run("readonly", (s) => s.get(k)); },
  del(k) { return this.run("readwrite", (s) => s.delete(k)); },
};
async function shrinkImage(file) {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise((r) => c.toBlob(r, "image/jpeg", 0.82));
  } catch (e) { return file; }
}

async function loadSummaries(force) {
  try {
    const res = await fetch(`data/zusammenfassungen.json${force ? `?t=${Date.now()}` : ""}`, { cache: force ? "no-store" : "default" });
    if (!res.ok) throw new Error(res.status);
    zfData = await res.json();
  } catch (e) { zfData = zfData || { items: [] }; }
  if (["inbox", "lernen"].includes(ui.tab)) render();
}
const zfById = (id) => (zfData?.items || []).find((z) => z.id === id);
const zfForBook = (buch) => (zfData?.items || []).find((z) => z.reihe === buch || z.titel === buch);
const readMinutes = (txt) => Math.max(1, Math.round(String(txt || "").split(/\s+/).length / 200));
async function loadResearch(force) {
  try {
    const res = await fetch(`data/impulse.json${force ? `?t=${Date.now()}` : ""}`, { cache: force ? "no-store" : "default" });
    if (!res.ok) throw new Error(res.status);
    rxData = await res.json();
    try {
      const ar = await fetch(`data/impulse-archiv.json${force ? `?t=${Date.now()}` : ""}`, { cache: force ? "no-store" : "default" });
      if (ar.ok) {
        const arch = await ar.json();
        const have = new Set(rxData.items.map((x) => x.id));
        rxData.items = rxData.items.concat((arch.items || []).filter((x) => !have.has(x.id)));
      }
    } catch (e) { /* Archiv optional */ }
  } catch (e) { rxData = rxData || { updated: null, items: [] }; }
  if (["inbox", "heute", "lernen"].includes(ui.tab)) render();
}
function feedItem(t, id) {
  return t === "post" ? state.posts.find((p) => p.id === id) : (rxData?.items || []).find((x) => x.id === id);
}
function feedItems() {
  const posts = state.posts.map((p) => ({ ...p, t: "post", sort: p.added }));
  const rx = (rxData?.items || []).map((x) => ({ ...x, t: "rx", sort: x.date ? parseIso(x.date.slice(0, 10)).getTime() + 12 * 36e5 : 0 }));
  return [...posts, ...rx].sort((a, b) => b.sort - a.sort);
}
const isRead = (x) => !!state.read[`${x.t}:${x.id}`];
const isDone = (k) => !!(state.done || {})[k];
function statusTag(k) {
  if (isDone(k)) return `<span class="tag t-done">✓ gelesen</span>`;
  if (state.read[k]) return `<span class="tag t-started">◐ angefangen</span>`;
  return "";
}
function doneButton(k) {
  return isDone(k)
    ? `<div class="done-row"><span class="hint">✓ Als fertig gelesen markiert am ${fmtShort(state.done[k])}</span>
        <button class="btn ghost small" data-act="done-toggle" data-k="${esc(k)}">rückgängig</button>
        <button class="btn ghost small" data-act="unread" data-k="${esc(k)}">↺ als ungelesen</button></div>`
    : `<button class="btn primary block done-btn" data-act="done-toggle" data-k="${esc(k)}">✓ Fertig gelesen</button>`;
}
// Lesestapel: alles, was nicht fertig gelesen ist – älteste zuerst, Buchreihen als zusammenhängender Block in Teil-Reihenfolge
function readingStack() {
  const dayMs = (d) => (d ? parseIso(String(d).slice(0, 10)).getTime() : 0);
  const open = feedItems().filter((x) => !isDone(`${x.t}:${x.id}`)).map((x) => ({ kind: x.t, obj: x, when: x.t === "post" ? x.added : dayMs(x.date) }));
  const zfs = (zfData?.items || []).filter((z) => !isDone(`zf:${z.id}`)).map((z) => ({ kind: "zf", obj: z, when: dayMs(z.date) }));
  const blocks = []; const series = {};
  for (const it of open) {
    if (it.kind === "rx" && it.obj.reihe) {
      const b = series[it.obj.reihe.buch] ||= { serie: it.obj.reihe.buch, items: [], when: Infinity };
      b.items.push(it); b.when = Math.min(b.when, it.when);
    } else blocks.push({ items: [it], when: it.when });
  }
  for (const b of Object.values(series)) { b.items.sort((a, c) => a.obj.reihe.teil - c.obj.reihe.teil); blocks.push(b); }
  for (const z of zfs) blocks.push({ items: [z], when: z.when });
  blocks.sort((a, b) => a.when - b.when || String(a.items[0].obj.id).localeCompare(String(b.items[0].obj.id)));
  return blocks;
}
const stackCount = () => readingStack().reduce((n, b) => n + b.items.length, 0);
const isLib = (x) => x?.herkunft === "drive";
const isBook = (x) => x?.herkunft === "buch";
const kindLabel = (t, x) => (t === "post" ? "📸 Mein Post" : isLib(x) ? "📁 Bibliothek" : isBook(x) ? "📚 Buch kompakt" : "🔎 Recherche");
const seriesTag = (x) => (x?.reihe ? `<span class="tag">📖 Teil ${x.reihe.teil}/${x.reihe.von}</span>` : "");
function seriesBlock(x) {
  if (!x?.reihe) return "";
  const parts = (rxData?.items || []).filter((y) => y.reihe?.buch === x.reihe.buch).sort((a, b) => a.reihe.teil - b.reihe.teil);
  const open = x.reihe.von - parts.length;
  return `<div class="series"><div class="slide-h">📖 Reihe: ${esc(x.reihe.buch)}</div>
    ${parts.map((y) => y.id === x.id
      ? `<div class="series-row cur"><b>Teil ${y.reihe.teil}</b> ${esc(y.titel)}</div>`
      : `<button class="series-row" data-act="story" data-t="rx" data-id="${esc(y.id)}"><b>Teil ${y.reihe.teil}</b> ${esc(y.titel)} ${isDone(`rx:${y.id}`) ? "✓" : isRead({ ...y, t: "rx" }) ? "◐" : ""}</button>`).join("")}
    ${open > 0 ? `<div class="hint">${open} weitere${open === 1 ? "r Teil folgt" : " Teile folgen"} in den nächsten Tagen.</div>` : ""}
    ${zfForBook(x.reihe.buch) ? `<button class="series-row" data-act="zf-open" data-id="${esc(zfForBook(x.reihe.buch).id)}"><b>📖</b> Zusammenfassung des ganzen Buchs lesen</button>` : ""}</div>`;
}
const kindClass = (t, x) => (t === "post" ? "t-praxis" : isLib(x) || isBook(x) ? "t-phase" : "t-wissen");
function feedCards() {
  const out = [];
  for (const p of state.posts) (p.karten || []).forEach((k, i) => out.push({ id: `post-${p.id}-k${i}`, mod: p.modul, q: k.frage, a: k.antwort, src: `Mein Post: ${p.titel}` }));
  for (const x of rxData?.items || []) (x.karten || []).forEach((k, i) => out.push({ id: `rx-${x.id}-k${i}`, mod: x.modul, q: k.frage, a: k.antwort, src: `Recherche: ${x.titel}` }));
  for (const z of zfData?.items || []) (z.karten || []).forEach((k, i) => out.push({ id: `zf-${z.id}-k${i}`, mod: z.modul, q: k.frage, a: k.antwort, src: `Zusammenfassung: ${z.titel}` }));
  return out.filter((c) => c.q && c.a);
}
const ownCards = () => (state.ownCards || []).map((c) => ({ id: `own-${c.id}`, mod: c.mod, q: c.q, a: c.a, src: "Eigene Karte" }));
function allCards() { return [...CARDS, ...feedCards(), ...ownCards()]; }

function feedCard(x) {
  const m = moduleById(x.modul);
  return `
    <button class="card feed-item ${isRead(x) ? "" : "unread"}" data-act="story" data-t="${x.t}" data-id="${esc(x.id)}">
      <div class="tags">
        <span class="tag ${kindClass(x.t, x)}">${kindLabel(x.t, x)}</span>
        ${seriesTag(x)}
        ${statusTag(`${x.t}:${x.id}`)}
        ${state.starred[`${x.t}:${x.id}`] ? `<span class="tag">★ gemerkt</span>` : ""}
        ${m ? `<span class="tag">${m.icon} ${esc(m.title)}</span>` : ""}
        <span class="tag">${x.t === "post" ? fmtShort(x.added) : x.date ? fmtShort(parseIso(x.date.slice(0, 10))) : ""}</span>
        ${isRead(x) ? "" : '<span class="dot" aria-label="neu"></span>'}
      </div>
      <h3>${esc(x.titel)}</h3>
      <p>${esc(String(x.kernaussage || "").replace(/\*\*/g, ""))}</p>
      <small class="src">${x.t === "post" ? esc(x.autor || "Instagram") : esc(x.quelle?.name || "")}</small>
    </button>`;
}

const zfMinutes = (z) => readMinutes(z.text);
function zfCard(z) {
  const m = moduleById(z.modul);
  const unread = !state.read[`zf:${z.id}`];
  return `
    <button class="card feed-item ${unread ? "unread" : ""}" data-act="zf-open" data-id="${esc(z.id)}">
      <div class="tags"><span class="tag t-phase">📖 Zusammenfassung</span>${statusTag(`zf:${z.id}`)}${state.starred[`zf:${z.id}`] ? `<span class="tag">★ gemerkt</span>` : ""}${m ? `<span class="tag">${m.icon} ${esc(m.title)}</span>` : ""}<span class="tag">⚡ 1 Min · 🧭 ${zfMinutes(z)} Min</span>${unread ? '<span class="dot" aria-label="neu"></span>' : ""}</div>
      <h3>${esc(z.titel)}</h3>
      <p class="src">${esc(z.autoren)} · ${esc(String(z.jahr || ""))}</p>
      <p>${esc(z.kernthese)}</p>
    </button>`;
}
const BEZUG = { stuetzt: "🤝 stützt", widerspricht: "⚔️ widerspricht", ergaenzt: "➕ ergänzt" };
function openSummary(id, opts = {}) {
  const z = zfById(id);
  if (!z) return;
  state.read[`zf:${id}`] = Date.now(); save();
  const ref = { t: "zf", id };
  const k = z.kern || {};
  const em = { emoji: !state.plain };
  const cards = (z.karten || []).length;
  showSheet("📖 Zusammenfassung", () => `
    <h2 class="zf-title">${esc(z.titel)}</h2>
    <p class="src">${esc(z.autoren)} · ${esc(z.verlag || "")} ${esc(String(z.jahr || ""))}</p>
    ${ttsOk() ? `<p><button class="btn small" data-act="zf-tts" data-id="${esc(z.id)}" id="zf-tts">${tts.id === z.id ? "⏹ Vorlesen stoppen" : `🔊 Vorlesen (Kern + Kapitel, ${String(state.speed).replace(".", ",")}×)`}</button></p>` : ""}
    <div class="zf-tier zf-t1">
      <div class="zf-tier-h">⚡ Tiefe 1 · Der Kern in einer Minute</div>
      <blockquote class="md-q zf-these">${esc(z.kernthese)}</blockquote>
      ${(k.aussagen || []).length ? `<ol class="zf-aussagen">${k.aussagen.map((a) => `<li>${esc(a)}</li>`).join("")}</ol>` : ""}
      ${k.original ? `<p class="zf-original"><b>📕 Lohnt das Original?</b> ${esc(k.original)}</p>` : ""}
    </div>
    <div class="zf-tier zf-t2">
      <div class="zf-tier-h">🧭 Tiefe 2 · Kapitel für Kapitel <span class="src">⏱ ${zfMinutes(z)} Min</span></div>
      <div class="zf-text">${md(z.text, em)}</div></div>
    ${z.werkzeuge ? `<details class="zf-tier"><summary><b>🧰 Tiefe 3 · Werkzeugkasten</b> <span class="src">Modelle, Listen, Belege</span></summary>
      <div class="zf-text">${md(z.werkzeuge, em)}</div></details>` : ""}
    ${cards ? `<details class="zf-tier"><summary><b>🃏 ${cards} Lernkarten</b> <span class="src">laufen in deiner Wiederholung</span></summary>
      <ul class="refs">${z.karten.map((c) => `<li><b>${esc(c.frage)}</b><br>${esc(c.antwort)}</li>`).join("")}</ul></details>` : ""}
    ${(z.bezuege || []).length ? `<div class="section-title">🔗 Querbezüge</div>${z.bezuege.map((b) => {
      const t = b.id && zfById(b.id);
      const inner = `<span class="tag">${BEZUG[b.art] || esc(b.art)}</span> <b>${esc(b.titel)}</b><br><span class="src">${esc(b.text)}</span>`;
      return t ? `<button class="series-row zf-bezug" data-act="zf-open" data-id="${esc(b.id)}">${inner} ›</button>` : `<div class="series-row zf-bezug">${inner}</div>`;
    }).join("")}` : ""}
    ${(z.quellen || []).length ? `<div class="section-title">Quellen</div><ul class="refs">${z.quellen.map((q) => `<li>${q.url ? `<a href="${esc(q.url)}" target="_blank" rel="noopener">${esc(q.name)}</a>` : esc(q.name)}</li>`).join("")}</ul>` : ""}
    ${notesFor(ref).map((n) => `<div class="mynote">✍️ ${nl2br(n.text)}</div>`).join("")}
    ${doneButton(`zf:${id}`)}
    ${actionRow(ref)}
  `, opts);
  if (ui.tab === "inbox") render();
}

// ---------- Vorlesen (iPhone-Stimme) ----------
const tts = { id: null };
const ttsOk = () => "speechSynthesis" in window && typeof SpeechSynthesisUtterance === "function";
function ttsPlain(src) {
  return stripEmoji(String(src || ""))
    .replace(/^\s*\|.*$/gm, "")
    .replace(/^\s*-{3,}\s*$/gm, "")
    .replace(/^\s*#{1,6}\s*(.+)$/gm, "$1.")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*(?:[-*]|\d+\.)\s+/gm, "")
    .replace(/\*\*|__|\*|_|`/g, "")
    .replace(/→/g, ", daraus folgt, ")
    .replace(/[ \t]+/g, " ");
}
function ttsChunks(text) {
  const out = [];
  for (const para of text.split(/\n+/).map((x) => x.trim()).filter(Boolean)) {
    let cur = "";
    for (const sent of para.match(/[^.!?…]+[.!?…]*\s*/g) || [para]) {
      if ((cur + sent).length > 280 && cur) { out.push(cur.trim()); cur = ""; }
      cur += sent;
    }
    if (cur.trim()) out.push(cur.trim());
  }
  return out;
}
function ttsVoice() {
  const vs = speechSynthesis.getVoices().filter((v) => /^de/i.test(v.lang));
  return vs.find((v) => /premium|enhanced|erweitert/i.test(v.name)) || vs.find((v) => /anna|helena|petra|markus/i.test(v.name)) || vs[0] || null;
}
function ttsButton() {
  const b = document.getElementById("zf-tts");
  if (b) b.textContent = tts.id === b.dataset.id ? "⏹ Vorlesen stoppen" : `🔊 Vorlesen (Kern + Kapitel, ${String(state.speed).replace(".", ",")}×)`;
}
function ttsStop() {
  if (!ttsOk()) return;
  tts.id = null;
  speechSynthesis.cancel();
  ttsButton();
}
function ttsSpeak(id) {
  const z = zfById(id);
  if (!z || !ttsOk()) return;
  if (tts.id === id) { ttsStop(); return; }
  speechSynthesis.cancel();
  if (typeof audio !== "undefined" && !audio.paused) audio.pause();
  const k = z.kern || {};
  const intro = [`${z.titel}, von ${z.autoren}.`, `Die Kernthese: ${z.kernthese}`,
    ...(k.aussagen || []).map((a, i) => `${["Erstens", "Zweitens", "Drittens", "Viertens", "Fünftens"][i] || ""}: ${a}`),
    k.original ? `Lohnt das Original? ${k.original}` : ""].join("\n");
  const chunks = ttsChunks(ttsPlain(intro + "\n" + z.text));
  const voice = ttsVoice();
  tts.id = id;
  chunks.forEach((c, i) => {
    const u = new SpeechSynthesisUtterance(c);
    u.lang = voice?.lang || "de-DE";
    if (voice) u.voice = voice;
    u.rate = Math.min(2, Math.max(0.5, state.speed || 1));
    if (i === chunks.length - 1) u.onend = () => { if (tts.id === id) { tts.id = null; ttsButton(); } };
    speechSynthesis.speak(u);
  });
  ttsButton();
}
if (ttsOk()) speechSynthesis.getVoices();

function renderInbox() {
  if (!rxData) loadResearch();
  const items = feedItems();
  const unread = items.filter((x) => !isRead(x)).length;
  const links = state.inbox.filter((i) => i.status === "neu").length;
  const filters = [["alle", "Alle"], ["offen", `📚 Offen (${stackCount()})`], ["neu", `Neu (${unread})`], ["posts", "Meine Posts"], ["recherche", "Recherche"], ["bibliothek", "Bibliothek"], ["buecher", "Bücher"], ["zf", `Zusammenfassungen (${(zfData?.items || []).length})`], ["links", `Links (${links})`]];
  const head = `
    <div class="btn-row">
      <button class="btn primary" data-act="post-new">📸 Post verarbeiten</button>
      <button class="btn" data-act="project-help">⚙️ Claude-Projekt</button>
    </div>
    <div class="chips">${filters.map(([k, l]) => `<button data-act="feed-filter" data-k="${k}" aria-pressed="${ui.feed === k}">${l}</button>`).join("")}</div>`;
  if (ui.feed === "links") return head + renderLinks();
  if (ui.feed === "offen") {
    const blocks = readingStack();
    const card = (it) => (it.kind === "zf" ? zfCard(it.obj) : feedCard({ ...it.obj, t: it.kind }));
    return head + `<p class="hint">Dein Lesestapel: alles, was du noch nicht als „✓ Fertig gelesen“ markiert hast – älteste zuerst, Buchreihen zusammen und in Teil-Reihenfolge. ◐ = schon geöffnet.</p>`
      + (blocks.length ? blocks.map((b) => b.serie
        ? `<div class="section-title">📖 ${esc(b.serie)} – ${b.items.length === 1 ? `Teil ${b.items[0].obj.reihe.teil}` : `Teile ${b.items.map((i) => i.obj.reihe.teil).join(", ")}`} offen</div>${b.items.map(card).join("")}`
        : card(b.items[0])).join("") : `<div class="empty">Alles gelesen. 🎉</div>`);
  }
  if (ui.feed === "zf") {
    const all = zfData?.items || [];
    if (!all.length) return head + `<div class="empty">Die Zusammenfassungen entstehen einmal pro Woche für neue Bücher in deinem Drive-Ordner.</div>`;
    const mods = MODULES.filter((m) => all.some((z) => z.modul === m.id));
    const cnt = (f) => all.filter(f).length;
    const st = [["alle", "Alle"], ["offen", `Offen (${cnt((z) => !isDone(`zf:${z.id}`))})`], ["gelesen", `✓ Gelesen (${cnt((z) => isDone(`zf:${z.id}`))})`]];
    return head + `
      <input type="search" id="zf-q" class="zf-search" placeholder="🔍 Buch, Autor:in oder Stichwort" value="${esc(ui.zfQ)}" aria-label="Zusammenfassungen durchsuchen" autocomplete="off">
      <div class="chips sub">${st.map(([k, l]) => `<button data-act="zf-st" data-k="${k}" aria-pressed="${ui.zfSt === k}">${l}</button>`).join("")}</div>
      <div class="chips sub"><button data-act="zf-mod" data-k="" aria-pressed="${!ui.zfMod}">Alle Themen</button>${mods.map((m) => `<button data-act="zf-mod" data-k="${m.id}" aria-pressed="${ui.zfMod === m.id}">${m.icon} ${esc(m.title)} (${cnt((z) => z.modul === m.id)})</button>`).join("")}</div>
      <div id="zf-list">${zfListHtml()}</div>`;
  }
  let list = items;
  if (ui.feed === "neu") list = items.filter((x) => !isRead(x));
  if (ui.feed === "posts") list = items.filter((x) => x.t === "post");
  if (ui.feed === "recherche") list = items.filter((x) => x.t === "rx" && !isLib(x) && !isBook(x));
  if (ui.feed === "buecher") list = items.filter((x) => isBook(x));
  if (ui.feed === "bibliothek") list = items.filter((x) => isLib(x));
  const empty = ui.feed === "posts"
    ? "Noch keine Posts verarbeitet. Tippe auf „📸 Post verarbeiten“."
    : ui.feed === "recherche" ? "Die tägliche Recherche liefert jeden Morgen drei neue Impulse."
    : ui.feed === "bibliothek" ? "Aus deinem Google-Drive-Ordner kommen täglich zwei Impulse dazu."
    : ui.feed === "buecher" ? "Jeden Morgen kommt ein Teil aus deiner Leseliste – zusammengestellt aus öffentlichen Quellen zum Buch." : "Hier ist noch nichts.";
  return head + (list.length ? list.map(feedCard).join("") : `<div class="empty">${empty}</div>`) +
    (rxData?.updated ? `<p class="hint">Recherche zuletzt aktualisiert: ${new Date(rxData.updated).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" })} <button class="btn ghost small" data-act="rx-reload">↻</button></p>` : "");
}

// Filter der Gesamt-Zusammenfassungen: Suche (Titel, Autor:in, Buchreihe, Kernthese, Text), Thema und Lesestand
const zfNorm = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss");
function zfFiltered() {
  const words = zfNorm(ui.zfQ).split(/\s+/).filter(Boolean);
  return [...(zfData?.items || [])]
    .filter((z) => !ui.zfMod || z.modul === ui.zfMod)
    .filter((z) => ui.zfSt === "alle" || (ui.zfSt === "gelesen") === isDone(`zf:${z.id}`))
    .filter((z) => {
      if (!words.length) return true;
      const hay = zfNorm([z.titel, z.autoren, z.reihe, z.verlag, z.jahr, z.kernthese, ...(z.kern?.aussagen || []), z.text].join(" "));
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => (b.date || "").localeCompare(a.date || "") || a.titel.localeCompare(b.titel, "de"));
}
function zfListHtml() {
  const zs = zfFiltered();
  const total = (zfData?.items || []).length;
  const reset = ui.zfQ || ui.zfMod || ui.zfSt !== "alle" ? ` <button class="btn ghost small" data-act="zf-reset">Filter zurücksetzen</button>` : "";
  return `<p class="hint">${zs.length === total ? `${total} Zusammenfassungen` : `${zs.length} von ${total} Zusammenfassungen`}${reset}</p>`
    + (zs.length ? zs.map(zfCard).join("") : `<div class="empty">Keine Zusammenfassung passt zu diesem Filter.</div>`);
}

function openProjectHelp() {
  showSheet("Claude-Projekt einrichten", () => `
    <p>Einmalig in der <b>Claude-App</b>:</p>
    <ol class="steps">
      <li>Seitenmenü → <b>Projekte</b> → <b>+ Neues Projekt</b>, Name: <i>Führungskompass-Posts</i>.</li>
      <li>Im Projekt auf <b>Anweisungen</b> (Projektanweisungen) tippen.</li>
      <li>Hier unten <b>„Anweisung kopieren“</b> tippen und dort einfügen → Speichern.</li>
    </ol>
    <p><button class="btn primary block" data-act="copy-prompt">📋 Anweisung kopieren</button></p>
    <details class="card model"><summary><b>Anweisung ansehen</b></summary><pre class="pre">${esc(PROJECT_PROMPT)}</pre></details>
    <div class="section-title">Danach für jeden Post</div>
    <ol class="steps">
      <li>In Instagram von jeder Seite des Posts einen <b>Screenshot</b> machen (Seitentaste + Lauter).</li>
      <li>Claude-App → Projekt <i>Führungskompass-Posts</i> → neuer Chat → <b>Bilder anhängen</b> → senden. Du musst nichts schreiben.</li>
      <li>Unter der Antwort auf <b>Kopieren</b> tippen.</li>
      <li>Hier: <b>📸 Post verarbeiten</b> → <b>📋 Ergebnis einfügen</b> → <b>Speichern</b>.</li>
    </ol>
    <p class="hint">Läuft über dein Claude-Abo, ohne Zusatzkosten. Die Screenshots kannst du optional auch hier anhängen – sie bleiben nur auf diesem iPhone.</p>
  `);
}

function parsePostResult(text) {
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("Kein Ergebnisblock gefunden");
  const raw = text.slice(a, b + 1);
  // Reparaturen für häufige Formatfehler: echte Zeilenumbrüche in Strings, Komma vor } oder ],
  // typografische Anführungszeichen um Feldnamen. „ “ innerhalb von Texten bleiben unangetastet.
  const fixNewlines = (r) => {
    let out = "", inStr = false, escNext = false;
    for (const ch of r) {
      if (inStr) {
        if (escNext) { escNext = false; out += ch; continue; }
        if (ch === "\\") { escNext = true; out += ch; continue; }
        if (ch === '"') { inStr = false; out += ch; continue; }
        if (ch === "\n") { out += "\\n"; continue; }
        if (ch === "\r") continue;
        if (ch === "\t") { out += "\\t"; continue; }
        out += ch;
      } else { if (ch === '"') inStr = true; out += ch; }
    }
    return out;
  };
  const noTrailing = (r) => r.replace(/,\s*([}\]])/g, "$1");
  const attempts = [
    (r) => r,
    (r) => noTrailing(fixNewlines(r)),
    (r) => noTrailing(fixNewlines(r.replace(/[“”„](\w+)[“”]\s*:/g, '"$1":'))),
  ];
  let data, lastErr;
  for (const f of attempts) { try { data = JSON.parse(f(raw)); break; } catch (e) { lastErr = e; } }
  if (!data) throw lastErr;
  const str = (v) => (typeof v === "string" ? v.trim() : "");
  const mod = str(data.modul).toLowerCase();
  const m = MODULES.find((x) => x.id === mod) || MODULES.find((x) => x.title.toLowerCase() === mod);
  const out = {
    titel: str(data.titel) || "Instagram-Post",
    autor: str(data.autor),
    sprache: str(data.sprache),
    original: str(data.original),
    deutsch: str(data.deutsch),
    kernaussage: str(data.kernaussage),
    modul: m ? m.id : "",
    bezug_ih: str(data.bezug_ih),
    frage: str(data.frage),
    experiment: str(data.experiment),
    karten: (Array.isArray(data.karten) ? data.karten : []).map((k) => ({ frage: str(k.frage), antwort: str(k.antwort) })).filter((k) => k.frage && k.antwort).slice(0, 3),
  };
  if (!out.kernaussage && !out.deutsch) throw new Error("Ergebnis ohne Inhalt");
  return out;
}

let pendingImages = [];
function openReplacePost(id) {
  const p = state.posts.find((x) => x.id === id);
  if (!p) return;
  showSheet("↻ Ergebnis ersetzen", () => `
    <div class="banner small">${esc(p.titel)}</div>
    <p class="hint">Den Post im Claude-Projekt neu aufbereiten lassen (z. B. nach geänderter Anweisung), Antwort kopieren und hier einfügen. Screenshots, Notizen und Experimente bleiben erhalten.</p>
    <button class="btn primary block" data-act="post-paste">📋 Ergebnis einfügen</button>
    <textarea id="pn-text" rows="5" placeholder="… oder lange tippen → Einsetzen"></textarea>
    <p><button class="btn primary block" data-act="post-replace-save" data-id="${esc(id)}">Ersetzen & ansehen</button></p>
  `);
}
function replacePost(id) {
  const p = state.posts.find((x) => x.id === id);
  let data;
  try { data = parsePostResult($("#pn-text").value); }
  catch (e) { toast("Ergebnis nicht lesbar – bitte die ganze Antwort kopieren"); return; }
  Object.assign(p, data, { updated: Date.now() });
  save(); closeSheet(); render(); toast("Aktualisiert");
  refreshSheet();
}
function openNewPost(linkId) {
  pendingImages = [];
  const link = linkId && state.inbox.find((i) => i.id === linkId);
  showSheet("📸 Post verarbeiten", () => `
    ${link ? `<div class="banner small">Zu: ${esc(inboxLabel(link))}</div>` : ""}
    <p class="hint">Antwort aus dem Claude-Projekt <i>Führungskompass-Posts</i> hier einfügen:</p>
    <button class="btn primary block" data-act="post-paste">📋 Ergebnis einfügen</button>
    <textarea id="pn-text" rows="5" placeholder="… oder lange tippen → Einsetzen"></textarea>
    <p class="hint">Screenshots anhängen (optional, bleiben nur auf diesem iPhone)</p>
    <label class="btn block">🖼 Bilder wählen<input type="file" id="pn-img" accept="image/*" multiple hidden></label>
    <div id="pn-thumbs" class="thumbs"></div>
    <p><button class="btn primary block" data-act="post-save" data-link="${esc(linkId || "")}">Speichern & ansehen</button></p>
    <p class="hint">Noch kein Projekt eingerichtet? <button class="btn ghost small" data-act="project-help">So geht's</button></p>
  `);
  $("#pn-img").addEventListener("change", async (e) => {
    const files = [...e.target.files];
    for (const f of files) pendingImages.push(await shrinkImage(f));
    $("#pn-thumbs").innerHTML = pendingImages.map((b) => `<img src="${URL.createObjectURL(b)}" alt="">`).join("");
  });
}
async function savePost(linkId) {
  const text = $("#pn-text").value;
  let data;
  try { data = parsePostResult(text); }
  catch (e) { toast("Ergebnis nicht lesbar – bitte die ganze Antwort kopieren"); return; }
  const id = uid();
  const link = linkId && state.inbox.find((i) => i.id === linkId);
  const post = { id, added: Date.now(), url: link?.url || "", images: pendingImages.length, ...data };
  if (pendingImages.length) {
    try { await idb.put(id, pendingImages); } catch (e) { post.images = 0; toast("Bilder konnten nicht gespeichert werden"); }
  }
  state.posts.unshift(post);
  if (link) { link.status = "verarbeitet"; link.note = link.note || data.kernaussage; link.mod = link.mod || data.modul; }
  pendingImages = [];
  save(); closeSheet(); ui.tab = "inbox"; ui.feed = "alle"; render();
  toast(`Gespeichert${data.karten.length ? ` · ${data.karten.length} Lernkarte${data.karten.length > 1 ? "n" : ""} dazu` : ""}`);
  openStory("post", id);
}

async function openStory(t, id, replace) {
  const x = feedItem(t, id);
  if (!x) return;
  state.read[`${t}:${id}`] = Date.now(); save();
  const ref = { t, id };
  const m = moduleById(x.modul);
  let imgs = [];
  if (t === "post" && x.images) { try { imgs = (await idb.get(id)) || []; } catch (e) { imgs = []; } }
  const urls = imgs.map((b) => URL.createObjectURL(b));
  const makeSlides = () => [
    `<div class="slide cover">
       <div class="tags"><span class="tag ${kindClass(t, x)}">${kindLabel(t, x)}</span>${seriesTag(x)}${m ? `<span class="tag">${m.icon} ${esc(m.title)}</span>` : ""}</div>
       <h2>${esc(x.titel)}</h2>
       <p class="big">${esc(x.kernaussage)}</p>
       <p class="src">${t === "post" ? esc(x.autor || "") : esc(x.quelle?.name || "")}${x.sprache && x.sprache !== "de" ? ` · übersetzt aus „${esc(x.sprache)}“` : ""}</p>
       <p class="hint">Wischen →</p>
     </div>`,
    ...urls.map((u, i) => `<div class="slide"><div class="slide-h">Original ${urls.length > 1 ? `${i + 1}/${urls.length}` : ""}</div><img class="shot" src="${u}" alt="Screenshot"></div>`),
    x.deutsch ? `<div class="slide"><div class="slide-h">${t === "post" ? "Auf Deutsch" : "Worum es geht"}</div><div class="slide-text">${md(x.deutsch, { emoji: !state.plain })}</div>
      ${x.original && x.sprache && x.sprache !== "de" ? `<details class="orig"><summary>Originaltext</summary><p>${nl2br(x.original)}</p></details>` : ""}</div>` : "",
    x.bezug_ih ? `<div class="slide"><div class="slide-h">Bezug zur IH Hagen</div><div class="slide-text">${md(x.bezug_ih, { emoji: !state.plain })}</div></div>` : "",
    x.frage ? `<div class="slide"><div class="slide-h">Frage an dich</div><p class="big question">${esc(x.frage)}</p>
      <button class="btn block" data-act="note-new" ${refAttrs(ref)}>✍️ Gedanken notieren</button></div>` : "",
    x.experiment ? `<div class="slide"><div class="slide-h">Zum Ausprobieren</div><div class="slide-text">${md(x.experiment, { emoji: !state.plain })}</div>
      <button class="btn primary block" data-act="exp-new" ${refAttrs(ref)} data-suggest="1">🧪 Als Experiment starten</button></div>` : "",
    `<div class="slide"><div class="slide-h">Festigen</div>
      ${(x.karten || []).length ? `<p>${x.karten.length} Lernkarte${x.karten.length > 1 ? "n" : ""} ${x.karten.length > 1 ? "sind" : "ist"} in deinem Stapel:</p>
        <ul class="refs">${x.karten.map((k) => `<li>${esc(k.frage)}</li>`).join("")}</ul>` : ""}
      ${notesFor(ref).map((n) => `<div class="mynote">✍️ ${nl2br(n.text)}</div>`).join("")}
      ${doneButton(`${t}:${id}`)}
      ${actionRow(ref)}
      ${seriesBlock(x)}
      ${t === "rx" && isLib(x) ? `<p class="hint">📁 Quelle: ${esc(x.quelle?.name || "")} – liegt in deinem Google-Drive-Ordner „Führung DB“.</p>` : ""}
      ${t === "rx" && x.quelle?.url ? `<p><a class="btn block" href="${esc(x.quelle.url)}" target="_blank" rel="noopener">Quelle öffnen: ${esc(x.quelle.name || "")}</a></p>` : ""}
      ${t === "post" && x.url ? `<p><a class="btn block" href="${esc(x.url)}" target="_blank" rel="noopener">📸 In Instagram öffnen</a></p>` : ""}
      ${t === "post" ? `<div class="btn-row"><button class="btn small" data-act="post-replace" data-id="${esc(id)}">↻ Neues Ergebnis einfügen</button><button class="btn small danger" data-act="post-del" data-id="${esc(id)}">Post entfernen</button></div>` : ""}
    </div>`,
  ].filter(Boolean);
  showSheet(kindLabel(t, x), () => {
    const slides = makeSlides();
    return `
    <div class="slides" id="slides">${slides.join("")}</div>
    <div class="dots" id="dots">${slides.map((_, i) => `<i class="${i ? "" : "on"}"></i>`).join("")}</div>`;
  }, {
    replace,
    onShow: (d) => {
      const el = $("#slides", d);
      if (!el) return;
      el.addEventListener("scroll", () => {
        const i = slideIndex(el);
        d.querySelectorAll("#dots i").forEach((dot, j) => dot.classList.toggle("on", i === j));
      }, { passive: true });
    },
  });
  if (ui.tab === "inbox" || ui.tab === "heute") render();
}
async function deletePost(id) {
  if (!confirm("Post wirklich entfernen? Notizen bleiben im Journal.")) return;
  state.posts = state.posts.filter((p) => p.id !== id);
  try { await idb.del(id); } catch (e) { /* egal */ }
  save(); closeSheet(); render(); toast("Entfernt");
}

// ----- Experimente -----
function expCard(e) {
  const left = daysBetween(today(), e.due);
  const src = refInfo(e.ref);
  return `
    <div class="card exp ${e.status}">
      <div class="tags"><span class="tag t-praxis">🧪 Experiment</span>
        <span class="tag">${e.status === "aktiv" ? (left > 0 ? `noch ${left} ${left === 1 ? "Tag" : "Tage"}` : "auswerten") : e.status === "fertig" ? "abgeschlossen" : "verworfen"}</span></div>
      <h3>${esc(e.title)}</h3>
      ${e.plan ? `<p>${nl2br(e.plan)}</p>` : ""}
      ${src ? `<p class="src">aus: ${esc(src.short)}</p>` : ""}
      ${e.review ? `<div class="mynote"><b>Ergebnis:</b> ${nl2br(e.review.passiert)}<br><b>Gelernt:</b> ${nl2br(e.review.gelernt)}<br><b>Entscheidung:</b> ${esc(e.review.weiter)}</div>` : ""}
      <div class="acts">
        ${e.status === "aktiv" ? `<button data-act="exp-review" data-id="${e.id}">✅<span>Auswerten</span></button>` : ""}
        <button data-act="copilot" ${refAttrs({ t: "exp", id: e.id })}>📤<span>Copilot</span></button>
        <button data-act="exp-del" data-id="${e.id}">🗑<span>Entfernen</span></button>
      </div>
    </div>`;
}
function openNewExperiment(ref) {
  const info = refInfo(ref);
  const suggestion = info
    ? (ref.t === "imp" && impulseById(ref.id)?.type === "praxis" ? info.text
      : (ref.t === "post" || ref.t === "rx") ? String(feedItem(ref.t, ref.id)?.experiment || "").replace(/\*\*|__|^>\s?/gm, "") : "")
    : "";
  showSheet("Experiment anlegen", () => `
    ${info ? `<div class="banner small">${esc(info.label)}<br><span class="hint">${esc(info.text)}</span></div>` : ""}
    <p class="hint">Was probierst du konkret aus?</p>
    <textarea id="ex-title" rows="3" placeholder="z. B. In jeder Lagebesprechung zuerst die Praktiker fragen">${esc(suggestion)}</textarea>
    <p class="hint">Woran merkst du, ob es wirkt? (optional)</p>
    <textarea id="ex-plan" rows="2" placeholder="z. B. Mehr Meldungen von unten, kürzere Diskussionen"></textarea>
    <p class="hint">Dauer</p>
    <div class="seg" id="ex-dur">${[7, 14, 28].map((d) => `<button data-d="${d}" aria-selected="${d === 14}">${d / 7} ${d === 7 ? "Woche" : "Wochen"}</button>`).join("")}</div>
    <p><button class="btn primary block" data-act="exp-save">Experiment starten</button></p>
  `);
  const seg = $("#ex-dur");
  seg.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    seg.querySelectorAll("button").forEach((x) => x.setAttribute("aria-selected", x === b));
  });
  openNewExperiment.ref = ref;
}
function saveExperiment() {
  const sheet = $("#sheet");
  const title = $("#ex-title", sheet).value.trim();
  if (!title) { toast("Bitte beschreiben, was du ausprobierst"); return; }
  const days = +$("#ex-dur [aria-selected='true']", sheet).dataset.d;
  state.experiments.unshift({ id: uid(), title, plan: $("#ex-plan", sheet).value.trim(), ref: openNewExperiment.ref, start: today(), due: iso(addDays(new Date(), days)), status: "aktiv", review: null });
  save(); closeSheet(); render();
  toast("Experiment läuft – Auswertung in Heute");
}
function openReview(id) {
  const e = state.experiments.find((x) => x.id === id);
  showSheet("Experiment auswerten", () => `
    <div class="banner small"><b>${esc(e.title)}</b></div>
    <p class="hint">Was ist passiert?</p><textarea id="rv-a"></textarea>
    <p class="hint">Was habe ich gelernt – über das Team, das Netz, mich?</p><textarea id="rv-b"></textarea>
    <p class="hint">Wie geht es weiter?</p>
    <div class="seg" id="rv-c">${["beibehalten", "anpassen", "verwerfen"].map((k, i) => `<button data-k="${k}" aria-selected="${i === 0}">${k}</button>`).join("")}</div>
    <p><button class="btn primary block" data-act="review-save" data-id="${e.id}">Abschließen</button></p>
  `);
  const seg = $("#rv-c");
  seg.addEventListener("click", (ev) => {
    const b = ev.target.closest("button"); if (!b) return;
    seg.querySelectorAll("button").forEach((x) => x.setAttribute("aria-selected", x === b));
  });
}
function saveReview(id) {
  const e = state.experiments.find((x) => x.id === id);
  const sheet = $("#sheet");
  const weiter = $("#rv-c [aria-selected='true']", sheet).dataset.k;
  e.review = { passiert: $("#rv-a", sheet).value.trim(), gelernt: $("#rv-b", sheet).value.trim(), weiter };
  e.status = weiter === "verwerfen" ? "verworfen" : "fertig";
  save(); closeSheet();
  if (weiter === "anpassen") { openNewExperiment(e.ref); $("#ex-title").value = e.title; toast("Passe das Experiment an"); }
  else { render(); toast(weiter === "beibehalten" ? "Wird zur Routine 💪" : "Abgeschlossen"); }
}

// ----- Notizen / Journal -----
const KIND = {
  notiz: { label: "Notiz", icon: "✍️" },
  why: { label: "WHY-Baustein", icon: "💡" },
  reflexion: { label: "Wochenrückblick", icon: "📓" },
  merker: { label: "Podcast-Merker", icon: "🎧" },
  copilot: { label: "An Copilot gegeben", icon: "📤" },
};
function openNote(ref, entryId) {
  const entry = entryId && state.journal.find((j) => j.id === entryId);
  const info = refInfo(entry ? entry.ref : ref);
  const kind = entry?.kind || (ref?.t === "imp" && impulseById(ref.id)?.mod === "why" ? "why" : "notiz");
  showSheet(entry ? "Eintrag bearbeiten" : "Notiz", () => `
    ${info ? `<div class="banner small">${esc(info.label)}${info.text ? `<br><span class="hint">${esc(info.text)}</span>` : ""}</div>` : ""}
    <textarea id="nt-text" rows="6" placeholder="Deine Gedanken, Beobachtungen, Ideen …">${esc(entry?.text || "")}</textarea>
    <p class="hint">Art</p>
    <div class="seg" id="nt-kind">${["notiz", "why"].concat(entry && !["notiz", "why"].includes(entry.kind) ? [entry.kind] : [])
      .map((k) => `<button data-k="${k}" aria-selected="${k === kind}">${KIND[k].icon} ${KIND[k].label}</button>`).join("")}</div>
    <p><button class="btn primary block" data-act="note-save" data-id="${entry?.id || ""}">Speichern</button></p>
    <p class="hint">Bleibt nur auf diesem Gerät.</p>
  `);
  openNote.ref = entry ? entry.ref : ref;
  const seg = $("#nt-kind");
  seg.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    seg.querySelectorAll("button").forEach((x) => x.setAttribute("aria-selected", x === b));
  });
  setTimeout(() => $("#nt-text")?.focus(), 50);
}
function saveNote(entryId) {
  const sheet = $("#sheet");
  const text = $("#nt-text", sheet).value.trim();
  const kind = $("#nt-kind [aria-selected='true']", sheet).dataset.k;
  if (!text) { toast("Bitte etwas eintragen"); return; }
  if (entryId) Object.assign(state.journal.find((j) => j.id === entryId), { text, kind });
  else state.journal.unshift({ id: uid(), ts: Date.now(), kind, text, ref: openNote.ref || null });
  save(); closeSheet(); render(); toast("Gespeichert");
}
function openWeekly() {
  showSheet("Wochenrückblick", () => `
    ${WEEKLY_REVIEW.map((q, i) => `<p class="hint">${esc(q)}</p><textarea id="wr-${i}" rows="2"></textarea>`).join("")}
    <p><button class="btn primary block" data-act="weekly-save">Speichern</button></p>
    <p><button class="btn block" data-act="weekly-save" data-packet="1">Speichern & Wochenpaket an Copilot</button></p>
  `);
}
function saveWeekly() {
  const sheet = $("#sheet");
  const text = WEEKLY_REVIEW.map((q, i) => {
    const a = $(`#wr-${i}`, sheet).value.trim();
    return a ? `${q}\n→ ${a}` : "";
  }).filter(Boolean).join("\n\n");
  if (!text) { toast("Mindestens eine Frage beantworten"); return false; }
  state.journal.unshift({ id: uid(), ts: Date.now(), kind: "reflexion", text, ref: null });
  save(); closeSheet(); render(); toast("Wochenrückblick gespeichert");
  return true;
}

function renderJournal() {
  const tabs = [["experimente", "Experimente"], ["notizen", "Notizen"], ["why", "WHY-Bausteine"], ["merker", "Podcast-Merker"]];
  const head = `
    <div class="chips">${tabs.map(([k, l]) => `<button data-act="j-filter" data-k="${k}" aria-pressed="${ui.journal === k}">${l}</button>`).join("")}</div>`;
  if (ui.journal === "experimente") {
    const act = state.experiments.filter((e) => e.status === "aktiv");
    const done = state.experiments.filter((e) => e.status !== "aktiv");
    return head + `
      <p class="hint">Experimente entstehen aus Impulsen, Beiträgen oder Podcasts (🧪). Nach Ablauf wertest du aus: beibehalten, anpassen oder verwerfen.</p>
      ${act.length ? act.map(expCard).join("") : `<div class="empty">Kein laufendes Experiment. Wähle einen Impuls und tippe 🧪.</div>`}
      ${done.length ? `<div class="section-title">Abgeschlossen</div>${done.map(expCard).join("")}` : ""}`;
  }
  const kinds = { notizen: ["notiz", "reflexion", "copilot"], why: ["why"], merker: ["merker"] }[ui.journal];
  const list = state.journal.filter((j) => kinds.includes(j.kind));
  return head + `
    <div class="btn-row">
      <button class="btn" data-act="note-new">✍️ Neue Notiz</button>
      ${ui.journal === "notizen" ? `<button class="btn" data-act="weekly">📓 Wochenrückblick</button>` : ""}
    </div>
    <div class="btn-row"><button class="btn" data-act="week-packet">📦 Wochenpaket</button><button class="btn" data-act="agenda">🗺️ Agenda-Update</button></div>
    ${ui.journal === "why" ? `<p class="hint">Sammle Stolz-Geschichten, Formulierungen und Beobachtungen. Daraus entsteht mit dem Team euer WHY.</p>` : ""}
    ${list.length ? list.map(entryCard).join("") : `<div class="empty">Noch keine Einträge.</div>`}`;
}
function entryCard(j) {
  const info = refInfo(j.ref);
  const isEp = j.ref?.t === "ep";
  return `
    <div class="card entry">
      <div class="tags"><span class="tag">${KIND[j.kind].icon} ${KIND[j.kind].label}</span><span class="tag">${fmtShort(j.ts)}</span></div>
      ${info ? `<p class="src">${esc(info.label)}${isEp && j.ref.time != null ? ` · ${fmtTime(j.ref.time)}` : ""}</p>` : ""}
      <p>${nl2br(j.text)}</p>
      <div class="acts">
        ${isEp ? `<button data-act="merker-play" data-id="${j.id}">▶<span>Ab hier hören</span></button>` : ""}
        ${j.kind !== "copilot" ? `<button data-act="note-edit" data-id="${j.id}">✏️<span>Bearbeiten</span></button>` : ""}
        ${j.kind !== "copilot" ? `<button data-act="copilot" ${refAttrs({ t: "entry", id: j.id })}>📤<span>Copilot</span></button>` : ""}
        ${j.kind !== "copilot" ? `<button data-act="exp-new" ${refAttrs({ t: "entry", id: j.id })}>🧪<span>Testen</span></button>` : ""}
        ${j.kind !== "copilot" ? `<button data-act="card-from-entry" data-id="${j.id}">🃏<span>Karte</span></button>` : ""}
        <button data-act="note-del" data-id="${j.id}">🗑<span>Entfernen</span></button>
      </div>
    </div>`;
}

// ----- Eigene Lernkarten -----
function openCardEditor({ entryId, cardId }) {
  const card = cardId && (state.ownCards || []).find((c) => c.id === cardId);
  const entry = entryId && state.journal.find((j) => j.id === entryId);
  const info = entry ? refInfo(entry.ref) : null;
  let mod = card?.mod || "";
  if (!mod && entry?.ref?.t === "imp") mod = impulseById(entry.ref.id)?.mod || "";
  if (!mod && entry?.ref && (entry.ref.t === "post" || entry.ref.t === "rx")) mod = feedItem(entry.ref.t, entry.ref.id)?.modul || "";
  if (!mod && entry?.kind === "why") mod = "why";
  const q = card?.q || (info ? `Was ist meine wichtigste Erkenntnis zu „${info.label}“?` : "");
  const a = card?.a || entry?.text || "";
  showSheet(card ? "Karte bearbeiten" : "🃏 Eigene Lernkarte", () => `
    ${info ? `<div class="banner small">${esc(info.label)}</div>` : ""}
    <p class="hint">Vorderseite – die Frage, die du dir stellen willst</p>
    <textarea id="oc-q" rows="2">${esc(q)}</textarea>
    <p class="hint">Rückseite – deine Antwort in eigenen Worten (kurz halten)</p>
    <textarea id="oc-a" rows="4">${esc(a)}</textarea>
    <p class="hint">Modul</p>
    <select id="oc-mod"><option value="">– ohne –</option>${MODULES.map((m) => `<option value="${m.id}" ${mod === m.id ? "selected" : ""}>${m.icon} ${esc(m.title)}</option>`).join("")}</select>
    <p><button class="btn primary block" data-act="card-save" data-card="${esc(card?.id || "")}" data-entry="${esc(entryId || "")}">Speichern</button></p>
    <p class="hint">Die Karte kommt in deinen Stapel und wird in wachsenden Abständen wiederholt.</p>
  `);
}
function saveOwnCard(cardId, entryId) {
  const sheet = $("#sheet");
  const q = $("#oc-q", sheet).value.trim(), a = $("#oc-a", sheet).value.trim(), mod = $("#oc-mod", sheet).value;
  if (!q || !a) { toast("Bitte Vorder- und Rückseite ausfüllen"); return; }
  state.ownCards ||= [];
  const c = cardId && state.ownCards.find((x) => x.id === cardId);
  if (c) Object.assign(c, { q, a, mod });
  else state.ownCards.unshift({ id: uid(), q, a, mod, from: entryId || null, ts: Date.now() });
  save(); closeSheet(); render(); toast(c ? "Karte aktualisiert" : "Karte im Stapel ✓");
}

// ----- Wochenpaket an Copilot -----
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t - y) / 864e5 + 1) / 7);
}
function starLine(it, links) {
  const clean = (t) => String(t || "").replace(/\*\*/g, "").replace(/\s*\n+\s*/g, " / ").trim();
  const o = it.obj;
  if (it.kind === "imp") return `${o.title}: ${clean(o.text)}${links && o.mod ? ` – Modul: ${deepLink("modul", o.mod)}` : ""}`;
  if (it.kind === "zf") return `Zusammenfassung „${o.titel}“ (${o.autoren}): ${clean(o.kernthese)}${links ? ` – ${deepLink("zf", o.id)}` : ""}`;
  const kind = it.kind === "post" ? "Mein Post" : isLib(o) ? "Bibliothek" : isBook(o) ? "Buch kompakt" : "Recherche";
  const reihe = o.reihe ? ` (${o.reihe.buch}, Teil ${o.reihe.teil})` : "";
  const link = links ? (it.kind === "rx" ? ` – ${deepLink("rx", o.id)}` : " – nur in der App auf dem iPhone") : "";
  return `${kind}${reihe} „${o.titel}“: ${clean(o.kernaussage)}${link}`;
}
function buildWeekPacket() {
  const since = Date.now() - 7 * 864e5;
  const kw = isoWeek(new Date());
  const ph = currentPhase();
  const recent = state.journal.filter((j) => j.ts >= since && j.kind !== "copilot");
  const by = (k) => recent.filter((j) => j.kind === k);
  const line = (j) => {
    const info = refInfo(j.ref);
    const where = info ? ` (zu: ${info.label}${j.ref?.t === "ep" && j.ref.time != null ? `, bei ${fmtTime(j.ref.time)}` : ""})` : "";
    return `- ${fmtShort(j.ts)}${where}: ${j.text.replace(/\n+/g, " / ")}`;
  };
  const exps = state.experiments.filter((e) => e.status === "aktiv" || (e.review && parseIso(e.start).getTime() >= since - 21 * 864e5));
  const read = feedItems().filter((x) => ((state.done || {})[`${x.t}:${x.id}`] || 0) >= since);
  const started = feedItems().filter((x) => (state.read[`${x.t}:${x.id}`] || 0) >= since && !isDone(`${x.t}:${x.id}`));
  const starred = starredItems().filter((it) => it.ts >= since);
  const cardsNew = (state.ownCards || []).filter((c) => c.ts >= since);
  const sec = (title, arr) => (arr.length ? `## ${title}\n${arr.join("\n")}` : "");
  const parts = [
    `# Wochenpaket KW ${kw} – Führungskompass`,
    `Bitte nach der festen Struktur für Wochenpakete auswerten (siehe Notizbuch-Anweisung). Aktuelle Phase: „${ph.name}“${roleDay() >= 1 ? `, Tag ${roleDay()} im Amt` : `, Antritt am ${fmtD(state.roleStart)}`}.`,
    sec("Wochenrückblick", by("reflexion").map((j) => j.text)),
    sec("Notizen", by("notiz").map(line)),
    sec("WHY-Bausteine", by("why").map(line)),
    sec("Podcast-Merker", by("merker").map(line)),
    sec("Experimente", exps.map((e) => `- ${e.title} – ${e.status === "aktiv" ? `läuft bis ${fmtD(e.due)}` : `abgeschlossen, Entscheidung: ${e.review?.weiter}`}${e.plan ? `; Erfolgskriterium: ${e.plan}` : ""}${e.review ? `; Ergebnis: ${e.review.passiert}; gelernt: ${e.review.gelernt}` : ""}`)),
    sec("Fertig gelesen in Entdecken", read.map((x) => `- ${x.titel}: ${String(x.kernaussage || "").replace(/\*\*/g, "")}`)),
    sec("Angefangen, noch nicht fertig", started.map((x) => `- ${x.titel}`)),
    sec("Gemerkt", starred.map((it) => `- ${starLine(it)}`)),
    sec("Neue eigene Lernkarten", cardsNew.map((c) => `- ${c.q} → ${c.a}`)),
  ].filter(Boolean);
  return { kw, text: parts.join("\n\n"), empty: parts.length <= 2 };
}
function openWeekPacket() {
  const p = buildWeekPacket();
  showSheet(`📦 Wochenpaket KW ${p.kw}`, () => `
    ${p.empty ? `<div class="note">In den letzten 7 Tagen gibt es noch keine Notizen, Merker oder Experimente. Das Paket wäre fast leer.</div>` : ""}
    <p class="hint">Enthält alles aus den letzten 7 Tagen: Wochenrückblick, Notizen, WHY-Bausteine, Podcast-Merker, Experimente, Gelesenes, Gemerktes und neue eigene Karten. Du kannst den Text vor dem Senden anpassen.</p>
    <textarea id="wp-text" rows="12">${esc(p.text)}</textarea>
    ${state.workMail ? `<button class="btn primary block" data-act="wp-mail">📧 An Diensthandy mailen</button>`
      : `<button class="btn primary block" data-act="settings">📧 Dienstliche E-Mail hinterlegen</button>`}
    <div class="btn-row"><button class="btn" data-act="wp-copy">Kopieren</button><button class="btn" data-act="wp-share">Teilen …</button></div>
    <p class="hint">Auf dem Diensthandy im Copilot-Notizbuch „${esc(NOTEBOOK_NAME)}“ einfügen. Die Notizbuch-Anweisung findest du unter ⚙️.</p>
  `);
  openWeekPacket.kw = p.kw;
}
async function weekPacketSend(mode) {
  const text = $("#wp-text").value;
  const subject = `Führungskompass – Wochenpaket KW ${openWeekPacket.kw}`;
  let ok = false;
  if (mode === "mail") {
    const url = `mailto:${encodeURIComponent(state.workMail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
    if (url.length > 16000) { toast("Paket sehr lang – wird kopiert, bitte in die Mail einfügen"); mode = "copy"; }
    else { location.href = url; ok = true; }
  }
  if (!ok && mode === "share" && navigator.share) {
    try { await navigator.share({ title: subject, text }); ok = true; } catch (e) { if (e.name === "AbortError") return; }
  }
  if (!ok) {
    try { await navigator.clipboard.writeText(text); ok = true; toast("Kopiert – im Notizbuch einfügen"); }
    catch (e) { $("#wp-text").select(); toast("Text markiert – bitte kopieren"); return; }
  }
  state.journal.unshift({ id: uid(), ts: Date.now(), kind: "copilot", text: `Wochenpaket KW ${openWeekPacket.kw}`, ref: null });
  save(); closeSheet(); render();
}

// ----- Agenda ANTRITT HAGEN (lebende A4-Seite in Copilot) -----
const deepLink = (k, id) => `${APP_URL}#${k}=${encodeURIComponent(id)}`;
const AGENDA_DAYS = [0, 2, 4, 5]; // So, Di, Do, Fr – jeweils abends
function agendaDue() {
  const now = new Date();
  if (!state.agendaSent) return true;
  if (iso(new Date(state.agendaSent)) === iso(now)) return false;
  return AGENDA_DAYS.includes(now.getDay()) && now.getHours() >= 17;
}
function buildAgendaPacket() {
  const now = new Date();
  const ph = currentPhase();
  const since = state.agendaSent || Date.now() - 7 * 864e5;
  const first = !state.agendaSent;
  const wday = now.toLocaleDateString("de-DE", { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" });
  const clean = (t) => String(t || "").replace(/\*\*/g, "").replace(/\s*\n+\s*/g, " / ").trim();
  const line = (j) => {
    const info = refInfo(j.ref);
    return `- ${fmtShort(j.ts)}${info ? ` (zu: ${info.label})` : ""}: ${clean(j.text)}`;
  };
  const kindName = { notiz: "Notiz", why: "WHY-Baustein", merker: "Podcast-Merker", reflexion: "Wochenrückblick" };
  const fresh = state.journal.filter((j) => j.ts >= since && j.kind !== "copilot").slice(0, 20);
  const active = state.experiments.filter((e) => e.status === "aktiv");
  const doneRecent = state.experiments.filter((e) => e.status !== "aktiv" && e.review && Date.now() - parseIso(e.due).getTime() < 30 * 864e5);
  const whys = state.journal.filter((j) => j.kind === "why").slice(0, 12);
  const notes = state.journal.filter((j) => j.kind === "notiz" && j.ts >= Date.now() - 21 * 864e5 && j.ts < since).slice(0, 10);
  const starred = starredItems().slice(0, 12);
  const items = rxData?.items || [];
  const books = {};
  for (const x of items) if (x.reihe) (books[x.reihe.buch] ||= []).push(x);
  const bookLines = Object.entries(books).map(([buch, parts]) => {
    parts.sort((a, b) => a.reihe.teil - b.reihe.teil);
    const readN = parts.filter((y) => isDone(`rx:${y.id}`)).length;
    const next = parts.find((y) => !isDone(`rx:${y.id}`));
    return `- ${buch}: ${readN} von ${parts.length} erschienenen Teilen fertig gelesen (Reihe hat ${parts[0].reihe.von})${next ? ` – als Nächstes Teil ${next.reihe.teil} „${next.titel}“: ${deepLink("rx", next.id)}` : " – alles Erschienene gelesen"}`;
  });
  const zfLines = (zfData?.items || []).map((z) => `- ${z.titel} (${z.autoren}) – ${isDone(`zf:${z.id}`) ? "fertig gelesen" : state.read[`zf:${z.id}`] ? "angefangen" : "ungelesen"}: ${deepLink("zf", z.id)}`);
  const stackN = stackCount();
  const unread = readingStack().filter((b) => !b.serie && b.items[0].kind === "rx").slice(0, 5).map((b) => `- ${b.items[0].obj.titel}${state.read[`rx:${b.items[0].obj.id}`] ? " (angefangen)" : ""}: ${deepLink("rx", b.items[0].obj.id)}`);
  const sec = (title, arr) => (arr.length ? `## ${title}\n${arr.join("\n")}` : "");
  const started = roleDay() >= 1;
  const parts = [
    `# Agenda-Update ${AGENDA_PAGE} – ${wday}`,
    first
      ? `Erstes Paket: Bitte die Seite „${AGENDA_PAGE}“ nach der Agenda-Struktur der Notizbuch-Anweisung neu aufbauen und das Startgerüst der Einstiegsliste mit meinem Stand abgleichen.`
      : `Bitte die Seite „${AGENDA_PAGE}“ nach der Agenda-Struktur der Notizbuch-Anweisung aktualisieren. Meine Änderungen auf der Seite haben Vorrang. Letztes Update: ${fmtShort(state.agendaSent)}.`,
    `## Stand\n- Phase ${ph.nr} „${ph.name}“ – ${started ? `Tag ${roleDay()} im Amt` : `noch ${1 - roleDay()} Tage bis zum Antritt am ${fmtD(state.roleStart)}`}\n- Fokus der Phase: ${ph.fokus}\n- Leitfrage der Phase: ${ph.leitfrage}\n- App (Startseite): ${APP_URL}`,
    sec(first ? "Meine Einträge der letzten 7 Tage" : "Neu seit dem letzten Update", fresh.map((j) => `- ${kindName[j.kind] || j.kind}, ${line(j).slice(2)}`)),
    sec("Laufende Experimente", active.map((e) => `- ${e.title} – Auswertung am ${fmtD(e.due)}${e.plan ? `; Erfolgskriterium: ${clean(e.plan)}` : ""}`)),
    sec("Abgeschlossene Experimente (30 Tage)", doneRecent.map((e) => `- ${e.title} – Entscheidung: ${e.review.weiter}; gelernt: ${clean(e.review.gelernt)}`)),
    sec("Alle WHY-Bausteine (neueste zuerst)", whys.map(line)),
    sec("Weitere Notizen der letzten drei Wochen", notes.map(line)),
    sec("Gemerkt – Vorrang für „Wissen griffbereit“", starred.map((it) => `- ${starLine(it, true)}`)),
    `## Lernstand\n- Lernkarten: ${dueCards().length} fällig, ${(state.ownCards || []).length} eigene Karten`,
    sec("Buchreihen", bookLines),
    sec("Buch-Zusammenfassungen", zfLines),
    sec(`Lesestapel – ${stackN} offen; die ältesten Einzelimpulse`, unread),
    `## Module (Links)\n${MODULES.map((m) => `- ${m.title}: ${deepLink("modul", m.id)}`).join("\n")}`,
  ].filter(Boolean);
  return parts.join("\n\n");
}
async function openAgendaPacket() {
  await Promise.all([loaded.research, loaded.summaries]);
  const text = buildAgendaPacket();
  showSheet(`🗺️ Agenda-Update „${AGENDA_PAGE}“`, () => `
    <p class="hint">Dein Gesamtstand mit Links in die App. Copilot schreibt daraus deine A4-Seite „${esc(AGENDA_PAGE)}“ fort. Empfohlen: sonntags, dienstags, donnerstags und freitags abends.</p>
    <textarea id="ag-text" rows="12">${esc(text)}</textarea>
    ${state.workMail ? `<button class="btn primary block" data-act="ag-mail">📧 An Diensthandy mailen</button>`
      : `<button class="btn primary block" data-act="settings">📧 Dienstliche E-Mail hinterlegen</button>`}
    <div class="btn-row"><button class="btn" data-act="ag-copy">Kopieren</button><button class="btn" data-act="ag-share">Teilen …</button></div>
    <p class="hint">Im Notizbuch „${esc(NOTEBOOK_NAME)}“ einfügen. Die Links öffnen am Rechner direkt die passende Stelle der App.</p>
  `);
}
async function agendaSend(mode) {
  const text = $("#ag-text").value;
  const subject = `Führungskompass – Agenda-Update ${AGENDA_PAGE} (${fmtShort(Date.now())})`;
  let ok = false;
  if (mode === "mail") {
    const url = `mailto:${encodeURIComponent(state.workMail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
    if (url.length > 16000) { toast("Paket sehr lang – wird kopiert, bitte in die Mail einfügen"); mode = "copy"; }
    else { location.href = url; ok = true; }
  }
  if (!ok && mode === "share" && navigator.share) {
    try { await navigator.share({ title: subject, text }); ok = true; } catch (e) { if (e.name === "AbortError") return; }
  }
  if (!ok) {
    try { await navigator.clipboard.writeText(text); ok = true; toast("Kopiert – im Notizbuch einfügen"); }
    catch (e) { $("#ag-text").select(); toast("Text markiert – bitte kopieren"); return; }
  }
  state.agendaSent = Date.now();
  state.journal.unshift({ id: uid(), ts: Date.now(), kind: "copilot", text: `Agenda-Update ${AGENDA_PAGE}`, ref: null });
  save(); closeSheet(); render();
}

// ----- Direktlinks (#zf=…, #rx=…, #modul=…, #tab=…) -----
async function handleHash() {
  const m = location.hash.match(/^#(zf|rx|modul|tab)=(.+)$/);
  if (!m) return;
  const k = m[1], id = decodeURIComponent(m[2]);
  history.replaceState(null, "", location.pathname + location.search);
  closeSheet(true);
  if (k === "tab") { if (["heute", "lernen", "inbox", "hoeren", "journal"].includes(id)) { ui.tab = id; render(); } return; }
  if (k === "modul") { if (moduleById(id)) { ui.tab = "lernen"; render(); openModule(id); } return; }
  if (k === "zf") {
    await loaded.summaries;
    if (zfById(id)) { ui.tab = "inbox"; ui.feed = "zf"; render(); openSummary(id); } else toast("Zusammenfassung nicht gefunden");
    return;
  }
  if (k === "rx") {
    await loaded.research;
    if ((rxData?.items || []).some((x) => x.id === id)) { ui.tab = "inbox"; render(); openStory("rx", id); } else toast("Beitrag nicht gefunden");
  }
}
window.addEventListener("hashchange", handleHash);

// ----- Copilot-Brücke -----
function refInfoAny(ref) {
  if (ref.t === "exp") {
    const e = state.experiments.find((x) => x.id === ref.id);
    if (!e) return null;
    return {
      label: `Mein Experiment: ${e.title}`,
      text: [e.plan && `Erfolgskriterium: ${e.plan}`, e.review && `Ergebnis: ${e.review.passiert}. Gelernt: ${e.review.gelernt}. Entscheidung: ${e.review.weiter}.`].filter(Boolean).join(" "),
      source: "mein Journal",
    };
  }
  return refInfo(ref);
}
function buildPrompt(ref, deepenId, thoughts, withContext) {
  const info = refInfoAny(ref);
  const d = DEEPEN.find((x) => x.id === deepenId) || DEEPEN[0];
  const started = roleDay() >= 1;
  const ph = currentPhase();
  const blocks = [
    [
      `Kontext: Anfrage aus dem Führungskompass für mein Notizbuch „${NOTEBOOK_NAME}“ (Rolle und Ziele siehe Notizbuch-Anweisung). Aktuelle Phase: „${ph.name}“${started ? `, Tag ${roleDay()} im Amt` : `, Antritt am ${fmtD(state.roleStart)}`}.`,
      withContext && state.context.trim() ? `Weiterer Kontext: ${state.context.trim()}` : "",
    ],
    [
      info ? `Impuls${info.source ? ` (${info.source})` : ""}: „${info.label}“${info.text ? ` – ${info.text}` : ""}` : "",
      ref.t === "inbox" ? `Link: ${state.inbox.find((i) => i.id === ref.id)?.url || ""}` : "",
      thoughts ? `Meine Gedanken dazu: ${thoughts}` : "",
    ],
    [
      `Auftrag: ${d.ask}`,
      "Antworte strukturiert und knapp. Stelle mir am Ende eine Rückfrage, die mein Denken schärft.",
    ],
  ];
  return blocks.map((b) => b.filter(Boolean).join("\n")).filter(Boolean).join("\n\n");
}
function openCopilot(ref) {
  const info = refInfoAny(ref);
  const notes = ref.t === "imp" || ref.t === "inbox" ? notesFor(ref).map((n) => n.text).join(" ") : "";
  showSheet("Mit Copilot vertiefen", () => `
    ${info ? `<div class="banner small">${esc(info.label)}</div>` : ""}
    <p class="hint">Wie willst du vertiefen?</p>
    <div class="radio-list">${DEEPEN.map((d, i) => `<label><input type="radio" name="deepen" value="${d.id}" ${i === 0 ? "checked" : ""}> ${esc(d.label)}</label>`).join("")}</div>
    <p class="hint">Deine Gedanken (optional)</p>
    <textarea id="cp-thoughts" rows="3">${esc(notes)}</textarea>
    ${state.context.trim() ? `<label class="check-line"><input type="checkbox" id="cp-ctx" checked> „Mein Kontext“ mitschicken</label>` : ""}
    <p class="hint">Vorschau</p>
    <textarea id="cp-preview" rows="9" readonly></textarea>
    ${state.workMail
      ? `<button class="btn primary block" data-act="cp-mail">📧 An Diensthandy mailen</button>
         <p class="hint">Geht an ${esc(state.workMail)}. Auf dem Diensthandy: Mail öffnen → Text lange drücken → „Alles auswählen“ → Kopieren → in Copilot im Notizbuch „${esc(NOTEBOOK_NAME)}“ einfügen.</p>`
      : `<button class="btn primary block" data-act="settings">📧 Dienstliche E-Mail hinterlegen</button>
         <p class="hint">Einmal in den Einstellungen eintragen, dann geht die Anfrage per Mail an dein Diensthandy.</p>`}
    <div class="btn-row">
      <button class="btn" data-act="cp-copy">Kopieren</button>
      <button class="btn" data-act="cp-share">Teilen …</button>
    </div>
    <p class="hint">Die Anfrage enthält nur, was du in der Vorschau siehst.</p>
  `, {
    onShow: (sheet) => {
      const upd = () => {
        $("#cp-preview", sheet).value = buildPrompt(ref, sheet.querySelector("[name=deepen]:checked").value, $("#cp-thoughts", sheet).value.trim(), $("#cp-ctx", sheet)?.checked);
      };
      sheet.querySelectorAll("[name=deepen], #cp-ctx").forEach((x) => x.addEventListener("change", upd));
      $("#cp-thoughts", sheet).addEventListener("input", upd);
      upd();
      openCopilot.ref = ref;
    },
  });
}
async function copilotSend(share) {
  const sheet = $("#sheet");
  const text = $("#cp-preview", sheet).value;
  const label = DEEPEN.find((d) => d.id === sheet.querySelector("[name=deepen]:checked").value).label;
  let ok = false;
  if (share === "mail") {
    const info0 = refInfoAny(openCopilot.ref);
    const subject = `Copilot: ${info0 ? info0.label : label}`.slice(0, 120);
    location.href = `mailto:${encodeURIComponent(state.workMail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
    ok = true;
  }
  if (!ok && share && navigator.share) {
    try { await navigator.share({ text }); ok = true; } catch (e) { if (e.name === "AbortError") return; }
  }
  if (!ok) {
    try { await navigator.clipboard.writeText(text); ok = true; toast("Kopiert – in Copilot einfügen"); }
    catch (e) { $("#cp-preview", sheet).select(); toast("Text markiert – bitte kopieren"); return; }
  }
  const info = refInfoAny(openCopilot.ref);
  state.journal.unshift({ id: uid(), ts: Date.now(), kind: "copilot", text: `${label}${info ? `: ${info.label}` : ""}`, ref: openCopilot.ref.t === "exp" ? null : openCopilot.ref });
  save(); closeSheet(); render();
}

// ---------- Podcasts ----------
async function loadPodcasts(force) {
  try {
    const res = await fetch(`data/podcasts.json${force ? `?t=${Date.now()}` : ""}`, { cache: force ? "no-store" : "default" });
    if (!res.ok) throw new Error(res.status);
    podData = await res.json();
  } catch (e) {
    podData = podData || { updated: null, podcasts: [] };
  }
  try {
    const r2 = await fetch(`data/podcasts-de.json${force ? `?t=${Date.now()}` : ""}`, { cache: force ? "no-store" : "default" });
    if (r2.ok) podDe = await r2.json();
  } catch (e) { /* ohne Übersetzungen weiter */ }
  if (["hoeren", "heute"].includes(ui.tab)) render();
}
const CAT_LABEL = { fuehrung: "Führung", allgemein: "Allgemeinbildung", entdecken: "Entdecken" };
function allEpisodes() {
  if (!podData) return [];
  return podData.podcasts.flatMap((p) => p.episodes.map((e) => withDe(e, p))).sort((a, b) => (b.date || "").localeCompare(a.date || ""));
}
function freshEpisodes() {
  const eps = allEpisodes();
  const out = [];
  const lead = eps.filter((e) => e.pod.category !== "allgemein" && !state.listen[e.id]?.done);
  const brief = eps.find((e) => e.pod.category === "allgemein" && !state.listen[e.id]?.done);
  if (brief && daysBetween(brief.date.slice(0, 10), today()) <= 1) out.push(brief);
  const cur = state.current && eps.find((e) => e.id === state.current && !state.listen[e.id]?.done);
  if (cur && !out.includes(cur)) out.push(cur);
  for (const e of lead) { if (out.length >= 3) break; if (!out.includes(e)) out.push(e); }
  return out;
}
function epRow(e) {
  const l = state.listen[e.id];
  const pct = l?.dur ? Math.min(100, Math.round((l.pos / l.dur) * 100)) : 0;
  const playing = state.current === e.id && !audio.paused;
  const marks = state.journal.filter((j) => j.kind === "merker" && j.ref?.id === e.id).length;
  return `
    <div class="ep ${l?.done ? "done" : ""}">
      <button class="play" data-act="ep-play" data-id="${esc(e.id)}" aria-label="${playing ? "Pause" : "Abspielen"}">${playing ? "⏸" : "▶"}</button>
      <button class="mb" data-act="ep-open" data-id="${esc(e.id)}">
        <b>${esc(e.title)}${e.translated ? ' <span class="tag">🇩🇪 übersetzt</span>' : ""}</b>
        <small>${esc(e.pod.name)} · ${e.date ? fmtShort(e.date) : ""}${e.duration ? ` · ${fmtDur(e.duration)} (${fmtDur(e.duration / state.speed)} bei ${state.speed}×)` : ""}${l?.done ? " · ✓ gehört" : ""}${marks ? ` · 📍${marks}` : ""}</small>
        ${pct && !l?.done ? `<span class="pbar"><i style="width:${pct}%"></i></span>` : ""}
      </button>
    </div>`;
}
function renderHoeren() {
  if (!podData) { loadPodcasts(); return `<div class="empty">Lade Podcasts …</div>`; }
  const pods = podData.podcasts;
  if (!pods.length) {
    return `<div class="empty">Noch keine Folgen geladen.<br><span class="hint">Die Podcast-Liste wird täglich automatisch über GitHub aktualisiert (siehe README).</span></div>
      <button class="btn block" data-act="pod-reload">↻ Neu laden</button>`;
  }
  const filters = [["alle", "Alle"], ["offen", "Ungehört"], ...pods.map((p) => [p.id, p.short || p.name])];
  let eps = allEpisodes();
  if (ui.pod === "offen") eps = eps.filter((e) => !state.listen[e.id]?.done);
  else if (ui.pod !== "alle") eps = eps.filter((e) => e.pod.id === ui.pod);
  const pod = pods.find((p) => p.id === ui.pod);
  return `
    <div class="chips">${filters.map(([k, l]) => `<button data-act="pod-filter" data-k="${esc(k)}" aria-pressed="${ui.pod === k}">${esc(l)}</button>`).join("")}</div>
    ${pod ? `<div class="card pod-head">${pod.image ? `<img src="${esc(pod.image)}" alt="" loading="lazy">` : ""}<div><b>${esc(pod.name)}</b><br><small>${esc(pod.author || "")} · ${CAT_LABEL[pod.category] || ""}</small></div></div>` : ""}
    <div class="card list-group">${eps.slice(0, 80).map(epRow).join("") || `<div class="empty">Keine Folgen.</div>`}</div>
    <p class="hint">Standard-Tempo ${state.speed}× (änderbar im Player oder in ⚙️). Stand der Liste: ${podData.updated ? new Date(podData.updated).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }) : "–"}.
      <button class="btn ghost small" data-act="pod-reload">↻ Aktualisieren</button></p>
    ${podData.missing?.length ? `<p class="note">Nicht gefunden: ${podData.missing.map(esc).join(", ")}. Feed-Adresse in <code>feeds/sources.json</code> ergänzen.</p>` : ""}`;
}
function openEpisode(id) {
  const e = findEpisode(id);
  if (!e) return;
  const marks = state.journal.filter((j) => j.kind === "merker" && j.ref?.id === id);
  const l = state.listen[id];
  showSheet(e.pod.name, () => `
    <h3>${esc(e.title)}</h3>
    <p class="hint">${e.date ? fmtShort(e.date) : ""}${e.duration ? ` · ${fmtDur(e.duration)}` : ""}${l?.pos ? ` · bei ${fmtTime(l.pos)}` : ""}</p>
    <p><button class="btn primary block" data-act="ep-play" data-id="${esc(id)}">▶ ${l?.pos && !l.done ? "Weiterhören" : "Abspielen"}</button></p>
    ${e.desc ? `<p>${esc(e.desc)}</p>` : ""}
    ${e.translated ? `<details class="orig"><summary>Original (Englisch)</summary><p><b>${esc(e.orig_title)}</b></p><p>${esc(e.orig_desc || "")}</p></details>
      <p class="hint">Die Folge selbst ist auf Englisch. Übersetzt sind Titel und Beschreibung.</p>` : ""}
    ${marks.length ? `<div class="section-title">Deine Merker</div>${marks.map(entryCard).join("")}` : ""}
    <div class="btn-row">
      <button class="btn small" data-act="ep-done" data-id="${esc(id)}">${l?.done ? "Als ungehört markieren" : "✓ Als gehört markieren"}</button>
      ${e.link ? `<a class="btn small" href="${esc(e.link)}" target="_blank" rel="noopener">Webseite</a>` : ""}
    </div>
    ${actionRow({ t: "ep", id })}
  `);
}

// ----- Player -----
const audio = new Audio();
audio.preload = "metadata";
let lastSave = 0;
function playEpisode(id, at) {
  const e = findEpisode(id);
  if (!e) { toast("Folge nicht gefunden"); return; }
  if (state.current === id && audio.src && at != null) {
    audio.currentTime = at; audio.play().catch(() => {}); return;
  }
  if (state.current === id && audio.src && at == null) {
    if (audio.paused) audio.play().catch(() => {}); else audio.pause();
    return;
  }
  state.current = id; save();
  audio.src = e.audio;
  audio.defaultPlaybackRate = state.speed;
  audio.playbackRate = state.speed;
  const l = state.listen[id];
  const start = at != null ? at : l && !l.done && l.pos > 5 ? l.pos - 3 : 0;
  audio.addEventListener("loadedmetadata", () => {
    if (start) audio.currentTime = start;
    audio.playbackRate = state.speed;
  }, { once: true });
  audio.play().then(() => { audio.playbackRate = state.speed; }).catch(() => toast("Wiedergabe nicht möglich"));
  if ("mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: e.title, artist: e.pod.name, artwork: e.pod.image ? [{ src: e.pod.image, sizes: "512x512" }] : [] });
  }
  renderPlayer();
}
function seekBy(s) { if (audio.src) audio.currentTime = Math.max(0, Math.min((audio.duration || 1e9) - 1, audio.currentTime + s)); }
if ("mediaSession" in navigator) {
  const ms = navigator.mediaSession;
  const h = (a, f) => { try { ms.setActionHandler(a, f); } catch (e) { /* nicht unterstützt */ } };
  h("play", () => audio.play());
  h("pause", () => audio.pause());
  h("seekbackward", () => seekBy(-15));
  h("seekforward", () => seekBy(30));
  h("seekto", (d) => { audio.currentTime = d.seekTime; });
}
function persistPos(force) {
  const id = state.current;
  if (!id || !audio.duration) return;
  const now = Date.now();
  if (!force && now - lastSave < 5000) return;
  lastSave = now;
  const l = (state.listen[id] ||= {});
  l.pos = audio.currentTime; l.dur = audio.duration; l.ts = now;
  if (audio.duration - audio.currentTime < 45) l.done = true;
  save();
}
audio.addEventListener("timeupdate", () => { persistPos(); updatePlayerTime(); });
audio.addEventListener("pause", () => { persistPos(true); renderPlayer(); if (ui.tab === "hoeren") render(); });
audio.addEventListener("play", () => { renderPlayer(); if (ui.tab === "hoeren") render(); });
audio.addEventListener("ratechange", () => { if (audio.playbackRate !== state.speed && !audio.paused) audio.playbackRate = state.speed; });
audio.addEventListener("ended", () => {
  persistPos(true);
  if (state.current) { (state.listen[state.current] ||= {}).done = true; save(); }
  renderPlayer(); render(); toast("Folge zu Ende – 📍 Merker gesetzt?");
});
// Suche in den Zusammenfassungen: nur die Liste neu zeichnen, damit das Eingabefeld den Fokus behält
document.addEventListener("input", (ev) => {
  if (ev.target?.id !== "zf-q") return;
  ui.zfQ = ev.target.value;
  const list = document.getElementById("zf-list");
  if (list) list.innerHTML = zfListHtml();
});
document.addEventListener("visibilitychange", () => { if (document.hidden) persistPos(true); });

function renderPlayer() {
  const el = $("#player");
  const e = state.current && findEpisode(state.current);
  const playing = !!e && !!audio.src && !audio.paused;
  document.body.classList.toggle("has-player", !!e);
  document.body.classList.toggle("player-compact", !!e && !playing);
  el.classList.toggle("compact", !!e && !playing);
  if (!e) { el.hidden = true; return; }
  el.hidden = false;
  const l = state.listen[state.current] || {};
  const pos = audio.src ? audio.currentTime : l.pos || 0;
  const dur = audio.duration || l.dur || e.duration || 0;
  if (!playing) {
    // Ohne laufende Wiedergabe: schmale Leiste ohne Spulen, Tempo und Merker
    el.innerHTML = `
    <div class="pl-row">
      <div class="pl-info" data-act="ep-open" data-id="${esc(e.id)}"><b>${esc(e.title)}</b><small><span id="pl-time">${fmtTime(pos)} / ${fmtTime(dur)}</span> · ${esc(e.pod.short || e.pod.name)}</small></div>
      <button data-act="pl-toggle" class="big" aria-label="Weiterhören">▶</button>
      <button data-act="pl-hide" class="pl-x" aria-label="Player ausblenden">✕</button>
    </div>
    <div class="pl-bar"><i id="pl-bar" style="width:${dur ? (pos / dur) * 100 : 0}%"></i></div>`;
    return;
  }
  el.innerHTML = `
    <div class="pl-info" data-act="ep-open" data-id="${esc(e.id)}"><b>${esc(e.title)}</b><small><span id="pl-time">${fmtTime(pos)} / ${fmtTime(dur)}</span> · ${esc(e.pod.short || e.pod.name)}</small></div>
    <div class="pl-ctrl">
      <button data-act="pl-back" aria-label="15 Sekunden zurück">↺15</button>
      <button data-act="pl-toggle" class="big" aria-label="${audio.paused ? "Abspielen" : "Pause"}">${audio.paused ? "▶" : "⏸"}</button>
      <button data-act="pl-fwd" aria-label="30 Sekunden vor">30↻</button>
      <button data-act="pl-speed" aria-label="Tempo">${state.speed}×</button>
      <button data-act="pl-mark" aria-label="Merker setzen">📍</button>
    </div>
    <div class="pl-bar"><i id="pl-bar" style="width:${dur ? (pos / dur) * 100 : 0}%"></i></div>`;
}
function updatePlayerTime() {
  const t = $("#pl-time"), b = $("#pl-bar");
  if (!t) return;
  const e = findEpisode(state.current);
  const dur = audio.duration || e?.duration || 0;
  t.textContent = `${fmtTime(audio.currentTime)} / ${fmtTime(dur)}`;
  if (b && dur) b.style.width = `${(audio.currentTime / dur) * 100}%`;
}
const SPEEDS = [1, 1.25, 1.5, 1.75, 2];
function cycleSpeed() {
  state.speed = SPEEDS[(SPEEDS.indexOf(state.speed) + 1) % SPEEDS.length] || 1.5;
  audio.defaultPlaybackRate = state.speed;
  audio.playbackRate = state.speed;
  save(); renderPlayer();
  toast(`Tempo ${state.speed}×`);
}
function setMarker() {
  const id = state.current;
  const e = findEpisode(id);
  if (!e) return;
  const time = audio.src ? audio.currentTime : state.listen[id]?.pos || 0;
  showSheet("📍 Merker", () => `
    <div class="banner small">${esc(e.title)}<br><span class="hint">bei ${fmtTime(time)}</span></div>
    <p class="hint">Was willst du behalten? (Der Podcast läuft weiter.)</p>
    <textarea id="mk-text" rows="4" placeholder="z. B. Gute Frage für Antrittsgespräche: …"></textarea>
    <p><button class="btn primary block" data-act="mk-save">Speichern</button></p>
  `);
  setMarker.ref = { t: "ep", id, time: Math.floor(time), label: `${e.pod.name} – ${e.title}` };
  setTimeout(() => $("#mk-text")?.focus(), 50);
}
function saveMarker() {
  const text = $("#mk-text").value.trim() || "(Stelle gemerkt)";
  state.journal.unshift({ id: uid(), ts: Date.now(), kind: "merker", text, ref: setMarker.ref });
  save(); closeSheet(); render(); toast("Merker gespeichert – im Journal");
}

// ---------- Einstellungen ----------
function openSettings() {
  showSheet("Einstellungen", () => `
    <p class="hint">Stellenantritt</p>
    <input type="date" id="st-start" value="${esc(state.roleStart)}">
    <p class="hint">Standard-Tempo für Podcasts</p>
    <div class="seg" id="st-speed">${SPEEDS.map((s) => `<button data-s="${s}" aria-selected="${s === state.speed}">${s}×</button>`).join("")}</div>
    <p class="hint">Mein Kontext (bleibt nur auf diesem Gerät, kann an Copilot-Anfragen angehängt werden)</p>
    <textarea id="st-ctx" rows="5" placeholder="z. B. Größe des Bereichs, Zahl der direkten Führungskräfte, aktuelle Schwerpunkte – nur was du auch an Copilot geben würdest.">${esc(state.context)}</textarea>
    <label class="check-line"><input type="checkbox" id="st-plain" ${state.plain ? "checked" : ""}> Corporate-Stil: Emojis in aufbereiteten Texten ausblenden</label>
    <p class="hint">Dienstliche E-Mail für Copilot-Anfragen (📤 → „An Diensthandy mailen“)</p>
    <input type="email" id="st-mail" value="${esc(state.workMail)}" placeholder="vorname.nachname@…" autocomplete="email" inputmode="email">
    <p><button class="btn primary block" data-act="set-save">Speichern</button></p>

    <div class="section-title">Copilot-Notizbuch</div>
    <p class="hint">Damit Copilot deine Anfragen und Wochenpakete im Zusammenhang auswertet, bekommt dein Notizbuch „${esc(NOTEBOOK_NAME)}“ eine feste Anweisung. Rolle, Ziele und Arbeitsweise stehen dann dort – die Anfragen aus der App bleiben kurz.</p>
    <ol class="steps">
      <li>Hier <b>„An Diensthandy mailen“</b> tippen (dafür oben die dienstliche E-Mail eintragen und speichern) – oder kopieren.</li>
      <li>Copilot → <b>Notebooks</b> → <i>${esc(NOTEBOOK_NAME)}</i> öffnen.</li>
      <li>Den Text in das Feld <b>Anweisungen</b> des Notizbuchs einfügen und speichern.</li>
      <li>Ab dann Einzelanfragen (📤) und Wochenpakete (📦) immer <b>in diesem Notizbuch</b> einfügen.</li>
    </ol>
    <div class="btn-row">${state.workMail ? `<button class="btn primary" data-act="nb-mail">📧 An Diensthandy mailen</button>` : ""}<button class="btn" data-act="nb-copy">📋 Kopieren</button></div>
    <details class="card model"><summary><b>Anweisung ansehen</b></summary><pre class="pre">${esc(COPILOT_NOTEBOOK_PROMPT)}</pre></details>

    <div class="section-title">Sicherung</div>
    <p class="hint">Alle Daten liegen nur auf diesem Gerät. Exportiere regelmäßig eine Sicherung (z. B. in iCloud Drive).</p>
    <div class="btn-row">
      <button class="btn" data-act="backup-export">⬇︎ Sicherung exportieren</button>
      <label class="btn">⬆︎ Sicherung laden<input type="file" id="bk-file" accept=".json,application/json" hidden></label>
    </div>

    <div class="section-title">Über die App</div>
    <p class="hint">${IMPULSES.length} Impulse in ${MODULES.length} Modulen und ${PHASES.length} Phasen · ${allCards().length} Lernkarten. Inhalte allgemein formuliert, ohne interne Informationen. Vertiefung für den konkreten DB-Kontext über Copilot (📤). Screenshots sind nicht in der Sicherung enthalten.</p>
  `);
  const seg = $("#st-speed");
  seg.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    seg.querySelectorAll("button").forEach((x) => x.setAttribute("aria-selected", x === b));
  });
  $("#bk-file").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (!data || data.v !== 1 || !Array.isArray(data.journal)) throw new Error("Format");
      if (!confirm("Sicherung laden? Die aktuellen Daten auf diesem Gerät werden dabei ersetzt.")) return;
      state = { ...defaultState(), ...data };
      save(); closeSheet(); render(); toast("Sicherung geladen");
    } catch (err) { toast("Datei ist keine gültige Sicherung"); }
  });
}
function saveSettings() {
  const sheet = $("#sheet");
  const d = $("#st-start", sheet).value;
  if (d) state.roleStart = d;
  state.speed = +$("#st-speed [aria-selected='true']", sheet).dataset.s;
  audio.defaultPlaybackRate = state.speed;
  if (audio.src) audio.playbackRate = state.speed;
  state.context = $("#st-ctx", sheet).value;
  state.workMail = $("#st-mail", sheet).value.trim();
  state.plain = $("#st-plain", sheet).checked;
  state.daily = null;
  save(); closeSheet(); render(); toast("Gespeichert");
}
async function exportBackup() {
  const json = JSON.stringify(state, null, 1);
  const name = `fuehrungskompass-${today()}.json`;
  const file = new File([json], name, { type: "application/json" });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------- Sheet ----------
function slideIndex(el) {
  if (!el || !el.children.length) return 0;
  const x = el.scrollLeft;
  let best = 0, dist = Infinity;
  [...el.children].forEach((c, i) => { const dd = Math.abs(c.offsetLeft - el.children[0].offsetLeft - x); if (dd < dist) { dist = dd; best = i; } });
  return best;
}
function goToSlide(el, i) {
  const c = el?.children[i];
  if (!c) return;
  el.scrollLeft = c.offsetLeft - el.children[0].offsetLeft;
  el.dispatchEvent(new Event("scroll"));
}
// Fensterstapel: Ein Unterfenster (Notiz, Experiment, Copilot, Karte …) legt sich über das offene Fenster.
// Schließen oder Speichern führt zurück zum vorigen Fenster – mit Scrollposition, Folie und offenen Abschnitten.
let sheetView = null;
const sheetStack = [];
function paintSheet(entry) {
  const d = $("#sheet");
  const back = sheetStack.length > 0;
  d.innerHTML = `<div class="sheet-head">${back ? `<button class="icon-btn back" data-act="sheet-close" aria-label="Zurück">‹</button>` : ""}<h2>${esc(entry.title)}</h2><button class="icon-btn" data-act="sheet-close-all" aria-label="Schließen">✕</button></div><div class="sheet-body">${entry.view()}</div>`;
  if (!d.open) d.showModal();
  entry.onShow?.(d);
}
function showSheet(title, view, opts = {}) {
  const d = $("#sheet");
  if (!d.open) sheetStack.length = 0;
  else if (sheetView && !opts.replace) {
    sheetStack.push({ ...sheetView, scrollTop: d.scrollTop, open: [...d.querySelectorAll("details")].map((x) => x.open), slide: slideIndex($("#slides", d)) });
  }
  sheetView = { title, view, onShow: opts.onShow };
  paintSheet(sheetView);
  d.scrollTop = 0;
}
function refreshSheet() {
  const d = $("#sheet");
  if (!d.open || !sheetView) return;
  const top = d.scrollTop;
  const open = [...d.querySelectorAll("details")].map((x) => x.open);
  const slide = slideIndex($("#slides", d));
  $(".sheet-body", d).innerHTML = sheetView.view();
  d.querySelectorAll("details").forEach((x, i) => (x.open = !!open[i]));
  sheetView.onShow?.(d);
  goToSlide($("#slides", d), slide);
  d.scrollTop = top;
}
function closeSheet(all) {
  ttsStop();
  const d = $("#sheet");
  if (!all && d.open && sheetStack.length) {
    const prev = sheetStack.pop();
    sheetView = { title: prev.title, view: prev.view, onShow: prev.onShow };
    paintSheet(sheetView);
    d.querySelectorAll("details").forEach((x, i) => (x.open = !!prev.open[i]));
    goToSlide($("#slides", d), prev.slide);
    d.scrollTop = prev.scrollTop;
    return;
  }
  sheetStack.length = 0;
  if (d.open) d.close();
  sheetView = null;
}

// ---------- Ereignisse ----------
document.addEventListener("click", async (ev) => {
  const sheet = $("#sheet");
  if (ev.target === sheet) { closeSheet(true); render(); return; }
  const el = ev.target.closest("[data-act], .tabbar button[data-tab]");
  if (!el) return;
  if (el.dataset.tab && !el.dataset.act) { ui.tab = el.dataset.tab; render(); window.scrollTo(0, 0); return; }
  const id = el.dataset.id;
  const inSheet = sheet.contains(el);
  switch (el.dataset.act) {
    case "tab": closeSheet(true); ui.tab = el.dataset.tab; render(); window.scrollTo(0, 0); break;
    case "settings": openSettings(); break;
    case "sheet-close": closeSheet(); render(); break;
    case "sheet-close-all": closeSheet(true); render(); break;
    case "more-imp": moreImpulses(); break;
    case "star":
      if (state.starred[id]) delete state.starred[id]; else { state.starred[id] = Date.now(); toast("Gemerkt – unter Lernen → Gemerkt"); }
      save(); inSheet ? refreshSheet() : render(); break;
    case "down":
      if (state.down[id]) delete state.down[id]; else { state.down[id] = true; toast("Verstanden – kommt seltener"); }
      save(); inSheet ? refreshSheet() : render(); break;
    case "note-new": openNote(el.dataset.rt ? readRef(el) : null); break;
    case "note-edit": openNote(null, id); break;
    case "note-save": saveNote(id); break;
    case "note-del":
      if (confirm("Eintrag wirklich entfernen?")) { state.journal = state.journal.filter((j) => j.id !== id); save(); inSheet ? refreshSheet() : render(); }
      break;
    case "exp-new": openNewExperiment(readRef(el)); break;
    case "exp-save": saveExperiment(); break;
    case "exp-review": openReview(id); break;
    case "review-save": saveReview(id); break;
    case "exp-del":
      if (confirm("Experiment wirklich entfernen?")) { state.experiments = state.experiments.filter((e) => e.id !== id); save(); render(); }
      break;
    case "copilot": openCopilot(readRef(el)); break;
    case "cp-mail": copilotSend("mail"); break;
    case "cp-share": copilotSend(true); break;
    case "cp-copy": copilotSend(false); break;
    case "weekly": openWeekly(); break;
    case "weekly-save": if (saveWeekly() && el.dataset.packet) openWeekPacket(); break;
    case "open-module": openModule(id); break;
    case "lern-sub": ui.lern = el.dataset.k; render(); break;
    case "practice": practice({ mod: el.dataset.mod, mix: el.dataset.mix, own: el.dataset.own }); break;
    case "card-from-entry": openCardEditor({ entryId: id }); break;
    case "card-edit": openCardEditor({ cardId: id }); break;
    case "card-save": saveOwnCard(el.dataset.card || "", el.dataset.entry || ""); break;
    case "card-del":
      if (confirm("Eigene Karte wirklich entfernen?")) { state.ownCards = state.ownCards.filter((c) => c.id !== id); delete state.cards[`own-${id}`]; save(); render(); }
      break;
    case "week-packet": openWeekPacket(); break;
    case "agenda": openAgendaPacket(); break;
    case "ag-mail": agendaSend("mail"); break;
    case "ag-copy": agendaSend("copy"); break;
    case "ag-share": agendaSend("share"); break;
    case "wp-mail": weekPacketSend("mail"); break;
    case "wp-copy": weekPacketSend("copy"); break;
    case "wp-share": weekPacketSend("share"); break;
    case "nb-mail":
      location.href = `mailto:${encodeURIComponent(state.workMail)}?subject=${encodeURIComponent(`Anweisung für Copilot-Notizbuch „${NOTEBOOK_NAME}“`)}&body=${encodeURIComponent(COPILOT_NOTEBOOK_PROMPT)}`;
      break;
    case "nb-copy":
      try { await navigator.clipboard.writeText(COPILOT_NOTEBOOK_PROMPT); toast("Anweisung kopiert ✓"); }
      catch (e) { toast("Kopieren nicht möglich – Text unter „Anweisung ansehen“ markieren"); }
      break;
    case "card-show": practice.session.shown = true; refreshSheet(); break;
    case "card-rate": rateCard(el.dataset.ok === "1"); break;
    case "inbox-filter": ui.inbox = el.dataset.k; render(); break;
    case "feed-filter": ui.feed = el.dataset.k; render(); break;
    case "zf-st": ui.zfSt = el.dataset.k; render(); break;
    case "zf-mod": ui.zfMod = el.dataset.k; render(); break;
    case "zf-reset": ui.zfQ = ""; ui.zfMod = ""; ui.zfSt = "alle"; render(); break;
    case "stack": ui.tab = "inbox"; ui.feed = "offen"; render(); window.scrollTo(0, 0); break;
    case "done-toggle": {
      const k = el.dataset.k; state.done ||= {};
      if (state.done[k]) delete state.done[k]; else { state.done[k] = Date.now(); state.read[k] ||= Date.now(); toast("✓ Fertig gelesen"); }
      save(); inSheet ? refreshSheet() : render(); if (inSheet) render(); break;
    }
    case "unread": {
      const k = el.dataset.k; delete (state.done || {})[k]; delete state.read[k];
      save(); toast("Wieder ungelesen"); inSheet ? refreshSheet() : render(); if (inSheet) render(); break;
    }
    case "story": openStory(el.dataset.t, id, inSheet); break;
    case "zf-open": ttsStop(); openSummary(id); break;
    case "zf-tts": ttsSpeak(id); break;
    case "post-new": openNewPost(el.dataset.link || ""); break;
    case "post-save": savePost(el.dataset.link || ""); break;
    case "post-del": deletePost(id); break;
    case "post-replace": openReplacePost(id); break;
    case "post-replace-save": replacePost(id); break;
    case "project-help": openProjectHelp(); break;
    case "rx-reload": rxData = null; await loadResearch(true); toast("Aktualisiert"); break;
    case "copy-prompt":
      try { await navigator.clipboard.writeText(PROJECT_PROMPT); toast("Anweisung kopiert ✓"); }
      catch (e) { toast("Kopieren nicht möglich – Text unter „Anweisung ansehen“ markieren"); }
      break;
    case "post-paste":
      try {
        const t = await navigator.clipboard.readText();
        $("#pn-text").value = t;
        parsePostResult(t);
        toast("Ergebnis erkannt ✓");
      } catch (e) { toast($("#pn-text").value ? "Eingefügt – Format bitte prüfen" : "Bitte lange ins Feld tippen → Einsetzen"); }
      break;
    case "inbox-paste": {
      try {
        const t = await navigator.clipboard.readText();
        const urls = extractUrls(t);
        if (!urls.length) { toast("Kein Link in der Zwischenablage"); break; }
        const n = addToInbox(urls.map((url) => ({ url })));
        render(); toast(n ? "Beitrag gespeichert ✓" : "War schon in der Inbox");
      } catch (e) { toast("Bitte lange ins Feld tippen → Einsetzen"); $("#in-url")?.focus(); }
      break;
    }
    case "inbox-add": {
      const v = $("#in-url").value;
      const urls = extractUrls(v);
      if (!urls.length) { toast("Bitte einen Link eingeben"); break; }
      const n = addToInbox(urls.map((url) => ({ url })));
      render(); toast(n ? "Gespeichert ✓" : "War schon in der Inbox");
      break;
    }
    case "inbox-import": openImport(); break;
    case "import-text": {
      const n = addToInbox(extractUrls($("#imp-text").value).map((url) => ({ url })));
      closeSheet(); ui.tab = "inbox"; ui.feed = "links"; ui.inbox = "neu"; render();
      toast(n ? `${n} Links übernommen` : "Keine neuen Links gefunden");
      break;
    }
    case "inbox-open": openInboxItem(id); break;
    case "inbox-next": {
      const x = [...state.inbox].reverse().find((i) => i.status === "neu");
      if (x) openInboxItem(x.id);
      break;
    }
    case "inbox-save": saveInboxItem(id); break;
    case "inbox-archive": {
      saveInboxItem(id, true);
      const x = state.inbox.find((i) => i.id === id);
      x.status = x.status === "archiv" ? (x.note ? "verarbeitet" : "neu") : "archiv";
      save(); closeSheet(); render(); break;
    }
    case "inbox-remove":
      if (confirm("Beitrag aus der Inbox entfernen?")) { state.inbox = state.inbox.filter((i) => i.id !== id); save(); closeSheet(); render(); }
      break;
    case "pod-filter": ui.pod = el.dataset.k; render(); break;
    case "pod-reload": podData = null; render(); await loadPodcasts(true); toast("Liste aktualisiert"); break;
    case "ep-play": playEpisode(id); if (inSheet) closeSheet(true); break;
    case "ep-open": openEpisode(id); break;
    case "ep-done": {
      const l = (state.listen[id] ||= {});
      l.done = !l.done; save(); closeSheet(); render(); break;
    }
    case "merker-play": {
      const j = state.journal.find((x) => x.id === id);
      if (j?.ref) { closeSheet(true); playEpisode(j.ref.id, Math.max(0, (j.ref.time || 0) - 10)); }
      break;
    }
    case "pl-toggle": if (audio.src) { audio.paused ? audio.play() : audio.pause(); } else playEpisode(state.current); break;
    case "pl-back": seekBy(-15); break;
    case "pl-hide": persistPos(true); audio.pause(); audio.removeAttribute("src"); audio.load(); state.current = null; save(); renderPlayer(); if (ui.tab === "hoeren") render(); break;
    case "pl-fwd": seekBy(30); break;
    case "pl-speed": cycleSpeed(); break;
    case "pl-mark": setMarker(); break;
    case "mk-save": saveMarker(); break;
    case "j-filter": ui.journal = el.dataset.k; render(); break;
    case "set-save": saveSettings(); break;
    case "backup-export": exportBackup(); break;
  }
});
$("#sheet").addEventListener("close", () => { sheetView = null; sheetStack.length = 0; });
document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.id === "in-url") { e.preventDefault(); $("[data-act='inbox-add']").click(); }
});

// ---------- Start ----------
(function handleShareParams() {
  const p = new URLSearchParams(location.search);
  const add = p.get("add") || p.get("url") || p.get("text");
  if (add) {
    const urls = extractUrls(add);
    const n = addToInbox(urls.map((url) => ({ url, title: p.get("title") || "" })));
    ui.tab = "inbox"; ui.feed = "links";
    setTimeout(() => toast(n ? "Beitrag gespeichert ✓" : "War schon in der Inbox"), 300);
    history.replaceState(null, "", location.pathname);
  }
})();
render();
loadPodcasts();
const loaded = { research: loadResearch(), summaries: loadSummaries() };
handleHash();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
