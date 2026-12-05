import { NextRequest, NextResponse } from "next/server";
import { TRACKS_2025 } from "@/lib/constants";

// Vercel: allow up to 60s (Pro) / 15s (Hobby).
// Without this, Hobby plan cuts off at 10s which isn't enough.
export const maxDuration = 60;
export const runtime = "nodejs";

// ─── Fetch with timeout ───────────────────────────────────────────────────────
async function fetchT(url: string, options: RequestInit & {next?: any} = {}, timeoutMs = 5000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}


/** How easy it is to overtake on this circuit (0=Monaco, 1=Monza) */
const TRACK_OVERTAKING: Record<string, number> = {
  mon: 0.05, sgp: 0.15, hun: 0.20, mad: 0.25,
  aus: 0.35, esp: 0.40, gbr: 0.45, nld: 0.40, aut: 0.50,
  jpn: 0.45, bhr: 0.55, abu: 0.50, bel: 0.55,
  can: 0.80, ita: 0.82, aze: 0.70, lvg: 0.68,
  bra: 0.72, usc: 0.65, mex: 0.60, chn: 0.55, qat: 0.55, mia: 0.50,
};
/** Extra incident/DNF risk modifier per track */
const TRACK_INCIDENT_RISK: Record<string, number> = {
  mon: 0.35, mad: 0.30, aze: 0.25, sgp: 0.20, aus: 0.15, lvg: 0.12,
  bra: 0.10, gbr: 0.08, can: 0.08, bel: 0.05,
};

// ─── Jolpica circuit IDs ──────────────────────────────────────────────────────
const CIRCUIT_IDS: Record<string, string> = {
  aus:"albert_park", chn:"shanghai", jpn:"suzuka", mia:"miami", can:"villeneuve",
  mon:"monaco", esp:"catalunya", aut:"red_bull_ring", gbr:"silverstone", bel:"spa",
  hun:"hungaroring", nld:"zandvoort", ita:"monza", mad:"madrid", aze:"baku",
  sgp:"marina_bay", usc:"americas", bra:"interlagos", lvg:"las_vegas",
  mex:"rodriguez", qat:"losail", abu:"yas_marina",
};

// ─── OpenF1 circuit names ─────────────────────────────────────────────────────
const OPENF1_CIRCUIT: Record<string, string[]> = {
  // Primary name first, then alternatives — tried in order until one works
  aus: ["Albert Park", "Melbourne"],
  chn: ["Shanghai", "Shanghai International Circuit"],
  jpn: ["Suzuka", "Suzuka Circuit"],
  mia: ["Miami", "Miami International Autodrome"],
  can: ["Circuit Gilles Villeneuve", "Villeneuve", "Montreal"],
  mon: ["Monaco", "Circuit de Monaco"],
  esp: ["Catalunya", "Circuit de Barcelona-Catalunya", "Barcelona"],
  aut: ["Red Bull Ring", "Spielberg"],
  gbr: ["Silverstone", "Silverstone Circuit"],
  bel: ["Spa-Francorchamps", "Spa"],
  hun: ["Hungaroring", "Budapest"],
  nld: ["Zandvoort", "Circuit Zandvoort"],
  ita: ["Monza", "Autodromo Nazionale Monza"],
  mad: ["Madring", "Madrid", "IFEMA", "Circuito de Madring"],
  aze: ["Baku", "Baku City Circuit"],
  sgp: ["Marina Bay", "Marina Bay Street Circuit"],
  usc: ["Circuit of The Americas", "COTA", "Austin"],
  bra: ["Interlagos", "Autódromo José Carlos Pace", "São Paulo"],
  lvg: ["Las Vegas", "Las Vegas Strip Circuit"],
  mex: ["Rodríguez", "Rodriguez", "Autodromo Hermanos Rodriguez", "Mexico City"],
  qat: ["Lusail", "Lusail International Circuit"],
  abu: ["Yas Marina", "Yas Marina Circuit"],
};

// ─── Betting odds — The Odds API (the-odds-api.com) ──────────────────────────
// Market-implied win probabilities are the strongest public predictor.
// Free tier: 500 credits/month. Odds cached 6h → ~8 credits per race weekend.

const ODDS_LASTNAME_TO_CODE: Record<string, string> = {
  norris:"NOR", piastri:"PIA", russell:"RUS", antonelli:"ANT",
  leclerc:"LEC", hamilton:"HAM", verstappen:"VER", hadjar:"HAD",
  albon:"ALB", sainz:"SAI", lawson:"LAW", lindblad:"LIN",
  alonso:"ALO", stroll:"STR", ocon:"OCO", bearman:"BEA",
  hulkenberg:"HUL", "hülkenberg":"HUL", bortoleto:"BOR",
  gasly:"GAS", colapinto:"COL", perez:"PER", "pérez":"PER", bottas:"BOT",
  tsunoda:"TSU", camara:"CAM", "câmara":"CAM",
};

interface OddsData {
  winProb: Record<string, number>;   // devigged implied win probability per driver code
  oddsEV: Record<string, number>;    // estimated fantasy pts from market ranking
  bookmakerCount: number;
  eventName: string;
  available: boolean;
}

function nameToCode(fullName: string): string | null {
  const parts = fullName.toLowerCase().trim().split(/\s+/);
  for (let i = parts.length - 1; i >= 0; i--) {
    const code = ODDS_LASTNAME_TO_CODE[parts[i]];
    if (code) return code;
  }
  return null;
}

async function getOdds(): Promise<OddsData> {
  const empty: OddsData = { winProb:{}, oddsEV:{}, bookmakerCount:0, eventName:"", available:false };
  const apiKey = process.env.ODDS_API_KEY;
  if (!apiKey) return empty;

  try {
    // 1. Find the F1 sport key (the /sports call costs 0 credits)
    const sportsRes = await fetchT(
      `https://api.the-odds-api.com/v4/sports/?apiKey=${apiKey}&all=true`,
      { next: { revalidate: 86400 } }, 5000);
    if (!sportsRes.ok) return empty;
    const sports: any[] = await sportsRes.json();
    const f1 = sports.find(s =>
      /formula[\s_]*1|formula[\s_]*one/i.test(s.key + " " + (s.title ?? "")));
    if (!f1) return empty;

    // 2. Fetch odds — outrights = race winner market for motorsport
    const oddsRes = await fetchT(
      `https://api.the-odds-api.com/v4/sports/${f1.key}/odds/?apiKey=${apiKey}&regions=eu&markets=outrights&oddsFormat=decimal`,
      { next: { revalidate: 21600 } }, 6000);  // 6h cache
    if (!oddsRes.ok) return empty;
    const events: any[] = await oddsRes.json();
    if (!events?.length) return empty;

    // 3. Pick the next upcoming event (earliest commence_time in the future,
    //    or the first one if all are in progress)
    const now = Date.now();
    const upcoming = events
      .filter(e => new Date(e.commence_time).getTime() > now - 3*24*3600*1000)
      .sort((a,b) => new Date(a.commence_time).getTime() - new Date(b.commence_time).getTime());
    const event = upcoming[0] ?? events[0];
    if (!event?.bookmakers?.length) return empty;

    // 4. Average implied probability across all bookmakers per driver
    const probSums: Record<string, {sum:number,n:number}> = {};
    for (const bm of event.bookmakers) {
      for (const market of bm.markets ?? []) {
        if (market.key !== "outrights") continue;
        for (const outcome of market.outcomes ?? []) {
          const code = nameToCode(outcome.name ?? "");
          if (!code || !outcome.price || outcome.price <= 1) continue;
          const implied = 1 / outcome.price;
          if (!probSums[code]) probSums[code] = {sum:0,n:0};
          probSums[code].sum += implied;
          probSums[code].n++;
        }
      }
    }
    const codes = Object.keys(probSums);
    if (codes.length < 10) return empty;  // need most of the grid

    // 5. Devig: normalize so probabilities sum to 1
    const rawProbs: Record<string, number> = {};
    let total = 0;
    for (const code of codes) {
      rawProbs[code] = probSums[code].sum / probSums[code].n;
      total += rawProbs[code];
    }
    const winProb: Record<string, number> = {};
    for (const code of codes) {
      winProb[code] = parseFloat((rawProbs[code] / total).toFixed(4));
    }

    // 6. Convert market ranking → estimated fantasy points
    //    Rank by win prob → estimated race finish → GP points + quali estimate
    const GP_PTS: Record<number, number> = {1:25,2:18,3:15,4:12,5:10,6:8,7:6,8:4,9:2,10:1};
    const ranked = codes.sort((a,b) => winProb[b] - winProb[a]);
    const oddsEV: Record<string, number> = {};
    ranked.forEach((code, idx) => {
      const estPos = idx + 1;
      const racePts = GP_PTS[estPos] ?? 0;
      const qualiPts = Math.max(0, 11 - estPos);
      oddsEV[code] = parseFloat((racePts + qualiPts).toFixed(1));
    });

    return {
      winProb, oddsEV,
      bookmakerCount: event.bookmakers.length,
      eventName: event.sport_title ?? event.home_team ?? "",
      available: true,
    };
  } catch { return empty; }
}

// ─── Driver & team baselines (2026 calibrated) ────────────────────────────────
const DRIVER_BASELINE: Record<string, number> = {
  ANT:32, RUS:28, NOR:26, PIA:23, LEC:22, VER:20, HAM:19, SAI:15,
  ALB:13, HAD:12, LAW:11, TSU:10, BEA:11, ALO:9, OCO:9, GAS:8, HUL:8,
  BOR:7, CAM:6, STR:7, COL:6, LIN:6, PER:4, BOT:4,
};

// ─── Vozači koji NE VOZE ovaj vikend (supstitucije, ozljede, kazne) ──────────
// Ažuriraj ručno po potrebi — EV im pada na 0 pa ih optimizer nikad ne bira,
// a transfer logika ih automatski predlaže za prodaju.
const UNAVAILABLE_DRIVERS = new Set<string>(["TSU", "OCO"]);  // TSU ne vozi; OCO izbačen iz Haasa od Brazila (mijenja ga Câmara)
const TEAM_FACTOR: Record<string, number> = {
  mercedes:1.0, mclaren:1.0, ferrari:0.98, redbull:0.95, williams:0.92,
  rb:0.88, aston:0.85, haas:0.85, audi:0.82, alpine:0.80, cadillac:0.65,
};

// ─── F1 Fantasy scoring ───────────────────────────────────────────────────────
function calcFP(pos: number|null, grid: number, fl: boolean, sprint = false): number {
  if (pos === null) return sprint ? -10 : -20;
  const GP: Record<number,number> = {1:25,2:18,3:15,4:12,5:10,6:8,7:6,8:4,9:2,10:1};
  const SP: Record<number,number> = {1:8,2:7,3:6,4:5,5:4,6:3,7:2,8:1};
  let pts = sprint ? (SP[pos]??0) : (GP[pos]??0);
  if (fl && !sprint && pos<=10) pts += 5;
  if (fl && sprint) pts += 3;
  pts += (grid-pos)>0 ? (grid-pos)*2 : (grid-pos);
  return pts;
}

