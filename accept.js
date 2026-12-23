// Règles à accepter à la première ouverture (texte complet : mentions.html). Si le texte change, changer la version : tout le monde devra réaccepter.
const RULES_VERSION = "2026-12-23-4";
const ACCEPT_KEY = "mobilic-flemme-accept";

function readAccept() {
  const saved = readStored(ACCEPT_KEY, {})[user.id];
  return saved?.version === RULES_VERSION ? saved : null;
}

function writeAccept(accept) {
  localStorage.setItem(ACCEPT_KEY, JSON.stringify({ ...readStored(ACCEPT_KEY, {}), [user.id]: accept }));
}

// Renvoyé à chaque ouverture tant que le serveur ne l'a pas confirmé.
async function sendAccept() {
  const accept = readAccept();
  if (!accept || accept.sent) return;
  const owner = user.id;
  try {
    const response = await fetch(`${JOURNAL_URL}/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: owner, name: user.name, version: accept.version, at: accept.at }),
    });
    if (response.ok && user?.id === owner) writeAccept({ ...accept, sent: true });
  } catch {}
}

// Rien n'est envoyé à l'Historique avant l'accord.
function startJournal() {
  sendAccept();
  noteJournal();
  startPresence();
  loadTeam();
}

function checkAccept() {
  if (readAccept()) return startJournal();
  $("accept-popup").hidden = false;
  $("accept-yes").focus({ preventScroll: true });
}

async function showAccepts() {
  $("team-title").textContent = "Accords";
  $("team-accepts").hidden = true;
  $("team-list").replaceChildren();
  show($("team-note"), "Chargement…");
  try {
    await gql("query{checkAuth{success}}");
    const response = await fetch(`${JOURNAL_URL}/accepts`, {
      headers: { Authorization: `Bearer ${readTokens().accessToken}` },
    });
    if (!response.ok) throw new Error();
    const accepts = await response.json();
    $("team-list").replaceChildren(
      ...accepts.map((accept) => {
        const row = document.createElement("li");
        const name = document.createElement("span");
        const date = document.createElement("strong");
        name.textContent = accept.name;
        date.textContent = new Date(accept.at).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
        row.append(name, date);
        return row;
      })
    );
    show($("team-note"), accepts.length ? "" : "Personne pour l'instant.");
  } catch {
    show($("team-note"), "La liste ne répond pas. Réessaie plus tard.");
  }
}

function initAccept() {
  $("accept-yes").addEventListener("click", () => {
    writeAccept({ version: RULES_VERSION, at: new Date().toISOString(), sent: false });
    $("accept-popup").hidden = true;
    startJournal();
  });
  $("accept-no").addEventListener("click", () => $("logout").click());
  $("team-accepts").addEventListener("click", showAccepts);
}
