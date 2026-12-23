// Accès à l'API officielle de Mobilic (GraphQL).
const API_URL = "https://api.mobilic.beta.gouv.fr/graphql";
// Toutes les journées partent du dépôt et y reviennent.
const DEPOT = "1 rue d'Etxezahar 64990 Mouguerre";
const TOKENS_KEY = "mobilic-flemme-tokens";

const MESSAGES = {
  BAD_PASSWORD_ERROR: "Email ou mot de passe incorrect.",
  BLOCKED_ACCOUNT_ERROR: "Compte bloqué après trop d'essais. Réinitialise ton mot de passe sur Mobilic.",
  OVERLAPPING_MISSIONS: "Il y a déjà des heures sur ce créneau dans Mobilic.",
  OVERLAPPING_ACTIVITIES: "Il y a déjà des heures sur ce créneau dans Mobilic.",
  ACTIVITY_TIME_IN_FUTURE: "Une des heures est dans le futur.",
  ACTIVITY_OUTSIDE_EMPLOYMENT_EMPLOYEE: "Ces heures sont en dehors de ton rattachement à l'entreprise.",
  USER_NOT_EMPLOYED_BY_COMPANY_ANYMORE_EMPLOYEE: "Tu n'es plus rattaché à cette entreprise.",
  MISSING_PAST_REGISTRATION_MOTIF: "Mobilic demande un motif pour cette saisie.",
  INVALID_PAST_REGISTRATION_MOTIF: "Mobilic refuse ce motif.",
  MISSION_ALREADY_AUTO_VALIDATED: "Mobilic a déjà validé cette mission automatiquement.",
  MISSION_ALREADY_VALIDATED_BY_USER: "Journée déjà validée : seul ton gestionnaire peut la corriger.",
  MISSION_ALREADY_VALIDATED_BY_ADMIN: "Journée déjà validée par ton gestionnaire.",
  EMPTY_ACTIVITY_DURATION: "Trop rapide : attends une minute entre deux appuis.",
  AUTHORIZATION_ERROR: "Mobilic refuse cette action pour ton compte.",
};

class ApiError extends Error {
  constructor(message, code = "") {
    super(message);
    this.code = code;
  }
}

function readTokens() {
  try {
    return JSON.parse(localStorage.getItem(TOKENS_KEY)) || null;
  } catch {
    return null;
  }
}

function saveTokens({ accessToken, refreshToken }) {
  localStorage.setItem(TOKENS_KEY, JSON.stringify({ accessToken, refreshToken }));
}

function clearTokens() {
  localStorage.removeItem(TOKENS_KEY);
}

async function rawGql(query, variables, token) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  try {
    const response = await fetch(API_URL, {
      method: "POST",
      headers,
      credentials: "omit",
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify({ query, variables }),
    });
    body = await response.json();
  } catch {
    throw new ApiError("Mobilic n'a pas répondu. Vérifie ta connexion.", "NETWORK");
  }
  if (body.errors?.length) {
    const first = body.errors[0];
    const code = first.extensions?.code || "";
    throw new ApiError(MESSAGES[code] || first.message || "Erreur Mobilic.", code);
  }
  if (!body.data) throw new ApiError("Réponse inattendue de Mobilic.");
  return body.data;
}

// Le jeton d'accès dure 5 min et le jeton de renouvellement ne sert qu'une fois :
// un seul renouvellement à la fois, même avec plusieurs onglets ouverts.
let refreshing = null;

