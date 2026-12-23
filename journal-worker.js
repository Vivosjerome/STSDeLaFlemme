const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, X-Suivi-Key, Authorization",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...cors },
  });
}

const DAY = 24 * 60 * 60;

function cleanName(value) {
  return String(value || "").trim().replace(/\s+/g, " ").slice(0, 80);
}

function cleanTime(value) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : "";
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/event") return saveEvent(request, env);
    if (request.method === "GET" && url.pathname === "/events") return listEvents(request, env);
    if (request.method === "POST" && url.pathname === "/accept") return saveAccept(request, env);
    if (request.method === "GET" && url.pathname === "/accepts") return listAccepts(request, env);
    return json({ error: "Introuvable." }, 404);
  },
};

async function saveEvent(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false }, 400);
  }
  const name = cleanName(body.name);
  if (!name) return json({ ok: false }, 400);

  // Dernière visite et dernières heures envoyées, effacées après 12 mois sans visite.
  const key = `p:${name.toLocaleLowerCase("fr")}`;
  const { start = "", end = "", day = "" } = JSON.parse((await env.JOURNAL.get(key)) || "{}");
  const next = { name, last: new Date().toISOString(), start, end, day };
  if (cleanTime(body.start) && cleanTime(body.end) && /^\d{4}-\d{2}-\d{2}$/.test(body.day)) {
    Object.assign(next, { start: body.start, end: body.end, day: body.day });
  }
  await env.JOURNAL.put(key, JSON.stringify(next), { expirationTtl: 365 * DAY });
  return json({ ok: true });
}

// Accord aux règles, gardé 5 ans. Le premier accord n'est jamais remplacé.
async function saveAccept(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false }, 400);
  }
  const name = cleanName(body?.name);
  const version = String(body?.version || "");
  if (!name || !Number.isInteger(body.id) || !/^\d{4}-\d{2}-\d{2}(-\d+)?$/.test(version)) return json({ ok: false }, 400);
  const key = `a:${body.id}:${version}`;
  if (!(await env.JOURNAL.get(key))) {
    const received = new Date().toISOString();
    const at = Number.isNaN(Date.parse(body.at)) ? received : new Date(body.at).toISOString();
    await env.JOURNAL.put(key, JSON.stringify({ id: body.id, name, version, at, received }), {
      expirationTtl: 5 * 365 * DAY,
    });
  }
  return json({ ok: true });
}

async function listAccepts(request, env) {
  if (!(await allowedCaller(request, env))) return json({ error: "Interdit." }, 401);
  const listed = await env.JOURNAL.list({ prefix: "a:" });
  const accepts = await Promise.all(listed.keys.map(async (entry) => JSON.parse(await env.JOURNAL.get(entry.name))));
  accepts.sort((a, b) => a.name.localeCompare(b.name, "fr") || a.at.localeCompare(b.at));
  return json(accepts);
}

async function allowedCaller(request, env) {
  const key = request.headers.get("X-Suivi-Key");
  if (env.SUIVI_KEY && key && key === env.SUIVI_KEY) return true;
  const header = request.headers.get("Authorization") || "";
  const token = header.replace(/^Bearer\s+/i, "").trim();
  if (!token || !env.SUIVI_EMAIL) return false;
  const response = await fetch("https://api.mobilic.beta.gouv.fr/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ query: "query { me { email } }" }),
  });
  let body;
  try {
    body = await response.json();
  } catch {
    return false;
  }
  const email = String(body?.data?.me?.email || "").trim().toLowerCase();
  return email !== "" && email === String(env.SUIVI_EMAIL).trim().toLowerCase();
}

async function listEvents(request, env) {
  if (!(await allowedCaller(request, env))) return json({ error: "Interdit." }, 401);
  const listed = await env.JOURNAL.list({ prefix: "p:" });
  const rows = [];
  for (const entry of listed.keys) {
    const value = await env.JOURNAL.get(entry.name);
    if (!value) continue;
    try {
      rows.push(JSON.parse(value));
    } catch {}
  }
  rows.sort((a, b) => String(b.last || "").localeCompare(String(a.last || "")));
  return json(rows);
}