// ─── Jolpica: season form ─────────────────────────────────────────────────────
interface DForm { avgPts: number; dnfRate: number; races: number }

const FORM_RACES = 5;
async function jolpica(path: string, ttl = 3600): Promise<any> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetchT(`https://api.jolpi.ca/ergast/f1/${path}`, { next: { revalidate: ttl } }, 5000);
      if (r.status === 429 && attempt === 0) { await new Promise(res => setTimeout(res, 1100)); continue; }
      return r.ok ? (await r.json())?.MRData : null;
    } catch { return null; }
  }
  return null;
}
/** Zadnjih `need` kompletnih utrka jedne sezone (2 stranice po 100 rezultata = ~9 utrka). */
async function lastRacesOf(season: number, need: number, ttl: number): Promise<any[]> {
  if (need <= 0) return [];
  const head = await jolpica(`${season}/results.json?limit=1`, ttl);
  const total = parseInt(head?.total ?? "0") || 0;
  if (!total) return [];
  const offsets = [Math.max(0, total - 200), Math.max(0, total - 100)].filter((o, i, arr) => arr.indexOf(o) === i);
  const pages = await Promise.all(offsets.map(o => jolpica(`${season}/results.json?limit=100&offset=${o}`, ttl)));
  const byRound = new Map<number, any>();
  for (const pg of pages) for (const race of pg?.RaceTable?.Races ?? []) {
    const r = parseInt(race.round);
    const prev = byRound.get(r);
    byRound.set(r, prev ? { ...race, Results: [...prev.Results, ...race.Results] } : race);
  }
  // Samo kompletne utrke (stranica može odrezati dio rezultata na rubu), najnovije prve
  return [...byRound.entries()].sort((a, b) => b[0] - a[0])
    .map(([, race]) => race).filter(race => (race.Results?.length ?? 0) >= 18).slice(0, need);
}
/** Forma = prosjek fantasy bodova iz ZADNJIH 5 odvoženih utrka.
 *  Na početku sezone (manje od 5 utrka) dopunjava se zadnjim utrkama prethodne sezone. */
async function getForm(season: number): Promise<Record<string, DForm>> {
  const s: Record<string,{total:number,races:number,dnfs:number}> = {};
  try {
    const cur = await lastRacesOf(season, FORM_RACES, 3600);
    const prev = await lastRacesOf(season - 1, FORM_RACES - cur.length, 86400);
    for (const race of [...cur, ...prev]) {
      for (const res of race?.Results ?? []) {
        const code = res.Driver?.code;
        if (!code) continue;
        const pos = (res.status==="Finished"||res.status?.startsWith("+")) ? parseInt(res.position) : null;
        const fp = calcFP(pos, parseInt(res.grid)||1, res.FastestLap?.rank==="1");
        if (!s[code]) s[code]={total:0,races:0,dnfs:0};
        s[code].total+=fp; s[code].races++;
        if (pos===null) s[code].dnfs++;
      }
    }
  } catch {}
  return Object.fromEntries(Object.entries(s).map(([c,v])=>[c,{
    races:v.races,
    avgPts: v.races>0 ? parseFloat((v.total/v.races).toFixed(1)) : 0,
    dnfRate: parseFloat((v.dnfs/Math.max(v.races,1)).toFixed(2)),
  }]));
}

// ─── Jolpica: track history ───────────────────────────────────────────────────
interface THistory { avgPts: number; dnfRate: number }

async function getTrackHistory(circuitId: string, season: number): Promise<{stats:Record<string,THistory>,avgDnfRate:number}> {
  const s: Record<string,{total:number,races:number,dnfs:number}> = {};
  let td=0, te=0;

  // Fetch all 3 seasons IN PARALLEL (was sequential — up to 18s, now ~6s max)
  const results = await Promise.all([season-3, season-2, season-1].map(async year => {
    try {
      const r = await fetchT(
        `https://api.jolpi.ca/ergast/f1/${year}/circuits/${circuitId}/results.json?limit=50`,
        { next: { revalidate: 86400 } }, 5000);
      if (!r.ok) return null;
      return (await r.json())?.MRData?.RaceTable?.Races?.[0] ?? null;
    } catch { return null; }
  }));

  for (const race of results) {
    if (!race) continue;
    for (const res of race.Results??[]) {
      const code = res.Driver?.code;
      if (!code) continue;
      const pos = (res.status==="Finished"||res.status?.startsWith("+")) ? parseInt(res.position) : null;
      const fp = calcFP(pos, parseInt(res.grid)||1, res.FastestLap?.rank==="1");
      if (!s[code]) s[code]={total:0,races:0,dnfs:0};
      s[code].total+=fp; s[code].races++;
      if (pos===null){s[code].dnfs++;td++;}
      te++;
    }
  }
  return {
    stats: Object.fromEntries(Object.entries(s).map(([c,v])=>[c,{
      avgPts:parseFloat((v.total/Math.max(v.races,1)).toFixed(1)),
      dnfRate:parseFloat((v.dnfs/Math.max(v.races,1)).toFixed(2)),
    }])),
    avgDnfRate: te>0 ? parseFloat((td/te).toFixed(2)) : 0.08,
  };
}

// ─── OpenF1: practice / qualifying for current weekend ────────────────────────
interface WeekendData {
  // Separate signals per spec §3 Korak 1
  qualiSimScores:  Record<string, number>;  // 0-1, based on fastest lap (short run)
  longRunScores:   Record<string, number>;  // 0-1, based on consistent long stints
  gridPositions:   Record<string, number>;  // if qualifying already done (latest quali, may be Sprint Quali)
  gpGridPositions: Record<string, number>;  // ONLY Grand Prix qualifying (session "Qualifying") — Final Fix input
  gpQualiDone:     boolean;
  sessionsCompleted: number;                // practice sessions seen
  expectedPractice: number;                 // 1 for sprint weekends, 3 otherwise
  sessionNames:    string[];
  noiseLevel:      "low"|"medium"|"high";  // how reliable is practice data
  available:       boolean;
}

async function getWeekendData(trackId: string, year: number, isSprint: boolean): Promise<WeekendData> {
  const expectedPractice = isSprint ? 1 : 3;
  const empty: WeekendData = {
    qualiSimScores:{}, longRunScores:{}, gridPositions:{}, gpGridPositions:{}, gpQualiDone:false,
    sessionsCompleted:0, expectedPractice, sessionNames:[], noiseLevel:"high", available:false,
  };
  try {
    const circuitNames = OPENF1_CIRCUIT[trackId] ?? [];
    if (!circuitNames.length) return empty;

    // Try each name variant until one returns sessions
    let allSessions: any[] = [];
    for (const cName of circuitNames) {
      try {
        const sessRes = await fetchT(
          `https://api.openf1.org/v1/sessions?year=${year}&circuit_short_name=${encodeURIComponent(cName)}`,
          { next: { revalidate: 300 } }, 4000);
        if (!sessRes.ok) continue;
        const data: any[] = await sessRes.json();
        if (Array.isArray(data) && data.length > 0) { allSessions = data; break; }
      } catch { continue; }
    }

    const now = new Date();
    const completed = allSessions.filter(s => new Date(s.date_end ?? s.date_start) <= now);
    const practiceCompleted = completed.filter(s =>
      s.session_name?.startsWith("Practice") || s.session_name?.startsWith("Sprint Practice"));
    const qualiCompleted = completed.filter(s =>
      s.session_name?.includes("Qualifying"));

    // ── If qualifying done: use grid positions (most accurate) ────────────────
    // But per spec: decision is usually BEFORE qualifying. Still handle this case.
    const latestQuali = qualiCompleted.sort((a,b) =>
      new Date(b.date_start).getTime() - new Date(a.date_start).getTime())[0];

    // Grand Prix qualifying only (exact name — excludes "Sprint Qualifying"/"Sprint Shootout")
    const gpQuali = qualiCompleted.find(s => s.session_name === "Qualifying");

    let gridPositions: Record<string,number> = {};
    if (latestQuali) {
      const [posRes, drRes] = await Promise.all([
        fetchT(`https://api.openf1.org/v1/position?session_key=${latestQuali.session_key}`, { next:{revalidate:300} }, 5000),
        fetchT(`https://api.openf1.org/v1/drivers?session_key=${latestQuali.session_key}`, { next:{revalidate:300} }, 5000),
      ]);
      if (posRes.ok && drRes.ok) {
        const positions: any[] = await posRes.json();
        const drs: any[] = await drRes.json();
        const num2code: Record<number,string> = {};
        for (const d of drs) if (d.name_acronym) num2code[d.driver_number] = d.name_acronym;
        const finalPos: Record<number,number> = {};
        for (const p of positions) if (p.position) finalPos[p.driver_number] = p.position;
        for (const [num, pos] of Object.entries(finalPos)) {
          const code = num2code[parseInt(num)];
          if (code) gridPositions[code] = pos;
        }
      }
    }
    // GP grid: reuse if latest quali IS the GP quali, otherwise fetch separately
    let gpGridPositions: Record<string,number> = {};
    if (gpQuali) {
      if (latestQuali && gpQuali.session_key === latestQuali.session_key) {
        gpGridPositions = { ...gridPositions };
      } else {
        try {
          const [pR, dR] = await Promise.all([
            fetchT(`https://api.openf1.org/v1/position?session_key=${gpQuali.session_key}`, { next:{revalidate:300} }, 5000),
            fetchT(`https://api.openf1.org/v1/drivers?session_key=${gpQuali.session_key}`, { next:{revalidate:300} }, 5000),
          ]);
          if (pR.ok && dR.ok) {
            const ps: any[] = await pR.json(); const ds: any[] = await dR.json();
            const n2c: Record<number,string> = {};
            for (const d of ds) if (d.name_acronym) n2c[d.driver_number] = d.name_acronym;
            for (const x of ps) if (x.position && n2c[x.driver_number]) gpGridPositions[n2c[x.driver_number]] = x.position;
          }
        } catch {}
      }
    }

    // ── Practice sessions: extract quali-sim and long-run pace ────────────────
    const qualiSimScores: Record<string,number> = {};
    const longRunScores:  Record<string,number> = {};

    // Sve odvožene trening sesije, paralelno; novija sesija vrijedi više (FP3 > FP2 > FP1)
    const recentPractice = [...practiceCompleted]
      .sort((a,b) => new Date(b.date_start).getTime() - new Date(a.date_start).getTime())
      .slice(0, 3);
    const SESSION_W = [0.5, 0.3, 0.2];
    const perSession = await Promise.all(recentPractice.map(async sess => {
      try {
        const [posRes, drRes] = await Promise.all([
          fetchT(`https://api.openf1.org/v1/position?session_key=${sess.session_key}`, { next:{revalidate:300} }, 4500),
          fetchT(`https://api.openf1.org/v1/drivers?session_key=${sess.session_key}`, { next:{revalidate:300} }, 3500),
        ]);
        if (!posRes.ok || !drRes.ok) return null;
        const positions: any[] = await posRes.json();
        const drs: any[] = await drRes.json();
        const num2code: Record<number,string> = {};
        for (const d of drs) if (d.name_acronym) num2code[d.driver_number] = d.name_acronym;
        const finalPos: Record<number,number> = {};
        for (const p of positions) if (p.position) finalPos[p.driver_number] = p.position;
        const n = Object.keys(finalPos).length || 20;
        const out: Record<string,number> = {};
        for (const [num, pos] of Object.entries(finalPos)) {
          const code = num2code[parseInt(num)];
          if (code) out[code] = (n - pos) / Math.max(n - 1, 1);   // P1 = 1.0, zadnji = 0.0
        }
        return Object.keys(out).length ? out : null;
      } catch { return null; }
    }));
    const acc: Record<string,{sum:number,w:number}> = {};
    perSession.forEach((sc, i) => {
      if (!sc) return;
      for (const [code, v] of Object.entries(sc)) {
        acc[code] ??= { sum: 0, w: 0 };
        acc[code].sum += v * SESSION_W[i]; acc[code].w += SESSION_W[i];
      }
    });
    for (const [code, a] of Object.entries(acc)) {
      const v = parseFloat((a.sum / a.w).toFixed(3));
      qualiSimScores[code] = v; longRunScores[code] = v;   // bez lap podataka: isti signal
    }

    const sessionsCompleted = practiceCompleted.length;
    // Sprint weekends have only 1 practice — a completed FP1 is "all the data there is".
    // One session is inherently noisier than three, so sprint caps at "medium".
    const hasGrid = Object.keys(gridPositions).length > 0;
    const noiseLevel: WeekendData["noiseLevel"] =
      hasGrid ? "low" :
      sessionsCompleted >= expectedPractice ? (isSprint ? "medium" : "low") :
      sessionsCompleted >= 2 ? "medium" : "high";

    return {
      qualiSimScores, longRunScores, gridPositions,
      gpGridPositions, gpQualiDone: Object.keys(gpGridPositions).length >= 15,
      sessionsCompleted, expectedPractice,
      sessionNames: completed.map(s => s.session_name),
      noiseLevel,
      available: sessionsCompleted > 0 || hasGrid,
    };
  } catch { return empty; }
}