function refreshTokens(staleToken) {
  if (refreshing) return refreshing;
  const run = async () => {
    const tokens = readTokens();
    if (!tokens) throw new ApiError("Reconnecte-toi.", "SESSION_EXPIRED");
    if (tokens.accessToken !== staleToken) return tokens.accessToken;
    let data;
    try {
      data = await rawGql("mutation{auth{refresh{accessToken refreshToken}}}", {}, tokens.refreshToken);
    } catch (error) {
      if (error.code !== "AUTHENTICATION_ERROR") throw error;
      clearTokens();
      throw new ApiError("Session expirée, reconnecte-toi.", "SESSION_EXPIRED");
    }
    const fresh = data.auth?.refresh;
    if (!fresh?.accessToken || !fresh.refreshToken) throw new ApiError("Mobilic n'a pas renouvelé la session.");
    saveTokens(fresh);
    return fresh.accessToken;
  };
  refreshing = (navigator.locks ? navigator.locks.request("mobilic-flemme-refresh", run) : run()).finally(() => {
    refreshing = null;
  });
  return refreshing;
}

async function gql(query, variables = {}) {
  const token = readTokens()?.accessToken;
  if (!token) throw new ApiError("Reconnecte-toi.", "SESSION_EXPIRED");
  try {
    return await rawGql(query, variables, token);
  } catch (error) {
    if (error.code !== "AUTHENTICATION_ERROR") throw error;
    return rawGql(query, variables, await refreshTokens(token));
  }
}

// Renvoie null si la connexion est finie, sinon le jeton temporaire pour le code à 6 chiffres.
async function apiLogin(email, password) {
  let data;
  try {
    data = await rawGql(
      "mutation login($e:Email!,$p:String!){auth{login(email:$e,password:$p){accessToken refreshToken totpRequired}}}",
      { e: email, p: password }
    );
  } catch (error) {
    if (error.code === "AUTHENTICATION_ERROR") throw new ApiError(MESSAGES.BAD_PASSWORD_ERROR, error.code);
    throw error;
  }
  const result = data.auth?.login;
  if (!result?.accessToken) throw new ApiError("Connexion refusée.");
  if (result.totpRequired) return result.accessToken;
  saveTokens(result);
  return null;
}

async function apiValidateCode(challenge, code) {
  let data;
  try {
    data = await rawGql(
      "mutation totp($c:String!){auth{validateTotpLogin(code:$c){accessToken refreshToken}}}",
      { c: code },
      challenge
    );
  } catch (error) {
    if (error.code === "AUTHENTICATION_ERROR") throw new ApiError("Code incorrect ou expiré.", error.code);
    throw error;
  }
  saveTokens(data.auth.validateTotpLogin);
}

function apiLogout() {
  const refreshToken = readTokens()?.refreshToken;
  clearTokens();
  if (refreshToken) rawGql("mutation{auth{logout{success}}}", {}, refreshToken).catch(() => {});
}

async function fetchMe() {
  const data = await gql(
    "query me{me{id firstName lastName currentEmployments{isAcknowledged company{id name}}}}"
  );
  const me = data.me;
  if (!me?.id) throw new ApiError("Profil introuvable.");
  const companies = (me.currentEmployments || [])
    .filter((job) => job?.isAcknowledged && job.company)
    .map(({ company }) => ({
      id: company.id,
      name: company.name || "Entreprise",
    }));
  if (!companies.length) throw new ApiError("Aucune entreprise rattachée à ce compte Mobilic.");
  return { id: me.id, name: `${me.firstName} ${me.lastName}`.trim(), companies };
}

async function fetchVehicles(companyId) {
  const data = await gql(
    "query company($id:Int!){company(id:$id){vehicles{id name registrationNumber}}}",
    { id: companyId }
  );
  return data.company?.vehicles || [];
}

async function fetchActivities(from, until) {
  const data = await gql(
    "query week($f:TimeStamp,$u:TimeStamp){me{activities(fromTime:$f,untilTime:$u,first:200){pageInfo{hasNextPage} edges{node{id type startTime endTime missionId}}}}}",
    { f: toUnix(from), u: toUnix(until) }
  );
  const connection = data.me?.activities;
  if (!connection || connection.pageInfo?.hasNextPage) throw new ApiError("Impossible de lire toute la semaine.");
  return connection.edges.map((edge) => edge?.node).filter(Boolean);
}

function toUnix(date) {
  return Math.floor(date.getTime() / 1000);
}

