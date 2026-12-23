const PREFS_KEY = "mobilic-flemme-prefs";
const JOURNAL_URL = "https://mobilic-flemme-suivi.vivosjerome.workers.dev";
const USER_KEY = "mobilic-flemme-user";
const SENT_KEY = "mobilic-flemme-sent";
const THEME_KEY = "mobilic-flemme-theme";
const THEME_COLORS = { 1: "#0c0d10", 2: "#f4f1ea", 13: "#111111", 17: "#f7f3ee", 19: "#e5e7eb" };
// Ripeur = "work" (autre tâche) pour Mobilic.
const TYPE_LABELS = { drive: "Conduite", work: "Ripeur" };
const TIME_IDS = ["start", "end", "pause-start"];

const $ = (id) => document.getElementById(id);

let user = null;
let vehicles = [];
let challenge = null;
let pendingDay = null;
let pendingDelete = null;
let pendingFinish = null;
let weekOffset = 0;
let weekRequest = 0;
const weeks = new Map();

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
  input.placeholder = "--:--";
  input.autocomplete = "off";
  bindTimeInput(input);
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

function readTime(id) {
  const normal = normalizeTime($(id).value);
  if (normal) $(id).value = normal;
  return normal;
}

function setTime(id, value) {
  $(id).value = value;
  syncTimeFace($(id));
}

/* ---- Connexion ---- */

function showLogin(message = "") {
  document.documentElement.classList.remove("booting");
  user = null;
  challenge = null;
  pendingDay = null;
  weeks.clear();
  resetLive();
  $("loading-view").hidden = true;
  $("app-view").hidden = true;
  $("popup").hidden = true;
  closeLate();
  setWeekOpen(false);
  stopPresence();
  $("team-btn").hidden = true;
  $("team-popup").hidden = true;
  $("accept-popup").hidden = true;
  $("team-list").replaceChildren();
  $("login-view").hidden = false;
  $("login-form").hidden = false;
  $("code-form").hidden = true;
  $("email").value = loadPrefs().email || "";
  $("password").value = "";
  showPassword(false);
  $("code").value = "";
  show($("login-error"), message);
}

async function openApp() {
  try {
    user = await fetchMe();
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  } catch (error) {
    // Sans réseau, le mode manuel doit quand même s'ouvrir pour noter les appuis.
    const saved = readStored(USER_KEY, null);
    if (error.code !== "NETWORK" || !saved || !isManual()) throw error;
    user = saved;
  }
  document.documentElement.classList.remove("booting");
  $("loading-view").hidden = true;
  $("login-view").hidden = true;
  $("app-view").hidden = false;
  $("password").value = "";
  showPassword(false);
  $("who-name").textContent = user.name;
  show($("send-error"), "");
  show($("send-ok"), "");
  renderCompanies();
  setTime("end", timeValue(new Date()));
  weekOffset = 0;
  loadVehicles();
  loadWeek(0).catch(() => {});
  resetLive();
  renderLive();
  syncLive();
  checkAccept();
}

function showPassword(visible) {
  $("password").type = visible ? "text" : "password";
  $("password-eye").setAttribute("aria-pressed", String(visible));
  $("password-eye").setAttribute("aria-label", visible ? "Cacher le mot de passe" : "Afficher le mot de passe");
}

$("password-eye").addEventListener("click", () => showPassword($("password").type === "password"));

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  showPassword(false); // caché avant l'envoi, pour que le navigateur le reconnaisse comme un mot de passe
  show($("login-error"), "");
  $("login-btn").disabled = true;
  try {
    const email = $("email").value.trim();
    challenge = await apiLogin(email, $("password").value);
    savePrefs({ email });
    if (challenge) {
      $("login-form").hidden = true;
      $("code-form").hidden = false;
      $("code").focus();
    } else {
      await openApp();
    }
  } catch (error) {
    show($("login-error"), error.message);
  } finally {
    $("login-btn").disabled = false;
  }
});

$("code-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  show($("code-error"), "");
  $("code-btn").disabled = true;
  try {
    await apiValidateCode(challenge, $("code").value.trim());
    await openApp();
  } catch (error) {
    show($("code-error"), error.message);
  } finally {
    $("code-btn").disabled = false;
  }
});

