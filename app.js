const API_URL = "https://sts-mobilite.stsweb.fr/graphql";
const JOURNAL_URL = "https://sts-flemme-suivi.vivosjerome.workers.dev";
const SESSION_KEY = "sts-flemme-session";
const PREFS_KEY = "sts-flemme-prefs";
const MISSION_NAME = "Livraison";
const POLICE_KEY = "sts-flemme-police";

const $ = (id) => document.getElementById(id);

const loginView = $("login-view");
const appView = $("app-view");
const loginForm = $("login-form");
const sendForm = $("send-form");
const loginError = $("login-error");
const sendError = $("send-error");
const sendOk = $("send-ok");
const loginBtn = $("login-btn");
const sendBtn = $("send-btn");

let session = null;
let pendingPolice = null;
let pendingDay = null;
let popupMode = null;

function pad(n) {
  return String(n).padStart(2, "0");
}

function todayValue(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function timeValue(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function normalizeTime(value) {
  const raw = value.trim();
  let hours;
  let minutes;
  const colon = raw.match(/^(\d{1,2}):(\d{1,2})$/);
  if (colon) {
    hours = Number(colon[1]);
    minutes = Number(colon[2]);
  } else {
    const digits = raw.replace(/\D/g, "");
    if (digits.length === 3) {
      hours = Number(digits.slice(0, 1));
      minutes = Number(digits.slice(1));
    } else if (digits.length === 4) {
      hours = Number(digits.slice(0, 2));
      minutes = Number(digits.slice(2));
    } else {
      return null;
    }
  }
  if (hours > 23 || minutes > 59) return null;
  return `${pad(hours)}:${pad(minutes)}`;
}

function bindTimeInput(input) {
  input.addEventListener("input", () => {
    const digits = input.value.replace(/\D/g, "").slice(0, 4);
    const formatted = digits.length <= 2 ? digits : `${digits.slice(0, 2)}:${digits.slice(2)}`;
    if (formatted !== input.value) input.value = formatted;
  });
  input.addEventListener("blur", () => {
    const normal = normalizeTime(input.value);
    if (normal) input.value = normal;
  });
}

function syncTimeFace(input) {
  const face = input.parentElement?.querySelector(".time-face");
  if (face) face.textContent = input.value || "--:--";
}

function prepareTimeInput(input) {
  const wheel = window.matchMedia("(pointer: coarse)").matches;
  const field = input.closest(".time-field");
  if (wheel) {
    input.type = "time";
    input.step = "60";
    field?.classList.add("is-wheel");
    syncTimeFace(input);
    input.addEventListener("input", () => syncTimeFace(input));
    input.addEventListener("change", () => syncTimeFace(input));
    return;
  }
  field?.classList.remove("is-wheel");
  input.type = "text";
  input.inputMode = "numeric";
  input.maxLength = 5;
  input.placeholder = input.id === "end" ? "18:00" : input.id === "pause-start" ? "12:00" : "07:00";
  input.autocomplete = "off";
  bindTimeInput(input);
}

function combine(day, time) {
  const [year, month, date] = day.split("-").map(Number);
  const [hours, minutes] = time.split(":").map(Number);
  return new Date(year, month - 1, date, hours, minutes, 0, 0);
}

function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY)) || {};
  } catch {
    return {};
  }
}

function savePrefs(partial) {
  localStorage.setItem(PREFS_KEY, JSON.stringify({ ...loadPrefs(), ...partial }));
}

function show(el, text) {
  el.hidden = !text;
  el.textContent = text || "";
}

async function gql(query, variables, token) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(API_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({ query, variables }),
  });
  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error("STS n'a pas répondu.");
  }
  if (body.errors?.length) {
    throw new Error(body.errors.map((error) => error.message).join("\n"));
  }
  return body.data;
}

// Sans pause indiquée = auto : 30 min à midi si la journée passe midi.
function planDay(start, end, pauseMin = null) {
  if (!(start instanceof Date) || !(end instanceof Date) || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return { error: "Heures incomplètes." };
  }
  if (end <= start) return { error: "L'arrivée doit être après le départ." };
  if (end.getTime() > Date.now() + 60 * 1000) {
    return { error: "L'arrivée est dans le futur." };
  }

  const spanMin = (end.getTime() - start.getTime()) / 60000;
  if (pauseMin) return manualPlan(start, end, spanMin, pauseMin);
  const withPause = start.getHours() < 12 && end.getHours() >= 13;
  if (!withPause) return { blocks: [{ type: "work", start, end }], workMin: spanMin };

  const pauseStart = new Date(start);
  pauseStart.setHours(12, 0, 0, 0);
  const pauseEnd = new Date(start);
  pauseEnd.setHours(12, 30, 0, 0);
  if (pauseStart <= start || pauseEnd >= end) return { blocks: [{ type: "work", start, end }], workMin: spanMin };
  return {
    blocks: [
      { type: "work", start, end: pauseStart },
      { type: "work", start: pauseEnd, end },
    ],
    workMin: spanMin - 30,
  };
}