async function createMission({ company, vehicle }, { motif = null, at = null } = {}) {
  const created = await gql(
    "mutation create($n:String,$c:Int!,$v:Int,$r:String,$j:String,$at:TimeStamp){activities{createMission(name:$n,companyId:$c,vehicleId:$v,vehicleRegistrationNumber:$r,pastRegistrationJustification:$j,creationTime:$at){id}}}",
    {
      n: "Livraison",
      c: company.id,
      v: vehicle.id ?? null,
      r: vehicle.id ? null : vehicle.registrationNumber,
      j: motif,
      at: at && toUnix(at),
    }
  );
  const missionId = created.activities?.createMission?.id;
  if (!missionId) throw new ApiError("Mobilic n'a pas créé la mission.");
  return missionId;
}

function logDepot(missionId, type, at = null) {
  return gql(
    "mutation place($m:Int!,$t:LocationEntryTypeEnum!,$a:String,$at:TimeStamp){activities{logLocation(missionId:$m,type:$t,manualAddress:$a,creationTime:$at){id}}}",
    { m: missionId, t: type, a: DEPOT, at: at && toUnix(at) }
  );
}

// Envoi raté en cours de route : on retire ce qui est déjà parti.
async function undoMission(missionId, userId, error) {
  let cleaned = true;
  await cancelMission(missionId, userId).catch(() => (cleaned = false));
  throw new ApiError(
    cleaned
      ? `${error.message}\nRien n'a été gardé, tu peux réessayer.`
      : `${error.message}\nUne partie de la journée est peut-être restée : vérifie dans Mobilic.`,
    error.code
  );
}

// day = { blocks, type, motif, company, vehicle }
async function sendDay(day, userId) {
  const missionId = await createMission(day, { motif: day.motif });

  try {
    for (const block of day.blocks) {
      const logged = await gql(
        "mutation log($m:Int!,$t:ActivityTypeEnum!,$s:TimeStamp!,$e:TimeStamp!,$u:Int!,$x:GenericScalar){activities{logActivity(missionId:$m,type:$t,startTime:$s,endTime:$e,switch:false,userId:$u,context:$x){id}}}",
        {
          m: missionId,
          t: day.type,
          s: toUnix(block.start),
          e: toUnix(block.end),
          u: userId,
          x: { userComment: day.motif },
        }
      );
      if (!logged.activities?.logActivity?.id) throw new ApiError("Mobilic n'a pas enregistré une activité.");
    }
    await logDepot(missionId, "mission_start_location");
    await logDepot(missionId, "mission_end_location");
  } catch (error) {
    await undoMission(missionId, userId, error);
  }

  try {
    await gql(
      "mutation end($m:Int!,$e:TimeStamp!,$u:Int!,$j:String){activities{endMission(missionId:$m,endTime:$e,userId:$u,pastRegistrationJustification:$j){id}}}",
      { m: missionId, e: toUnix(day.blocks.at(-1).end), u: userId, j: day.motif }
    );
    await validateMission(missionId, userId);
  } catch (error) {
    const failure = new ApiError(
      `${error.message}\nTes heures sont enregistrées mais la validation n'est pas confirmée : vérifie dans Mobilic.`,
      error.code
    );
    failure.missionId = missionId;
    throw failure;
  }
}

function validateMission(missionId, userId, at = null) {
  return gql(
    "mutation validate($m:Int!,$u:[Int]!,$at:TimeStamp){activities{validateMission(missionId:$m,usersIds:$u,creationTime:$at){id}}}",
    { m: missionId, u: [userId], at: at && toUnix(at) }
  );
}

function cancelMission(missionId, userId) {
  return gql("mutation cancel($m:Int!,$u:Int!){activities{cancelMission(missionId:$m,userId:$u){id}}}", {
    m: missionId,
    u: userId,
  });
}

/* ---- Mode manuel : creationTime = heure exacte de l'appui, même si l'envoi part plus tard ---- */

