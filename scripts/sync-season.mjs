// scripts/sync-season.mjs
// Priprema nove sezone: kalendar (Jolpica) + rosteri i početne cijene (F1 Fantasy feed).
// Pokreće se RUČNO iz GitHub Actions ("Season setup"), jednom na početku sezone,
// kad F1 objavi Fantasy feed za novu godinu. Logiku predikcije ne dira — samo podatke.
// Sigurnosni princip kao i kod cijena: radije ništa nego krivo.
//
//   node scripts/sync-season.mjs 2027

import { readFileSync, writeFileSync } from "node:fs";

const YEAR = parseInt(process.argv[2] ?? "") || new Date().getFullYear();
const CONSTANTS = "lib/constants.ts";
const ROUTE = "app/api/predict/route.ts";
const FEED = n => `https://fantasy.formula1.com/feeds/drivers/${n}_en.json`;

const warnings = [];
const warn = m => { warnings.push(m); console.log(`::warning::${m}`); };
const fail = m => { console.error(`FAIL — ništa nije promijenjeno:\n  - ${m}`); process.exit(1); };

async function getJson(url) {
  try {
    const r = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0 (season-sync)" },
      signal: AbortSignal.timeout(15000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

// ── Postojeće stanje (za zadržavanje tipa staze, brojeva vozača, id-jeva timova) ──
const src = readFileSync(CONSTANTS, "utf-8");
const routeSrc = readFileSync(ROUTE, "utf-8");
const field = (line, k) => line.match(new RegExp(`${k}:\\s*"([^"]*)"`))?.[1];
const num = (line, k) => parseFloat(line.match(new RegExp(`${k}:\\s*([\\d.]+)`))?.[1] ?? "NaN");

const oldTracks = {}, oldDrivers = {}, oldTeams = {};
for (const l of src.split("\n")) {
  if (l.includes("circuitType:")) oldTracks[field(l, "id")] = { circuitType: field(l, "circuitType"), name: field(l, "name") };
  if (l.includes("driverNumber")) oldDrivers[field(l, "shortName")] = { team: field(l, "team"), number: num(l, "driverNumber"), name: field(l, "name") };
  if (l.includes("drivers: [")) oldTeams[field(l, "id")] = { name: field(l, "name"), shortName: field(l, "shortName") };
}
// circuitId (Jolpica) → naš id staze, iz CIRCUIT_IDS u route.ts
const circuitToId = {};
const ci = routeSrc.match(/const CIRCUIT_IDS[^{]*\{([\s\S]*?)\};/)?.[1] ?? "";
for (const [, id, cid] of ci.matchAll(/(\w+):\s*"([\w-]+)"/g)) circuitToId[cid] = id;

// Poznate F1 staze koje nisu u kalendaru 2026. (vraćaju se ili su ranije bile u kalendaru)
const KNOWN_EXTRA = {
  bahrain:  { id: "bhr", circuitType: "permanent", openf1: ["Sakhir", "Bahrain"] },
  jeddah:   { id: "sau", circuitType: "street",    openf1: ["Jeddah", "Jeddah Corniche Circuit"] },
  imola:    { id: "imo", circuitType: "permanent", openf1: ["Imola"] },
  portimao: { id: "por", circuitType: "permanent", openf1: ["Portimao"] },
  istanbul: { id: "tur", circuitType: "permanent", openf1: ["Istanbul"] },
  ricard:   { id: "fra", circuitType: "permanent", openf1: ["Paul Ricard"] },
  sochi:    { id: "rus", circuitType: "permanent", openf1: ["Sochi"] },
  nurburgring: { id: "nur", circuitType: "permanent", openf1: ["Nurburgring"] },
};
const routeAdds = [];   // nova mapiranja koja se upisuju u route.ts

// ── 1. Kalendar (Jolpica) ─────────────────────────────────────────────────────
console.log(`=== Priprema sezone ${YEAR} ===`);
const sched = await getJson(`https://api.jolpi.ca/ergast/f1/${YEAR}.json?limit=40`);
const races = sched?.MRData?.RaceTable?.Races ?? [];
if (races.length < 16) fail(`kalendar ${YEAR} nije dostupan ili je nepotpun (${races.length} utrka)`);

const tracks = races.map(r => {
  const cid = r.Circuit?.circuitId ?? "";
  let id = circuitToId[cid];
  let type = null;
  if (!id && KNOWN_EXTRA[cid]) {
    ({ id, circuitType: type } = KNOWN_EXTRA[cid]);
    routeAdds.push({ id, cid, openf1: KNOWN_EXTRA[cid].openf1 });
    console.log(`  staza ${r.raceName}: poznata (${id}), dodajem mapiranje`);
  }
  if (!id) {
    id = cid.replace(/[^a-z]/g, "").slice(0, 3) || `r${r.round}`;
    routeAdds.push({ id, cid, openf1: [r.Circuit?.Location?.locality ?? r.raceName] });
    warn(`nova staza: ${r.raceName} (${cid}) → id "${id}", tip "permanent". Provjeri je li ulična staza (circuitType) u lib/constants.ts.`);
  }
  return {
    id, name: String(r.raceName).replace(/Grand Prix/i, "GP").trim(),
    country: r.Circuit?.Location?.country ?? "",
    circuitType: oldTracks[id]?.circuitType ?? type ?? "permanent",
    isSprint: !!(r.Sprint || r.SprintQualifying || r.SprintShootout),
    round: parseInt(r.round), date: r.date,
  };
});
const dupIds = tracks.map(t => t.id).filter((x, i, a) => a.indexOf(x) !== i);
if (dupIds.length) fail(`isti id staze za više utrka: ${[...new Set(dupIds)].join(", ")}`);
console.log(`Kalendar: ${tracks.length} utrka, ${tracks.filter(t => t.isSprint).length} sprint vikenda`);

// ── 2. Rosteri i početne cijene (F1 Fantasy feed, najnoviji gameday) ─────────
let feed = null, gd = 0, misses = 0;
for (let n = 1; n <= 30; n++) {
  const j = await getJson(FEED(n));
  const v = j?.Data?.Value;
  if (Array.isArray(v) && v.length) { feed = v; gd = n; misses = 0; }
  else if (feed && ++misses >= 2) break;
}
if (!feed) fail("F1 Fantasy feed nije dostupan (igra za novu sezonu možda još nije otvorena)");
console.log(`F1 Fantasy feed: gameday ${gd}`);

const TEAM_RE = [
  [/mclaren/i, "mclaren"], [/mercedes/i, "mercedes"], [/ferrari/i, "ferrari"],
  [/red\s*bull(?!s)/i, "redbull"], [/williams/i, "williams"],
  [/racing\s*bulls|^rb\b|visa|vcarb/i, "rb"], [/aston/i, "aston"],
  [/haas/i, "haas"], [/audi|sauber|kick/i, "audi"], [/alpine/i, "alpine"], [/cadillac/i, "cadillac"],
];
const CONSTR_TLA = { MER:"mercedes", MCL:"mclaren", RBR:"redbull", FER:"ferrari", ALP:"alpine", WIL:"williams",
  AST:"aston", AMR:"aston", HAA:"haas", AUD:"audi", RBS:"rb", VRB:"rb", CAD:"cadillac" };
const slug = s => String(s).toLowerCase().replace(/[^a-z]/g, "").slice(0, 10);
const teamIdOf = name => {
  for (const [re, id] of TEAM_RE) if (re.test(String(name))) return id;
  const id = slug(name);
  warn(`novi tim: "${name}" → id "${id}". Dodaj mu boju u TEAM_COLORS, temu u page.tsx i sliku bolida public/cars/${id}.webp.`);
  return id;
};
const isActive = p => String(p?.IsActive ?? "1") === "1";
const price = p => parseFloat(p?.Value);

const drivers = [], errsFeed = [];
for (const p of feed.filter(p => p?.PositionName === "DRIVER" && isActive(p))) {
  const tla = String(p.DriverTLA ?? "").toUpperCase();
  if (!tla || isNaN(price(p)) || drivers.some(d => d.shortName === tla)) continue;
  const name = String(p.FUllName ?? p.FullName ?? p.DisplayName ?? tla).trim();
  // Naziv polja s timom u feedu nije potvrđen na pravim podacima → više kandidata, pa stari tim
  const teamField = p.TeamName ?? p.TeamDisplayName ?? p.Team ?? p.ConstructorName ?? "";
  let team = teamField ? teamIdOf(teamField) : oldDrivers[tla]?.team;
  if (!teamField) {
    if (team) warn(`${tla}: feed nema polje s timom — zadržan prošlogodišnji tim (${team}). Provjeri prelaske ručno.`);
    else { errsFeed.push(`${tla} (${name}): novi vozač, a feed nema polje s timom`); continue; }
  }
  const fromFeed = parseInt(p.DriverNumber ?? p.RacingNumber ?? p.Number ?? "");
  const number = !isNaN(fromFeed) ? fromFeed : (oldDrivers[tla]?.number ?? 0);
  drivers.push({ id: tla.toLowerCase(), name, shortName: tla, team, price: price(p), driverNumber: number });
}
const constructors = [];
for (const p of feed.filter(p => p?.PositionName === "CONSTRUCTOR" && isActive(p))) {
  const tla = String(p.DriverTLA ?? "").toUpperCase();
  const id = CONSTR_TLA[tla] ?? teamIdOf(p.FUllName ?? p.TeamName ?? tla);
  if (isNaN(price(p)) || constructors.some(c => c.id === id)) continue;
  constructors.push({ id, name: oldTeams[id]?.name ?? String(p.FUllName ?? p.TeamName ?? tla).trim(),
    shortName: oldTeams[id]?.shortName ?? tla, price: price(p),
    drivers: drivers.filter(d => d.team === id).map(d => d.id) });
}

// ── 3. Sanity guard ──────────────────────────────────────────────────────────
const errs = [...errsFeed];
if (drivers.length < 20) errs.push(`samo ${drivers.length} aktivnih vozača u feedu`);
if (constructors.length < 10) errs.push(`samo ${constructors.length} konstruktora u feedu`);
for (const c of constructors) if (c.drivers.length !== 2) errs.push(`${c.name}: ${c.drivers.length} vozača (očekivano 2)`);
const orphan = drivers.filter(d => !constructors.some(c => c.id === d.team));
if (orphan.length) errs.push(`vozači bez konstruktora: ${orphan.map(d => `${d.shortName} (${d.team})`).join(", ")}`);
const bad = [...drivers, ...constructors].filter(x => x.price < 1 || x.price > 45);
if (bad.length) errs.push(`cijene izvan raspona 1-45: ${bad.map(x => x.shortName ?? x.id).join(", ")}`);
if (errs.length) fail(errs.join("\n  - "));

// ── 4. Pregled promjena ──────────────────────────────────────────────────────
const newD = drivers.filter(d => !oldDrivers[d.shortName]).map(d => `${d.shortName} (${d.team})`);
const goneD = Object.keys(oldDrivers).filter(c => !drivers.some(d => d.shortName === c));
const moved = drivers.filter(d => oldDrivers[d.shortName] && oldDrivers[d.shortName].team !== d.team)
  .map(d => `${d.shortName}: ${oldDrivers[d.shortName].team} → ${d.team}`);
console.log(`Vozači: ${drivers.length} · konstruktori: ${constructors.length}`);
console.log(`  novi: ${newD.join(", ") || "—"}\n  otišli: ${goneD.join(", ") || "—"}\n  promijenili tim: ${moved.join(", ") || "—"}`);
for (const d of drivers) if (!d.driverNumber) warn(`${d.shortName}: broj vozača nije poznat (stavljeno 0) — samo za prikaz`);

// ── 5. Upis u constants.ts i route.ts ────────────────────────────────────────
const q = s => JSON.stringify(s);
const pad = (s, n) => s + " ".repeat(Math.max(1, n - s.length));
const teamOrder = constructors.map(c => c.id);
const dLines = teamOrder.flatMap(t => [
  `  // ${constructors.find(c => c.id === t).name}`,
  ...drivers.filter(d => d.team === t).map(d =>
    `  { id: ${q(d.id)}, ${pad(`name: ${q(d.name)},`, 30)}shortName: ${q(d.shortName)}, team: ${pad(q(d.team) + ",", 12)}price: ${d.price.toFixed(1)}, driverNumber: ${d.driverNumber} },`),
]);
const cLines = constructors.map(c =>
  `  { id: ${pad(q(c.id) + ",", 11)} ${pad(`name: ${q(c.name)},`, 24)}shortName: ${q(c.shortName)}, price: ${c.price.toFixed(1)}, drivers: [${c.drivers.map(q).join(", ")}] },`);
const tLines = tracks.map(t =>
  `  { id: ${q(t.id)}, ${pad(`name: ${q(t.name)},`, 30)}country: ${pad(q(t.country) + ",", 15)}circuitType: ${pad(q(t.circuitType) + ",", 12)}isSprint: ${pad(t.isSprint + ",", 7)}round: ${pad(t.round + ",", 4)}date: ${q(t.date)} },`);

const replaceBlock = (text, decl, lines) => {
  const a = text.indexOf(decl); if (a < 0) fail(`nije pronađen blok ${decl}`);
  const start = a + decl.length, end = text.indexOf("\n];", start);
  return text.slice(0, start) + "\n" + lines.join("\n") + text.slice(end);
};
let out = src;
out = replaceBlock(out, "export const DRIVERS_2025: Driver[] = [", dLines);
out = replaceBlock(out, "export const CONSTRUCTORS_2025: Constructor[] = [", cLines);
out = replaceBlock(out, "export const TRACKS_2025: Track[] = [", tLines);
const dateStr = new Date().toLocaleDateString("hr-HR", { day: "2-digit", month: "2-digit", year: "numeric" });
out = out.replace(/\/\/ Zadnje ažuriranje:[^\n]*/, `// Zadnje ažuriranje: ${dateStr} (priprema sezone ${YEAR}, gameday ${gd})`);
writeFileSync(CONSTANTS, out);

// Nova sezona: nitko nije "nedostupan" dok se ne kaže drukčije; nove staze u mapiranja
let routeOut = routeSrc;
for (const { id, cid, openf1 } of routeAdds) {
  if (!new RegExp(`\\b${id}:\\s*"`).test(routeOut.match(/const CIRCUIT_IDS[^{]*\{[\s\S]*?\};/)?.[0] ?? ""))
    routeOut = routeOut.replace(/(const CIRCUIT_IDS[^{]*\{[\s\S]*?)\n\};/, `$1\n  ${id}:"${cid}",\n};`);
  if (!new RegExp(`\\n\\s*${id}:\\s*\\[`).test(routeOut.match(/const OPENF1_CIRCUIT[^{]*\{[\s\S]*?\};/)?.[0] ?? ""))
    routeOut = routeOut.replace(/(const OPENF1_CIRCUIT[^{]*\{[\s\S]*?)\n\};/, `$1\n  ${id}: ${JSON.stringify(openf1)},\n};`);
}
const newRoute = routeOut.replace(/const UNAVAILABLE_DRIVERS = new Set<string>\(\[[^\]]*\]\);[^\n]*/,
  `const UNAVAILABLE_DRIVERS = new Set<string>([]);  // sezona ${YEAR}: resetirano pri pripremi sezone`);
if (newRoute !== routeSrc) writeFileSync(ROUTE, newRoute);

console.log(`✓ Sezona ${YEAR} pripremljena: ${tracks.length} utrka, ${drivers.length} vozača, ${constructors.length} konstruktora`);
if (warnings.length) console.log(`Za ručnu provjeru (${warnings.length}):\n  - ${warnings.join("\n  - ")}`);