function formatDuration(minutes) {
  const total = Math.round(minutes);
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (hours && mins) return `${hours}h${pad(mins)}`;
  if (hours) return `${hours}h`;
  return `${mins} min`;
}

function policePlan(now = new Date()) {
  const start = new Date(now);
  start.setHours(7, 0, 0, 0);
  const end = new Date(now);
  end.setSeconds(0, 0);
  if (end <= start) return { error: "Il n'est pas encore 7h." };

  const sixHours = 6 * 60 * 60 * 1000;
  const pause = 30 * 60 * 1000;
  const blocks = [];
  let cursor = start.getTime();
  const limit = end.getTime();

  while (limit - cursor >= sixHours) {
    let workEnd = cursor + sixHours;
    let pauseEnd = workEnd + pause;
    if (limit < pauseEnd) {
      workEnd = cursor + sixHours - pause;
      pauseEnd = cursor + sixHours;
    }
    if (workEnd <= cursor) break;
    blocks.push({ type: "work", start: new Date(cursor), end: new Date(workEnd) });
    cursor = pauseEnd;
    if (cursor >= limit) break;
  }
  if (cursor <= limit) blocks.push({ type: "work", start: new Date(cursor), end: null });

  return { blocks };
}

function loadPolice() {
  try {
    return JSON.parse(localStorage.getItem(POLICE_KEY)) || null;
  } catch {
    return null;
  }
}

function renderPoliceButton() {
  const active = Boolean(loadPolice());
  $("police-label").textContent = active ? "Police en cours" : "Police";
  $("police-btn").classList.toggle("is-on", active);
  renderTodayStatus();
}

function readTime(id) {
  const normal = normalizeTime($(id).value);
  if (normal) $(id).value = normal;
  return normal;
}

// Mode manuel (poids lourds) : la pause commence à l'heure indiquée et dure 30 ou 45 min.
function manualPlan(start, end, spanMin, pause) {
  const pauseStart = pause.start;
  const pauseEnd = new Date(pauseStart.getTime() + pause.minutes * 60000);
  if (pauseStart <= start || pauseEnd >= end) {
    return { error: "La pause doit être entre le départ et l'arrivée." };
  }
  return {
    blocks: [
      { type: "work", start, end: pauseStart },
      { type: "work", start: pauseEnd, end },
    ],
    workMin: spanMin - pause.minutes,
  };
}

function pauseSettings() {
  const prefs = loadPrefs();
  return {
    manual: prefs.pauseMode === "manual",
    minutes: Number(prefs.pauseMin) === 45 ? 45 : 30,
  };
}

function renderPause() {
  const { manual, minutes } = pauseSettings();
  $("pl-toggle").checked = manual;
  document.querySelectorAll("[data-pause-min]").forEach((button) => {
    const on = Number(button.dataset.pauseMin) === minutes;
    button.classList.toggle("is-on", on);
    button.setAttribute("aria-pressed", String(on));
  });
  $("pause-manual").hidden = !manual;
  $("pause-start").required = manual;
}

function currentPlan() {
  const start = readTime("start");
  const end = readTime("end");
  if (!start || !end) return { error: "Heures incomplètes. Exemple : 07:00 et 18:30." };
  const { manual, minutes } = pauseSettings();
  if (!manual) return planDay(combine(todayValue(), start), combine(todayValue(), end));
  const pauseStart = readTime("pause-start");
  if (!pauseStart) return { error: "Indique l'heure de début de la pause." };
  const plan = planDay(combine(todayValue(), start), combine(todayValue(), end), {
    start: combine(todayValue(), pauseStart),
    minutes,
  });
  if (!plan.error) savePrefs({ pauseStart });
  return plan;
}

function setArrivalNow() {
  $("end").value = timeValue(new Date());
  syncTimeFace($("end"));
}

function closePopup() {
  popupMode = null;
  pendingPolice = null;
  pendingDay = null;
  $("popup").hidden = true;
}

function openPopup(mode, text) {
  popupMode = mode;
  const info = mode === "info";
  $("popup-text").textContent = text;
  $("popup-yes").textContent = info ? "OK" : "Oui";
  $("popup-no").hidden = info;
  $("popup").classList.toggle("is-info", info);
  $("popup").hidden = false;
}

function closeDone() {
  $("done-popup").hidden = true;
}

function openDone(plan) {
  const start = plan.blocks[0]?.start;
  const end = plan.blocks.at(-1)?.end;
  const spanMin = start && end ? (end - start) / 60000 : 0;
  const workMin = plan.blocks.reduce((sum, block) => sum + (block.end ? (block.end - block.start) / 60000 : 0), 0);
  $("done-range").textContent = start && end ? `${clockFromUnix(start / 1000)} → ${clockFromUnix(end / 1000)}` : "";
  $("done-work").textContent = formatDuration(workMin);
  $("done-span").textContent = formatDuration(spanMin);
  $("done-pause").textContent = spanMin - workMin > 0 ? formatDuration(spanMin - workMin) : "Aucune";
  $("done-net").textContent = formatDuration(workMin);
  $("done-popup").hidden = false;
  $("done-ok").focus();
}