$("logout").addEventListener("click", () => {
  if (readQueue().length) {
    show($("send-error"), "Des heures ne sont pas encore parties sur Mobilic. Attends d'avoir du réseau.");
    return;
  }
  apiLogout();
  localStorage.removeItem(USER_KEY);
  localStorage.removeItem(LIVE_KEY);
  showLogin();
});

/* ---- Entreprise et véhicule ---- */

function currentCompany() {
  return user.companies.find((company) => company.id === Number($("company").value)) || user.companies[0];
}

function renderCompanies() {
  const saved = loadPrefs().companyId;
  $("company").replaceChildren(...user.companies.map((company) => new Option(company.name, company.id)));
  if (user.companies.some((company) => company.id === saved)) $("company").value = String(saved);
  $("company-field").hidden = user.companies.length < 2;
}

async function loadVehicles() {
  const company = currentCompany();
  vehicles = [];
  try {
    const found = await fetchVehicles(company.id);
    if (user && currentCompany().id === company.id) vehicles = found;
  } catch {} // La liste n'est qu'une aide : la saisie à la main marche sans.
  $("vehicles").replaceChildren(...vehicles.map(({ registrationNumber }) => new Option(registrationNumber, registrationNumber)));
}

function sameText(a, b) {
  const clean = (text) => String(text || "").replace(/[\s-]/g, "").toLowerCase();
  return clean(a) === clean(b);
}

function readVehicle() {
  const registrationNumber = $("vehicle").value.trim();
  if (!registrationNumber) return null;
  return vehicles.find((vehicle) => sameText(vehicle.registrationNumber, registrationNumber)) || { registrationNumber };
}

$("company").addEventListener("change", () => {
  loadVehicles();
});

/* ---- Saisie ---- */

function renderChoices() {
  const prefs = loadPrefs();
  document.querySelectorAll("[data-pref]").forEach((button) => {
    const on = prefs[button.dataset.pref] === button.dataset.value;
    button.classList.toggle("is-on", on);
    button.setAttribute("aria-pressed", String(on));
  });
}

document.querySelectorAll("[data-pref]").forEach((button) => {
  button.addEventListener("click", () => {
    savePrefs({ [button.dataset.pref]: button.dataset.value });
    renderChoices();
  });
});

function readDay() {
  const prefs = loadPrefs();
  const today = todayValue();
  const start = readTime("start");
  const end = readTime("end");
  if (!start || !end) return { error: "Heures incomplètes. Exemple : 07:00 et 18:30." };
  const from = readTime("pause-start");
  if (!from) return { error: "Indique à quelle heure tu as pris ta pause." };
  if (!["30", "45"].includes(prefs.pauseMin)) return { error: "Choisis la durée de ta pause : 30 ou 45 min." };
  const pauseStart = combine(today, from);
  const pause = { start: pauseStart, end: new Date(pauseStart.getTime() + Number(prefs.pauseMin) * 60000) };
  const plan = planDay(combine(today, start), combine(today, end), pause);
  if (plan.error) return plan;
  if (!TYPE_LABELS[prefs.type]) return { error: "Choisis Conduite ou Ripeur." };

  const company = currentCompany();
  const day = {
    blocks: plan.blocks,
    pause,
    type: prefs.type,
    company,
    vehicle: readVehicle(),
  };
  if (!day.vehicle) return { error: "Indique la plaque du véhicule." };
  day.motif = $("motif").value;
  if (!day.motif) return { error: "Choisis le motif de la saisie après coup." };
  return day;
}

function setSending(on, label) {
  $("send-btn").disabled = on;
  if (on) $("send-btn").textContent = label;
  else renderToday();
}

$("send-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (isManual()) return;
  show($("send-error"), "");
  show($("send-ok"), "");
  if (readQueue().length) {
    show($("send-error"), "Des heures du mode manuel ne sont pas encore parties sur Mobilic.");
    return;
  }
  const day = readDay();
  if (day.error) {
    show($("send-error"), day.error);
    return;
  }
  setSending(true, "Vérification…");
  try {
    const already = (await loadWeek(0))[todayValue()];
    if (already) {
      $("sent-title").textContent = already.end ? "Déjà envoyé" : "Journée déjà en cours";
      $("sent-popup").hidden = false;
      $("sent-ok").focus();
      return;
    }
    pendingDay = day;
    openPopup("Êtes-vous sûr de vouloir envoyer ?", "Envoyer");
  } catch (error) {
    failed(error);
  } finally {
    if (user) setSending(false);
  }
});