// ─── EV calculation per spec §3 Korak 1 ─────────────────────────────────────
/**
 * Projected EV following the spec pipeline:
 *   EV = quali_component + race_component + overtake_upside − risk_penalty ± confidence_adj
 *
 * Since decision is before qualifying, "positions" are estimated from practice.
 */
function calcEV(
  code: string,
  team: string,
  form: Record<string, DForm>,
  trackHist: Record<string, THistory>,
  weekend: WeekendData,
  trackId: string,
  isSprint: boolean,
  odds: OddsData
): { ev: number; confidence: "HIGH"|"MEDIUM"|"LOW"; components: Record<string,number> } {

  // Driver not racing this weekend → EV 0, never selected, flagged for sale
  if (UNAVAILABLE_DRIVERS.has(code)) {
    return { ev: 0, confidence: "HIGH", components: { unavailable: 1 } };
  }

  const baseline = (DRIVER_BASELINE[code] ?? 8) * (TEAM_FACTOR[team] ?? 0.85);
  const f = form[code]?.avgPts;
  const t = trackHist[code]?.avgPts;
  const dnfRate2026 = form[code]?.dnfRate ?? 0.08;
  const trackIncident = TRACK_INCIDENT_RISK[trackId] ?? 0.05;
  const overtakingFactor = TRACK_OVERTAKING[trackId] ?? 0.45;

  // ── Confidence: how much do we trust practice data? (spec §3 Korak 1, §5) ──
  const { noiseLevel, sessionsCompleted } = weekend;
  // Težina treninga: sva 3 treninga (ili poznata startna mreža) = 40%, 2 = 25%, 1 = 12%
  const practiceWeight =
    noiseLevel === "low" ? 0.40 :
    noiseLevel === "medium" ? 0.25 : 0.12;
  const historyWeight = 1 - practiceWeight;

  // ── Base EV from form + track history (always available) ─────────────────
  let baseEV: number;
  if (f !== undefined && t !== undefined) {
    const fAdj = f < 0 ? f * (1 - dnfRate2026 * 0.6) + baseline * (dnfRate2026 * 0.6) : f;
    baseEV = fAdj * 0.55 + t * 0.35 + baseline * 0.10;
  } else if (f !== undefined) {
    const fAdj = f < 0 ? f * (1 - dnfRate2026 * 0.6) + baseline * (dnfRate2026 * 0.6) : f;
    baseEV = fAdj * 0.80 + baseline * 0.20;
  } else if (t !== undefined) {
    baseEV = t * 0.70 + baseline * 0.30;
  } else {
    baseEV = baseline;
  }

  // ── Betting odds blend (market-implied expectations) ─────────────────────
  // Odds aggregate all public information — strongest single predictor.
  // Blend 35% odds / 65% our model when available.
  const oddsEV = odds.available ? odds.oddsEV[code] : undefined;
  if (oddsEV !== undefined) {
    baseEV = baseEV * 0.65 + oddsEV * 0.35;
  }

  // ── Quali component: quali-sim pace predicts qualifying position ──────────
  // Qualifying adds up to +10 pts (P1) down to +1 (P10); estimate from pace
  let qualiComponent = 0;
  const qScore = weekend.gridPositions[code]
    ? (1 - (weekend.gridPositions[code] - 1) / 19) // use real grid if known
    : weekend.qualiSimScores[code];

  if (qScore !== undefined) {
    // Estimated grid position from pace score (1.0 = P1 estimate, 0.0 = P20)
    const estimatedGrid = Math.round(1 + (1 - qScore) * 19);
    qualiComponent = Math.max(0, 11 - estimatedGrid); // P1=10, P10=1, P11+=0
  }

  // ── Race component: long-run pace predicts race position ──────────────────
  let raceComponent = 0;
  const lScore = weekend.longRunScores[code];
  if (lScore !== undefined) {
    // Long run score influences expected race position
    // 1.0 = P1-3 likely, 0.0 = P15+ likely
    raceComponent = lScore * 8; // max +8 pts bonus for best long-run pace
  }

  // ── Overtake upside: bonus if good long run but suspected low grid ────────
  // Drivers who qualify poorly but have great race pace on high-OT tracks gain pts via overtakes
  let overtakeUpside = 0;
  if (lScore !== undefined && qScore !== undefined) {
    const gridVsRacePaceDelta = lScore - qScore; // positive = better race than quali
    if (gridVsRacePaceDelta > 0.1 && overtakingFactor > 0.5) {
      overtakeUpside = gridVsRacePaceDelta * overtakingFactor * 6;
    }
  }

  // ── Risk penalty (spec: risk is equal to points) ─────────────────────────
  const effectiveDNFRate = dnfRate2026 * (1 + trackIncident);
  const riskPenalty = effectiveDNFRate * (isSprint ? 10 : 20) * 0.6; // expected loss

  // ── Confidence adjustment (spec §3 Korak 1) ──────────────────────────────
  // When practice is noisy, shift weight toward form + track history
  // When only FP1 available, reduce overall EV confidence
  const hasPracticeSignal = qScore !== undefined || lScore !== undefined;
  const confidenceAdj = hasPracticeSignal
    ? (noiseLevel === "high" ? -1.0 : 0) // penalise single-session noise
    : 0;

  // ── Combine ───────────────────────────────────────────────────────────────
  // Trening se pretvara u bodove na istoj skali kao forma i kvote (P1 ≈ 35, P10 ≈ 2),
  // pa P1 u treninzima stvarno pomiče vozača — prije je donosio najviše ~+3 boda.
  let practiceEV = 0;
  if (hasPracticeSignal) {
    const GP: Record<number,number> = {1:25,2:18,3:15,4:12,5:10,6:8,7:6,8:4,9:2,10:1};
    const qPos = Math.round(1 + (1 - (qScore ?? lScore!)) * 19);
    const rPos = Math.round(1 + (1 - (lScore ?? qScore!)) * 19);
    practiceEV = (GP[rPos] ?? 0) + Math.max(0, 11 - qPos) + overtakeUpside;
  }
  const ev = (hasPracticeSignal ? baseEV * historyWeight + practiceEV * practiceWeight : baseEV)
    - riskPenalty
    + confidenceAdj;

  const floor = baseline * 0.30;
  const finalEV = parseFloat(Math.max(floor, ev).toFixed(2));

  // Confidence level for display
  const confidence: "HIGH"|"MEDIUM"|"LOW" =
    Object.keys(weekend.gridPositions).length > 0 ? "HIGH" :
    sessionsCompleted >= 2 ? "MEDIUM" : "LOW";

  return {
    ev: finalEV,
    confidence,
    components: {
      baseEV: parseFloat(baseEV.toFixed(1)),
      oddsEV: oddsEV !== undefined ? oddsEV : -1,
      qualiComponent: parseFloat(qualiComponent.toFixed(1)),
      raceComponent: parseFloat(raceComponent.toFixed(1)),
      overtakeUpside: parseFloat(overtakeUpside.toFixed(1)),
      riskPenalty: parseFloat(riskPenalty.toFixed(1)),
      practiceWeight,
    },
  };
}

// ─── Fresh team optimizer ─────────────────────────────────────────────────────
// ─── Fresh team optimizer — per spec §3 ──────────────────────────────────────
/**
 * Exhaustive combinatorial search (spec §3 Korak 2 & §7):
 *
 *   team_EV = Σ EV(svih 7 asseta) + EV(boost_vozač)   ← boost vozač se broji duplo
 *
 * Primary:   maximise team_EV
 * Tie-break: minimise remaining budget  (spec §4 — potrošnja je sekundarni cilj)
 *
 * Filters applied BEFORE search:
 *   - Avoid list: dnfRate > 0.30 AND avgPts < 0  (loša forma + visok DNF rizik)
 *   - DNF cap: at most 1 high-risk driver per team  (spec §3 Korak 5)
 *
 * ~1.4M iterations, < 100ms in Node.js — exhaustive, not greedy.
 */
interface FreshResult {
  drivers: string[];
  constructors: string[];
  boostDriver: string;
  totalCost: number;
  remainingBudget: number;
  totalEV: number;       // includes boost bonus
  baseEV: number;        // without boost (sum of 7)
  avoidList: {code:string; price:number; ev:number; reason:string}[];
  archetype: "stars_and_scrubs" | "balanced";
  considered: number;
}

const CONSTRUCTOR_TIER: Record<string,number> = {
  mercedes:1, mclaren:1, ferrari:1,   // Tier A
  redbull:2, williams:2,              // Tier B
  rb:3, aston:3, haas:3, audi:3, alpine:3, cadillac:3,  // Tier C
};