function showApp() {
  document.documentElement.classList.remove("booting");
  $("loading-view").hidden = true;
  closePopup();
  renderPoliceButton();
  loginView.hidden = true;
  appView.hidden = false;
  $("who-name").textContent = session.name;
  renderTodayStatus();
  renderWeekButton();
  show(sendError, "");
  show(sendOk, "");
  setArrivalNow();
  weekOffset = 0;
  setWeekOpen(false);
  prefetchWeeks();
  loadTeam();
  startPresence();
}

function showLogin({ forget = false } = {}) {
  document.documentElement.classList.remove("booting");
  $("loading-view").hidden = true;
  session = null;
  closePopup();
  sessionStorage.removeItem(SESSION_KEY);
  if (forget) {
    savePrefs({ password: "" });
    localStorage.removeItem(WEEK_CACHE_KEY);
  }
  const prefs = loadPrefs();
  $("email").value = prefs.email || "";
  $("password").value = forget ? "" : prefs.password || "";
  appView.hidden = true;
  loginView.hidden = false;
  $("team-btn").hidden = true;
  $("team-list").hidden = true;
  setWeekOpen(false);
  stopPresence();
  show(loginError, "");
}

function loginMessage(error) {
  return /invalid credentials/i.test(error?.message || "")
    ? "Email ou mot de passe incorrect."
    : error?.message || "Connexion échouée.";
}

async function login(email, password) {
  const data = await gql(
    "mutation login($e: String!, $p: String!) { auth { login(email: $e, password: $p) { accessToken } } }",
    { e: email, p: password }
  );
  const token = data?.auth?.login?.accessToken;
  if (!token) throw new Error("Connexion refusée.");

  const meData = await gql(
    "query { me { id firstName lastName primaryCompany { id name } } }",
    {},
    token
  );
  const me = meData?.me;
  if (!me?.id) throw new Error("Profil introuvable.");
  if (!me.primaryCompany?.id) throw new Error("Aucune entreprise principale sur ce compte.");

  session = {
    token,
    userId: me.id,
    name: `${me.firstName} ${me.lastName}`.trim(),
    companyId: me.primaryCompany.id,
    email,
  };
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  savePrefs({ email, password });
  noteJournal({ name: session.name, at: new Date().toISOString() });
}

function formatClock(value) {
  const match = String(value || "").match(/^(\d{2}):(\d{2})$/);
  if (!match) return "";
  return `${Number(match[1])}h${match[2]}`;
}