function failed(error) {
  if (error.code === "SESSION_EXPIRED") showLogin(error.message);
  else show($("send-error"), error.message || "Échec.");
}

function openPopup(text, yes) {
  $("popup-text").textContent = text;
  $("popup-yes").textContent = yes;
  $("popup").hidden = false;
}

function closePopup() {
  pendingDay = null;
  pendingDelete = null;
  pendingFinish = null;
  $("popup").hidden = true;
}

$("popup-no").addEventListener("click", closePopup);
$("popup-yes").addEventListener("click", async () => {
  const day = pendingDay;
  const missionId = pendingDelete;
  const finish = pendingFinish;
  closePopup();
  if (!user) return;
  if (finish) return confirmFinish(finish);
  if (missionId) return deleteSent(missionId);
  if (!day) return;
  setSending(true, "Envoi…");
  try {
    await sendDay(day, user.id);
    $("vehicle").value = "";
    noteJournal({ start: $("start").value, end: $("end").value });
    savePrefs({
      start: $("start").value,
      pauseStart: $("pause-start").value,
      companyId: day.company.id,
    });
    $("motif").value = "";
    openDone(day);
  } catch (error) {
    if (error.missionId) rememberSent(error.missionId);
    failed(error);
  } finally {
    if (user) {
      await loadWeek(0).catch(() => {});
      setSending(false);
    }
  }
});

/* ---- Suppression : seulement une journée de cette page, pas encore validée ---- */

function rememberSent(missionId) {
  localStorage.setItem(SENT_KEY, JSON.stringify({ missionId, userId: user.id }));
}

function sentToday(day) {
  try {
    const sent = JSON.parse(localStorage.getItem(SENT_KEY));
    return sent?.userId === user?.id && day?.missionIds.includes(sent.missionId) ? sent.missionId : null;
  } catch {
    return null;
  }
}

$("delete-btn").addEventListener("click", () => {
  if (readQueue().length || flushing) return;
  const missionId = sentToday(weeks.get(todayValue(weekBounds(0).monday))?.[todayValue()]);
  if (!missionId) return;
  show($("send-error"), "");
  show($("send-ok"), "");
  openPopup("Supprimer de Mobilic la journée envoyée depuis cette page ?", "Supprimer");
  pendingDelete = missionId;
});

async function deleteSent(missionId) {
  $("delete-btn").disabled = true;
  try {
    await cancelMission(missionId, user.id);
    localStorage.removeItem(SENT_KEY);
    show($("send-ok"), "Journée supprimée de Mobilic.");
  } catch (error) {
    failed(error);
  } finally {
    $("delete-btn").disabled = false;
    if (user) await loadWeek(0).catch(() => {});
    if (user) await syncLive();
  }
}

/* ---- Historique ---- */

// Ce qui part ici est annoncé dans les règles à accepter et dans mentions.html.
function noteJournal(hours = {}) {
  fetch(`${JOURNAL_URL}/event`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: user.name, at: new Date().toISOString(), day: todayValue(), ...hours }),
  }).catch(() => {});
}

let presenceTimer = 0;

function startPresence() {
  stopPresence();
  presenceTimer = setInterval(() => {
    if (document.visibilityState === "visible" && user) noteJournal();
  }, 60000);
}

function stopPresence() {
  clearInterval(presenceTimer);
}