const HIGH_DNF_THRESHOLD = 0.25;  // >25% DNF rate = high risk
const AVOID_DNF_THRESHOLD = 0.30; // >30% + negative pts = on avoid list

function freshOptimize(
  allDrivers: {code:string; price:number; ev:number; dnfRate:number; avgPts:number}[],
  allConstrs: {id:string; price:number; ev:number}[],
  budget: number
): FreshResult {

  // ── Build avoid list (informational only — NOT a hard filter) ───────────
  // Per spec: "osim ako su u optimalnom rješenju zbog visokog EV-a"
  // → avoid list is shown to the user, optimizer runs on ALL drivers
  const avoidList: FreshResult["avoidList"] = [];
  for (const d of allDrivers) {
    // Only flag truly unreliable drivers (>50% DNF AND deeply negative avg)
    if (d.dnfRate > 0.50 && d.avgPts < -8) {
      avoidList.push({ code:d.code, price:d.price, ev:d.ev,
        reason:`DNF rizik ${Math.round(d.dnfRate*100)}% + loša forma (avg ${d.avgPts.toFixed(1)}pts)` });
    }
  }

  // Optimizer runs on ALL drivers — avoid list is just shown to user
  const drivers = allDrivers;
  const constrs  = allConstrs;

  // Sort by EV/price ratio for pruning (doesn't affect correctness — only speed)
  const sd = [...drivers].sort((a,b) => (b.ev/b.price) - (a.ev/a.price));
  const sc = [...constrs].sort((a,b) => (b.ev/b.price) - (a.ev/a.price));
  const n=sd.length, m=sc.length;

  // Cheapest 2 constructors by PRICE (for budget pruning — NOT by EV/price ratio!)
  // sc is sorted by EV/price so sc.slice(-2) gives WORST ratio, not cheapest price
  const minC2 = [...constrs].sort((a,b)=>a.price-b.price).slice(0,2).reduce((s,c)=>s+c.price,0);

  let bestTeamEV   = -Infinity;
  let bestRemaining = Infinity;   // tie-break: lower = better (spent more)
  let bestD: string[]  = [];
  let bestC: string[]  = [];
  let bestCost         = 0;
  let bestBoost        = "";
  let considered       = 0;

  for(let i=0;i<n-4;i++){
  for(let j=i+1;j<n-3;j++){
  for(let k=j+1;k<n-2;k++){
  for(let l=k+1;l<n-1;l++){
  for(let p=l+1;p<n;p++){
    const dc = sd[i].price+sd[j].price+sd[k].price+sd[l].price+sd[p].price;
    if(dc > budget - minC2) continue;

    // NOTE: DNF cap removed — DNF risk is already subtracted in EV formula
    // Hard cap with 2026 data (60-100% DNF rates early season) kills all combos
    const driverEVs = [sd[i].ev, sd[j].ev, sd[k].ev, sd[l].ev, sd[p].ev];
    const sumDriverEV = driverEVs.reduce((s,e)=>s+e, 0);
    // Boost goes to driver with highest EV (spec §3 Korak 3)
    const boostEV = Math.max(...driverEVs);
    const boostIdx = driverEVs.indexOf(boostEV);
    const boostCode = [sd[i].code,sd[j].code,sd[k].code,sd[l].code,sd[p].code][boostIdx];

    for(let a=0;a<m-1;a++){
    for(let b=a+1;b<m;b++){
      const tc = dc + sc[a].price + sc[b].price;
      if(tc > budget) continue;
      considered++;

      const sumConstrEV = sc[a].ev + sc[b].ev;
      // team_EV includes boost bonus (spec §3 Korak 3):
      // boost driver counted twice = base sum + boostEV
      const teamEV = sumDriverEV + sumConstrEV + boostEV;
      const remaining = budget - tc;

      // Primary: max teamEV; tie-break: min remaining (spec §4)
      const betterEV   = teamEV > bestTeamEV + 0.05;
      const tieBreak   = Math.abs(teamEV - bestTeamEV) <= 0.05 && remaining < bestRemaining;

      if(betterEV || tieBreak){
        bestTeamEV  = teamEV;
        bestRemaining = remaining;
        bestD       = [sd[i].code,sd[j].code,sd[k].code,sd[l].code,sd[p].code];
        bestC       = [sc[a].id, sc[b].id];
        bestCost    = tc;
        bestBoost   = boostCode;
      }
    }}
  }}}}}

  // Detect archetype (spec §6)
  const tierAConstrs = bestC.filter(id => (CONSTRUCTOR_TIER[id]??3) === 1).length;
  const archetype: FreshResult["archetype"] =
    tierAConstrs >= 2 ? "stars_and_scrubs" : "balanced";

  // Fallback if no valid team found (should not happen with proper prices)
  // Per spec: maximise EV, tie-break on minimum remaining budget
  if (bestD.length < 5) {
    // Greedy fallback: sort all by EV desc, pick as many as fit in budget
    // Fallback: try constructor pairs cheapest-first, fill drivers by EV desc
    const sortedCbyPrice = [...allConstrs].sort((a,b) => a.price - b.price);
    const sortedDbyEV    = [...allDrivers].sort((a,b) => b.ev - a.ev);
    outer:
    for (let ca = 0; ca < sortedCbyPrice.length - 1; ca++) {
      for (let cb = ca + 1; cb < sortedCbyPrice.length; cb++) {
        const cCost = sortedCbyPrice[ca].price + sortedCbyPrice[cb].price;
        const dBudget = budget - cCost;
        const picked: typeof allDrivers = [];
        let rem = dBudget;
        for (const d of sortedDbyEV) {
          if (picked.length >= 5) break;
          if (d.price <= rem) { picked.push(d); rem -= d.price; }
        }
        if (picked.length === 5) {
          bestD = picked.map(d => d.code);
          bestC = [sortedCbyPrice[ca].id, sortedCbyPrice[cb].id];
          bestCost = cCost + dBudget - rem;
          const boostEV = Math.max(...picked.map(d => d.ev));
          bestTeamEV = picked.reduce((s,d)=>s+d.ev,0) +
            sortedCbyPrice[ca].ev + sortedCbyPrice[cb].ev + boostEV;
          bestBoost = picked.find(d => d.ev === boostEV)?.code ?? picked[0].code;
          bestRemaining = budget - bestCost;
          break outer;
        }
      }
    }
  }

  return {
    drivers: bestD,
    constructors: bestC,
    boostDriver: bestBoost,
    totalCost: parseFloat(bestCost.toFixed(1)),
    remainingBudget: parseFloat((budget - bestCost).toFixed(1)),
    totalEV: parseFloat(bestTeamEV.toFixed(1)),
    baseEV: parseFloat((bestTeamEV - (allDrivers.find(d=>d.code===bestBoost)?.ev??0)).toFixed(1)),
    avoidList,
    archetype,
    considered,
  };
}

// ─── Transfer optimizer following spec pipeline (steps 0-5) ──────────────────
interface TransferResult {
  transfers: any[];
  recommendedBoost: string;
  boostChanged: boolean;
  weakLinks: { code: string; type: "hard_out"|"sell_before_drop"; reason: string }[];
  noTransferScore: number;
  totalNetGain: number;
  considered: number;
  sessionsWarning: string | null;
}