async function fetchLiveMission(userId) {
  const from = new Date();
  from.setDate(from.getDate() - 3);
  const data = await gql(
    "query live($f:TimeStamp){me{missions(fromTime:$f,first:20){edges{node{id isHoliday isEndedForSelf pastRegistrationJustification startLocation{id} endLocation{id} validations{userId} activities{id userId type startTime endTime}}}}}}",
    { f: toUnix(from) }
  );
  const missions = (data.me?.missions?.edges || [])
    .map((edge) => edge?.node)
    .filter((node) => node && !node.isHoliday)
    .map((node) => ({
      id: node.id,
      ended: Boolean(node.isEndedForSelf),
      validated: (node.validations || []).some((validation) => validation.userId === userId),
      motif: node.pastRegistrationJustification || "",
      hasStart: Boolean(node.startLocation),
      hasEnd: Boolean(node.endLocation),
      activities: (node.activities || [])
        .filter((activity) => activity.userId === userId)
        .sort((a, b) => a.startTime - b.startTime),
    }))
    .filter((mission) => mission.activities.length)
    .sort((a, b) => b.activities[0].startTime - a.activities[0].startTime);
  return missions[0] || null;
}

async function startActivity(missionId, type, at, userId) {
  await gql(
    "mutation begin($m:Int!,$t:ActivityTypeEnum!,$s:TimeStamp!,$u:Int!){activities{logActivity(missionId:$m,type:$t,startTime:$s,userId:$u,creationTime:$s){id}}}",
    { m: missionId, t: type, s: toUnix(at), u: userId }
  );
}

async function startMission(day, userId, onStarted) {
  const missionId = await createMission(day, { at: day.at });
  await startActivity(missionId, day.type, day.at, userId);
  onStarted(missionId);
  // Si le lieu ne passe pas, il est renvoyé au moment de terminer.
  await logDepot(missionId, "mission_start_location", day.at).catch(() => {});
}

// Départ oublié : saisi après coup, donc avec un motif et sans antidater la saisie.
async function startLateMission(day, userId) {
  const missionId = await createMission(day, { motif: day.motif });
  try {
    for (const block of day.blocks) {
      await gql(
        "mutation late($m:Int!,$t:ActivityTypeEnum!,$s:TimeStamp!,$e:TimeStamp,$u:Int!,$x:GenericScalar){activities{logActivity(missionId:$m,type:$t,startTime:$s,endTime:$e,switch:false,userId:$u,context:$x){id}}}",
        {
          m: missionId,
          t: day.type,
          s: toUnix(block.start),
          e: block.end && toUnix(block.end),
          u: userId,
          x: { userComment: day.motif },
        }
      );
    }
    await logDepot(missionId, "mission_start_location");
  } catch (error) {
    await undoMission(missionId, userId, error);
  }
}

function endActivity(activityId, at) {
  return gql(
    "mutation stop($id:Int!,$e:TimeStamp!){activities{editActivity(activityId:$id,endTime:$e,creationTime:$e){id}}}",
    { id: activityId, e: toUnix(at) }
  );
}

function reopenActivity(activityId, at) {
  return gql(
    "mutation reopen($id:Int!,$at:TimeStamp!){activities{editActivity(activityId:$id,removeEndTime:true,creationTime:$at){id}}}",
    { id: activityId, at: toUnix(at) }
  );
}

// Chaque étape déjà faite est sautée : on peut relancer sans risque.
async function finishMission(mission, at, userId) {
  const time = toUnix(at);
  if (!mission.ended) {
    await gql(
      "mutation finish($m:Int!,$e:TimeStamp!,$u:Int!,$j:String){activities{endMission(missionId:$m,endTime:$e,userId:$u,creationTime:$e,pastRegistrationJustification:$j){id}}}",
      { m: mission.id, e: time, u: userId, j: mission.motif } // sans lui, Mobilic efface le motif
    );
  }
  if (!mission.hasStart) await logDepot(mission.id, "mission_start_location", at);
  if (!mission.hasEnd) await logDepot(mission.id, "mission_end_location", at);
  await validateMission(mission.id, userId, at);
}