function formatClock(value) {
  const match = String(value || "").match(/^(\d{2}):(\d{2})$/);
  return match ? `${Number(match[1])}h${match[2]}` : "";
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

// Heures du jour seulement : rien à côté du nom tant que la personne n'a pas envoyé.
function teamRow(person) {
  const row = document.createElement("li");
  const name = document.createElement("span");
  const last = document.createElement("small");
  const hours = document.createElement("strong");
  name.textContent = person.name || "—";
  last.textContent = ago(person.last);
  name.append(" ", last);
  hours.textContent = person.day === todayValue() && person.start && person.end ? `${formatClock(person.start)} – ${formatClock(person.end)}` : "";
  row.append(name, hours);
  return row;
}

// Le bouton n'apparaît que si le serveur de l'Historique reconnaît le responsable.
async function loadTeam() {
  try {
    await gql("query{checkAuth{success}}"); // renouvelle le jeton s'il a expiré
    const response = await fetch(`${JOURNAL_URL}/events`, {
      headers: { Authorization: `Bearer ${readTokens().accessToken}` },
    });
    if (!response.ok || !user) return false;
    const people = await response.json();
    $("team-btn").hidden = false;
    $("team-list").replaceChildren(...people.map(teamRow));
    show($("team-note"), people.length ? "" : "Personne pour l'instant.");
    return true;
  } catch {
    return false;
  }
}

$("team-btn").addEventListener("click", async () => {
  $("team-title").textContent = "Historique";
  $("team-accepts").hidden = false;
  $("team-list").replaceChildren();
  show($("team-note"), "Chargement…");
  $("team-popup").hidden = false;
  $("team-ok").focus();
  if (!(await loadTeam())) show($("team-note"), "L'historique ne répond pas. Réessaie plus tard.");
});
$("team-ok").addEventListener("click", () => ($("team-popup").hidden = true));

function openDone(day, title = "Journée envoyée") {
  $("done-title").textContent = title;
  const start = day.blocks[0].start;
  const end = day.blocks.at(-1).end;
  const span = (end - start) / 60000;
  const work = workMinutes(day.blocks);
  $("done-range").textContent = `${clock(start)} → ${clock(end)}`;
  $("done-work").textContent = formatDuration(work);
  $("done-span").textContent = formatDuration(span);
  $("done-pause").textContent = span > work ? formatDuration(span - work) : "Aucune";
  $("done-net").textContent = formatDuration(work);
  $("done-popup").hidden = false;
  $("done-ok").focus();
}

$("done-ok").addEventListener("click", () => ($("done-popup").hidden = true));
$("sent-ok").addEventListener("click", () => ($("sent-popup").hidden = true));

/* ---- Ma semaine ---- */

const DAY_NAMES = ["Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"];
const MONTHS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];

function weekBounds(offset) {
  const monday = mondayOf(new Date());
  monday.setDate(monday.getDate() + offset * 7);
  const sunday = new Date(monday);
  sunday.setDate(sunday.getDate() + 6);
  return { monday, sunday };
}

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

// Lit la semaine sur Mobilic et garde le résultat pour l'afficher tout de suite la fois d'après.
async function loadWeek(offset) {
  const { monday } = weekBounds(offset);
  const nextMonday = new Date(monday);
  nextMonday.setDate(nextMonday.getDate() + 7);
  const days = groupByDay(await fetchActivities(monday, nextMonday));
  for (const key of Object.keys(days)) {
    if (key < todayValue(monday) || key >= todayValue(nextMonday)) delete days[key];
  }
  if (!user) return days;
  weeks.set(todayValue(monday), days);
  if (offset === 0) renderToday();
  return days;
}

function weekSum(days) {
  return Object.values(days).reduce((sum, day) => sum + day.minutes, 0);
}

function hoursText(minutes) {
  return minutes ? formatDuration(minutes) : "0h";
}