function pipelineOptimize(
  currentDrivers: string[],
  currentConstructors: string[],
  currentBoost: string,
  allDriverData: Record<string,any>,
  constructorData: Record<string,any>,
  evMap: Record<string,{ev:number, confidence:"HIGH"|"MEDIUM"|"LOW"}>,
  remainingBudget: number,
  freeTransfers: number,
  weekend: WeekendData
): TransferResult {

  const noTransferScore = parseFloat(
    [...currentDrivers,...currentConstructors]
      .reduce((s,c)=>s+(evMap[c]?.ev??0), 0).toFixed(1));

  // ── Step 0: Classify levers ───────────────────────────────────────────────
  // Boost = free lever, handle independently
  // Transfers = budget+count constrained

  // ── Step 2: Boost allocation (always optimize, free) ─────────────────────
  const driverEVs = currentDrivers.map(id => ({
    id, ev: evMap[id]?.ev ?? 0, conf: evMap[id]?.confidence ?? "LOW"
  }));
  // Prefer HIGH confidence + high EV; slight floor preference (avoid pure ceiling picks)
  const boostScored = driverEVs.sort((a,b) => {
    const confBonus = (x: string) => x==="HIGH" ? 1.5 : x==="MEDIUM" ? 0.8 : 0;
    return (b.ev + confBonus(b.conf)) - (a.ev + confBonus(a.conf));
  });
  const recommendedBoost = boostScored[0]?.id ?? currentBoost;
  const boostChanged = recommendedBoost !== currentBoost;

  // ── Step 3: Identify weak links ───────────────────────────────────────────
  const weakLinks: TransferResult["weakLinks"] = [];
  for (const id of currentDrivers) {
    const ev = evMap[id]?.ev ?? 0;
    const qSim = weekend.qualiSimScores[id];
    const lRun = weekend.longRunScores[id];
    const dnfRate = 0.15; // approx for classification
    const price = allDriverData[id]?.price ?? 0;
    const baseline = (DRIVER_BASELINE[id] ?? 8) * (TEAM_FACTOR[allDriverData[id]?.team ?? ""] ?? 0.85);

    const poorPractice = (qSim !== undefined && qSim < 0.25) || (lRun !== undefined && lRun < 0.25);
    const highDNF = (evMap[id] as any)?.components?.riskPenalty > 3;
    const expensiveAndSlow = price > 12 && ev < baseline * 0.7;

    if (poorPractice && highDNF) {
      weakLinks.push({ code: id, type: "hard_out",
        reason: `Slab u treninzima (${qSim?.toFixed(2)??'n/a'}) + visok DNF rizik` });
    } else if (expensiveAndSlow && poorPractice) {
      weakLinks.push({ code: id, type: "sell_before_drop",
        reason: `Skup ($${price}M) + slab tempo u treninzima → rizik pada cijene` });
    }
  }

  // ── Step 4 & 5: Transfer optimization ────────────────────────────────────
  interface Swap {
    out:string; in:string; outPrice:number; inPrice:number;
    delta:number; deltaEV:number; isConstructor:boolean;
    outConf:"HIGH"|"MEDIUM"|"LOW"; inConf:"HIGH"|"MEDIUM"|"LOW";
  }

  const candidates: Swap[] = [];
  const penalty = (n: number) => Math.max(0, n - freeTransfers) * 10;

  // Build candidate driver swaps
  for (const out of currentDrivers) {
    const outPrice = allDriverData[out]?.price ?? 0;
    const outEV = evMap[out]?.ev ?? 0;
    // "Don't touch winners" (spec §1 pt.7): skip if very high EV
    if (outEV > 20 && (evMap[out]?.confidence ?? "LOW") !== "LOW") continue;

    for (const [code,d] of Object.entries(allDriverData as Record<string,any>)) {
      if (currentDrivers.includes(code)) continue;
      const inPrice = (d as any).price as number;
      const inEV = evMap[code]?.ev ?? 0;
      const deltaEV = inEV - outEV;
      if (deltaEV <= 0.5) continue; // no meaningful gain
      const delta = inPrice - outPrice;
      if (delta > remainingBudget + 0.05) continue; // budget check
      candidates.push({
        out, in:code, outPrice, inPrice, delta, deltaEV,
        isConstructor:false,
        outConf: evMap[out]?.confidence ?? "LOW",
        inConf: evMap[code]?.confidence ?? "LOW",
      });
    }
  }

  // Build candidate constructor swaps
  for (const out of currentConstructors) {
    const outPrice = constructorData[out]?.price ?? 0;
    const outEV = evMap[out]?.ev ?? 0;
    if (outEV > 45) continue; // don't touch dominant constructors

    for (const [id,c] of Object.entries(constructorData as Record<string,any>)) {
      if (currentConstructors.includes(id)) continue;
      const inPrice = (c as any).price as number;
      const inEV = evMap[id]?.ev ?? 0;
      const deltaEV = inEV - outEV;
      if (deltaEV <= 0.5) continue;
      const delta = inPrice - outPrice;
      if (delta > remainingBudget + 0.05) continue;
      candidates.push({
        out, in:id, outPrice, inPrice, delta, deltaEV,
        isConstructor:true,
        outConf: evMap[out]?.confidence ?? "LOW",
        inConf: evMap[id]?.confidence ?? "LOW",
      });
    }
  }

  // Prioritize: weak links first, then best ΔEV
  candidates.sort((a,b) => {
    const aIsWeak = weakLinks.some(w=>w.code===a.out) ? 2 : 0;
    const bIsWeak = weakLinks.some(w=>w.code===b.out) ? 2 : 0;
    return (b.deltaEV + bIsWeak) - (a.deltaEV + aIsWeak);
  });

  const top = candidates.slice(0, 30);
  const n = top.length;
  let bestSwaps: Swap[] = [], bestNet = 0, considered = 0;

  const noOverlap = (swaps: Swap[]) => {
    const outs=swaps.map(s=>s.out), ins=swaps.map(s=>s.in);
    return new Set(outs).size===outs.length && new Set(ins).size===ins.length &&
      !outs.some(o=>ins.includes(o));
  };
  const checkBudget = (swaps: Swap[], budget: number) => {
    let b = budget;
    for (const s of [...swaps].sort((a,b)=>a.delta-b.delta)) {
      b = parseFloat((b - s.delta).toFixed(2));
      if (b < -0.05) return null;
    }
    return b;
  };

  // Step 4: free transfers
  for (let i=0;i<n;i++){
    considered++;
    if (checkBudget([top[i]],remainingBudget)===null) continue;
    const net = top[i].deltaEV - penalty(1);
    if (net > bestNet){bestNet=net; bestSwaps=[top[i]];}
  }
  for(let i=0;i<n-1;i++){for(let j=i+1;j<n;j++){
    considered++;
    const pair=[top[i],top[j]];
    if(!noOverlap(pair)) continue;
    if(checkBudget(pair,remainingBudget)===null) continue;
    const net=top[i].deltaEV+top[j].deltaEV-penalty(2);
    if(net>bestNet){bestNet=net;bestSwaps=pair;}
  }}

  // Step 5: paid transfers — only if ΔEV > penalty (10), apply stricter threshold
  // when practice noise is high (spec §5, §3 Korak 5)
  const paidThreshold = weekend.noiseLevel === "high" ? 14 :
                        weekend.noiseLevel === "medium" ? 12 : 10;

  for(let i=0;i<n-2;i++){for(let j=i+1;j<n-1;j++){for(let k=j+1;k<n;k++){
    considered++;
    const triple=[top[i],top[j],top[k]];
    if(!noOverlap(triple)) continue;
    if(checkBudget(triple,remainingBudget)===null) continue;
    const gross=top[i].deltaEV+top[j].deltaEV+top[k].deltaEV;
    const pen=penalty(3);
    const net=gross-pen;
    // At least one paid transfer — apply stricter threshold
    if(3>freeTransfers && (gross/3)<paidThreshold) continue;
    if(net>bestNet){bestNet=net;bestSwaps=triple;}
  }}}

  // Format output
  const ordered=[...bestSwaps].sort((a,b)=>a.delta-b.delta);
  let budget=remainingBudget;
  const transfers=ordered.map((s,i)=>{
    budget=parseFloat((budget-s.delta).toFixed(2));
    const isFree=i<freeTransfers, pen=isFree?0:10;
    const isWeakLink = weakLinks.find(w=>w.code===s.out);
    return {
      out:s.out, in:s.in,
      transferNumber:i+1, isFree, penaltyCost:pen,
      deltaEV:parseFloat(s.deltaEV.toFixed(1)),
      netGain:parseFloat((s.deltaEV-pen).toFixed(1)),
      budgetDelta:parseFloat((-s.delta).toFixed(1)),
      budgetAfterTransfer:budget,
      feasible:true, isConstructor:s.isConstructor,
      inConfidence: s.inConf,
      outReason: isWeakLink?.reason ?? null,
      weakLinkType: isWeakLink?.type ?? null,
    };
  });

  // Sessions warning: distinguish "data unavailable" from "sessions genuinely remaining".
  // Without this, a track OpenF1 doesn't cover shows "3 sessions remaining" forever.
  const expected = weekend.expectedPractice ?? 3;
  const remainingSessions = Math.max(0, expected - weekend.sessionsCompleted);
  const sessionsWarning = !weekend.available
    ? `Trening podaci nedostupni za ovu stazu (OpenF1) — procjena se temelji na kvotama, formi i historiji. ` +
      `Broj odvoženih treninga nije poznat.`
    : remainingSessions > 0
      ? `Preostaje ${remainingSessions} trening ${remainingSessions===1?"sesija":"sesije"} prije qualifyinga — ` +
        `procjene su ${weekend.noiseLevel==="high"?"niske":"srednje"} pouzdanosti. ` +
        `Potvrdi prijedlog nakon zadnjeg treninga.`
      : (expected === 1 && Object.keys(weekend.gridPositions).length === 0)
        ? `Sprint vikend — jedini trening (FP1) je odvožen i uključen u procjenu. ` +
          `Točnost raste nakon Sprint Qualifyinga.`
        : null;

  return {
    transfers, recommendedBoost, boostChanged, weakLinks,
    noTransferScore, totalNetGain: parseFloat(bestNet.toFixed(1)),
    considered, sessionsWarning,
  };
}

// ─── Chip scorer ──────────────────────────────────────────────────────────────
const CHIP_ICONS: Record<string,string> = {
  wildcard:"🃏",limitless:"♾️",no_negative:"🛡️",extra_drs:"🚀",autopilot:"🤖",final_fix:"🔧"
};
interface ChipScore{chip:string;icon:string;score:number;label:"PREPORUČENO"|"DOBRO"|"SAČUVAJ";reason:string}

// ─── FINAL FIX (nakon kvalifikacija za Grand Prix) ───────────────────────────
// Pravila (F1 Fantasy): jedna zamjena VOZAČA između GP kvalifikacija i utrke;
// ne troši free transfer; izbačeni vozač ZADRŽAVA već osvojene bodove (quali + sprint);
// boost se ne smije prebaciti na drugog vozača koji je već u timu.
// Pretpostavka: ako izbaciš boost vozača, novi vozač preuzima 2× (boost prati slot).
// Zato se uspoređuju SAMO bodovi preostale utrke (GP), a ne cijeli vikend.

const GP_PTS_FF: Record<number, number> = {1:25,2:18,3:15,4:12,5:10,6:8,7:6,8:4,9:2,10:1};
const FF_MIN_GAIN_RECOMMEND = 10;  // pts — ispod toga chip nije vrijedan trošenja
const FF_MIN_GAIN_CONSIDER  = 5;

interface FinalFixSwap {
  out: string; in: string; outGrid: number; inGrid: number;
  outRaceEV: number; inRaceEV: number; boostSlot: boolean;
  gain: number; budgetAfter: number;
}
interface FinalFixResult {
  available: boolean; reason: string;
  best: FinalFixSwap | null; alternatives: FinalFixSwap[];
  recommendation: "use" | "consider" | "save";
  raceEV: Record<string, number>;
}

/** Očekivani bodovi SAMO iz Grand Prixa, uz poznatu startnu poziciju. */
function raceOnlyEV(grid: number, paceRank: number, overtaking: number, dnfRate: number): number {
  // Koliko se brzi bolid može probiti / spori pasti prema "pravom" tempu ovisi o stazi
  const pull = 0.25 + 0.55 * Math.max(0, Math.min(1, overtaking));
  const finish = Math.max(1, Math.min(22, grid + (paceRank - grid) * pull));
  const f = Math.round(finish);
  const positionPts = GP_PTS_FF[f] ?? 0;
  const gained = grid - finish;                         // +1/−1 po poziciji
  const overtakeBonus = Math.max(0, gained) * 0.5;      // dio pretjecanja koji se boduje dodatno
  const dnfPenalty = Math.min(0.6, dnfRate) * 20;       // −20 za DNF × vjerojatnost
  return parseFloat((positionPts + gained + overtakeBonus - dnfPenalty).toFixed(1));
}