function ago(value) {
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return "";
  const minutes = Math.max(0, Math.round((Date.now() - then) / 60000));
  if (minutes < 2) return "en ligne";
  if (minutes < 60) return `il y a ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `il y a ${hours} h`;
  const days = Math.round(hours / 24);
  return days === 1 ? "hier" : `il y a ${days} jours`;
}

let presenceTimer = 0;

function startPresence() {
  stopPresence();
  presenceTimer = setInterval(() => {
    if (document.visibilityState === "visible" && session?.name) {
      noteJournal({ name: session.name, at: new Date().toISOString() });
    }
  }, 60000);
}

function stopPresence() {
  clearInterval(presenceTimer);
}

async function loadTeam(open = false) {
  const button = $("team-btn");
  const list = $("team-list");
  const wasOpen = open || !list.hidden;
  button.hidden = true;
  list.replaceChildren();
  if (!session?.token) return;
  try {
    const response = await fetch(`${JOURNAL_URL}/events`, {
      headers: { Authorization: `Bearer ${session.token}` },
    });
    if (!response.ok) return;
    const people = await response.json();
    button.hidden = false;
    list.hidden = !wasOpen;
    if (!people.length) {
      const empty = document.createElement("p");
      empty.textContent = "Personne pour l'instant.";
      list.appendChild(empty);
      return;
    }
    for (const person of people) {
      const line = document.createElement("p");
      const hours = person.start && person.end ? `${formatClock(person.start)} – ${formatClock(person.end)}` : "";
      line.textContent = [person.name || "—", ago(person.last), hours].filter(Boolean).join(" · ");
      list.appendChild(line);
    }
  } catch {}
}

let weekOffset = 0;
let weekRequest = 0;
const DAY_NAMES = ["Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"];

function mondayOf(date) {
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return monday;
}

function clockFromUnix(seconds) {
  if (!Number.isFinite(seconds)) return "";
  const date = new Date(seconds * 1000);
  return `${date.getHours()}h${pad(date.getMinutes())}`;
}

// STS ne documente pas l'unité des durées : on la déduit de l'amplitude début → fin (en secondes).
function toMinutes(value, day) {
  if (!Number.isFinite(value)) return 0;
  const span = Number.isFinite(day.startTime) && Number.isFinite(day.endTime) ? day.endTime - day.startTime : NaN;
  if (Number.isFinite(span) && span > 0 && Number.isFinite(day.serviceDuration) && day.serviceDuration > 0) {
    const ratio = day.serviceDuration / span;
    if (ratio > 0.5 && ratio < 2) return value / 60;
    if (ratio > 0.5 / 60 && ratio < 2 / 60) return value;
  }
  return value > 24 * 60 ? value / 60 : value;
}

const WEEK_CACHE_KEY = "sts-flemme-week";
const weekInflight = new Map();

function readWeekCache() {
  try {
    return JSON.parse(localStorage.getItem(WEEK_CACHE_KEY)) || {};
  } catch {
    return {};
  }
}

function cachedWeek(key) {
  const entry = readWeekCache()[key];
  if (Array.isArray(entry)) return { at: 0, days: entry };
  return entry && Array.isArray(entry.days) ? entry : null;
}

// Semaine en cours : rafraîchie après 2 min. Semaines passées : après 30 min.
function isFresh(entry, offset) {
  const maxAge = offset === 0 ? 2 * 60 * 1000 : 30 * 60 * 1000;
  return Boolean(entry) && Date.now() - entry.at < maxAge;
}

function weekKey(monday) {
  return `${session?.userId}:${todayValue(monday)}`;
}

function cacheWeek(key, days) {
  const cache = readWeekCache();
  delete cache[key];
  cache[key] = { at: Date.now(), days };
  const keys = Object.keys(cache);
  for (const old of keys.slice(0, Math.max(0, keys.length - 10))) delete cache[old];
  try {
    localStorage.setItem(WEEK_CACHE_KEY, JSON.stringify(cache));
  } catch {}
  if (session) {
    renderTodayStatus();
    renderWeekButton();
  }
}

async function fetchWorkDays(from, until, count = 7) {
  const query =
    "query week($f:Date,$u:Date,$n:Int){me{workDays(fromDate:$f,untilDate:$u,first:$n){pageInfo{hasNextPage} edges{node{day startTime endTime serviceDuration totalWorkDuration}}}}}";
  const data = await gql(query, { f: from, u: until, n: count }, session.token);
  const connection = data?.me?.workDays;
  // Si STS coupe la liste, on ne met pas en cache des semaines incomplètes.
  if (connection?.pageInfo?.hasNextPage) throw new Error("Trop de jours d'un coup.");
  return (connection?.edges || []).map((edge) => edge?.node).filter(Boolean);
}

function weekBounds(offset) {
  const monday = mondayOf(new Date());
  monday.setDate(monday.getDate() + offset * 7);
  const sunday = new Date(monday);
  sunday.setDate(sunday.getDate() + 6);
  return { monday, sunday };
}

// Une seule requête STS par semaine à la fois ; le résultat part dans le cache.
function fetchWeek(offset) {
  if (!session?.token) return Promise.reject(new Error("Pas connecté."));
  const { monday, sunday } = weekBounds(offset);
  const key = weekKey(monday);
  if (weekInflight.has(key)) return weekInflight.get(key);
  const promise = fetchWorkDays(todayValue(monday), todayValue(sunday))
    .then((days) => {
      cacheWeek(key, days);
      return days;
    })
    .finally(() => {
      if (weekInflight.get(key) === promise) weekInflight.delete(key);
    });
  weekInflight.set(key, promise);
  return promise;
}

function prefetchWeek(offset = 0) {
  fetchWeek(offset).catch(() => {});
}

const PREFETCH_WEEKS = 5;

// À la connexion : une seule requête STS pour la semaine en cours et les 4 d'avant, rangées semaine par semaine dans le cache.
function prefetchWeeks() {
  if (!session?.token) return;
  const offsets = Array.from({ length: PREFETCH_WEEKS }, (_, i) => -i);
  const first = weekBounds(offsets.at(-1)).monday;
  const last = weekBounds(0).sunday;
  const all = fetchWorkDays(todayValue(first), todayValue(last), PREFETCH_WEEKS * 7).then((days) => {
    const byWeek = {};
    for (const offset of offsets) byWeek[weekKey(weekBounds(offset).monday)] = [];
    for (const day of days) {
      const [year, month, date] = String(day.day).split("-").map(Number);
      const key = weekKey(mondayOf(new Date(year, month - 1, date)));
      if (byWeek[key]) byWeek[key].push(day);
    }
    for (const [key, list] of Object.entries(byWeek)) cacheWeek(key, list);
    return byWeek;
  });
  for (const offset of offsets) {
    const key = weekKey(weekBounds(offset).monday);
    if (weekInflight.has(key)) continue;
    const { monday, sunday } = weekBounds(offset);
    const promise = all
      .then((byWeek) => byWeek[key])
      .catch(() =>
        fetchWorkDays(todayValue(monday), todayValue(sunday)).then((days) => {
          cacheWeek(key, days);
          return days;
        })
      )
      .finally(() => {
        if (weekInflight.get(key) === promise) weekInflight.delete(key);
      });
    weekInflight.set(key, promise);
    promise.catch(() => {});
  }
}

function sumWork(days) {
  return days.reduce((sum, day) => sum + toMinutes(day.totalWorkDuration, day), 0);
}

function todayEntry() {
  const days = cachedWeek(weekKey(weekBounds(0).monday))?.days || [];
  return days.find((day) => day.day === todayValue()) || null;
}

function renderWeekButton() {
  const days = cachedWeek(weekKey(weekBounds(0).monday))?.days;
  const sum = days ? sumWork(days) : 0;
  $("week-btn-total").textContent = days ? (sum ? formatDuration(sum) : "0h") : "";
}

function renderTodayStatus() {
  const badge = $("today-status");
  const day = session ? todayEntry() : null;
  if (!day || loadPolice()) {
    badge.hidden = true;
    sendBtn.textContent = "Envoyer";
    sendBtn.classList.remove("is-done");
    return;
  }
  const start = clockFromUnix(day.startTime);
  const end = clockFromUnix(day.endTime);
  badge.textContent = end ? `Envoyé aujourd'hui · ${start} – ${end}` : `En cours sur STS depuis ${start}`;
  badge.hidden = false;
  sendBtn.textContent = end ? "Déjà envoyé" : "Journée en cours";
  sendBtn.classList.add("is-done");
}

