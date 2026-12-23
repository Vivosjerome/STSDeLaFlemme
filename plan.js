// Dates, durées et découpage de la journée. Aucun accès à la page ni au réseau.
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

function combine(day, time) {
  const [year, month, date] = day.split("-").map(Number);
  const [hours, minutes] = time.split(":").map(Number);
  return new Date(year, month - 1, date, hours, minutes, 0, 0);
}

function formatDuration(minutes) {
  const total = Math.round(minutes);
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (hours && mins) return `${hours}h${pad(mins)}`;
  if (hours) return `${hours}h`;
  return `${mins} min`;
}

function mondayOf(date) {
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return monday;
}

function clock(date) {
  return `${date.getHours()}h${pad(date.getMinutes())}`;
}

// pause = { start, end }, telle que la personne l'a indiquée.
function planDay(start, end, pause, now = new Date()) {
  if (end <= start) return { error: "L'arrivée doit être après le départ." };
  if (end.getTime() > now.getTime() + 60 * 1000) return { error: "L'arrivée est dans le futur." };
  if (pause.start <= start || pause.end >= end) return { error: "La pause doit être entre le départ et l'arrivée." };
  return {
    blocks: [
      { start, end: pause.start },
      { start: pause.end, end },
    ],
  };
}

function workMinutes(blocks) {
  return blocks.reduce((sum, block) => sum + (block.end ? (block.end - block.start) / 60000 : 0), 0);
}

// Activités Mobilic -> { "2026-12-23": { start, end, minutes } }. end = null si la journée est en cours.
function groupByDay(activities, now = new Date()) {
  const days = {};
  for (const activity of activities) {
    if (activity.type === "off") continue;
    const start = new Date(activity.startTime * 1000);
    const end = activity.endTime ? new Date(activity.endTime * 1000) : null;
    const key = todayValue(start);
    const day = (days[key] ||= { start, end, minutes: 0, missionIds: [] });
    if (!day.missionIds.includes(activity.missionId)) day.missionIds.push(activity.missionId);
    if (start < day.start) day.start = start;
    if (!end) day.end = null;
    else if (day.end && end > day.end) day.end = end;
    // Une liaison (transfer) n'est pas du temps de travail pour Mobilic.
    if (activity.type !== "transfer") day.minutes += Math.max(0, ((end || now) - start) / 60000);
  }
  return days;
}

const LONG_WORK_MS = 6 * 60 * 60 * 1000;

// Journée commencée plus tôt et toujours en cours. La pause doit être entièrement passée.
function latePlan(start, pause, now = new Date()) {
  if (now - start < 60000) return { error: "L'heure de départ doit être déjà passée." };
  if (!pause) return { blocks: [{ start, end: null }] };
  if (pause.start <= start || pause.start >= now) return { error: "La pause doit être entre ton départ et maintenant." };
  if (pause.end > now) {
    return { error: `Pas possible : cette pause finirait à ${clock(pause.end)}, et il est ${clock(now)}.\nMets ta vraie pause, ou « Aucune ».` };
  }
  return { blocks: [{ start, end: pause.start }, { start: pause.end, end: null }] };
}