function finalFixAnalysis(
  teamDrivers: string[], boost: string,
  grid: Record<string, number>,
  evMap: Record<string, { ev: number }>,
  allDriverData: Record<string, any>,
  remainingBudget: number,
  overtaking: number,
  dnfRates: Record<string, number>,
): FinalFixResult {
  const empty = (reason: string): FinalFixResult =>
    ({ available: false, reason, best: null, alternatives: [], recommendation: "save", raceEV: {} });
  if (Object.keys(grid).length < 15)
    return empty("Startna mreža za Grand Prix još nije dostupna (OpenF1) — pokreni ponovno nakon kvalifikacija.");

  // Tempo rang iz cjelovikendnog EV-a (forma + staza + kvote + treninzi)
  const active = Object.keys(allDriverData).filter(c => !UNAVAILABLE_DRIVERS.has(c) && grid[c]);
  const paceOrder = [...active].sort((a, b) => (evMap[b]?.ev ?? 0) - (evMap[a]?.ev ?? 0));
  const paceRank: Record<string, number> = {};
  paceOrder.forEach((c, i) => (paceRank[c] = i + 1));

  const raceEV: Record<string, number> = {};
  for (const c of Object.keys(allDriverData)) {
    raceEV[c] = UNAVAILABLE_DRIVERS.has(c) || !grid[c] ? 0
      : raceOnlyEV(grid[c], paceRank[c] ?? 20, overtaking, dnfRates[c] ?? 0.08);
  }

  const swaps: FinalFixSwap[] = [];
  for (const out of teamDrivers) {
    const outPrice = allDriverData[out]?.price ?? 0;
    const mult = out === boost ? 2 : 1;
    for (const inn of active) {
      if (teamDrivers.includes(inn)) continue;
      const inPrice = allDriverData[inn]?.price ?? 99;
      const budgetAfter = remainingBudget + outPrice - inPrice;
      if (budgetAfter < -0.001) continue;
      const gain = (raceEV[inn] - raceEV[out]) * mult;
      swaps.push({ out, in: inn, outGrid: grid[out] ?? 0, inGrid: grid[inn],
        outRaceEV: raceEV[out], inRaceEV: raceEV[inn], boostSlot: mult === 2,
        gain: parseFloat(gain.toFixed(1)), budgetAfter: parseFloat(budgetAfter.toFixed(1)) });
    }
  }
  swaps.sort((a, b) => b.gain - a.gain || a.budgetAfter - b.budgetAfter);
  const best = swaps[0] && swaps[0].gain > 0 ? swaps[0] : null;
  const recommendation = !best ? "save"
    : best.gain >= FF_MIN_GAIN_RECOMMEND ? "use"
    : best.gain >= FF_MIN_GAIN_CONSIDER ? "consider" : "save";
  // Alternative: najbolja zamjena za svaki drugi izlazni slot (raznolikost)
  const seen = new Set(best ? [best.out] : []);
  const alternatives = swaps.filter(s => s.gain > 0 && !seen.has(s.out) && (seen.add(s.out), true)).slice(0, 3);

  const reason = !best
    ? "Nijedna zamjena unutar budžeta ne donosi više bodova u utrci — sačuvaj Final Fix."
    : `${best.out} (start P${best.outGrid || "?"}) → ${best.in} (start P${best.inGrid}): ` +
      `+${best.gain} pts u utrci${best.boostSlot ? " (boost slot, 2×)" : ""}.`;
  return { available: true, reason, best, alternatives, recommendation, raceEV };
}

// ─── Kraj sezone: plan potrošnje chipova ─────────────────────────────────────
// Pravilo igre: najviše JEDAN chip po vikendu. Kad je chipova ≥ preostalih utrka,
// čuvanje nema smisla — chip koji se ne potroši propada. Raspoređujemo chipove na
// preostale utrke tako da zbroj ocjena bude maksimalan (iscrpno, mali prostor).
interface EndgamePlan { active: boolean; racesLeft: number; plan: Record<string,string>; wasted: string[] }

function planEndgameChips(
  base: ChipScore[], current: { id: string; name: string },
  laterTracks: { id: string; name: string; date: string }[],
  scoreAt: (trackId: string) => ChipScore[], postQuali: boolean,
): { scores: ChipScore[]; plan: EndgamePlan } {
  const races = [current, ...laterTracks];
  const chips = base.map(c => c.chip);
  const plan: EndgamePlan = { active: false, racesLeft: races.length, plan: {}, wasted: [] };
  if (!chips.length || chips.length < races.length) return { scores: base, plan };
  plan.active = true;

  // Ocjena chipa po utrci; Final Fix prije kvalifikacija vrijedi umjereno (besplatna zamjena)
  const val = (chip: string, ri: number): number => {
    const list = ri === 0 ? base : scoreAt(races[ri].id);
    let v = list.find(c => c.chip === chip)?.score ?? 0;
    if (chip === "final_fix" && !(ri === 0 && postQuali)) v = Math.max(v, 60);
    return v;
  };
  let best = -1, bestAssign: (string|null)[] = [];
  const rec = (ri: number, used: Set<string>, acc: (string|null)[], sum: number) => {
    if (ri === races.length) { if (sum > best) { best = sum; bestAssign = [...acc]; } return; }
    for (const c of chips) if (!used.has(c)) {
      used.add(c); acc.push(c); rec(ri+1, used, acc, sum + val(c, ri)); acc.pop(); used.delete(c);
    }
  };
  rec(0, new Set(), [], 0);

  bestAssign.forEach((c, ri) => { if (c) plan.plan[c] = races[ri].name; });
  plan.wasted = chips.filter(c => !(c in plan.plan));
  const nChips = (n: number) => `${n} ${n===1?"chip":n<5?"chipa":"chipova"}`;
  const WHAT: Record<string,string> = {
    limitless: "Limitless: neograničen budžet i transferi samo za ovu utrku — složi najjači mogući tim.",
    wildcard: "Wildcard: neograničeni besplatni transferi, tim ostaje i za sljedeću utrku.",
    no_negative: "No Negative: negativni bodovi vozača/konstruktora računaju se kao 0.",
    extra_drs: "Extra DRS: 3× bodovi za odabranog vozača.",
    autopilot: "Autopilot: 2× boost automatski ide vozaču s najviše bodova.",
    final_fix: "Final Fix: jedna besplatna zamjena vozača nakon kvalifikacija.",
  };
  const planTxt = races.map((r, ri) => `${r.name}: ${bestAssign[ri]?.replace("_"," ") ?? "—"}`).join(" · ");
  const nowChip = bestAssign[0];

  const scores = base.map(cs => {
    if (cs.chip === nowChip) {
      const extra = cs.chip === "final_fix" && !postQuali
        ? " Aktivira se NAKON kvalifikacija — tad pokreni app s opcijom \"Kvalifikacije završene\"." : "";
      return { ...cs, score: Math.max(cs.score, 92), label: "PREPORUČENO" as const,
        reason: `Kraj sezone: ${races.length} ${races.length===1?"utrka":"utrke"}, ${nChips(chips.length)} — `+
          `neiskorišteni chip propada. Plan: ${planTxt}. ${WHAT[cs.chip] ?? ""}${extra}` };
    }
    if (cs.chip in plan.plan)
      return { ...cs, score: Math.min(cs.score, 60), label: "SAČUVAJ" as const,
        reason: `Planiran za ${plan.plan[cs.chip]} (jedan chip po vikendu). ${WHAT[cs.chip] ?? ""}` };
    return { ...cs, score: Math.min(cs.score, 15), label: "SAČUVAJ" as const,
      reason: `Ne stane u plan — više chipova nego utrka (jedan chip po vikendu), ovaj će ostati neiskorišten.` };
  }).sort((a, b) => b.score - a.score);
  return { scores, plan };
}

function scoreChips(chips:string[],track:{isSprint:boolean;circuitType:string;round:number;id?:string},
  totalRounds:number,avgDnfRate:number,pred:number,isNewTrack:boolean=false,
  ff:FinalFixResult|null=null,postQuali:boolean=false,limGain:number|null=null):ChipScore[]{
  // New track (no Jolpica history): risk is UNKNOWN, not low.
  // Default avgDnfRate (0.08) would understate it — assume elevated risk instead.
  const effDnf = isNewTrack ? Math.max(avgDnfRate, 0.18) : avgDnfRate;
  const trackRisk = TRACK_INCIDENT_RISK[track.id ?? ""] ?? 0;
  return chips.map(chip=>{
    let score=0,reason="";
    switch(chip){
      case"limitless":
        if (limGain !== null) {
          // Stvarni dobitak: najbolji tim bez ograničenja budžeta vs tvoj trenutni tim
          score = Math.max(10, Math.min(98, Math.round(25 + limGain * 1.2)));
          reason = limGain >= 15
            ? `Limitless tim donosi ≈ +${limGain.toFixed(0)} bodova više nego tvoj tim s preporučenim transferima.`
            : `Limitless donosi samo ≈ +${limGain.toFixed(0)} bodova više nego tvoj tim s preporučenim transferima — ne isplati se trošiti ga ovdje.`;
          break;
        }
        score=Math.round(pred*55+(track.isSprint?30:5)-(isNewTrack?15:0));
        reason=isNewTrack?"Nova staza — previše nepoznanica za Limitless, sačuvaj."
          :track.isSprint?"Sprint + predvidiva staza — idealno za Limitless."
          :pred>0.65?`Predvidiva (${Math.round(pred*100)}%) — dobar timing.`:"Sačuvaj za Monza/Bahrain.";break;
      case"no_negative":score=Math.min(100,Math.round(
          effDnf*180+(track.circuitType==="street"?32:0)+(isNewTrack?20:0)+trackRisk*40));
        reason=isNewTrack?"Nova staza bez podataka + street layout — rizik incidenata visok. Idealan vikend za No Negative."
          :track.circuitType==="street"?`Street — visok DNF (${Math.round(effDnf*100)}%). Idealan.`
          :effDnf>0.15?`DNF rate ${Math.round(effDnf*100)}%.`:"Bolje za street ili mokru utrku.";break;
      case"extra_drs":score=track.isSprint?88:Math.round(45+pred*25);
        reason=track.isSprint?"Sprint: Extra DRS=3×. Maksimalan EV.":"Stavi na dominantnog vozača.";break;
      case"autopilot":score=track.isSprint?72:Math.round(20+(1-pred)*35);
        reason=track.isSprint?"Sprint — AutoPilot auto bira DRS.":"Extra DRS je jači chip.";break;
      case"wildcard":score=35;reason="Korisno samo ako tim loše performira 3+ utrke.";break;
      case"final_fix":
        if (postQuali && ff?.available) {
          // Nakon GP kvalifikacija: ocjena = stvarni dobitak najbolje zamjene
          score = ff.recommendation==="use" ? 95 : ff.recommendation==="consider" ? 55 : 20;
          reason = ff.recommendation==="save" ? ff.reason
            : `${ff.reason} Ne troši free transfer.`;
        } else if (postQuali) {
          score=30; reason=ff?.reason ?? "Startna mreža nije dostupna — Final Fix se ne može procijeniti.";
        } else {
          // Prije kvalifikacija se NE aktivira — odluka ovisi o startnoj mreži
          score=Math.min(40, Math.round((track.round/totalRounds)*30+(track.isSprint?8:0)));
          reason="Odluka tek nakon kvalifikacija za Grand Prix — tad pokreni app s opcijom "+
            "\"Kvalifikacije završene\" i vidjet ćeš isplati li se zamjena.";
        }
        break;
    }
    return{chip,icon:CHIP_ICONS[chip]??"🎯",score,
      label:(score>=68?"PREPORUČENO":score>=42?"DOBRO":"SAČUVAJ")as ChipScore["label"],reason};
  }).sort((a,b)=>b.score-a.score);
}

