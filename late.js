// Bouton « Départ oublié ». On demande les vraies heures, rien n'est calculé ni inventé.
// La journée part sur Mobilic avec le motif « oubli » (c'est ce que dit le bouton), puis continue en direct (Pause, Terminer).
let latePause = null; // "30", "45" ou "none"

function lateStart() {
  const start = normalizeTime($("late-start").value);
  return start ? combine(todayValue(), start) : null;
}

function latePauseValue() {
  const from = normalizeTime($("late-pause-start").value);
  if ($("late-pause").hidden || !["30", "45"].includes(latePause) || !from) return null;
  const at = combine(todayValue(), from);
  return { start: at, end: new Date(at.getTime() + Number(latePause) * 60000) };
}

function renderLate() {
  const start = lateStart();
  const elapsed = start ? Date.now() - start : 0;
  $("late-pause").hidden = elapsed < LONG_WORK_MS;
  $("late-pause-at").hidden = !["30", "45"].includes(latePause);
  document.querySelectorAll("[data-late-pause]").forEach((button) => {
    const on = button.dataset.latePause === latePause;
    button.classList.toggle("is-on", on);
    button.setAttribute("aria-pressed", String(on));
  });
  // Pause impossible : on le dit tout de suite, sans attendre Envoyer.
  const pause = latePauseValue();
  const error = (start && pause && latePlan(start, pause).error) || "";
  show($("late-error"), error);
  $("late-yes").disabled = Boolean(error);
}

function openLate() {
  show($("send-error"), "");
  show($("send-ok"), "");
  if (readQueue().length) return show($("send-error"), "Des heures ne sont pas encore parties sur Mobilic.");
  latePause = null;
  setTime("late-start", "");
  setTime("late-pause-start", "");
  $("late-vehicle").value = $("vehicle").value;
  $("late-type").hidden = Boolean(TYPE_LABELS[loadPrefs().type]);
  show($("late-error"), "");
  renderLate();
  $("late-popup").hidden = false;
}

function closeLate() {
  $("late-popup").hidden = true;
}

function readLate() {
  const start = lateStart();
  if (!start) return { error: "Indique ton heure de départ." };
  if (!readVehicle()) return { error: "Choisis la plaque du véhicule." };
  if (!TYPE_LABELS[loadPrefs().type]) return { error: "Choisis Conduite ou Ripeur." };
  const now = new Date();
  let pause = null;
  if (!$("late-pause").hidden) {
    if (!latePause) return { error: "Choisis ta pause, ou « Aucune »." };
    if (latePause !== "none") {
      pause = latePauseValue();
      if (!pause) return { error: "Indique à quelle heure tu as pris ta pause." };
    }
  }
  return latePlan(start, pause, now);
}

async function sendLate(event) {
  event.preventDefault();
  show($("late-error"), "");
  const plan = readLate();
  if (plan.error) return show($("late-error"), plan.error);
  const company = currentCompany();
  const vehicle = readVehicle();
  const button = $("late-yes");
  button.disabled = true;
  button.textContent = "Envoi…";
  try {
    const { phase } = missionState(await fetchLiveMission(user.id));
    if (phase === "stale") throw new ApiError("Une ancienne journée n'est pas terminée. Termine-la d'abord dans Mobilic.");
    if (phase !== "idle") throw new ApiError("Il y a déjà une journée aujourd'hui sur Mobilic.");
    await startLateMission(
      { blocks: plan.blocks, type: loadPrefs().type, company, vehicle, motif: "oubli" },
      user.id
    );
    // La journée est en cours : on affiche Pause et Terminer jusqu'à ce soir, même en mode auto.
    savePrefs({ liveDay: todayValue(), companyId: company.id });
    $("vehicle").value = "";
    closeLate();
    await syncLive();
    if (!user) return;
    await loadWeek(0).catch(() => {});
    show($("send-ok"), "Journée en cours sur Mobilic.");
  } catch (error) {
    if (error.code === "SESSION_EXPIRED") {
      closeLate();
      showLogin(error.message);
    } else {
      show($("late-error"), error.message);
    }
  } finally {
    button.disabled = false;
    button.textContent = "Envoyer";
  }
}

function initLate() {
  prepareTimeInput($("late-start"));
  prepareTimeInput($("late-pause-start"));
  $("police-btn").addEventListener("click", openLate);
  $("late-no").addEventListener("click", closeLate);
  $("late-form").addEventListener("submit", sendLate);
  for (const id of ["late-start", "late-pause-start"]) {
    for (const name of ["input", "change"]) $(id).addEventListener(name, renderLate);
  }
  // Même plaque que sur la page : une seule saisie.
  $("late-vehicle").addEventListener("input", () => ($("vehicle").value = $("late-vehicle").value));
  document.querySelectorAll("[data-late-pause]").forEach((button) => {
    button.addEventListener("click", () => {
      latePause = button.dataset.latePause;
      renderLate();
    });
  });
}