// Vérifie STS au moment d'envoyer. Les heures en mémoire suffisent si elles disent "pas encore envoyé" :
// STS refusera de toute façon un créneau qui chevauche.
async function checkTodaySent() {
  const key = weekKey(weekBounds(0).monday);
  let entry = cachedWeek(key);
  if (!entry || weekInflight.has(key) || (todayEntry() && !isFresh(entry, 0))) {
    sendBtn.textContent = "Vérification…";
    try {
      await fetchWeek(0);
    } catch {}
    renderTodayStatus();
  }
  return todayEntry();
}

function markTodaySent(plan) {
  const key = weekKey(weekBounds(0).monday);
  const days = (cachedWeek(key)?.days || []).filter((day) => day.day !== todayValue());
  const start = plan.blocks[0].start.getTime() / 1000;
  const end = plan.blocks.at(-1).end.getTime() / 1000;
  const work = plan.blocks.reduce((sum, block) => sum + (block.end - block.start) / 1000, 0);
  days.push({ day: todayValue(), startTime: start, endTime: end, serviceDuration: end - start, totalWorkDuration: work });
  cacheWeek(key, days);
  return days;
}

function forgetToday() {
  const key = weekKey(weekBounds(0).monday);
  const entry = cachedWeek(key);
  if (entry) cacheWeek(key, entry.days.filter((day) => day.day !== todayValue()));
}

function refreshToday() {
  weekInflight.clear();
  fetchWeek(0)
    .then(() => {
      if (!$("week-popup").hidden) loadWeek();
    })
    .catch(() => {});
}

const MONTHS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];

function weekDates(monday, sunday) {
  const sameMonth = monday.getMonth() === sunday.getMonth();
  const from = sameMonth ? `${monday.getDate()}` : `${monday.getDate()} ${MONTHS[monday.getMonth()]}`;
  return `${from} – ${sunday.getDate()} ${MONTHS[sunday.getMonth()]}`;
}

function weekLabel(offset) {
  if (offset === 0) return "Cette semaine";
  if (offset === -1) return "Semaine dernière";
  return `Il y a ${-offset} semaines`;
}

// Lundi → vendredi toujours affichés ; samedi et dimanche seulement s'il y a des heures.
function renderWeek(days, monday) {
  const list = $("week-list");
  list.replaceChildren();
  const byDay = new Map(days.map((day) => [String(day.day), day]));
  const today = todayValue();
  const rows = [];
  for (let i = 0; i < 7; i += 1) {
    const when = new Date(monday);
    when.setDate(when.getDate() + i);
    const key = todayValue(when);
    const day = byDay.get(key);
    if (i >= 5 && !day) continue;
    rows.push({ when, key, day, minutes: day ? toMinutes(day.totalWorkDuration, day) : 0 });
  }
  const sum = rows.reduce((total, row) => total + row.minutes, 0);
  const scale = Math.max(10 * 60, ...rows.map((row) => row.minutes));

  for (const row of rows) {
    const item = document.createElement("li");
    item.className = "week-day";
    if (row.key === today) item.classList.add("is-today");
    if (!row.day) item.classList.add(row.key > today ? "is-future" : "is-empty");

    const badge = document.createElement("span");
    badge.className = "week-badge";
    const name = document.createElement("small");
    name.textContent = DAY_NAMES[row.when.getDay()];
    const num = document.createElement("b");
    num.textContent = String(row.when.getDate());
    badge.append(name, num);

    const body = document.createElement("span");
    body.className = "week-body";
    const hours = document.createElement("span");
    hours.className = "week-hours";
    const bar = document.createElement("span");
    bar.className = "week-bar";
    const fill = document.createElement("i");
    bar.append(fill);
    if (row.day) {
      const start = clockFromUnix(row.day.startTime);
      const end = clockFromUnix(row.day.endTime);
      hours.textContent = end ? `${start} → ${end}` : `${start} → en cours`;
      fill.style.width = `${Math.min(100, (row.minutes / scale) * 100)}%`;
    } else {
      hours.textContent = row.key > today ? "À venir" : row.key === today ? "Pas encore envoyé" : "Rien d'envoyé";
    }
    body.append(hours, bar);

    const work = document.createElement("strong");
    work.className = "week-work";
    work.textContent = row.day ? formatDuration(row.minutes) : "—";

    item.append(badge, body, work);
    list.append(item);
  }

  $("week-sum").textContent = sum ? formatDuration(sum) : "0h";
  return "";
}