// ─── Main handler ─────────────────────────────────────────────────────────────
export async function POST(req: NextRequest) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) return NextResponse.json(
    {error:"GROQ_API_KEY nije postavljen."},{status:500});

  const log: string[] = [];
  const t0 = Date.now();
  const tick = (msg: string) => { log.push(`${Date.now()-t0}ms: ${msg}`); console.log(msg); };

  try {
    tick("START parse body");
    const body = await req.json();
    const {mode="existing",team,track,allDriverData={},constructorData={},
      availableChips=[],freeTransfers=2,remainingBudget=2,totalBudget=100,
      phase="pre_quali", manualGrid=null, activeChip=null} = body;

    const isFresh = mode==="fresh";
    const circuitId = CIRCUIT_IDS[track.id]??track.id;
    const season = parseInt(String(track.date ?? "").slice(0,4)) || new Date().getFullYear();
    tick(`mode=${mode} track=${track.id} circuitId=${circuitId} season=${season}`);

    // 1. Fetch external data
    const emptyForm: Record<string, DForm> = {};
    const emptyTrack = { stats: {} as Record<string,THistory>, avgDnfRate: 0.08 };
    const weekendFallback: WeekendData = {
      qualiSimScores:{}, longRunScores:{}, gridPositions:{}, gpGridPositions:{}, gpQualiDone:false,
      sessionsCompleted:0, expectedPractice: track.isSprint ? 1 : 3,
      sessionNames:[], noiseLevel:"high", available:false,
    };

    tick("START parallel fetch");
    const emptyOdds: OddsData = { winProb:{}, oddsEV:{}, bookmakerCount:0, eventName:"", available:false };
    const [driverForm, trackResult, weekend, odds] = await Promise.all([
      Promise.race([
        getForm(season),
        new Promise<Record<string,DForm>>(r=>setTimeout(()=>r(emptyForm), 6000)),
      ]),
      Promise.race([
        getTrackHistory(circuitId, season),
        new Promise<typeof emptyTrack>(r=>setTimeout(()=>r(emptyTrack), 6000)),
      ]),
      Promise.race([
        getWeekendData(track.id, season, !!track.isSprint),
        new Promise<WeekendData>(r=>setTimeout(()=>r(weekendFallback), 6000)),
      ]),
      Promise.race([
        getOdds(),
        new Promise<OddsData>(r=>setTimeout(()=>r(emptyOdds), 6000)),
      ]),
    ]);
    const {stats:trackStats, avgDnfRate} = trackResult;
    tick(`fetch done: form=${Object.keys(driverForm).length}, track=${Object.keys(trackStats).length}, weekend=${weekend.available}, odds=${odds.available?odds.bookmakerCount+" bookies":"none"}`);

    // 2. EV calculation
    tick("START EV calc");
    const evMap: Record<string,{ev:number,confidence:"HIGH"|"MEDIUM"|"LOW",components:any}> = {};
    for (const [code,d] of Object.entries(allDriverData as Record<string,any>)) {
      evMap[code] = calcEV(code,(d as any).team,driverForm,trackStats,weekend,track.id,track.isSprint,odds);
    }
    for (const [id,c] of Object.entries(constructorData as Record<string,any>)) {
      const dCodes:string[]=(c as any).drivers??[];
      const dSum = dCodes.reduce((s,dc)=>s+(evMap[dc]?.ev??0),0);
      const constrEV = dSum > 0 ? dSum + 6 : (DRIVER_BASELINE[id]??15)*(TEAM_FACTOR[id]??0.85);
      const confs = dCodes.map(dc=>evMap[dc]?.confidence??"LOW");
      const conf = confs.every(c=>c==="HIGH")?"HIGH":confs.some(c=>c==="MEDIUM")?"MEDIUM":"LOW";
      evMap[id] = { ev:parseFloat(constrEV.toFixed(1)), confidence:conf, components:{} };
    }
    tick(`EV done: ${Object.keys(evMap).length} assets`);

    // 3. Optimize
    const pred = Math.max(0,Math.min(1,1-avgDnfRate*2.5-(track.circuitType==="street"?0.2:0)));
    const isNewTrack = Object.keys(trackStats).length === 0;

    // Final Fix: faza nakon GP kvalifikacija (korisnik označio ILI OpenF1 ima GP grid)
    const gpGrid: Record<string,number> =
      manualGrid && Object.keys(manualGrid).length >= 15 ? manualGrid : weekend.gpGridPositions;
    const postQuali = !isFresh && (phase === "post_quali" || weekend.gpQualiDone);
    const ffAvailable = availableChips.includes("final_fix");
    let ffResult: FinalFixResult | null = null;
    if (postQuali && ffAvailable) {
      const dnfRates = Object.fromEntries(Object.keys(allDriverData).map(c=>[c, driverForm[c]?.dnfRate ?? 0.08]));
      ffResult = finalFixAnalysis(team?.drivers??[], team?.captain??"", gpGrid, evMap, allDriverData,
        remainingBudget, TRACK_OVERTAKING[track.id] ?? 0.45, dnfRates);
      tick(`final fix: ${ffResult.recommendation} ${ffResult.best ? ffResult.best.out+"→"+ffResult.best.in+" +"+ffResult.best.gain : "-"}`);
    }
    // Nakon zaključavanja tima drugi chipovi se više ne mogu aktivirati — ostaje samo Final Fix
    // Preostale utrke (uključujući ovu) — za plan potrošnje chipova na kraju sezone
    const curDate = (TRACKS_2025.find(t => t.id === track.id)?.date) ?? track.date ?? "";
    const laterTracks = TRACKS_2025.filter(t => t.id !== track.id && t.date > curDate)
      .sort((a, b) => a.date.localeCompare(b.date));
    const isEndgame = availableChips.length > 0 && availableChips.length >= laterTracks.length + 1;

    // Kraj sezone + nakon kvalifikacija: ostali chipovi se ovaj vikend više ne mogu aktivirati,
    // pa je Final Fix s bilo kakvim pozitivnim dobitkom bolji od chipa koji će propasti.
    if (ffResult?.best && ffResult.best.gain > 0 && isEndgame && ffResult.recommendation !== "use") {
      ffResult.recommendation = "use";
      ffResult.reason += laterTracks.length === 0
        ? " Zadnja utrka — chip bi inače propao."
        : " Kraj sezone — više chipova nego utrka, pa se čuvanje ne isplati.";
    }

    let optResult: any = {};
    let noTransferScore = 0;

    tick("START optimizer");
    if (isFresh) {
      const dOpts = Object.entries(allDriverData as Record<string,any>)
        .map(([code,d]:any)=>({
          code, price:d.price as number, ev:evMap[code]?.ev??0,
          dnfRate:driverForm[code]?.dnfRate??0.08,
          avgPts:driverForm[code]?.avgPts??0,
        }));
      const cOpts = Object.entries(constructorData as Record<string,any>)
        .map(([id,c]:any)=>({id, price:c.price as number, ev:evMap[id]?.ev??0}));
      optResult = freshOptimize(dOpts, cOpts, totalBudget);
      tick(`fresh optimizer done: ${optResult.drivers?.join(",")} | cost=$${optResult.totalCost} | EV=${optResult.totalEV}`);
    } else {
      const cur = team?.drivers??[], curC = team?.constructors??[];
      const pipeResult = pipelineOptimize(
        cur, curC, team?.captain??"", allDriverData, constructorData, evMap,
        remainingBudget, freeTransfers, weekend
      );
      noTransferScore = pipeResult.noTransferScore;
      optResult = pipeResult;
      tick(`transfer optimizer done: ${optResult.transfers?.length} transfers`);
    }

    // Limitless: najbolji tim bez ograničenja budžeta, uspoređen s tvojim trenutnim timom
    let limitless: any = null;
    if (!isFresh && !postQuali && availableChips.includes("limitless")) {
      const dAll = Object.entries(allDriverData as Record<string,any>).map(([code,d]:any)=>({
        code, price:d.price as number, ev:evMap[code]?.ev??0,
        dnfRate:driverForm[code]?.dnfRate??0.08, avgPts:driverForm[code]?.avgPts??0 }));
      const cAll = Object.entries(constructorData as Record<string,any>)
        .map(([id,c]:any)=>({id, price:c.price as number, ev:evMap[id]?.ev??0}));
      const lim = freshOptimize(dAll, cAll, 1000);
      const curD: string[] = team?.drivers ?? [], curC: string[] = team?.constructors ?? [];
      const boostCur = team?.captain && curD.includes(team.captain) ? team.captain
        : curD.reduce((b,c)=> (evMap[c]?.ev??0) > (evMap[b]?.ev??-1e9) ? c : b, curD[0] ?? "");
      const curEV = [...curD, ...curC].reduce((s,c)=>s+(evMap[c]?.ev??0),0) + (evMap[boostCur]?.ev??0);
      // Usporedba s ALTERNATIVOM: bez Limitlessa bi ionako iskoristio preporučene (besplatne) transfere
      const transfersGain = Math.max(0, optResult?.totalNetGain ?? 0);
      const altEV = curEV + transfersGain;
      const gain = parseFloat(((lim.totalEV ?? 0) - altEV).toFixed(1));
      limitless = { drivers: lim.drivers, constructors: lim.constructors, boost: lim.boostDriver,
        totalEV: lim.totalEV, cost: lim.totalCost, currentEV: parseFloat(curEV.toFixed(1)),
        transfersGain: parseFloat(transfersGain.toFixed(1)), altEV: parseFloat(altEV.toFixed(1)), gain,
        driversIn: (lim.drivers??[]).filter((d:string)=>!curD.includes(d)),
        driversOut: curD.filter(d=>!(lim.drivers??[]).includes(d)),
        constructorsIn: (lim.constructors??[]).filter((c:string)=>!curC.includes(c)),
        constructorsOut: curC.filter(c=>!(lim.constructors??[]).includes(c)) };
      tick(`limitless: ${lim.drivers?.join(",")} + ${lim.constructors?.join(",")} EV=${lim.totalEV} vs ${curEV.toFixed(1)} gain=${gain}`);
    }

    const baseChips = scoreChips(availableChips, track, TRACKS_2025.length, avgDnfRate, pred, isNewTrack, ffResult, postQuali,
      limitless ? limitless.gain : null);
    const { scores: plannedChips, plan: chipPlan } = planEndgameChips(
      baseChips, track, laterTracks,
      (tid) => { const t = TRACKS_2025.find(x => x.id === tid)!; return scoreChips(availableChips, t, TRACKS_2025.length, avgDnfRate, pred, false, null, false); },
      postQuali);
    if (chipPlan.active) tick(`endgame chip plan: ${JSON.stringify(chipPlan.plan)} wasted=${chipPlan.wasted}`);
    const chipScores = plannedChips.filter(c => !postQuali || c.chip === "final_fix");
    // 4. Build Groq prompt (trimmed to avoid large payloads)
    tick("START Groq");
    const teamCodes = isFresh ? (optResult.drivers??[]) : (team?.drivers??[]);
    const allCodes = [...teamCodes,...(isFresh?optResult.constructors??[]:(team?.constructors??[]))];
    const evLines = allCodes.map((c:string)=>`${c}:${evMap[c]?.ev?.toFixed(1)}[${evMap[c]?.confidence}]`).join(" ");

    const SYSTEM = `F1 Fantasy analitičar. Odgovaraj kratko u JSON formatu na bosanskom/hrvatskom.`;

    const shortPrompt = isFresh
      ? `Tim za ${track.name} R${track.round}: vozači=${optResult.drivers?.join(",")} konstruktori=${optResult.constructors?.join(",")} boost=${optResult.boostDriver} cijena=$${optResult.totalCost}M EV=${optResult.totalEV}pts arhetip=${optResult.archetype}. EV: ${evLines}. Vrati JSON: {"drsBoostRecommendation":{"driverId":"${optResult.boostDriver}","reason":"kratko"},"teamRationale":"1-2 rečenice","analysis":"1-2 rečenice"}`
      : `Tim za ${track.name}: ${team?.drivers?.join(",")} | boost=${team?.captain} | budžet=$${remainingBudget}M | transferi=${freeTransfers}. EV: ${evLines}. Transferi: ${optResult.transfers?.map((t:any)=>`${t.out}→${t.in}+${t.deltaEV}pts`).join(" ")||"nema"}. Vrati JSON: {"drsBoostRecommendation":{"driverId":"${optResult.recommendedBoost||team?.captain}","reason":"kratko"},"analysis":"1-2 rečenice"}`;

    let aiParsed:any = {};
    try {
      const groqRes = await Promise.race([
        fetch("https://api.groq.com/openai/v1/chat/completions", {
          method:"POST",
          headers:{"Authorization":`Bearer ${apiKey}`,"Content-Type":"application/json"},
          body:JSON.stringify({
            model:"llama-3.3-70b-versatile", temperature:0.2, max_tokens:400,
            response_format:{type:"json_object"},
            messages:[{role:"system",content:SYSTEM},{role:"user",content:shortPrompt}],
          }),
        }),
        new Promise<Response>((_,rej) => setTimeout(()=>rej(new Error("Groq timeout")), 6000)),
      ]);
      if (groqRes.ok) {
        const txt = (await groqRes.json()).choices?.[0]?.message?.content??"{}";
        aiParsed = JSON.parse(txt);
        tick("Groq OK");
      } else {
        const errTxt = await groqRes.text().catch(()=>"");
        tick(`Groq FAIL ${groqRes.status}: ${errTxt.slice(0,100)}`);
        // Groq credit/rate-limit: set fallback analysis
        aiParsed = {
          drsBoostRecommendation: {
            driverId: isFresh ? (optResult.boostDriver??"") : (optResult.recommendedBoost??team?.captain??""),
            reason: "Vozač s najvišim procijenjenim EV-om u timu."
          },
          analysis: `Tim odabran kombinatoričkom optimizacijom (${optResult.considered??0} kombinacija). AI analiza nije dostupna.`,
          teamRationale: "Prikazani tim maksimizira očekivane bodove unutar budžeta.",
        };
      }
    } catch(e:any) {
      tick(`Groq ERROR: ${e.message}`);
      aiParsed = {
        drsBoostRecommendation: {
          driverId: isFresh ? (optResult.boostDriver??"") : (optResult.recommendedBoost??team?.captain??""),
          reason: "Vozač s najvišim procijenjenim EV-om u timu."
        },
        analysis: `Optimizer je analizirao ${optResult.considered??0} kombinacija. AI analiza nije dostupna (${e.message}).`,
        teamRationale: "Prikazani tim maksimizira očekivane bodove unutar budžeta.",
      };
    }

    // 5. Build response
    tick("START build response");
    const expPts = Object.fromEntries(Object.entries(evMap).map(([k,v])=>[k,parseFloat(v.ev.toFixed(1))]));

    const resp: any = {
      mode,
      chipRecommendations: chipScores,
      bestChip: chipScores[0]?.chip??"",
      drsBoostRecommendation: aiParsed.drsBoostRecommendation ?? {
        driverId: isFresh ? (optResult.boostDriver??"") : (optResult.recommendedBoost??""),
        reason: "Najviši EV u timu ovaj vikend.",
      },
      analysis: aiParsed.analysis??"",
      allExpectedPts: expPts,
      dataStatus:{
        form2026: Object.keys(driverForm).length>0?"OK":"UNAVAILABLE",
        trackHistory: Object.keys(trackStats).length>0?"OK":"UNAVAILABLE",
        weekendData: weekend.available?`${weekend.sessionsCompleted} sesija`:"UNAVAILABLE",
        gridAvailable: Object.keys(weekend.gridPositions).length>0,
        noiseLevel: weekend.noiseLevel,
        odds: odds.available ? `OK (${odds.bookmakerCount} kladionica)` : "UNAVAILABLE",
        oddsTopDrivers: odds.available
          ? Object.entries(odds.winProb).sort((a,b)=>b[1]-a[1]).slice(0,5)
              .map(([c,p])=>`${c}:${(p*100).toFixed(0)}%`).join(" ")
          : "",
        transfersConsidered: optResult.considered??0,
        _log: log,
      },
    };

    if(isFresh){
      resp.suggestedDrivers      = optResult.drivers??[];
      resp.suggestedConstructors = optResult.constructors??[];
      resp.boostDriver           = optResult.boostDriver??"";
      resp.captain               = optResult.boostDriver??"";
      resp.totalCost             = optResult.totalCost??0;
      resp.remainingBudget       = optResult.remainingBudget??0;
      resp.totalExpectedPoints   = (optResult.totalEV != null && isFinite(optResult.totalEV)) ? parseFloat(optResult.totalEV.toFixed(1)) : 0;
      resp.archetype             = optResult.archetype??"unknown";
      resp.avoidList             = optResult.avoidList??[];
      resp.considered            = optResult.considered??0;
      resp.teamRationale         = aiParsed.teamRationale??"";
      resp.recommendedTeam       = {
        drivers: optResult.drivers??[],
        constructors: optResult.constructors??[],
        changedDrivers: optResult.drivers??[],
        changedConstructors: optResult.constructors??[],
        unchanged: false,
      };
      resp.predictedPoints    = Object.fromEntries((optResult.drivers??[]).map((c:string)=>[c,expPts[c]??0]));
      resp.constructorPoints  = Object.fromEntries((optResult.constructors??[]).map((c:string)=>[c,expPts[c]??0]));
    } else {
      const fc=optResult.transfers?.filter((t:any)=>t.isFree).length??0;
      const pc=optResult.transfers?.filter((t:any)=>!t.isFree).length??0;
      resp.transfers         = optResult.transfers??[];
      resp.weakLinks         = optResult.weakLinks??[];
      resp.boostChanged      = optResult.boostChanged??false;
      resp.sessionsWarning   = optResult.sessionsWarning??null;
      resp.totalExpectedPoints = noTransferScore;
      resp.totalExpectedPointsAfterTransfers = parseFloat((noTransferScore+(optResult.totalNetGain??0)).toFixed(1));
      resp.totalTransferCost = pc*10;
      resp.totalNetGain      = optResult.totalNetGain??0;
      resp.recommendedTeam   = {
        drivers:[...(team?.drivers??[])].map((id:string)=>{
          const t=optResult.transfers?.find((t:any)=>t.out===id&&!t.isConstructor);
          return t?t.in:id;
        }),
        constructors:[...(team?.constructors??[])].map((id:string)=>{
          const t=optResult.transfers?.find((t:any)=>t.out===id&&t.isConstructor);
          return t?t.in:id;
        }),
        changedDrivers:optResult.transfers?.filter((t:any)=>!t.isConstructor).map((t:any)=>t.in)??[],
        changedConstructors:optResult.transfers?.filter((t:any)=>t.isConstructor).map((t:any)=>t.in)??[],
        unchanged:(optResult.transfers?.length??0)===0,
      };
      resp.transferSummary   = resp.transfers.length===0
        ?"Nema isplativih transfera ovaj vikend."
        :`${fc} besplatn${fc===1?"i":"a"} transfer${pc>0?` + ${pc} plaćen${pc===1?"i":"a"} (−${pc*10} pts)`:""} · neto: +${resp.totalNetGain} pts`;
      resp.predictedPoints   = Object.fromEntries((team?.drivers??[]).map((c:string)=>[c,expPts[c]??0]));
      resp.constructorPoints = Object.fromEntries((team?.constructors??[]).map((c:string)=>[c,expPts[c]??0]));

      // ── Limitless: prikaži tim bez ograničenja budžeta ──
      if (limitless) {
        resp.limitless = limitless;
        if (activeChip === "limitless") {
          resp.limitlessActive = true;
          resp.transfers = []; resp.weakLinks = [];
          resp.totalNetGain = limitless.gain; resp.totalTransferCost = 0;
          resp.totalExpectedPointsAfterTransfers = limitless.totalEV;
          resp.drsBoostRecommendation = { driverId: limitless.boost,
            reason: "Vozač s najvišim EV-om u Limitless timu." };
          resp.recommendedTeam = { drivers: limitless.drivers, constructors: limitless.constructors,
            changedDrivers: limitless.driversIn, changedConstructors: limitless.constructorsIn, unchanged: false };
          resp.transferSummary = `♾️ Limitless: ${limitless.driversIn.length + limitless.constructorsIn.length} izmjena, `+
            `cijena tima $${limitless.cost}M (bez ograničenja) · ≈ +${limitless.gain} pts. Nakon utrke tim se vraća na trenutni.`;
        }
      }

      // ── Nakon GP kvalifikacija tim je zaključan: jedini mogući potez je Final Fix ──
      if (postQuali) {
        resp.postQuali = true;
        resp.transfers = []; resp.weakLinks = []; resp.boostChanged = false;
        resp.totalNetGain = 0; resp.totalTransferCost = 0;
        resp.drsBoostRecommendation = { driverId: team?.captain ?? "",
          reason: "Tim je zaključan nakon kvalifikacija — boost se ne može mijenjati (osim ako Final Fix izbaci boost vozača)." };
        resp.sessionsWarning = null;
        const fb = ffResult?.best && ffResult.recommendation !== "save" ? ffResult.best : null;
        resp.finalFix = ffResult ?? { available:false, recommendation:"save", best:null, alternatives:[],
          reason: ffAvailable ? "Startna mreža nije dostupna." : "Final Fix je već iskorišten ove sezone." };
        resp.recommendedTeam = {
          drivers: (team?.drivers??[]).map((d:string)=> fb && d===fb.out ? fb.in : d),
          constructors: [...(team?.constructors??[])],
          changedDrivers: fb ? [fb.in] : [], changedConstructors: [], unchanged: !fb,
        };
        resp.transferSummary = !ffAvailable
          ? "Tim je zaključan nakon kvalifikacija, a Final Fix je iskorišten — nema mogućih izmjena."
          : fb ? `🔧 Final Fix: ${fb.out} → ${fb.in} (+${fb.gain} pts u utrci, ne troši transfer)`
          : "Tim je zaključan nakon kvalifikacija. Final Fix zamjena se ne isplati — sačuvaj ga.";
      }
    }

    tick("DONE");
    return NextResponse.json(resp);

  } catch(err:any) {
    console.error("PREDICT ERROR:", err);
    return NextResponse.json({
      error: err.message ?? "Nepoznata greška",
      stack: err.stack?.slice(0, 500),
      log,
    }, {status: 500});
  }
}
