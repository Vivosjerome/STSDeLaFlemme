// Mode manuel : chaque bouton part sur Mobilic au moment où on appuie.
// Sans réseau, l'appui est gardé avec son heure exacte et envoyé dès que possible.
const QUEUE_KEY = "mobilic-flemme-queue";
const LIVE_KEY = "mobilic-flemme-live";
const MAX_DAY_MS = 16 * 60 * 60 * 1000;
const TAP_LABELS = { start: "Départ", pause: "Pause", resume: "Reprise", finish: "Fin" };

let liveMission = null; // dernière mission lue sur Mobilic
let liveReady = false;
let flushing = null;

// Une journée ouverte par le bouton « Départ oublié » se termine en direct, même en mode auto.
function isManual() {
  const prefs = loadPrefs();
  return prefs.mode === "manual" || prefs.liveDay === todayValue();
}

function readStored(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function readQueue() {
  return readStored(QUEUE_KEY, []).filter((tap) => tap.userId === user?.id);
}

function writeQueue(queue) {
  if (queue.length) localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  else localStorage.removeItem(QUEUE_KEY);
}

function sameMinute(a, b) {
  return Math.floor(a / 60000) === Math.floor(b / 60000);
}

// idle : rien aujourd'hui · work · pause · ended : terminée mais pas validée · done : validée · stale : oubliée un autre jour
// Pause prévue de 30 min : un repère à l'écran. La vraie fin reste l'appui sur Reprendre.
const PAUSE_MS = 30 * 60000;

function pauseText(start, now = Date.now()) {
  const end = new Date(start.getTime() + PAUSE_MS);
  const left = Math.ceil((end - now) / 60000);
  return left > 0
    ? `Pause de 30 min, fin à ${clock(end)}\nEncore ${left} min`
    : `Tes 30 min sont finies depuis ${clock(end)}\nAppuie sur Reprendre quand tu repars`;
}

function missionState(mission, now = Date.now()) {
  if (!mission?.activities.length) return { phase: "idle", blocks: [] };
  const blocks = mission.activities.map((activity) => ({
    start: new Date(activity.startTime * 1000),
    end: activity.endTime ? new Date(activity.endTime * 1000) : null,
  }));
  const today = todayValue(blocks[0].start) === todayValue(new Date(now));
  if (mission.ended) {
    if (!today) return { phase: "idle", blocks: [] };
    return { phase: mission.validated ? "done" : "ended", blocks };
  }
  if (now - blocks[0].start > MAX_DAY_MS) return { phase: "stale", blocks };
  return { phase: blocks.at(-1).end ? "pause" : "work", blocks };
}

function applyTap(state, tap) {
  const at = new Date(tap.at);
  const blocks = state.blocks.map((block) => ({ ...block }));
  if (tap.kind === "start") return { phase: "work", blocks: [{ start: at, end: null }] };
  if (tap.kind === "resume") return { phase: "work", blocks: [...blocks, { start: at, end: null }] };
  if (blocks.length && !blocks.at(-1).end) blocks.at(-1).end = at;
  return { phase: tap.kind === "pause" ? "pause" : "done", blocks };
}

function currentState() {
  return readQueue().reduce(applyTap, missionState(liveMission));
}

async function refreshLive() {
  try {
    liveMission = await fetchLiveMission(user.id);
    localStorage.setItem(LIVE_KEY, JSON.stringify({ userId: user.id, mission: liveMission }));
  } catch (error) {
    if (error.code !== "NETWORK") throw error;
    const saved = readStored(LIVE_KEY, null);
    if (!liveReady && saved?.userId === user?.id) liveMission = saved.mission;
  }
  liveReady = true;
}

// Relit toujours Mobilic avant d'agir : rejouer un appui déjà passé ne crée pas de doublon.
async function playTap(tap) {
  liveMission = await fetchLiveMission(user.id);
  const { phase, blocks } = missionState(liveMission, tap.at);
  const at = new Date(tap.at);
  const last = liveMission?.activities.at(-1);
  if (tap.kind === "start") {
    if (phase === "work" || phase === "pause") return;
    if (phase !== "idle") throw new ApiError("Il y a déjà une journée sur Mobilic.");
    await startMission({ ...tap.day, at }, user.id, rememberSent);
  } else if (tap.kind === "pause") {
    if (phase === "work") await endActivity(last.id, at);
    else if (phase !== "pause") throw new ApiError("Aucune journée en cours sur Mobilic.");
  } else if (tap.kind === "resume") {
    if (phase === "work") return;
    if (phase !== "pause") throw new ApiError("Aucune journée en cours sur Mobilic.");
    // Pause de moins d'une minute : Mobilic refuse deux activités collées, on rouvre la précédente.
    if (sameMinute(blocks.at(-1).end.getTime(), tap.at)) await reopenActivity(last.id, at);
    else await startActivity(liveMission.id, last.type, at, user.id);
  } else {
    if (phase === "done") return;
    if (phase === "idle" || phase === "stale") throw new ApiError("Aucune journée en cours sur Mobilic.");
    await finishMission(liveMission, at, user.id);
  }
}

function flushQueue() {
  if (flushing) return flushing;
  flushing = (async () => {
    let sent = false;
    while (user && readQueue().length) {
      const [tap] = readQueue();
      try {
        await playTap(tap);
      } catch (error) {
        if (error.code === "NETWORK") break;
        if (error.code !== "SESSION_EXPIRED") {
          const lost = readQueue().map((item) => `${TAP_LABELS[item.kind]} ${clock(new Date(item.at))}`);
          writeQueue([]);
          error.message = `${error.message}\nPas enregistré : ${lost.join(", ")}. Vérifie dans Mobilic.`;
        }
        throw error;
      }
      writeQueue(readQueue().slice(1));
      sent = true;
      if (tap.kind === "finish") localStorage.removeItem(SENT_KEY);
    }
    if (sent && user) {
      await refreshLive();
      await loadWeek(0).catch(() => {});
    }
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

async function syncLive() {
  if (!user) return;
  try {
    if (readQueue().length) await flushQueue();
    else if (isManual()) await refreshLive();
  } catch (error) {
    if (user) failed(error);
    if (user) await refreshLive().catch(() => {});
  }
  if (user) renderLive();
}

async function tapLive(kind, at = Date.now(), day = undefined) {
  show($("send-error"), "");
  show($("send-ok"), "");
  writeQueue([...readQueue(), { kind, at, day, userId: user.id }]);
  const sync = syncLive();
  renderLive();
  await sync;
}

async function onMainTap() {
  const now = Date.now();
  const { phase, blocks } = currentState();
  if (phase === "pause") return tapLive("resume", now);
  if (phase === "work") {
    if (sameMinute(blocks.at(-1).start.getTime(), now)) {
      return show($("send-error"), "Tu viens de démarrer, attends une minute.");
    }
    return tapLive("pause", now);
  }
  if (phase !== "idle") return;
  const { type } = loadPrefs();
  const vehicle = readVehicle();
  if (!TYPE_LABELS[type]) return show($("send-error"), "Choisis Conduite ou Ripeur.");
  if (!vehicle) return show($("send-error"), "Indique la plaque du véhicule.");
  const company = currentCompany();
  savePrefs({ companyId: company.id });
  await tapLive("start", now, { type, company, vehicle });
  // Départ refusé : la plaque reste pour réessayer.
  if (currentState().phase !== "idle") $("vehicle").value = "";
}

function onFinishTap() {
  const now = Date.now();
  const state = currentState();
  if (state.phase === "work" && sameMinute(state.blocks.at(-1).start.getTime(), now)) {
    return show($("send-error"), "Tu viens de démarrer, attends une minute.");
  }
  show($("send-error"), "");
  const { blocks } = applyTap(state, { kind: "finish", at: now });
  const pauses = blocks.slice(1).map((block, i) => `Pause ${clock(blocks[i].end)} – ${clock(block.start)}`);
  const lines = [
    `${clock(blocks[0].start)} → ${clock(blocks.at(-1).end)}`,
    ...(pauses.length ? pauses : ["Aucune pause notée"]),
    `Travail : ${formatDuration(workMinutes(blocks))}`,
  ];
  openPopup(
    `${lines.join("\n")}\n\nTerminer et valider la journée ? Après, seul ton gestionnaire pourra corriger.`,
    "Valider"
  );
  pendingFinish = { at: now, blocks };
}

async function confirmFinish({ at, blocks }) {
  await tapLive("finish", at);
  if (!user || !$("send-error").hidden) return;
  const waiting = readQueue().length > 0;
  noteJournal({ start: timeValue(blocks[0].start), end: timeValue(blocks.at(-1).end) });
  openDone({ blocks }, waiting ? "Gardée, envoi dès que tu as du réseau" : "Journée validée");
}

function renderLive() {
  const manual = isManual();
  document.documentElement.classList.toggle("manual", manual);
  $("mode-toggle").checked = loadPrefs().mode === "manual";
  $("live").hidden = !manual;
  $("delete-btn").textContent = manual ? "Annuler la journée" : "Supprimer cet envoi";
  if (!user || !manual) {
    $("setup").hidden = false;
    $("police-btn").hidden = false;
    return;
  }
  const { phase, blocks } = currentState();
  const busy = Boolean(flushing) || !liveReady;
  const queue = readQueue();
  const since = blocks.length ? clock(blocks[0].start) : "";
  const texts = {
    idle: "Prêt à partir du dépôt",
    work: `Au travail depuis ${since}`,
    pause: phase === "pause" ? pauseText(blocks.at(-1).end) : "",
    ended: "Journée terminée, pas encore validée",
    done: "Journée terminée",
    stale: blocks.length
      ? `La journée du ${blocks[0].start.toLocaleDateString("fr-FR")} n'a jamais été terminée.\nTermine-la dans Mobilic avec la bonne heure, puis reviens ici.`
      : "",
  };
  const now = new Date();
  const minutes = workMinutes(blocks.map((block) => ({ ...block, end: block.end || now })));
  $("setup").hidden = phase !== "idle";
  $("police-btn").hidden = phase !== "idle";
  $("live").dataset.phase = phase;
  $("live-status").textContent = liveReady ? texts[phase] : "Chargement…";
  $("live-work").textContent = formatDuration(minutes);
  $("live-work").hidden = !liveReady || phase === "idle" || phase === "stale";
  $("live-main").hidden = !["idle", "work", "pause"].includes(phase);
  $("live-main").textContent = { idle: "Départ", work: "Pause", pause: "Reprendre" }[phase] || "";
  $("live-end").hidden = !["work", "pause", "ended"].includes(phase);
  $("live-end").textContent = phase === "ended" ? "Valider la journée" : "Terminer";
  $("live-main").disabled = busy;
  $("live-end").disabled = busy;
  show(
    $("live-wait"),
    queue.length && !flushing
      ? `Pas de réseau. Gardé sur ton téléphone : ${queue.map((tap) => `${TAP_LABELS[tap.kind]} ${clock(new Date(tap.at))}`).join(", ")}`
      : ""
  );
}

function resetLive() {
  liveMission = null;
  liveReady = false;
}

function initLive() {
  $("live-main").addEventListener("click", onMainTap);
  $("live-end").addEventListener("click", onFinishTap);
  $("mode-toggle").addEventListener("change", (event) => {
    savePrefs({ mode: event.target.checked ? "manual" : "auto" });
    show($("send-error"), "");
    show($("send-ok"), "");
    renderLive();
    syncLive();
  });
  window.addEventListener("online", syncLive);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncLive();
  });
  setInterval(() => {
    if (!user || document.visibilityState !== "visible") return;
    if (readQueue().length) syncLive();
    else renderLive();
  }, 20000);
  renderLive();
}