function resetWeekHero(text) {
  $("week-list").replaceChildren();
  $("week-sum").textContent = "—";
  show($("week-total"), text);
}

async function loadWeek() {
  const panel = $("week-panel");
  if ($("week-popup").hidden) return;
  const total = $("week-total");
  if (!session?.token) return;

  const offset = weekOffset;
  const { monday, sunday } = weekBounds(offset);
  $("week-label").textContent = weekLabel(offset);
  $("week-dates").textContent = weekDates(monday, sunday);
  $("week-next").disabled = offset >= 0;

  const request = ++weekRequest;
  const key = weekKey(monday);
  const entry = cachedWeek(key);
  const cached = entry?.days;
  if (cached && isFresh(entry, offset) && !weekInflight.has(key)) {
    show(total, renderWeek(cached, monday));
    panel.classList.remove("is-refreshing");
    return;
  }
  if (cached) {
    show(total, renderWeek(cached, monday));
    panel.classList.add("is-refreshing");
  } else {
    resetWeekHero("Chargement…");
    panel.classList.add("is-refreshing");
  }
  try {
    const days = await fetchWeek(offset);
    if (request !== weekRequest) return;
    show(total, renderWeek(days, monday));
  } catch (error) {
    if (request !== weekRequest) return;
    if (!cached) resetWeekHero(error.message || "Impossible de lire la semaine.");
  } finally {
    if (request === weekRequest) panel.classList.remove("is-refreshing");
  }
  if (request === weekRequest && !isFresh(cachedWeek(weekKey(weekBounds(offset - 1).monday)), offset - 1)) {
    prefetchWeek(offset - 1);
  }
}

function setWeekOpen(open) {
  $("week-popup").hidden = !open;
  $("week-btn").setAttribute("aria-expanded", String(open));
  $("week-btn").classList.toggle("is-on", open);
  if (open) loadWeek();
}

function noteJournal(body) {
  fetch(`${JOURNAL_URL}/event`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => {});
}

async function sendDay(plan, { finish = true } = {}) {
  const token = session.token;
  const toUnix = (date) => Math.floor(date.getTime() / 1000);
  const created = await gql(
    "mutation create($n:String!,$c:Int!){activities{createMission(name:$n,companyId:$c){id}}}",
    { n: MISSION_NAME, c: session.companyId },
    token
  );
  const missionId = created?.activities?.createMission?.id;
  if (!missionId) throw new Error("STS n'a pas créé la mission.");
  const activityIds = [];

  const logQuery =
    "mutation log($m:Int!,$t:ActivityTypeEnum!,$s:TimeStamp!,$u:Int!){activities{logActivity(missionId:$m,type:$t,startTime:$s,userId:$u){id}}}";
  const editQuery =
    "mutation edit($id:Int!,$s:TimeStamp!,$e:TimeStamp!){activities{editActivity(activityId:$id,startTime:$s,endTime:$e){id}}}";

  try {
    for (const block of plan.blocks) {
      const logged = await gql(
        logQuery,
        { m: missionId, t: block.type || "work", s: toUnix(block.start), u: session.userId },
        token
      );
      const activityId = logged?.activities?.logActivity?.id;
      if (!activityId) throw new Error("STS n'a pas enregistré une activité.");
      activityIds.push(activityId);
      if (block.end) {
        await gql(editQuery, { id: activityId, s: toUnix(block.start), e: toUnix(block.end) }, token);
      }
    }
    if (finish && plan.blocks.at(-1)?.end) {
      await gql(
        "mutation end($mId:Int!,$eT:TimeStamp!){activities{endMission(missionId:$mId,endTime:$eT){id}}}",
        { mId: missionId, eT: toUnix(plan.blocks.at(-1).end) },
        token
      );
      const validated = await gql(
        "mutation validate($mId:Int!,$u:Int){activities{validateMission(missionId:$mId,userId:$u){mission{id}}}}",
        { mId: missionId, u: session.userId },
        token
      );
      if (!validated?.activities?.validateMission?.mission?.id) {
        throw new Error("STS n'a pas validé la mission.");
      }
    }
  } catch (error) {
    const overlap = /overlap/i.test(error.message || "");
    const detail = overlap
      ? `Il y a déjà des heures sur ce créneau. Supprime-les dans STS, puis réessaie.`
      : error.message;
    throw new Error(`${detail}\nMission ${missionId} a été créée en trop, tu peux l'enlever dans STS.`);
  }
  return { missionId, activityIds };
}