function renderToday() {
  const days = weeks.get(todayValue(weekBounds(0).monday));
  const day = days?.[todayValue()];
  $("week-btn-total").textContent = days ? hoursText(weekSum(days)) : "";
  $("send-btn").textContent = !day ? "Envoyer" : day.end ? "Déjà envoyé" : "Journée en cours";
  $("send-btn").classList.toggle("is-done", Boolean(day));
  $("delete-btn").hidden = !sentToday(day);
  show(
    $("today-status"),
    !day ? "" : day.end ? `Sur Mobilic aujourd'hui · ${clock(day.start)} – ${clock(day.end)}` : `En cours sur Mobilic depuis ${clock(day.start)}`
  );
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Lundi → vendredi toujours affichés ; samedi et dimanche seulement s'il y a des heures.
function renderWeek(days, monday) {
  const today = todayValue();
  const scale = Math.max(10 * 60, ...Object.values(days).map((day) => day.minutes));
  const items = [];
  for (let i = 0; i < 7; i += 1) {
    const when = new Date(monday);
    when.setDate(when.getDate() + i);
    const key = todayValue(when);
    const day = days[key];
    if (i >= 5 && !day) continue;

    const item = el("li", "week-day");
    if (key === today) item.classList.add("is-today");
    if (!day) item.classList.add(key > today ? "is-future" : "is-empty");
    const badge = el("span", "week-badge");
    badge.append(el("small", "", DAY_NAMES[when.getDay()]), el("b", "", String(when.getDate())));
    const text = day
      ? `${clock(day.start)} → ${day.end ? clock(day.end) : "en cours"}`
      : key > today
        ? "À venir"
        : key === today
          ? "Pas encore envoyé"
          : "Rien d'envoyé";
    const bar = el("span", "week-bar");
    const fill = el("i");
    if (day) fill.style.width = `${Math.min(100, (day.minutes / scale) * 100)}%`;
    bar.append(fill);
    const body = el("span", "week-body");
    body.append(el("span", "week-hours", text), bar);
    item.append(badge, body, el("strong", "week-work", day ? formatDuration(day.minutes) : "—"));
    items.push(item);
  }
  $("week-list").replaceChildren(...items);
  $("week-sum").textContent = hoursText(weekSum(days));
}

async function showWeek() {
  const offset = weekOffset;
  const request = ++weekRequest;
  const { monday, sunday } = weekBounds(offset);
  $("week-label").textContent = weekLabel(offset);
  $("week-dates").textContent = weekDates(monday, sunday);
  $("week-next").disabled = offset >= 0;
  const known = weeks.get(todayValue(monday));
  if (known) {
    renderWeek(known, monday);
  } else {
    $("week-list").replaceChildren();
    $("week-sum").textContent = "—";
  }
  show($("week-total"), known ? "" : "Chargement…");
  $("week-panel").classList.add("is-refreshing");
  try {
    const days = await loadWeek(offset);
    if (request !== weekRequest) return;
    renderWeek(days, monday);
    show($("week-total"), "");
  } catch (error) {
    if (request !== weekRequest) return;
    if (error.code === "SESSION_EXPIRED") showLogin(error.message);
    else show($("week-total"), known ? "Pas à jour : Mobilic n'a pas répondu." : error.message);
  } finally {
    if (request === weekRequest) $("week-panel").classList.remove("is-refreshing");
  }
}

function setWeekOpen(open) {
  $("week-popup").hidden = !open;
  $("week-btn").setAttribute("aria-expanded", String(open));
  if (open) showWeek();
  else weekRequest += 1;
}

$("week-btn").addEventListener("click", () => setWeekOpen(true));
$("week-close").addEventListener("click", () => setWeekOpen(false));
$("week-prev").addEventListener("click", () => {
  weekOffset -= 1;
  showWeek();
});
$("week-next").addEventListener("click", () => {
  if (weekOffset >= 0) return;
  weekOffset += 1;
  showWeek();
});

for (const id of ["week-popup", "sent-popup", "done-popup", "team-popup"]) {
  $(id).addEventListener("click", (event) => {
    if (event.target !== $(id)) return;
    if (id === "week-popup") setWeekOpen(false);
    else $(id).hidden = true;
  });
}
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  setWeekOpen(false);
  closePopup();
  closeLate();
  $("team-popup").hidden = true;
});

/* ---- Thème ---- */

function applyTheme(id) {
  const theme = THEME_COLORS[id] ? id : "1";
  document.documentElement.dataset.look = theme;
  localStorage.setItem(THEME_KEY, theme);
  document.querySelector('meta[name="theme-color"]').content = THEME_COLORS[theme];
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

$("theme-btn").addEventListener("click", () => setThemeOpen($("theme-panel").hidden));
document.querySelectorAll(".theme-choice").forEach((button) => {
  button.addEventListener("click", () => applyTheme(button.dataset.theme));
});
document.addEventListener("click", (event) => {
  if (!event.target.closest(".theme-dock")) setThemeOpen(false);
});

/* ---- Démarrage ---- */

function bootForm() {
  const prefs = loadPrefs();
  $("start").value = normalizeTime(prefs.start || "") || "07:00";
  $("end").value = timeValue(new Date());
  $("pause-start").value = normalizeTime(prefs.pauseStart || "") || "";
  savePrefs({ vehicle: undefined }); // la plaque change tous les jours : jamais retenue
  for (const id of TIME_IDS) prepareTimeInput($(id));
  renderChoices();
}

async function boot() {
  applyTheme(localStorage.getItem(THEME_KEY));
  bootForm();
  initLive();
  initLate();
  initAccept();
  if (!readTokens()) return showLogin();
  try {
    await openApp();
  } catch (error) {
    showLogin(error.message);
  }
}

boot();