function alreadyGone(error) {
  return /dismiss|already cancel|not found|introuvable|does not exist|n'existe|déjà annul|déjà supprim/i.test(
    error?.message || ""
  );
}

async function cancelPolice() {
  const saved = loadPolice();
  if (!saved?.activityIds?.length) {
    localStorage.removeItem(POLICE_KEY);
    return "removed";
  }
  const query =
    "mutation cancel($id:Int!){activities{cancelActivity(activityId:$id){success}}}";
  const ids = [...saved.activityIds];
  let removed = 0;
  let gone = 0;
  while (ids.length) {
    const id = ids.pop();
    try {
      const data = await gql(query, { id }, session.token);
      if (!data?.activities?.cancelActivity?.success) {
        throw new Error("STS n'a pas annulé une activité.");
      }
      removed += 1;
    } catch (error) {
      if (!alreadyGone(error)) {
        localStorage.setItem(POLICE_KEY, JSON.stringify({ ...saved, activityIds: [...ids, id] }));
        throw error;
      }
      gone += 1;
    }
    localStorage.setItem(POLICE_KEY, JSON.stringify({ ...saved, activityIds: ids }));
  }
  localStorage.removeItem(POLICE_KEY);
  return gone && !removed ? "gone" : "removed";
}

function bootForm() {
  const prefs = loadPrefs();
  $("email").value = prefs.email || "";
  $("password").value = prefs.password || "";
  $("start").value = normalizeTime(prefs.start || "") || "07:00";
  setArrivalNow();
  $("pause-start").value = normalizeTime(prefs.pauseStart || "") || "12:00";
  prepareTimeInput($("start"));
  prepareTimeInput($("end"));
  prepareTimeInput($("pause-start"));
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  show(loginError, "");
  loginBtn.disabled = true;
  try {
    await login($("email").value.trim(), $("password").value);
    showApp();
  } catch (error) {
    show(loginError, loginMessage(error));
  } finally {
    loginBtn.disabled = false;
  }
});

sendForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  show(sendError, "");
  show(sendOk, "");
  if (loadPolice()) {
    show(sendError, "Supprime Police avant d'envoyer tes horaires.");
    return;
  }
  const plan = currentPlan();
  if (plan.error) {
    show(sendError, plan.error);
    return;
  }
  sendBtn.disabled = true;
  try {
    const already = await checkTodaySent();
    if (already) {
      $("sent-title").textContent = already.endTime ? "Déjà envoyé" : "Journée déjà en cours";
      $("sent-popup").hidden = false;
      $("sent-ok").focus();
      return;
    }
  } finally {
    sendBtn.disabled = false;
  }
  pendingDay = plan;
  openPopup("day", "Êtes-vous sûr de vouloir faire ça ?");
});

$("police-btn").addEventListener("click", () => {
  show(sendError, "");
  show(sendOk, "");
  if (loadPolice()) {
    openPopup("cancel", "Supprimer cet envoi sur STS ?");
    return;
  }
  const plan = policePlan();
  if (plan.error) {
    show(sendError, plan.error);
    return;
  }
  pendingPolice = plan;
  openPopup("send", "Êtes-vous sûr de vouloir faire ça ?");
});

$("popup-no").addEventListener("click", closePopup);
$("done-ok").addEventListener("click", closeDone);
$("pl-toggle").addEventListener("change", (event) => {
  savePrefs({ pauseMode: event.target.checked ? "manual" : "auto" });
  renderPause();
});
document.querySelectorAll("[data-pause-min]").forEach((button) => {
  button.addEventListener("click", () => {
    savePrefs({ pauseMin: Number(button.dataset.pauseMin) });
    renderPause();
  });
});
renderPause();
$("sent-ok").addEventListener("click", () => ($("sent-popup").hidden = true));
$("sent-popup").addEventListener("click", (event) => {
  if (event.target === $("sent-popup")) $("sent-popup").hidden = true;
});
$("done-popup").addEventListener("click", (event) => {
  if (event.target === $("done-popup")) closeDone();
});

$("popup-yes").addEventListener("click", async () => {
  if (!session) return;
  const mode = popupMode;
  const plan = pendingPolice;
  const day = pendingDay;
  if (mode === "info") {
    closePopup();
    return;
  }
  $("popup-yes").disabled = true;
  try {
    if (mode === "day") {
      if (!day) return;
      await sendDay(day);
      savePrefs({ start: $("start").value });
      const sentStart = day.blocks[0]?.start;
      const sentEnd = day.blocks.at(-1)?.end;
      if (sentStart && sentEnd) {
        noteJournal({
          name: session.name,
          at: new Date().toISOString(),
          start: timeValue(sentStart),
          end: timeValue(sentEnd),
        });
      }
      closePopup();
      markTodaySent(day);
      openDone(day);
      weekInflight.clear();
      fetchWeek(0)
        .then((fresh) => {
          // STS peut mettre un moment à compter la journée envoyée : on garde la nôtre en attendant.
          if (!fresh.some((entry) => entry.day === todayValue())) markTodaySent(day);
          if (!$("week-popup").hidden) loadWeek();
        })
        .catch(() => {});
      if (!$("week-popup").hidden) loadWeek();
    } else if (mode === "send") {
      if (!plan) return;
      const sent = await sendDay(plan, { finish: false });
      localStorage.setItem(POLICE_KEY, JSON.stringify(sent));
      closePopup();
      renderPoliceButton();
      show(sendOk, "Envoyé.");
      refreshToday();
    } else if (mode === "cancel") {
      const result = await cancelPolice();
      closePopup();
      renderPoliceButton();
      show(sendOk, result === "gone" ? "Déjà supprimé sur STS." : "Supprimé.");
      forgetToday();
      refreshToday();
    }
  } catch (error) {
    closePopup();
    show(sendError, error.message || "Échec.");
  } finally {
    $("popup-yes").disabled = false;
  }
});

renderPoliceButton();

$("logout").addEventListener("click", () => showLogin({ forget: true }));
$("week-btn").addEventListener("click", () => setWeekOpen(true));
$("week-close").addEventListener("click", () => setWeekOpen(false));
$("week-popup").addEventListener("click", (event) => {
  if (event.target === $("week-popup")) setWeekOpen(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("week-popup").hidden) setWeekOpen(false);
});
$("week-prev").addEventListener("click", () => {
  weekOffset -= 1;
  loadWeek();
});
$("week-next").addEventListener("click", () => {
  if (weekOffset >= 0) return;
  weekOffset += 1;
  loadWeek();
});
$("team-btn").addEventListener("click", () => {
  const list = $("team-list");
  if (!list.hidden) {
    list.hidden = true;
    return;
  }
  loadTeam(true);
});

const THEMES = ["1", "2", "13", "17", "19"];
const THEME_KEY = "sts-flemme-theme";

function savedTheme() {
  const theme = localStorage.getItem(THEME_KEY);
  if (THEMES.includes(theme)) return theme;
  const old = Number(localStorage.getItem("sts-flemme-look"));
  const fromOld = String((Number.isFinite(old) ? old : 0) + 1);
  return THEMES.includes(fromOld) ? fromOld : "1";
}

const THEME_COLORS = { 1: "#0c0d10", 2: "#f4f1ea", 13: "#111111", 17: "#f7f3ee", 19: "#e5e7eb" };

function applyTheme(id) {
  const theme = THEMES.includes(id) ? id : "1";
  document.documentElement.dataset.look = theme;
  localStorage.setItem(THEME_KEY, theme);
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) themeMeta.content = THEME_COLORS[theme];
  document.querySelectorAll(".theme-choice").forEach((button) => {
    const on = button.dataset.theme === theme;
    button.classList.toggle("is-on", on);
    button.setAttribute("aria-pressed", String(on));
  });
}

function setThemeOpen(open) {
  $("theme-panel").hidden = !open;
  $("theme-btn").setAttribute("aria-expanded", String(open));
}

applyTheme(savedTheme());
$("theme-btn").addEventListener("click", () => setThemeOpen($("theme-panel").hidden));
document.querySelectorAll(".theme-choice").forEach((button) => {
  button.addEventListener("click", () => applyTheme(button.dataset.theme));
});
document.addEventListener("click", (event) => {
  if (!event.target.closest(".theme-dock")) setThemeOpen(false);
});

bootForm();
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && session) setArrivalNow();
});

async function bootSession() {
  const prefs = loadPrefs();
  if (prefs.email && prefs.password) {
    loginBtn.disabled = true;
    loginBtn.textContent = "Connexion…";
    try {
      await login(prefs.email, prefs.password);
      showApp();
      return;
    } catch (error) {
      document.documentElement.classList.remove("booting");
      $("loading-view").hidden = true;
      show(loginError, loginMessage(error));
    } finally {
      loginBtn.disabled = false;
      loginBtn.textContent = "Se connecter";
    }
    return;
  }

  const saved = sessionStorage.getItem(SESSION_KEY);
  if (!saved) return;
  try {
    session = JSON.parse(saved);
    showApp();
    await gql("query { me { id } }", {}, session.token);
  } catch {
    showLogin();
  }
}

bootSession();
