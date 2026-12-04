// Lokální prohlížecí appka — holý Node `http` server, žádná nová
// závislost (drží se filozofie repa). Server-rendered HTML, žádný build
// krok, žádný klientský framework. Spouští se ručně (`npm run sales-app`),
// na rozdíl od track.js NEBĚŽÍ na pozadí.

import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDb, DATA_DIR, updateListingFields, nowIso } from "./db.js";
import { groupListings, planFlagToggle, primaryListing, liveListing, mergedStatus, earliestListedAt, latestRemovedAt, priceDropSummary, findGroupForListing, pickDescription, mergeParams, mergePortalParams, bestAddress, bestPrice, bestPriceListing, byPriority, latestChange, isStarred, isHidden, pickOwnValue, saleVerdict } from "./group.js";
import { assessSale, isProbableSale, SALE_LEVEL_LABELS } from "./sale-triage.js";
import { buildAddressContext, resolveForGroup, describeEvidence, applyAutoAddresses, knInfoForGroup, describeKn } from "./auto-address.js";
import { ruianLookupAddress, parseExactAddress, addressKey, saveRuian } from "./ruian.js";
import { suggestAddresses, loadIndex as loadAddressIndex } from "./address-suggest.js";
import { isNewBuildPending } from "./new-build.js";
import { addressSuggestion } from "./auto-address.js";
import { parseUnknownFields, addUnknownFields, removeUnknownFields, serializeUnknownFields, parseFieldList, labelsOf } from "./unknown-fields.js";
import { buildSaleTrack, filingLagDays, median } from "./kn-schedule.js";
import { loadKnScans, createWatchResolver, refreshKnScans, UNRESERVED_HORIZON_DAYS } from "./kn-scan.js";
import { analyzePlombas, formatDay as formatKnDay } from "./kn-plomba.js";
import { parseUnitNumber, formatUnitNumber } from "./kn-api.js";
import { loadKnEvents, dismissKnEvent } from "./kn-events.js";
import { latestSnapshotAt, staleSnapshotNote } from "./snapshot-replay.js";
import { groupsByBuilding, houseEventsForGroup, filedBeforeRemovalDays, describeFilingGap } from "./kn-event-flats.js";
import { buildSaleRecordUpdates, currentSaleState, unitConfirmInput, statsSalePrice, assumedSalePrice, isAlmostSold, saleEvidence, ASSUMED_PRICE_DISCOUNT } from "./sale-record.js";
import { PARAM_FIELDS, OWN_FIELDS, PARAM_OVERRIDE_FIELDS } from "./params.js";
import { extractCity, parsePriceNote } from "./parse.js";
import { calculateFlip, DEFAULT_FLIP_INPUTS } from "./flip-calculator.js";
import { getNotifications, getNotificationsSeenAt, markNotificationsSeen, countUnread } from "./notifications.js";
import { isConfirmedSale, isPendingSale, isSoldOrAlmost } from "./sale-status.js";
import { addressInfo } from "./address-info.js";
import { indexEntriesByListing, recentOffers, recentSales, saleMoment, recentPriceDrops, marketSnapshot, attention, missingEssentials, relativeTime, parseRunSummary } from "./dashboard.js";
import { computeEntries, SOURCE_LABELS, formatCzk, changeSources, priceLabel } from "./entries.js";
import { effectivePriceForStats, renovatedSaleStats, almostSoldSaleStats, topSaleStats } from "./sale-stats.js";
import { entryDiscount, percent, discountRangeLabel, discountFromGroups, MIN_CALIBRATION_SAMPLES } from "./price-discount.js";
import { knLinks, priceStake, priceReadiness, verificationProgress } from "./kn-packet.js";
import { reviewGroup, mergeCandidates } from "./group-review.js";
import { parseQuery, searchEntry } from "./search.js";
import { applyCompareFilters, compareFilterOptions, describeCompareFilters, COMPARE_FILTER_PARAMS, NONE as FILTER_NONE } from "./compare-filters.js";
import { planDetach, planLock, planRelease } from "./manual-groups.js";
import { traceVanished, CATEGORY_LABELS as TRACE_LABELS } from "./vanish-trace.js";
import { readTrackLock } from "./track-lock.js";
import { priceTrend, autoPeriod, filterTrendEntries, trendFilterOptions, trendCsv, percentChange, CONDITION_FILTERS, PERIODS, toMs } from "./price-trend.js";
import { lineChartHtml } from "./trend-chart.js";
import { REGION, REGION_WATCH, OTHER_REGIONS, KN_OPTIONS } from "./region.js";

// KN_API_KEY (a Telegram kvůli zprávě o nalezeném vkladu) z `.env.local` v
// kořeni repa, stejně jako v track.js. Server je potřebuje jen kvůli kontrole
// domu hned po zapsání adresy; bez souboru se ta kontrola přeskočí.
try {
  process.loadEnvFile(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".env.local"));
} catch {
  // Bez .env.local appka běží, jen nekontroluje plomby přes API.
}

// Kontrola domů přes API katastru (kn-scan.js), kterou nespouští denní sběr,
// ale uložení adresy: byt s čerstvě doplněnou adresou by jinak do příštího
// sběru visel v "Zkontrolovat teď", protože jeho dům ještě nikdo neprošel.
// Naráz běží nejvýš jedna (dvě souběžné by prošly tentýž dům podruhé).
let knRefreshRunning = null;
function refreshKnScansNow(db) {
  if (!knRefreshRunning) {
    knRefreshRunning = refreshKnScans(db, (line) => console.log(line), KN_OPTIONS)
      .then((line) => line && console.log(line))
      .catch((err) => console.log(`KN API: ${err.message}`))
      .finally(() => {
        knRefreshRunning = null;
      });
  }
  return knRefreshRunning;
}

// Ruční sběr ("Aktualizovat teď" na přehledu): server spustí track.js jako
// samostatný proces (stejný, jaký denně pouští plánovaná úloha) a hlídá, jestli
// ještě běží. Souběh s plánovanou úlohou hlídá zámek v track.js (track-lock.js);
// tady se podle něj jen pozná, že sběr někde běží. TRACK_SCRIPT a TRACK_LOG jsou jen pro
// zkoušení (náhradní skript místo skutečného sběru).
const TRACK_SCRIPT = process.env.TRACK_SCRIPT || path.join(import.meta.dirname, "track.js");
const TRACK_LOCK_PATH = path.join(DATA_DIR, "track.lock");
// Rejstřík názvů ulic a obcí pro napovídání adres — vlastní pro každou sekci.
const ADDRESS_INDEX_PATH = path.join(DATA_DIR, "address-index.json");
const TRACK_LOG_PATH = process.env.TRACK_LOG || path.join(DATA_DIR, "track.log");
let manualRun = null; // { startedAt } — sběr spuštěný z appky, ještě běží
let lastManualRun = null; // { finishedAt, ok, message } — výsledek posledního ručního sběru

function trackRunning() {
  return manualRun !== null || readTrackLock(TRACK_LOCK_PATH) !== null;
}

// Zpráva o dokončeném ručním sběru z "Hotovo. …" v logu (viz parseRunSummary).
function manualRunMessage(startedAt, exitCode) {
  if (exitCode !== 0) return { ok: false, message: "Aktualizace skončila chybou — podrobnosti jsou v data/track.log." };
  let text = "";
  try {
    text = readFileSync(TRACK_LOG_PATH, "utf8");
  } catch {
    // Bez logu zůstane obecná zpráva.
  }
  const summary = parseRunSummary(text, startedAt);
  if (summary?.kind === "skipped") return { ok: true, message: "Právě běžel jiný sběr, tenhle se přeskočil — data jsou čerstvá." };
  if (summary?.kind === "done") {
    return { ok: !summary.warning, message: `${summary.text}${summary.warning ? " ⚠️ U některého zdroje selhalo stahování (viz data/track.log)." : ""}` };
  }
  return { ok: true, message: "Aktualizace doběhla." };
}

function startManualTrack() {
  if (trackRunning()) return false;
  const startedAt = Date.now();
  manualRun = { startedAt };
  const finish = (code) => {
    if (!manualRun) return;
    manualRun = null;
    lastManualRun = { finishedAt: nowIso(), ...manualRunMessage(startedAt, code) };
  };
  try {
    // TRH_REGION: ruční sběr aktualizuje jen tuto sekci (bez něj by plánovaný
    // způsob spuštění pustil i ostatní regiony, viz track.js).
    const child = spawn(process.execPath, [TRACK_SCRIPT], {
      cwd: path.join(import.meta.dirname, ".."),
      env: { ...process.env, TRH_REGION: REGION.key },
      stdio: "ignore",
      windowsHide: true,
    });
    child.on("error", () => finish(1));
    child.on("exit", (code) => finish(code ?? 1));
  } catch {
    finish(1);
  }
  return true;
}

const PORT = REGION.port;
const STATUS_LABELS = {
  active: { text: "V nabídce", color: "#2563eb" },
  reserved: { text: "Rezervováno", color: "#d97706" },
  sold: { text: "Prodáno", color: "#16a34a" },
  // Odvozený štítek (ne stav v DB) — zmizelo po rezervaci, viz isPossibleSale.
  possible: { text: "Možný prodej", color: "#0f766e" },
  // Totéž po PROBABLE_SALE_AFTER_DAYS dnech bez návratu (sale-triage.js).
  probable: { text: "Pravděpodobně prodáno", color: "#15803d" },
  removed: { text: "Zmizelo z nabídky", color: "#6b7280" },
};
// Pořadí a hodnoty stavových filtrů v přehledu i v srovnávací tabulce.
const STATUS_FILTERS = ["", "active", "reserved", "possible", "sold", "removed"];

// "Možný prodej" není stav v DB, ale podmnožina zmizelých — "Zmizelo z
// nabídky" proto zůstává filtrem všech zmizelých (i těch možných prodejů),
// jinak by byt po rezervaci z přehledu úplně zmizel.
function matchesStatusFilter(e, filter) {
  if (filter === "possible") return isPendingSale(e);
  if (filter === "sold") return isConfirmedSale(e);
  return e.status === filter;
}

// Popisek stavového filtru ("Čeká na ověření" = klíč "possible" v odkazech).
function statusFilterLabel(s) {
  if (!s) return "Vše";
  return s === "possible" ? "Čeká na ověření" : STATUS_LABELS[s].text;
}

// Co víme o ceně prodeje bytu: kolik, odkud ta cena je a jak je to s vkladem.
// Jen pro prodané a téměř jistě prodané byty (jinak null).
function saleInfoLine(e) {
  if (!isSoldOrAlmost(e)) return null;
  const { price, basis } = effectivePriceForStats(e);
  const parts = [];
  if (price == null) parts.push("cena neznámá");
  else if (basis === "verified") parts.push(`${formatCzk(price)} (ověřeno)`);
  else
    parts.push(
      `~${formatCzk(price)} (odhad −${percent(entryDiscount(e))} %, ${basis === "assumed" ? "nejde ověřit" : "čeká na ověření"})`
    );
  if (e.knFiledAt) parts.push(`vklad podán ${formatDateOnly(e.knFiledAt)}`);
  if (e.plombaEnd) parts.push(`plomba ${Date.parse(e.plombaEnd) <= Date.now() ? "skončila" : "do"} ${formatDateOnly(e.plombaEnd)}`);
  return parts.join(" · ");
}

// Štítek s PŘESNOU adresou (viz addressInfo) — v přehledu i v tabulce
// srovnání: zapsaná (nebo appkou určená) se ukáže, nevyplněná u nabídky,
// která ještě má šanci, upozorní, "neznámá" jen připomene, že se na ni už
// koukalo. U zmizelých bytů bez adresy se nic neukazuje — doplnit už ji nejde
// (řeší fronta /kontrola). S `href` je štítek odkaz (v tabulce vede k
// formuláři adresy v detailu), jinak obyčejný text.
function addressChipHtml(ai, status, href = null) {
  const chip = (cls, text, title = null) => {
    const attrs = ` class="${cls}"${title ? ` title="${esc(title)}"` : ""}`;
    return href ? `<a href="${href}"${attrs}>${text}</a>` : `<span${attrs}>${text}</span>`;
  };
  if (ai.state === "known") {
    const text = `📍 ${esc([ai.exact, ai.unit ? `jednotka ${ai.unit}` : null].filter(Boolean).join(", "))}${ai.auto ? " (auto)" : ""}`;
    return chip(`addr-chip${ai.auto ? " addr-chip--auto" : ""}`, text, ai.auto ? "Adresu doplnila appka sama z polohy v inzerátu — ověř ji a doplň jednotku" : null);
  }
  if (ai.state === "notNeeded") return chip("addr-chip addr-chip--coop", "družstevní · adresa netřeba", "Družstevní byt se v katastru nedá ověřit, takže přesná adresa nic nepřinese — stačí lokalita z inzerátu");
  if (ai.state === "unknown") return chip("addr-chip addr-chip--unknown", "📍 adresa nedohledatelná");
  if (ai.state === "missing" && ai.suggestion) return chip("addr-chip addr-chip--missing", "📍 potvrdit návrh adresy", `Návrh: ${ai.suggestion} — potvrdíš v detailu bytu`);
  if (status === "active" || status === "reserved") return chip("addr-chip addr-chip--missing", "📍 doplnit adresu");
  return "";
}

// Štítek "novostavba před dokončením" — v katastru se zatím nedá ověřit.
function newBuildChipHtml(e) {
  if (!e.newBuildPending) return "";
  return `<span class="addr-chip addr-chip--coop" title="Dům zatím není v registru RÚIAN (číslo popisné se přidělí až po dokončení), takže v katastru není co ověřit. Appka to zkontroluje jednou za 3 měsíce a až dům v registru bude, zařadí byt mezi ověřitelné.">🏗️ novostavba · zatím nejde ověřit</span>`;
}

// Štítek stavu bytu. Zmizelý byt, u kterého uživatel v katastru ověřil, že
// se neprodal, se nesmí tvářit jako obyčejně "zmizelo" (to je pořád ta
// nezodpovězená otázka, kvůli které fronta existuje) — a zmizelý po
// rezervaci je "možný prodej", viz isPossibleSale. `triage` je odhad z
// sale-triage.js (jen u zmizelých).
function statusLabelFor(status, verdict, triage) {
  if (status === "removed" && verdict === "withdrawn") return { text: "Staženo (neprodáno)", color: STATUS_LABELS.removed.color };
  if (status === "removed" && !verdict && triage?.wasReserved) return isProbableSale(triage) ? STATUS_LABELS.probable : STATUS_LABELS.possible;
  return STATUS_LABELS[status] || { text: status, color: "#000" };
}
const EVENT_LABELS = {
  created: "Zaevidováno",
  price_change: "Změna ceny",
  reserved: "Označeno jako rezervováno",
  unreserved: "Rezervace zrušena",
  sold: "Prodáno",
  removed: "Zmizelo z nabídky",
  reactivated: "Znovu v nabídce",
  relisted: "Inzerát znovu vložen pod novým ID",
};

// Pro řádek v přehledu se z plné sady parametrů (viz params.js) skládá
// jen kompaktní shrnutí — popisné hodnoty (vlastnictví, stav, typ budovy,
// podlaží, energ. třída) rovnou, ano/ne vybavení (balkón, sklep...) jen
// když je "Ano" (ne "Balkón: Ne" — to jen zabírá místo bez užitku).
const PARAM_LABEL_BY_KEY = Object.fromEntries(PARAM_FIELDS);
const AMENITY_KEYS = ["balcony", "loggia", "terrace", "cellar", "parking", "garage"];
const DESCRIPTIVE_KEYS = ["ownership", "condition", "buildingType", "floorInfo", "energyRating"];

// Vlastní hodnocení uživatele (viz OWN_FIELDS v params.js) — jen sloupce
// dovolené v `POST /byt/:id/own/:field` a popisek uložené hodnoty.
const OWN_FIELD_BY_COLUMN = Object.fromEntries(OWN_FIELDS.map((f) => [f.column, f]));
function ownValueLabel(column, value) {
  if (!value) return null;
  return OWN_FIELD_BY_COLUMN[column]?.options.find(([v]) => v === value)?.[1] ?? null;
}

function formatPricePerM2(pricePerM2) {
  return pricePerM2 == null ? "—" : `${pricePerM2.toLocaleString("cs-CZ")} Kč/m²`;
}

// Skloňování "den/dny/dní" — 1 den, 2-4 dny, 0 a 5+ dní.
function daysWord(n) {
  return n === 1 ? "den" : n >= 2 && n <= 4 ? "dny" : "dní";
}

// "45 dní" u živé/rezervované nabídky, "67 dní (staženo 12. 8. 2026)" u
// zmizelé — obojí odpovídá na stejnou otázku "jak dlouho už to leží", jen s
// jiným koncovým bodem (dnešek, vs. datum zmizení).
function daysOnMarketLabel(e) {
  const base = `${e.daysOnMarket} ${daysWord(e.daysOnMarket)}`;
  if (!e.removedAt) return base;
  if (e.status === "removed") return `${base} (staženo ${formatDateOnly(e.removedAt)})`;
  if (e.status === "sold") return `${base} (prodáno ${formatDateOnly(e.removedAt)})`;
  return base;
}

// "2× (−450 000 Kč)" — kolikrát cena SKUTEČNĚ klesla a o kolik celkem od
// prvně zaznamenané ceny. "—" když appka žádnou slevu nezaznamenala (ať už
// proto, že k ní nedošlo, nebo appka byt zaevidovala až po ní).
function priceDropLabel(e) {
  if (!e.priceDropCount) return "—";
  const amount = e.totalDiscountCzk ? ` (−${formatCzk(e.totalDiscountCzk)})` : "";
  return `${e.priceDropCount}×${amount}`;
}

// <select> pro jedno vlastní hodnocení (viz OWN_FIELDS) — sdílené mezi
// detailem (jeden formulář, tlačítko Uložit) a tabulkou srovnání (auto-submit
// při změně, viz .own-select-form v CSS). Prázdná volba "—" vždy první, ať
// jde hodnocení i vymazat, ne jen nastavit.
function ownFieldSelectHtml(column, currentValue, { autoSubmit = false } = {}) {
  const field = OWN_FIELD_BY_COLUMN[column];
  const opts = [`<option value="">—</option>`]
    .concat(field.options.map(([v, label]) => `<option value="${esc(v)}" ${currentValue === v ? "selected" : ""}>${esc(label)}</option>`))
    .join("");
  // `requestSubmit()`, NE `submit()` — `submit()` obchází submit event úplně
  // (WHATWG spec), takže by ho klientský JS (viz app.js) nikdy nezachytil a
  // skončilo by to normální navigací se skokem nahoru stránky.
  const onChange = autoSubmit ? ` onchange="this.form.requestSubmit()"` : "";
  return `<select name="${column}"${onChange}>${opts}</select>`;
}

const PARAM_OVERRIDE_FIELD_BY_COLUMN = Object.fromEntries(PARAM_OVERRIDE_FIELDS.map((f) => [f.column, f]));

// Vstup pro jedno ruční doplnění PARAM_FIELDS (viz PARAM_OVERRIDE_FIELDS)
// — text nebo <select>, podle `field.type`. `currentValue` je efektivní
// (sloučená, viz mergeParams) hodnota, ne jen override — pole tak ukazuje,
// co appka aktuálně zobrazuje, ať už to vytěžila z portálu, z textu, nebo
// to sem dřív ručně dopsal uživatel; needituje se přímo `params_json`, jen
// `params_override_json`, který má vždy přednost (viz POST /params).
function paramOverrideFieldHtml(column, currentValue, { autoSubmit = false } = {}) {
  const field = PARAM_OVERRIDE_FIELD_BY_COLUMN[column];
  const onChange = autoSubmit ? ` onchange="this.form.requestSubmit()"` : "";
  if (field.type === "select") {
    // Hodnota z portálu/textu se s nabídkou porovnává bez ohledu na velikost
    // písmen a hodnota MIMO nabídku (např. "Státní" u vlastnictví) se přidá
    // jako vlastní volba — jinak by pole vypadalo prázdné ("—"), ačkoli ho
    // appka zná, a další dotyk by hodnotu tiše přepsal.
    const wanted = currentValue == null ? "" : String(currentValue).toLocaleLowerCase("cs");
    const matched = wanted ? field.options.find(([v]) => v.toLocaleLowerCase("cs") === wanted) : null;
    const opts = [`<option value="">—</option>`]
      .concat(field.options.map(([v, label]) => `<option value="${esc(v)}" ${matched?.[0] === v ? "selected" : ""}>${esc(label)}</option>`))
      .concat(wanted && !matched ? [`<option value="${esc(currentValue)}" selected>${esc(currentValue)}</option>`] : [])
      .join("");
    return `<select name="${column}"${onChange}>${opts}</select>`;
  }
  return `<input type="text" name="${column}" value="${esc(currentValue)}" placeholder="—"${onChange}>`;
}

function esc(s) {
  if (s == null) return "";
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}


function formatDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("cs-CZ", { day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function formatDateOnly(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("cs-CZ", { day: "numeric", month: "numeric", year: "numeric" });
}

// "V nabídce od" + "Poslední změna" jako dva samostatné odznaky, ne
// splývající text — uživatel je chtěl na první pohled odlišitelné od
// zbytku řádku. "Poslední změna" NIKDY z portálového "naposledy
// upraveno" (to si RK bumpují bez reálné změny), vždy z vlastní historie
// appky (viz group.js latestChange). Odznak beze změny je schválně
// tlumený/šedý — barevně (žlutě) vystupuje jen odznak, kde SE něco
// opravdu stalo, ať se dá v přehledu rychle zrakem najít, co je "živé".
function updatesChips(firstSeenAt, change, sources) {
  const since = `<span class="update-chip update-chip--since">📅 V nabídce od ${esc(formatDateOnly(firstSeenAt))}</span>`;
  const detail = change ? eventDetail(change) : "";
  // U bytu na víc portálech je důležité, KDE se změna stala — "zmizelo z
  // nabídky" na dvou portálech ze čtyř není totéž co zmizení z trhu.
  const where = sources ? ` (${esc(sources)})` : "";
  const changeChip = change
    ? `<span class="update-chip update-chip--change">🔄 Poslední změna ${esc(formatDateOnly(change.occurred_at))} · ${esc(EVENT_LABELS[change.event_type] || change.event_type)}${where}${detail ? ` · ${esc(detail)}` : ""}</span>`
    : `<span class="update-chip update-chip--none">Zatím beze změny</span>`;
  return `${since}${changeChip}`;
}


// "Cena na vyžádání" je u portálů cena bez čísla (Dohodou, V textu...) —
// v události ji appka drží jako null, tady se jen pojmenuje.
function priceText(price) {
  return price == null ? "na vyžádání" : formatCzk(price);
}

// Doplňující údaj k události (kolik se změnilo) — sdílí ho časová osa v
// detailu i odznak "Poslední změna" v přehledu, ať oba říkají totéž.
function eventDetail(e) {
  if (e.event_type === "price_change") return `${priceText(e.old_price_czk)} → ${priceText(e.new_price_czk)}`;
  if (e.event_type === "sold" && e.new_price_czk != null) return `prodejní cena ${formatCzk(e.new_price_czk)}`;
  if (e.event_type === "relisted" && e.old_price_czk !== e.new_price_czk) {
    return `cena ${priceText(e.old_price_czk)} → ${priceText(e.new_price_czk)}`;
  }
  return "";
}

// Tlačítka TOP (hvězdička) / Skrýt (křížek) — sdílené mezi řádkem přehledu
// a detailem. Každé je vlastní POST formulář (žádný klientský JS potřeba
// pro toggle) — a v řádku je vědomě SOUROZENEC obalujícího odkazu na
// detail (`.row-link`), ne jeho potomek: `<button>` uvnitř `<a>` je
// neplatné HTML a klik by bublal i na navigaci na detail.
// Přepne příznak bytu (TOP / skrytí) na VŠECH jeho nabídkách najednou — viz planFlagToggle v group.js. Byt se hledá
// podle id nabídky z URL; neznámé id nic nezmění.
function toggleFlag(listingId, column) {
  if (column !== "starred" && column !== "hidden") throw new Error(`neznámý příznak: ${column}`);
  const group = findGroupForListing(db.prepare("SELECT * FROM listings").all(), listingId);
  if (!group) return;
  const { ids, value } = planFlagToggle(group.members, column);
  db.exec("BEGIN");
  try {
    for (const id of ids) db.prepare(`UPDATE listings SET ${column} = ? WHERE id = ?`).run(value, id);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function rowActionButtons(id, starred, hidden) {
  const encId = encodeURIComponent(id);
  const starBtn = `<form method="post" action="/byt/${encId}/star" class="row-action-form"><button type="submit" class="icon-btn${starred ? " icon-btn--active" : ""}" title="${starred ? "Odebrat z TOP" : "Označit jako TOP"}">${starred ? "⭐" : "☆"}</button></form>`;
  const hideBtn = hidden
    ? `<form method="post" action="/byt/${encId}/hide" class="row-action-form"><button type="submit" class="icon-btn" title="Vrátit do přehledu">↺</button></form>`
    : `<form method="post" action="/byt/${encId}/hide" class="row-action-form"><button type="submit" class="icon-btn" title="Skrýt z přehledu">✕</button></form>`;
  return `${starBtn}${hideBtn}`;
}

function layout(title, body, { wide = false, refresh = 0 } = {}) {
  // Zvoneček: počet nepřečtených upozornění — rezervace, změny cen, nové
  // nabídky (viz notifications.js).
  const unread = countUnread(getNotifications(db), getNotificationsSeenAt(db));
  // Přepínač sekcí: každý region je samostatný web (vlastní data) na vlastním portu.
  const regionSwitch = OTHER_REGIONS.map(
    (r) => `<a href="http://localhost:${r.port}/" class="region-switch" title="Přepnout na sekci: ${esc(r.label)} (oddělená data)">↔ ${esc(r.short)}</a>`
  ).join(" ");
  const bell = `<a href="/upozorneni" class="bell" title="${unread ? `Nepřečtená upozornění: ${unread}` : "Upozornění (rezervace, změny cen, nové nabídky, katastr)"}">🔔${unread ? `<span class="bell-badge">${unread}</span>` : ""}</a>`;
  // Srovnávací tabulka má hodně sloupců a potřebuje co nejvíc vodorovného
  // místa — na rozdíl od ostatních stránek (karty, detail), kterým sedí
  // úzký čitelný sloupec uprostřed, viz main.wide v CSS.
  return `<!doctype html>
<html lang="cs">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(REGION.key === "default" ? title : `${title} · ${REGION.short}`)}</title>
<link rel="stylesheet" href="/style.css">
${refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ""}
<script src="/app.js" defer></script>
</head>
<body data-region="${REGION.key}">
<header><a href="/" class="brand">🏠 Trh bytů</a> <span class="region-tag" title="${esc(REGION.label)}">${esc(REGION.short)}</span> <a href="/byty">🏘️ Byty</a> <a href="/tabulka">🗂️ Srovnání</a> <a href="/stats">Statistiky</a> <a href="/vyvoj">📈 Vývoj cen</a> <a href="/kontrola">🏛️ Katastr</a> <a href="/slouceni">🔗 Sloučení</a>${regionSwitch}${bell}</header>
<main${wide ? ' class="wide"' : ""}>${body}</main>
</body>
</html>`;
}

// Titulek řádku — "Byt 2+1, 55 m², Letohrad, ul. U dvora — 3 750 000 Kč".
// Adresa (viz group.js bestAddress) je u většiny portálů už "ulice, město"
// (nebo jen "město", když ulici portál/appka nezná — fail-soft, žádná
// nabídka kvůli chybějící adrese nezmizí, jen bude titulek o kousek kratší.
function cardTitle(rep, address, priceLabelText) {
  const specs = [rep.disposition, rep.area_m2 ? `${rep.area_m2} m²` : null].filter(Boolean).join(", ");
  const head = specs ? `Byt ${specs}` : "Byt";
  const addressPart = address ? `, ${address}` : "";
  return `${head}${addressPart} — ${priceLabelText}`;
}


// Portály seskupené podle toho, jestli tam byt ještě je: "Sreality.cz +
// Reality.iDNES.cz" a zvlášť "zmizelo: Bazoš.cz + RealityMIX.cz". Portál
// se počítá jako aktivní, když je aktivní aspoň jeden jeho inzerát (znovu
// vložený inzerát má staré ID zmizelé a nové aktivní).
function sourcesByAvailability(members) {
  const active = new Map();
  const reservedSources = new Set();
  for (const m of byPriority(members)) {
    active.set(m.source, (active.get(m.source) || false) || m.status !== "removed");
    if (m.status === "reserved") reservedSources.add(m.source);
  }
  const label = (source) => SOURCE_LABELS[source] || source;
  return {
    live: [...active].filter(([, isActive]) => isActive).map(([source]) => label(source)),
    gone: [...active].filter(([, isActive]) => !isActive).map(([source]) => label(source)),
    reserved: [...reservedSources].map(label),
  };
}

// Kompaktní shrnutí parametrů pro řádek přehledu — plná tabulka se všemi
// popisky je až v detailu (viz PARAM_FIELDS tam), tady jde jen o rychlou
// orientaci na první pohled.
function paramsSummaryLine(params) {
  const bits = DESCRIPTIVE_KEYS.filter((k) => params[k] != null).map((k) =>
    k === "energyRating" ? `Energ. tř. ${params[k]}` : params[k]
  );
  const amenities = AMENITY_KEYS.filter((k) => params[k]?.startsWith("Ano")).map((k) => PARAM_LABEL_BY_KEY[k]);
  if (amenities.length) bits.push(amenities.join(", "));
  return bits.join(" · ");
}

function truncate(text, maxLen) {
  if (!text || text.length <= maxLen) return text || "";
  const cut = text.slice(0, maxLen);
  const lastSpace = cut.lastIndexOf(" ");
  return `${cut.slice(0, lastSpace > 40 ? lastSpace : maxLen)}…`;
}

// Sestaví "/?..." se stávajícími filtry + přepsáním jen zadaných klíčů —
// každý filtrovací/řadicí odkaz tak zachová VŠECHNY ostatní aktivní
// filtry (klik na "Cena ↑" nesmí zapomenout zvolené město atd.).
// `base` = stránka, na kterou odkaz vede ("/" přehled, "/tabulka" srovnání) —
// bez toho odkazy ve filtrech tabulky srovnání vedly na přehled.
function buildQuery(current, overrides, base = "/byty") {
  const merged = { ...current, ...overrides };
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(merged)) {
    if (v) params.set(k, v);
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

// Výchozí řazení ve čtyřech skupinách za sebou:
//   1. novinka + TOP  2. novinka  3. TOP  4. ostatní
// "Novinka" = byt, u kterého se v posledních FRESH_LISTING_DAYS dnech něco
// stalo: appka ho objevila, nebo u něj zaznamenala skutečnou změnu (viz
// group.js latestChange) — obojí shrnuje entry.activityAt (novější z obou).
// Uvnitř skupiny se řadí právě podle `activityAt`. Tohle pořadí platí jen
// pro "newest" (výchozí) řazení; u řazení podle ceny by míchání
// novinek/TOP dovnitř popřelo smysl "seřaď čistě podle ceny", který si
// uživatel explicitně zvolil.
//
// Stáří MUSÍ rozhodovat i u změny. Dřív stačilo, že byt KDYKOLIV měl nějakou
// změnu, a TOP byty s třeba tři týdny starou změnou tak zůstávaly napořád
// nahoře, zatímco čerstvě objevené byty ležely pod nimi (reálně zažito: nový
// byt z dnešního rána až na 9. místě pod sedmi staršími TOP byty).
// Čerstvě přidaný inzerát má navíc jen událost "created", kterou
// latestChange záměrně nepočítá (není to změna, je to začátek historie),
// proto se bere i čas objevení.
const FRESH_LISTING_DAYS = 7;
function hasRecentNews(e) {
  return Date.now() - new Date(e.activityAt).getTime() < FRESH_LISTING_DAYS * 24 * 60 * 60 * 1000;
}
function defaultSortGroup(e) {
  return (hasRecentNews(e) ? 0 : 2) + (e.starred ? 0 : 1);
}
const SORTERS = {
  newest: (a, b) => {
    const groupDiff = defaultSortGroup(a) - defaultSortGroup(b);
    if (groupDiff !== 0) return groupDiff;
    return a.activityAt < b.activityAt ? 1 : a.activityAt > b.activityAt ? -1 : 0;
  },
  price_asc: (a, b) => (a.price ?? Infinity) - (b.price ?? Infinity),
  price_desc: (a, b) => (b.price ?? -Infinity) - (a.price ?? -Infinity),
};
const SORT_LABELS = [
  ["newest", "Nejnovější"],
  ["price_asc", "Cena ↑"],
  ["price_desc", "Cena ↓"],
];


function renderTable(db, filters) {
  const { status: statusFilter, sort = "newest", city: cityFilter, ownership: ownershipFilter, top: topFilter, hidden: hiddenView, adresa: addressFilter, q: searchQuery } = filters;
  const showHidden = hiddenView === "show";
  // Hledání (search.js): kombinuje se s ostatními filtry; každé slovo musí být v bytu někde (adresa, název, ID,
  // popis…). Když se hledá, ukážou se i skryté byty — kdo hledá konkrétní byt, chce ho najít, i když ho dřív vyřadil.
  const searchTokens = parseQuery(searchQuery);
  const searching = searchTokens.length > 0;
  const entries = computeEntries(db);
  const allGroups = entries.map((e) => e.g);

  // Volby pro "Město"/"Vlastnictví" — jen hodnoty, co se v datech opravdu
  // vyskytují (ze SEBE, ne z hardcoded seznamu, ať appka nenabízí volbu,
  // po které nic nenajde). Z CELÉ sady, ne z už filtrované — jinak by
  // volby při kombinaci filtrů mizely a přehled by nedával smysl.
  const cityOptions = [...new Set(entries.map((e) => e.city).filter(Boolean))].sort((a, b) => a.localeCompare(b, "cs"));
  const ownershipOptions = [...new Set(entries.map((e) => e.params.ownership).filter(Boolean))].sort((a, b) => a.localeCompare(b, "cs"));
  const hiddenCount = entries.filter((e) => e.hidden).length;

  // Skryté (křížkem vyřazené) položky se z běžného přehledu vylučují —
  // dokud si je uživatel výslovně nevyžádá přes "Skryté" (?hidden=show).
  // V tom pohledu naopak ukazujeme JEN skryté (kvůli případnému obnovení)
  // a stavový filtr se ignoruje. JEDINÁ VÝJIMKA: rezervovaný byt se ukáže
  // v pohledu "Rezervováno" i když je skrytý — rezervace je důležitá
  // informace o trhu, kterou uživatel chce vidět bez ohledu na to, že byt
  // dřív vyřadil (řádek je označený "skryto" a jde vrátit tlačítkem ↺).
  let filtered = entries;
  if (showHidden) {
    filtered = filtered.filter((e) => e.hidden);
  } else {
    filtered = filtered.filter((e) => searching || !e.hidden || (statusFilter === "reserved" && e.status === "reserved"));
    if (statusFilter) filtered = filtered.filter((e) => matchesStatusFilter(e, statusFilter));
  }
  if (cityFilter) filtered = filtered.filter((e) => e.city === cityFilter);
  if (ownershipFilter) filtered = filtered.filter((e) => e.params.ownership === ownershipFilter);
  if (topFilter) filtered = filtered.filter((e) => e.starred);
  // "Bez adresy" = nabídky, které ještě mají šanci (v nabídce / rezervované)
  // a u kterých uživatel přesnou adresu nezapsal ani neoznačil za neznámou.
  const needsAddress = (e) => e.addressInfo.state === "missing" && (e.status === "active" || e.status === "reserved");
  const needsAddressCount = entries.filter((e) => !e.hidden && needsAddress(e)).length;
  const hasSuggestion = (e) => !e.hidden && Boolean(e.addressInfo.suggestion);
  const suggestionCount = entries.filter(hasSuggestion).length;
  if (addressFilter === "navrh") filtered = filtered.filter(hasSuggestion);
  else if (addressFilter) filtered = filtered.filter(needsAddress);
  const searchMatches = new Map();
  if (searching) {
    filtered = filtered.filter((e) => {
      const match = searchEntry(e, searchTokens);
      if (match) searchMatches.set(e, match);
      return Boolean(match);
    });
  }
  filtered = [...filtered].sort(SORTERS[sort] || SORTERS.newest);
  // Výchozí řazení při hledání: nejdřív byty, kde slova sedí už v adrese / názvu / ID, pak ty, kde jen v popisu
  // (řazení je stabilní, uvnitř skupiny zůstává obvyklé pořadí). Výslovně zvolené řazení podle ceny se nemění.
  if (searching && sort === "newest") filtered.sort((a, b) => searchMatches.get(a).tier - searchMatches.get(b).tier);

  const current = { status: statusFilter, sort, city: cityFilter, ownership: ownershipFilter, top: topFilter, hidden: hiddenView, adresa: addressFilter, q: searchQuery };
  const hiddenInputs = (except = []) =>
    Object.entries({ status: statusFilter, sort, top: topFilter, hidden: hiddenView, adresa: addressFilter, city: cityFilter, ownership: ownershipFilter, q: searchQuery })
      .filter(([name]) => !except.includes(name))
      .map(([name, value]) => `<input type="hidden" name="${name}" value="${esc(value || "")}">`)
      .join("");

  const filterLinks = STATUS_FILTERS
    .map((s) => {
      const label = statusFilterLabel(s);
      const active = !showHidden && (statusFilter === s || (!statusFilter && !s)) ? "active" : "";
      // Klik na stavový filtr vždy opustí pohled "Skryté" — kombinace by
      // neměla smysl (skryté položky appka stavem netřídí).
      return `<a class="filter ${active}" href="${buildQuery(current, { status: s, hidden: null })}">${esc(label)}</a>`;
    })
    .join("");

  const topLink = `<a class="filter ${topFilter ? "active" : ""}" href="${buildQuery(current, { top: topFilter ? null : "1" })}">⭐ TOP</a>`;
  const hiddenLink = `<a class="filter ${showHidden ? "active" : ""}" href="${buildQuery(current, { hidden: showHidden ? null : "show", status: null })}">🚫 Skryté (${hiddenCount})</a>`;
  const addressLink = `<a class="filter ${addressFilter === "chybi" ? "active" : ""}" href="${buildQuery(current, { adresa: addressFilter === "chybi" ? null : "chybi" })}">📍 Bez adresy (${needsAddressCount})</a>`;
  // Návrhy adres k potvrzení — jen když nějaké jsou (progressive disclosure).
  const suggestionLink = suggestionCount
    ? `<a class="filter ${addressFilter === "navrh" ? "active" : ""}" href="${buildQuery(current, { adresa: addressFilter === "navrh" ? null : "navrh" })}">💡 Návrh adresy (${suggestionCount})</a>`
    : "";

  const sortLinks = SORT_LABELS.map(
    ([key, label]) => `<a class="filter ${sort === key ? "active" : ""}" href="${buildQuery(current, { sort: key })}">${esc(label)}</a>`
  ).join("");

  const cityOptionsHtml = [`<option value="">Všechna města</option>`]
    .concat(cityOptions.map((c) => `<option value="${esc(c)}" ${cityFilter === c ? "selected" : ""}>${esc(c)}</option>`))
    .join("");
  const ownershipOptionsHtml = [`<option value="">Vlastnictví (vše)</option>`]
    .concat(ownershipOptions.map((o) => `<option value="${esc(o)}" ${ownershipFilter === o ? "selected" : ""}>${esc(o)}</option>`))
    .join("");

  const rows = filtered
    .map((entry) => {
      const { g, rep, params, address, priceLabel: priceText_, status, saleVerdict: verdict, triage, track, addressInfo: ai, saleCandidate, firstSeenAt, change, changeWhere, starred, hidden, thumb } = entry;
      const saleInfo = saleInfoLine(entry);
      const saleChip = saleInfo ? ` <span class="sale-chip" title="Cena prodeje a stav v katastru (záložka Katastr)">💰 ${esc(saleInfo)}</span>` : "";
      // Přesná adresa (viz addressInfo): zapsaná se ukáže, nevyplněná u
      // nabídky, která ještě má šanci, upozorní, "neznámá" jen připomene,
      // že se na ni už koukalo. U zmizelých bytů bez adresy se nic neukazuje —
      // doplnit už ji nejde (řeší fronta /kontrola).
      const addressChip = addressChipHtml(ai, status);
      // Rezervovaný byt s adresou, u kterého už je čas dohledat prodej v katastru.
      const candidateChip =
        saleCandidate && ai.state === "known"
          ? `<a href="/kontrola" class="addr-chip addr-chip--candidate" title="${esc(track.reason)} (záložka Katastr)">🔎 zkontrolovat v katastru</a>`
          : "";
      const st = statusLabelFor(status, verdict, triage);
      const { live, gone, reserved } = sourcesByAvailability(g.members);
      // Když byt někde zmizel a jinde je, ukáže se to hned v řádku — "zmizelo
      // z nabídky" na jednom portálu není zmizení z trhu. Stejně tak kde je
      // rezervovaný (jiný portál ho může dál nabízet jako volný).
      const sourceLabel = live.length ? live.join(" + ") : gone.join(" + ");
      // Jen když rezervace není všude — jinak by to opakovalo odznak "Rezervováno".
      const reservedNote = reserved.length && reserved.length < live.length ? ` <span class="reserved-note">· rezervováno: ${esc(reserved.join(" + "))}</span>` : "";
      const goneNote = live.length && gone.length ? ` <span class="gone-note">· zmizelo: ${esc(gone.join(" + "))}</span>` : "";
      // Skrytý byt se v přehledu objeví jen v pohledu "Rezervováno" (viz výš) —
      // tam ať je jasné, proč tu je, i když ho uživatel dřív vyřadil.
      const hiddenNote = hidden && !showHidden ? ` <span class="hidden-note">· skryto (↺ vrátí do přehledu)</span>` : "";
      const linkBadge = g.merged ? ` <span class="link-badge" title="Stejná nemovitost nalezená na víc portálech">🔗</span>` : "";
      const photo = thumb
        ? `<img src="/photos/${encodeURIComponent(thumb.replace(/^photos[\\/]/, ""))}" loading="lazy" alt="">`
        : `<div class="row-photo-empty">Bez fotky</div>`;

      const paramsLine = paramsSummaryLine(params);
      const descriptionSource = pickDescription(g.members);
      const snippet = descriptionSource ? truncate(descriptionSource.description, 220) : "";
      const updates = updatesChips(firstSeenAt, change, changeWhere);
      const found = searchMatches.get(entry)?.context;
      const matchLine = found ? `<div class="row-match">${esc(found.before)}<mark>${esc(found.match)}</mark>${esc(found.after)}</div>` : "";

      return `<div class="row${starred ? " row--starred" : ""}${hidden && !showHidden ? " row--hidden" : ""}">
        <div class="row-actions">${rowActionButtons(rep.id, starred, hidden)}</div>
        <a class="row-link" href="/byt/${encodeURIComponent(rep.id)}">
          <div class="row-photo">${photo}</div>
          <div class="row-body">
            <div class="row-title">${starred ? "⭐ " : ""}${esc(cardTitle(rep, address, priceText_))}</div>
            ${paramsLine ? `<div class="row-params">${esc(paramsLine)}</div>` : ""}
            ${matchLine || (snippet ? `<div class="row-snippet">${esc(snippet)}</div>` : "")}
            <div class="row-updates">${updates}</div>
            <div class="row-meta">
              <span class="badge" style="background:${st.color}">${esc(st.text)}</span>${saleChip}
              <span class="muted">${esc(sourceLabel)}${linkBadge}${reservedNote}${goneNote}${hiddenNote}</span>
              ${addressChip}${newBuildChipHtml(entry)}${candidateChip}
            </div>
          </div>
        </a>
      </div>`;
    })
    .join("");

  return `
    <h1>Byty (${filtered.length})${searching ? ` <span class="muted">— hledání „${esc(searchQuery.trim())}“</span>` : ""}</h1>
    <form method="get" action="/byty" class="search-form" role="search">
      ${hiddenInputs(["q"])}
      <input type="search" name="q" value="${esc(searchQuery || "")}" placeholder="Hledat: ulice, název, popis, ID inzerátu…" aria-label="Hledat byt" autocomplete="off">
      <button type="submit">Hledat</button>
      ${searching ? `<a class="filter" href="${buildQuery(current, { q: null })}">✕ Zrušit hledání</a>` : ""}
    </form>
    <div class="filters">${filterLinks}${topLink}${addressLink}${suggestionLink}${hiddenLink}</div>
    <div class="toolbar">
      <div class="filters">${sortLinks}</div>
      <form method="get" action="/byty" class="select-filters">
        ${hiddenInputs(["city", "ownership"])}
        <select name="city" onchange="this.form.submit()">${cityOptionsHtml}</select>
        <select name="ownership" onchange="this.form.submit()">${ownershipOptionsHtml}</select>
      </form>
    </div>
    <div class="rows">${
      rows ||
      `<p class="empty">${
        showHidden
          ? "Žádné byty nejsou skryté."
          : allGroups.length === 0
          ? `Zatím žádná data — spusť <code>npm run track-sales</code>.`
          : "Nic nenalezeno pro zvolené filtry."
      }</p>`
    }</div>`;
}

// Sloupce tabulky srovnání, u kterých jde kliknutím na hlavičku přepínat
// řazení. Klíč je hodnota `sort` v URL, `dir` výchozí směr PRVNÍHO kliknutí
// (další klik na tentýž sloupec vždy přepne opačně) — u čísel/data "nejdřív
// nejvíc/nejnovější" je užitečnější výchozí pohled než vzestupně od nuly.
const COMPARE_SORT_COLUMNS = {
  added: { get: (e) => e.firstSeenAt, label: "Přidáno", firstDir: "desc" },
  price: { get: (e) => e.price, label: "Cena", firstDir: "desc" },
  price_m2: { get: (e) => e.pricePerM2, label: "Cena/m²", firstDir: "asc" },
  area: { get: (e) => e.rep.area_m2, label: "Plocha", firstDir: "desc" },
  // Sleva sestupně = nejvyjednatelnější případy nahoře ("kolik už dolů
  // šel"). Doba v nabídce sestupně = nejdéle ležící nahoře — obojí přesně
  // ty signály z návodu ("leží 2 měsíce a zlevnil dvakrát").
  discount: { get: (e) => e.totalDiscountCzk, label: "Sleva", firstDir: "desc" },
  days: { get: (e) => e.daysOnMarket, label: "Doba v nabídce", firstDir: "desc" },
};

// `current` = všechny aktivní filtry tabulky (status, město, sloupce, řazení) —
// klik na hlavičku přepíše jen řazení, ostatní filtry zůstanou.
function compareSortHeader(current, key, label) {
  const col = COMPARE_SORT_COLUMNS[key];
  const [curKey, curDir] = (current.sort || "").split("_dir_");
  const isActive = curKey === key;
  // První klik na sloupec jede ve `firstDir`u, druhý klik na TENTÝŽ sloupec
  // směr otočí — třetí zase zpátky atd.
  const nextDir = isActive ? (curDir === "asc" ? "desc" : "asc") : col.firstDir;
  const arrow = isActive ? (curDir === "asc" ? " ↑" : " ↓") : "";
  return `<a class="compare-sort${isActive ? " active" : ""}" href="${buildQuery(current, { sort: `${key}_dir_${nextDir}` }, "/tabulka")}">${esc(label)}${arrow}</a>`;
}

/**
 * Tabulka srovnání — jeden byt = jeden řádek, VŠECHNY sledované údaje jako
 * sloupce vedle sebe (na rozdíl od `renderTable`, který je pro procházení s
 * fotkou a úryvkem popisu). K rychlému porovnání víc bytů najednou a k
 * zapsání vlastního hodnocení (stav/konstrukce/revitalizace/poznámka) bez
 * proklikávání do detailu — každá editovatelná buňka je vlastní malý
 * formulář s auto-submitem při změně (žádný klientský JS mimo
 * `this.form.submit()`, stejný vzorec jako filtr Město/Vlastnictví na "/").
 */
function renderComparisonTable(db, filters) {
  const { status: statusFilter, city: cityFilter, sort: sortParam, cols: colsParam, chybi: missingFilter } = filters;
  // Pohled "Chybí údaje": jen byty, kterým chybí základní údaj (dispozice, plocha,
  // vlastnictví, stav — viz dashboard.js ESSENTIAL_FIELDS); chybějící buňky jsou
  // zvýrazněné a sloupec Stav je vidět i bez "Víc sloupců".
  const missingView = missingFilter === "udaje";
  // Výchozí tabulka drží jen to, podle čeho se byty porovnávají; sloupce, které
  // appka vyplňuje sama nebo se do nich sahá zřídka, jsou za "Víc sloupců"
  // (a všechny jsou i v detailu bytu).
  const showAll = colsParam === "all";
  const entries = computeEntries(db);

  const cityOptions = [...new Set(entries.map((e) => e.city).filter(Boolean))].sort((a, b) => a.localeCompare(b, "cs"));
  const filterOptions = compareFilterOptions(entries);
  const conditionOptions = OWN_FIELDS.find((f) => f.column === "own_condition").options;

  // Skryté (křížkem vyřazené) se z tabulky srovnání vylučují stejně jako z
  // hlavního přehledu — je to uživatelovo "tohle mě nezajímá".
  let filtered = entries.filter((e) => !e.hidden);
  const visibleCount = filtered.length;
  if (statusFilter) filtered = filtered.filter((e) => matchesStatusFilter(e, statusFilter));
  if (cityFilter) filtered = filtered.filter((e) => e.city === cityFilter);
  // Vlastnictví, dispozice, stav, cena, plocha, doba v nabídce, zlevněné, hledání (compare-filters.js).
  filtered = applyCompareFilters(filtered, filters);
  const missingCount = entries.filter((e) => missingEssentials(e).length > 0).length;
  if (missingView) filtered = filtered.filter((e) => missingEssentials(e).length > 0);

  const [sortKey, sortDir] = (sortParam || "added_dir_desc").split("_dir_");
  const sortCol = COMPARE_SORT_COLUMNS[sortKey] || COMPARE_SORT_COLUMNS.added;
  const dir = sortDir === "asc" ? "asc" : "desc";
  filtered = [...filtered].sort((a, b) => {
    const va = sortCol.get(a);
    const vb = sortCol.get(b);
    if (va == null && vb == null) return 0;
    if (va == null) return 1; // chybějící hodnota vždy na konec, bez ohledu na směr
    if (vb == null) return -1;
    const cmp = va < vb ? -1 : va > vb ? 1 : 0;
    return dir === "asc" ? cmp : -cmp;
  });

  const current = {
    status: statusFilter,
    city: cityFilter,
    sort: sortParam,
    cols: colsParam,
    chybi: missingFilter,
    ...Object.fromEntries(COMPARE_FILTER_PARAMS.map((key) => [key, filters[key]])),
  };
  const filterLinks = STATUS_FILTERS
    .map((s) => {
      const label = statusFilterLabel(s);
      const active = statusFilter === s || (!statusFilter && !s) ? "active" : "";
      return `<a class="filter ${active}" href="${buildQuery(current, { status: s }, "/tabulka")}">${esc(label)}</a>`;
    })
    .join("");
  const missingLink = `<a class="filter ${missingView ? "active" : ""}" href="${buildQuery(current, { chybi: missingView ? null : "udaje" }, "/tabulka")}">📝 Chybí údaje (${missingCount})</a>`;
  const cityOptionsHtml = [`<option value="">Všechna města</option>`]
    .concat(cityOptions.map((c) => `<option value="${esc(c)}" ${cityFilter === c ? "selected" : ""}>${esc(c)}</option>`))
    .join("");

  // Sloupce na jednom místě — hlavička i buňky z téhož seznamu, takže se
  // nemůžou rozejít při přidání/skrytí sloupce. `ext` = jen ve "Víc sloupců".
  // column = sloupec v DB ("own_condition"...), value = odpovídající
  // předpočítaná hodnota entry (e.ownCondition...) — přímé mapování, ne
  // odvozování jednoho jména z druhého.
  const noteInput = (encId, name, value, placeholder, type = "text", extra = "") =>
    `<form class="cell-form" method="post" action="/byt/${encId}/notes"><input type="${type}" name="${name}" value="${esc(value)}" placeholder="${placeholder}"${extra} onchange="this.form.requestSubmit()"></form>`;
  const ownSelect = (encId, column, value) =>
    `<form class="cell-form" method="post" action="/byt/${encId}/notes">${ownFieldSelectHtml(column, value, { autoSubmit: true })}</form>`;
  // Stejný vzorec jako ownSelect, jen jiný cíl (/params) a jiný generátor
  // pole (text i select, viz PARAM_OVERRIDE_FIELDS).
  const paramField = (encId, e, column) =>
    `<form class="cell-form" method="post" action="/byt/${encId}/params">${paramOverrideFieldHtml(column, e.params[column], { autoSubmit: true })}</form>`;

  const COLUMNS = [
    {
      head: "Nabídka",
      cell: (e) => {
        const st = statusLabelFor(e.status, e.saleVerdict, e.triage);
        return `<td><span class="badge small" style="background:${st.color}">${esc(st.text)}</span></td>`;
      },
    },
    {
      head: "Adresa / lokalita",
      cell: (e, encId) => {
        // Přesná adresa pod přibližnou — to, podle čeho se byt hledá v katastru.
        const chip = addressChipHtml(e.addressInfo, e.status, `/byt/${encId}#adresa`);
        const chips = [chip, newBuildChipHtml(e)].filter(Boolean).join(" ");
        return `<td>${noteInput(encId, "address", e.address || e.city, "adresa…")}${chips ? `<div class="cell-addr">${chips}</div>` : ""}</td>`;
      },
    },
    { head: "Dispozice", essential: "disposition", cell: (e, encId) => `<td>${noteInput(encId, "disposition", e.rep.disposition, "—")}</td>` },
    { head: "Plocha", essential: "area", cell: (e, encId) => `<td>${noteInput(encId, "area_m2", e.rep.area_m2 ?? "", "m²", "number", ' step="0.1"')}</td>` },
    { head: "Patro", cell: (e, encId) => `<td class="col-floor">${paramField(encId, e, "floorInfo")}</td>` },
    { head: "Výtah", cell: (e, encId) => `<td>${paramField(encId, e, "elevator")}</td>` },
    { head: "Balkón", cell: (e, encId) => `<td>${paramField(encId, e, "balcony")}</td>` },
    { head: "Sklep", cell: (e, encId) => `<td>${paramField(encId, e, "cellar")}</td>` },
    { head: "Vlastnictví", essential: "ownership", cell: (e, encId) => `<td>${paramField(encId, e, "ownership")}</td>` },
    { head: "Stav", ext: true, essential: "condition", cell: (e, encId) => `<td>${ownSelect(encId, "own_condition", e.ownCondition)}</td>` },
    { head: "Konstrukce", ext: true, cell: (e, encId) => `<td>${ownSelect(encId, "own_construction", e.ownConstruction)}</td>` },
    { head: "Revitalizace", ext: true, cell: (e, encId) => `<td>${ownSelect(encId, "own_revitalized", e.ownRevitalized)}</td>` },
    { head: "Ve statistice", ext: true, cell: (e, encId) => `<td>${ownSelect(encId, "stats_include", e.statsInclude)}</td>` },
    { head: "Cena", sort: "price", cell: (e) => `<td>${esc(e.priceLabel)}</td>` },
    // Prodejní cena a stav vkladu u prodaných a téměř jistě prodaných bytů; u
    // filtrů Prodáno / Možný prodej je rovnou vidět, jinak za "Víc sloupců".
    { head: "Cena prodeje", ext: !(statusFilter === "sold" || statusFilter === "possible"), cell: (e) => `<td>${esc(saleInfoLine(e) ?? "—")}</td>` },
    { head: "Cena/m²", sort: "price_m2", cell: (e) => `<td>${esc(formatPricePerM2(e.pricePerM2))}</td>` },
    { head: "Sleva", sort: "discount", cell: (e) => `<td>${esc(priceDropLabel(e))}</td>` },
    { head: "Přidáno", sort: "added", cell: (e) => `<td>${esc(formatDateOnly(e.firstSeenAt))}</td>` },
    { head: "Doba v nabídce", sort: "days", cell: (e) => `<td>${esc(daysOnMarketLabel(e))}</td>` },
    {
      head: "Ověřená cena",
      ext: true,
      cell: (e, encId) => `<td><form class="cell-form cell-form--stack" method="post" action="/byt/${encId}/notes">
          <input type="number" name="verified_sale_price_czk" value="${e.verifiedSalePrice ?? ""}" placeholder="Kč" onchange="this.form.requestSubmit()">
          <input type="date" name="verified_sale_date" value="${e.verifiedSaleDate ?? ""}" onchange="this.form.requestSubmit()">
        </form></td>`,
    },
    {
      head: "Odkaz",
      cell: (e, encId) =>
        `<td class="compare-links"><a href="/byt/${encId}">Detail</a> · <a href="${esc(liveListing(e.g.members).url)}" target="_blank" rel="noopener">Inzerát ↗</a> · <a href="/byt/${encId}/kalkulacka">Kalkulačka</a></td>`,
    },
    { head: "Poznámka", ext: true, cell: (e, encId) => `<td>${noteInput(encId, "notes", e.notes, "poznámka…")}</td>` },
    { head: "Motivace prodávajícího", ext: true, cell: (e, encId) => `<td>${noteInput(encId, "seller_motivation", e.sellerMotivation, "motivace…")}</td>` },
  ];
  const visibleColumns = COLUMNS.filter((c) => showAll || !c.ext || (missingView && c.essential));
  const extraColumnCount = COLUMNS.filter((c) => c.ext).length;

  const rows = filtered
    .map((e) => {
      const encId = encodeURIComponent(e.rep.id);
      const missing = new Set(missingEssentials(e));
      // Chybějící základní údaj je v buňce zvýrazněný (v každém pohledu, ne jen v "Chybí údaje").
      const cell = (c) => (c.essential && missing.has(c.essential) ? c.cell(e, encId).replace("<td>", '<td class="cell-missing">') : c.cell(e, encId));
      return `<tr class="${e.hidden ? "row--hidden" : ""}">
        ${visibleColumns.map(cell).join("\n        ")}
      </tr>`;
    })
    .join("");

  const headerCells = visibleColumns
    .map((c) => (c.sort ? `<th>${compareSortHeader(current, c.sort, c.head)}</th>` : `<th>${esc(c.head)}</th>`))
    .join("");
  const colsLink = `<a class="filter" href="${buildQuery(current, { cols: showAll ? null : "all" }, "/tabulka")}">${
    showAll ? "Méně sloupců" : `Víc sloupců (+${extraColumnCount})`
  }</a>`;

  // Filtrační panel: nejčastější filtry vždy vidět, zbytek v "Další filtry" (rozbalené, když je nějaký zapnutý).
  const option = (value, label, selected) => `<option value="${esc(value)}"${selected ? " selected" : ""}>${esc(label)}</option>`;
  const ownershipSelect = `<select name="vlastnictvi" onchange="this.form.submit()" aria-label="Vlastnictví"><option value="">Vlastnictví (vše)</option>${filterOptions.ownerships.map((o) => option(o, o, filters.vlastnictvi === o)).join("")}${option(FILTER_NONE, "bez údaje", filters.vlastnictvi === FILTER_NONE)}</select>`;
  const dispositionSelect = `<select name="dispozice" onchange="this.form.submit()" aria-label="Dispozice"><option value="">Dispozice (vše)</option>${filterOptions.dispositions.map((d) => option(d, d, filters.dispozice === d)).join("")}</select>`;
  const conditionSelect = `<select name="stav_bytu" onchange="this.form.submit()" aria-label="Stav bytu"><option value="">Stav bytu (vše)</option>${conditionOptions.map(([code, label]) => option(code, label, filters.stav_bytu === code)).join("")}${option(FILTER_NONE, "bez hodnocení", filters.stav_bytu === FILTER_NONE)}</select>`;
  const numberInput = (name, placeholder, label) =>
    `<input type="text" inputmode="decimal" name="${name}" value="${esc(filters[name] || "")}" placeholder="${placeholder}" aria-label="${label}" class="cf-num" title="${label} (stačí číslo, i 3m = 3 000 000)">`;
  const advancedActive = ["stav_bytu", "cena_od", "cena_do", "plocha_od", "plocha_do", "dnu_od", "zlevneno"].some((k) => filters[k]);
  const chips = [
    ...(cityFilter ? [{ label: `Město: ${cityFilter}`, clear: ["city"] }] : []),
    ...describeCompareFilters(filters, { conditionLabel: (code) => conditionOptions.find(([c]) => c === code)?.[1] ?? code }),
  ];
  const clearAll = Object.fromEntries(["city", "chybi", ...COMPARE_FILTER_PARAMS].map((key) => [key, null]));
  const chipsHtml = chips.length
    ? `<div class="cf-chips">${chips
        .map((c) => `<a class="cf-chip" href="${buildQuery(current, Object.fromEntries(c.clear.map((key) => [key, null])), "/tabulka")}" title="Zrušit tenhle filtr">${esc(c.label)} ✕</a>`)
        .join("")}<a class="filter" href="${buildQuery(current, clearAll, "/tabulka")}">Zrušit všechny filtry</a></div>`
    : "";
  const countLabel = filtered.length === visibleCount ? `${filtered.length}` : `${filtered.length} z ${visibleCount}`;

  return `
    <h1>Srovnání bytů (${countLabel})</h1>
    <div class="filters">${filterLinks}${missingLink}</div>
    <form method="get" action="/tabulka" class="compare-filters">
      <input type="hidden" name="status" value="${esc(statusFilter || "")}">
      <input type="hidden" name="chybi" value="${esc(missingFilter || "")}">
      <input type="hidden" name="sort" value="${esc(sortParam || "")}">
      <input type="hidden" name="cols" value="${esc(colsParam || "")}">
      <div class="cf-row">
        <select name="city" onchange="this.form.submit()" aria-label="Město">${cityOptionsHtml}</select>
        ${ownershipSelect}
        ${dispositionSelect}
        <input type="search" name="q" value="${esc(filters.q || "")}" placeholder="Hledat: ulice, popis, ID…" aria-label="Hledat byt" autocomplete="off">
        <button type="submit">Filtrovat</button>
      </div>
      <details class="cf-more"${advancedActive ? " open" : ""}>
        <summary>Další filtry</summary>
        <div class="cf-row">
          ${conditionSelect}
          <span class="cf-group">Cena ${numberInput("cena_od", "od", "Cena od (Kč)")}–${numberInput("cena_do", "do", "Cena do (Kč)")} Kč</span>
          <span class="cf-group">Plocha ${numberInput("plocha_od", "od", "Plocha od (m²)")}–${numberInput("plocha_do", "do", "Plocha do (m²)")} m²</span>
          <span class="cf-group">V nabídce aspoň ${numberInput("dnu_od", "dní", "Doba v nabídce aspoň (dní)")} dní</span>
          <label class="cf-check"><input type="checkbox" name="zlevneno" value="1"${filters.zlevneno === "1" ? " checked" : ""} onchange="this.form.submit()"> Jen zlevněné</label>
        </div>
      </details>
    </form>
    <div class="toolbar">
      ${chipsHtml}
      ${colsLink}
    </div>
    <div class="compare-wrap">
      <table class="compare">
        <thead><tr>${headerCells}</tr></thead>
        <tbody>${rows || `<tr><td colspan="${visibleColumns.length}" class="empty">Nic nenalezeno pro zvolené filtry.</td></tr>`}</tbody>
      </table>
    </div>`;
}

function renderDetail(db, id) {
  const allListings = db.prepare("SELECT * FROM listings").all();
  const group = findGroupForListing(allListings, id);
  if (!group) return null;

  const members = group.members;
  const rep = primaryListing(members); // nese notes/verified_sale_* — jeden sdílený záznam za skupinu
  const status = mergedStatus(members);
  const starred = isStarred(members);
  const hidden = isHidden(members);
  const sourceById = Object.fromEntries(members.map((m) => [m.id, m.source]));

  const memberIds = members.map((m) => m.id);
  const placeholders = memberIds.map(() => "?").join(",");
  const photos = db.prepare(`SELECT * FROM photos WHERE listing_id IN (${placeholders}) ORDER BY listing_id, id`).all(...memberIds);
  const events = db.prepare(`SELECT * FROM events WHERE listing_id IN (${placeholders}) ORDER BY occurred_at ASC`).all(...memberIds);
  // Štítek stavu (u zmizelého bytu po rezervaci "Možný prodej") — odhad
  // z historie se počítá jen pro zmizelé, stejně jako v computeEntries.
  const verdict = saleVerdict(members);
  const st = statusLabelFor(status, verdict, status === "removed" ? assessSale(members, events) : null);

  // Fotky se sčítají napříč VŠEMI členy skupiny — když je jeden zdroj
  // (typicky Sreality, jejíž CDN fotky odmítá stahovat, viz photos.js)
  // bez fotek, ale jiný portál se stejnou nemovitostí je má, appka je
  // ukáže odtud. Přesně tohle uživatel chtěl.
  const gallery = photos
    .map((p) => {
      const src = `/photos/${encodeURIComponent(p.local_path.replace(/^photos[\\/]/, ""))}`;
      const label = SOURCE_LABELS[sourceById[p.listing_id]] || sourceById[p.listing_id];
      return `<img src="${src}" loading="lazy" title="${esc(label)}">`;
    })
    .join("");

  const sourceLinks = byPriority(members)
    .map((m) => {
      const mst = STATUS_LABELS[m.status] || { text: m.status, color: "#000" };
      return `<li><a href="${esc(m.url)}" target="_blank" rel="noopener">${esc(SOURCE_LABELS[m.source] || m.source)} ↗</a> <span class="badge small" style="background:${mst.color}">${esc(mst.text)}</span></li>`;
    })
    .join("");

  // Jen JEDEN popis za skupinu (uživatel ho vícekrát nepotřebuje) — ten
  // nejdelší, viz group.js.
  const descriptionSource = pickDescription(members);
  const descriptionHtml = descriptionSource
    ? `<div class="description">${group.merged ? `<p class="description-source">${esc(SOURCE_LABELS[descriptionSource.source] || descriptionSource.source)}</p>` : ""}<p>${esc(descriptionSource.description)}</p></div>`
    : "";

  // Strukturované parametry (vlastnictví, stav, podlaží...) sloučené napříč
  // skupinou — podobně jako je Sreality/Bazoš ukazují u vlastní nabídky.
  const params = mergeParams(members);
  const paramRows = PARAM_FIELDS.filter(([key]) => params[key] != null)
    .map(([key, label]) => `<tr><th>${esc(label)}</th><td>${esc(params[key])}</td></tr>`)
    .join("");

  const timeline = events
    .map((e) => {
      const detail = eventDetail(e);
      const srcLabel = group.merged ? ` <span class="muted">(${esc(SOURCE_LABELS[sourceById[e.listing_id]] || sourceById[e.listing_id])})</span>` : "";
      return `<li><strong>${formatDate(e.occurred_at)}</strong> — ${esc(EVENT_LABELS[e.event_type] || e.event_type)}${srcLabel} ${detail}</li>`;
    })
    .join("");

  const address = bestAddress(members) || "";
  const ai = addressInfo(members);
  // Vyhodnocení polohy (viz geo-suggest.js) — ukazuje se vždy, aby bylo
  // vidět, odkud se automatická adresa vzala, nebo proč se nepřiřadila.
  const actx = buildAddressContext(db, allListings);
  const agroup = actx.groups.find((g) => g.members.some((m) => m.id === id));
  const resolution = resolveForGroup(actx, agroup);
  // Katastrální údaje z RÚIAN (k.ú. + dům) — to, co je v katastru potřeba
  // vedle čísla popisného.
  const kn = knInfoForGroup(actx, agroup, resolution);
  const knHtml = kn
    ? `<p class="muted"><strong>Katastr:</strong> ${esc(describeKn(kn))}${kn.via === "bod" && ai.state !== "known" ? " <span>(podle bodu z inzerátu, adresa není potvrzená)</span>" : ""}</p>`
    : "";
  // Zapsaná adresa, kterou RÚIAN nezná (typicky novostavba z webu developera,
  // číslo popisné se v registru objeví až po dokončení) — ať "budova nenalezena"
  // nevypadá jako chyba appky; záznam se po čase ověří znovu (viz ruian.js).
  const parsedExact = ai.exact ? parseExactAddress(ai.exact) : null;
  const ruianUnknown = parsedExact && actx.ruianCache.get(addressKey(parsedExact.street, parsedExact.number, parsedExact.city)) === null;
  const newBuildPending = ruianUnknown && isNewBuildPending(members, actx.ruianCache);
  const ruianHint = newBuildPending
    ? `<p class="muted">🏗️ <strong>Novostavba — zatím nejde ověřit v katastru.</strong> RÚIAN adresu „${esc(ai.exact)}“ zatím nezná, číslo popisné se do registru dostane až po dokončení domu. Appka to zkontroluje jednou za 3 měsíce; až dům v registru bude, doplní ho a zařadí byt mezi ověřitelné — bez upozornění.</p>`
    : ruianUnknown
    ? `<p class="muted">RÚIAN adresu „${esc(ai.exact)}“ nezná — zkontroluj, jestli je správně. U novostavby před dokončením je to běžné (číslo popisné přichází až s dokončením domu); appka se zeptá znovu jednou za 3 měsíce.</p>`
    : "";
  const addressStatusText =
    ai.state === "known"
      ? ai.auto
        ? "✓ Doplněno automaticky — zkontroluj to a doplň jednotku."
        : "✓ Vyplněno."
      : ai.state === "notNeeded"
      ? "Družstevní byt — přesná adresa není potřeba (v katastru se nedá ověřit), stačí lokalita z inzerátu. Zapsat ji můžeš."
      : ai.state === "unknown"
      ? "Označeno jako nedohledatelná."
      : "⚠ Zatím nevyplněno.";
  // Odkazy na bod z portálu na mapě — k ručnímu ověření (okno, fasáda…).
  const mapLinks = members
    .filter((m) => typeof m.lat === "number" && typeof m.lon === "number")
    .map((m) => `<a href="https://mapy.cz/zakladni?x=${m.lon}&y=${m.lat}&z=19" target="_blank" rel="noopener">${esc(SOURCE_LABELS[m.source] || m.source)} ↗</a>`)
    .join(" · ");
  const encId = encodeURIComponent(rep.id);
  // Údaje, které uživatel označil jako nezjistitelné (úkol "Doplnit chybějící údaje" je nehlídá) —
  // tady jde označení vrátit zpět.
  const unknownKeys = parseUnknownFields(members);
  const unknownFieldsHtml = unknownKeys.length
    ? `<div class="muted">Označeno jako nezjistitelné: ${esc(labelsOf(unknownKeys).join(", "))}.
        <form class="ajax-form address-retry" method="post" action="/byt/${encId}/nezjistitelne"><input type="hidden" name="fields" value="${esc(unknownKeys.join(","))}"><button type="submit" name="mode" value="clear" class="btn-secondary">Vrátit do úkolů</button></form></div>`
    : "";
  const suggestionHtml =
    ai.state === "missing" && resolution.level === "medium"
      ? `<div class="address-hint"><strong>Návrh:</strong> ${esc(resolution.text)} <span class="muted">(${esc(describeEvidence(resolution))} — nedostatečně jisté, aby se doplnilo samo)</span>
          <form class="ajax-form address-suggest" method="post" action="/byt/${encId}/adresa">
            <input type="hidden" name="exact_address" value="${esc(resolution.text)}"><input type="hidden" name="unit_number" value="${esc(ai.unit || "")}">
            <button type="submit" name="mode" value="save">Použít návrh</button>
          </form></div>`
      : "";
  const evidenceHtml =
    ai.auto && resolution.level === "high"
      ? `<p class="muted">Důvod: ${esc(describeEvidence(resolution))}.</p>`
      : ai.state === "missing" && resolution.reasons.length
      ? `<p class="muted">Automaticky nepřiřazeno: ${resolution.reasons.map(esc).join(" ")}</p>`
      : "";
  const retryHtml =
    ai.state === "unknown" || ai.autoOff
      ? `<form class="ajax-form address-retry" method="post" action="/byt/${encId}/adresa"><button type="submit" name="mode" value="auto" class="btn-secondary">🔄 Zkusit znovu automaticky</button></form>`
      : "";
  const latest = latestChange(events);
  const updates = updatesChips(earliestListedAt(members), latest, changeSources(members, events, latest));
  // Prodej a katastr: tytéž údaje a stejné hlídání plomb jako ve frontě Katastr.
  const watchFor = createWatchResolver(db, allListings, actx.groups, Date.now(), actx);
  const saleTrack = buildSaleTrack(members, events, Date.now(), watchFor(agroup));
  // Zmizelý byt bez rezervace nemá rozvrh, ale jde u něj poznat, že se v katastru ověřit nedá.
  const goneRemovedAt = !saleTrack && status === "removed" && !verdict ? latestRemovedAt(members) : null;
  const goneWatch = goneRemovedAt ? watchFor(agroup)(goneRemovedAt) : null;
  // Podklady k ověření ceny jen u bytů, kde se o prodeji vůbec uvažuje (ne u bytu v nabídce a ne po "Neprodáno").
  const discount = discountFromGroups(actx.groups).discount;
  const knScan = kn?.building?.isknId ? loadKnScans(db).get(kn.building.isknId) : null;
  const saleSectionPacket =
    status !== "active" && verdict !== "withdrawn"
      ? renderKnPacket({
          members,
          lookup: knLookupText({ rep, params: mergeParams(members), address: bestAddress(members), city: extractCity(bestAddress(members), REGION_WATCH), ai, kn, lv: pickOwnValue(members, "lv_number") }),
          scan: knScan,
          unitNumber: parseUnitNumber(ai.unit) ?? parseUnitNumber(pickOwnValue(members, "kn_auto_unit")),
          knFiledAt: pickOwnValue(members, "kn_filed_at"),
          plombaEnd: pickOwnValue(members, "kn_plomba_end"),
          lastPrice: bestPrice(members),
          verifiedPrice: pickOwnValue(members, "verified_sale_price_czk"),
          discount,
        })
      : "";
  const mergeSectionHtml = renderMergeSection(group, actx.groups);
  // Události domu z katastru, které appka nepřiřadila k žádnému bytu a které se mohou týkat tohohle (viz kn-event-flats.js).
  const knBuildingId = kn?.building?.isknId ?? null;
  const houseEvents =
    knBuildingId != null && status !== "active"
      ? houseEventsForGroup(
          loadKnEvents(db).filter((e) => e.building_id === knBuildingId),
          groupsByBuilding(actx).get(knBuildingId) ?? [],
          agroup
        )
      : [];
  const saleSectionHtml = renderSaleSection({
    unverifiable: Boolean(saleTrack?.unverifiable || goneWatch?.unverifiable),
    rep,
    members,
    status,
    verdict,
    track: saleTrack,
    addressInfo: ai,
    scan: saleTrack && kn?.building?.isknId ? loadKnScans(db).get(kn.building.isknId) : null,
    discount,
    packet: saleSectionPacket,
    houseEvents,
  });

  return `
    <p><a href="/byty">← Zpět na seznam</a></p>
    <div class="detail-heading">
      <h1>${starred ? "⭐ " : ""}${esc(rep.disposition || "")} ${rep.area_m2 ? `${rep.area_m2} m²` : ""}</h1>
      <div class="row-actions row-actions--detail">${rowActionButtons(rep.id, starred, hidden)}</div>
    </div>
    <p>
      <span class="badge" style="background:${st.color}">${esc(st.text)}</span>
      ${group.merged ? `· nalezeno na ${new Set(members.map((m) => m.source)).size} portálech` : ""}
    </p>
    <ul class="source-links">${sourceLinks}</ul>
    <p><a href="/byt/${encodeURIComponent(rep.id)}/kalkulacka">🧮 Kalkulačka marže re-flipu</a></p>
    <p>${esc(rep.disposition || "—")} · ${rep.area_m2 ? `${rep.area_m2} m²` : "—"} · ${esc(priceLabel(members))}</p>
    <p>${esc(address)}</p>
    <h2 id="adresa">📍 Přesná adresa</h2>
    <p class="muted">
      Adresa výš je jen přibližná, odhadnutá z inzerátu. Tady si zapiš přesnou adresu a ideálně i jednotku — až inzerát
      zmizí, bude se podle toho byt hledat v katastru. <strong>${esc(addressStatusText)}</strong>
    </p>
    <form class="ajax-form address-form" method="post" action="/byt/${encodeURIComponent(rep.id)}/adresa">
      <label>Adresa (ulice, č.p. / č.o., obec)<input type="text" name="exact_address" value="${esc(ai.exact)}" placeholder="např. Lukesova 1234, ${esc(REGION_WATCH.locations[0].label)}" maxlength="200" autocomplete="off" data-address-suggest></label>
      <label>Jednotka (číslo jednotky nebo bytu)<input type="text" name="unit_number" value="${esc(ai.unit)}" placeholder="např. 1234/12" maxlength="60"></label>
      <div class="address-actions">
        <button type="submit" name="mode" value="save">Uložit adresu</button>
        <button type="submit" name="mode" value="unknown" class="btn-secondary">Adresa nedohledatelná</button>
      </div>
    </form>
    ${suggestionHtml}
    ${evidenceHtml}
    ${knHtml}
    ${ruianHint}
    ${retryHtml}
    ${mapLinks ? `<p class="muted">Bod z portálu na mapě: ${mapLinks}</p>` : ""}
    ${saleSectionHtml}
    ${mergeSectionHtml}
    <div class="row-updates">${updates}</div>
    ${gallery ? `<div class="gallery">${gallery}</div>` : ""}
    ${paramRows ? `<h2>Parametry</h2><table class="params">${paramRows}</table>` : ""}
    ${descriptionHtml ? `<h2>Popis</h2>${descriptionHtml}` : ""}

    <h2>Časová osa</h2>
    <ul class="timeline">${timeline}</ul>

    <h2>Doplnit parametry</h2>
    <form method="post" action="/byt/${encodeURIComponent(rep.id)}/params">
      ${PARAM_OVERRIDE_FIELDS.map(({ column, label }) => `<label>${esc(label)}${paramOverrideFieldHtml(column, params[column])}</label>`).join("")}
      <button type="submit">Uložit</button>
    </form>

    ${unknownFieldsHtml}
    <h2>Vlastní hodnocení a poznámky</h2>
    <form method="post" action="/byt/${encodeURIComponent(rep.id)}/notes">
      <label>Adresa / lokalita<input type="text" name="address" value="${esc(address)}"></label>
      <label>Plocha (m²)<input type="number" name="area_m2" value="${rep.area_m2 ?? ""}" step="0.1"></label>
      ${OWN_FIELDS.map(
        ({ column, label }) => `<label>${esc(label)}${ownFieldSelectHtml(column, pickOwnValue(members, column))}</label>`
      ).join("")}
      <label>Motivace prodávajícího<input type="text" name="seller_motivation" value="${esc(pickOwnValue(members, "seller_motivation"))}" placeholder="dědictví, rozvod, stěhování…"></label>
      <label>Poznámka<textarea name="notes" rows="3">${esc(pickOwnValue(members, "notes"))}</textarea></label>
      <button type="submit">Uložit</button>
    </form>`;
}

// Query string → vstupy kalkulačky (viz flip-calculator.js). `f=1` (skryté
// pole formuláře) rozlišuje "čerstvě otevřená stránka" (žádné parametry v
// URL — vezmi rozumné výchozí hodnoty + cenu/plochu bytu) od "formulář byl
// odeslaný" (i kdyby uživatel nastavil hodnoty shodou okolností stejné jako
// výchozí, nebo odškrtl checkbox — nezaškrtnuté <input type="checkbox">
// se v query stringu vůbec neobjeví, takže "chybí" NENÍ totéž co "ještě
// nikdy neodesláno").
function parseFlipQuery(searchParams, rep) {
  const submitted = searchParams.get("f") === "1";
  const num = (key, fallback) => {
    if (!submitted) return fallback;
    const raw = searchParams.get(key);
    if (raw == null || raw === "") return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  };
  return {
    salePriceCzk: num("salePriceCzk", null),
    currentAskingPriceCzk: submitted ? num("currentAskingPriceCzk", null) : rep.price_czk ?? null,
    areaM2: submitted ? num("areaM2", null) : rep.area_m2 ?? null,
    renoRatePerM2Czk: num("renoRatePerM2Czk", DEFAULT_FLIP_INPUTS.renoRatePerM2Czk),
    kitchenCostCzk: num("kitchenCostCzk", DEFAULT_FLIP_INPUTS.kitchenCostCzk),
    clearingCostCzk: num("clearingCostCzk", DEFAULT_FLIP_INPUTS.clearingCostCzk),
    photographerCostCzk: num("photographerCostCzk", DEFAULT_FLIP_INPUTS.photographerCostCzk),
    lawyerCostCzk: num("lawyerCostCzk", DEFAULT_FLIP_INPUTS.lawyerCostCzk),
    sellViaAgent: submitted ? searchParams.get("sellViaAgent") === "on" : true,
    agentCommissionPct: num("agentCommissionPct", DEFAULT_FLIP_INPUTS.agentCommissionPct),
    vatPct: num("vatPct", DEFAULT_FLIP_INPUTS.vatPct),
    carryMonthlyCostCzk: num("carryMonthlyCostCzk", DEFAULT_FLIP_INPUTS.carryMonthlyCostCzk),
    carryMonths: num("carryMonths", DEFAULT_FLIP_INPUTS.carryMonths),
    targetMarginPct: num("targetMarginPct", DEFAULT_FLIP_INPUTS.targetMarginPct),
  };
}

function formatSignedCzk(n) {
  if (n == null) return "—";
  // Zaokrouhlení nesmí chybět — vstup bývá výsledek procentního počtu
  // (provize RK apod.), takže skoro nikdy není celé číslo; bez zaokrouhlení
  // by `toLocaleString` ukázalo i haléře desetinných míst ("−1 071 327,662 Kč").
  const rounded = Math.round(Math.abs(n));
  const sign = n > 0 ? "+" : n < 0 ? "−" : "";
  return `${sign}${formatCzk(rounded)}`;
}

/**
 * Kalkulačka marže re-flipu (`/byt/:id/kalkulacka`) — implementuje
 * uživatelovu vlastní metodiku (viz flip-calculator.js): zadá se odhad
 * prodejní ceny po reku (appka ho sama neodhaduje — návod cílí na
 * srovnatelné byty ze statistik, viz /stats), appka dopočítá náklady a
 * maximální nákupní cenu pro zvolenou cílovou marži. Klasický GET formulář
 * s tlačítkem "Přepočítat" (ne auto-submit jako v tabulce srovnání) — na
 * rozdíl od jednopolíčkových buněk tabulky tu uživatel typicky ladí víc
 * polí najednou, než chce nový výpočet.
 */
function renderFlipCalculator(rep, inputs, result) {
  const encId = encodeURIComponent(rep.id);
  const fmt = (n) => formatCzk(n != null ? Math.round(n) : null);
  // Barevné pásmo patří VÝHRADNĚ ke kontrolnímu srovnání s dnešní
  // inzerovanou cenou — maximální nákupní cena zůstává neutrální (černá),
  // je to jen dopočítané číslo, ne hodnocení "dobrý/špatný deal". Tři
  // pásma podle SKUTEČNÉ marže, prahy přesně z návodu: pod 10 % oranžová,
  // 10–20 % tmavší žlutá, nad 20 % zelená.
  const marginTierClass = (m) => (m == null ? "" : m >= 20 ? "margin-good" : m >= 10 ? "margin-mid" : "margin-low");

  return `
    <p><a href="/byt/${encId}">← Zpět na byt</a></p>
    <h1>Kalkulačka marže re-flipu</h1>
    <p class="muted">
      ${esc(rep.disposition || "")} ${rep.area_m2 ? `${rep.area_m2} m²` : ""} — inzerováno za ${esc(priceLabel([rep]))}.
      Odhad prodejní ceny po reku si udělej ze srovnatelných bytů na <a href="/stats">statistikách</a>,
      appka dopočítá náklady a maximální nákupní cenu pro tvou cílovou marži.
    </p>

    <form method="get" action="/byt/${encId}/kalkulacka">
      <input type="hidden" name="f" value="1">
      <label>Odhad prodejní ceny po reku (Kč)<input type="number" name="salePriceCzk" value="${inputs.salePriceCzk ?? ""}" required></label>
      <label>Dnešní inzerovaná cena (Kč) — jen pro kontrolní srovnání<input type="number" name="currentAskingPriceCzk" value="${inputs.currentAskingPriceCzk ?? ""}"></label>
      <label>Plocha (m²)<input type="number" name="areaM2" value="${inputs.areaM2 ?? ""}" step="0.1"></label>
      <label>Sazba rekonstrukce (Kč/m²)<input type="number" name="renoRatePerM2Czk" value="${inputs.renoRatePerM2Czk}"></label>
      <label>Kuchyň a spotřebiče (Kč)<input type="number" name="kitchenCostCzk" value="${inputs.kitchenCostCzk}"></label>
      <label>Vyklizení (Kč)<input type="number" name="clearingCostCzk" value="${inputs.clearingCostCzk}"></label>
      <label>Fotograf (Kč)<input type="number" name="photographerCostCzk" value="${inputs.photographerCostCzk}"></label>
      <label>Advokát na kupní smlouvu (Kč)<input type="number" name="lawyerCostCzk" value="${inputs.lawyerCostCzk}"></label>
      <label class="checkbox-label"><input type="checkbox" name="sellViaAgent" ${inputs.sellViaAgent ? "checked" : ""}> Prodávat přes realitní kancelář</label>
      <label>Provize RK (%)<input type="number" name="agentCommissionPct" value="${inputs.agentCommissionPct}" step="0.1"></label>
      <label>DPH na provizi (%)<input type="number" name="vatPct" value="${inputs.vatPct}" step="0.1"></label>
      <label>Carry náklady měsíčně (Kč)<input type="number" name="carryMonthlyCostCzk" value="${inputs.carryMonthlyCostCzk}"></label>
      <label>Předpokládaná doba realizace (měsíců)<input type="number" name="carryMonths" value="${inputs.carryMonths}"></label>
      <label>Cílová čistá marže (%)<input type="number" name="targetMarginPct" value="${inputs.targetMarginPct}" step="0.1"></label>
      <button type="submit">Přepočítat</button>
    </form>

    <h2>Náklady</h2>
    <table class="params">
      <tr><th>Rekonstrukce + vybavení celkem</th><td>${fmt(result.totalRenoCost)}</td></tr>
      <tr><th>Provize RK (vč. DPH)</th><td>${fmt(result.agentCommission)}</td></tr>
      <tr><th>Carry náklady celkem</th><td>${fmt(result.carryCost)}</td></tr>
      <tr><th>Náklady celkem (bez nákupní ceny)</th><td>${fmt(result.costsWithoutBuy)}</td></tr>
    </table>

    <h2>Výsledek</h2>
    <div class="flip-result">
      <div class="flip-result-headline">Maximální nákupní cena pro ${esc(String(inputs.targetMarginPct))} % marži</div>
      <div class="flip-result-value">${fmt(result.maxBuyPrice)}</div>
      <div class="flip-result-margin">Zisk při cílové marži: ${formatSignedCzk(result.profitAtMaxBuy)} (pevné % z prodejní ceny — vyšší náklady se projeví v nižší nákupní ceně výš, ne v tomhle čísle)</div>
    </div>
    ${
      inputs.currentAskingPriceCzk != null && result.marginAtAsking != null
        ? `<div class="flip-result flip-result--secondary ${marginTierClass(result.marginAtAsking)}">
            <div class="flip-result-headline">Při dnešní inzerované ceně (${fmt(inputs.currentAskingPriceCzk)})</div>
            <div class="flip-result-value">${formatSignedCzk(result.profitAtAsking)} <span class="flip-result-margin">(${result.marginAtAsking.toFixed(1)} % marže)</span></div>
          </div>`
        : ""
    }
    <p class="muted">Marže = čistý zisk ÷ celkové náklady (vč. nákupní ceny) × 100. Cíl 20–30 % je kvalitní deal, 10–20 % okrajové, pod 10 % nedoporučeno.</p>`;
}

const NOTIFICATION_TYPES = {
  reserved: { icon: "🔒", label: "Rezervace", empty: "Zatím žádná rezervace nebyla zaznamenána." },
  gone: { icon: "🚪", label: "Zmizelo po rezervaci", empty: "Zatím žádný rezervovaný byt nezmizel z nabídky." },
  kn: { icon: "🏛️", label: "Katastr", empty: "Zatím žádná změna v katastru (sleduje se při kontrole domů přes API katastru)." },
  price: { icon: "💰", label: "Změny cen", empty: "Zatím žádná změna ceny nebyla zaznamenána." },
  new: { icon: "🆕", label: "Nové nabídky", empty: "Zatím žádná nová nabídka (sledují se od zapnutí upozornění)." },
};

// Jednotka v katastru slovy: "jednotka 412/12 (LV 6319)".
function knUnitText(d) {
  return `jednotka ${d.unit}${d.lv ? ` (LV ${d.lv})` : ""}`;
}

// Co s událostí domu, kterou appka nepřiřadila k bytu: ověřit, jestli je to byt, který v domě sledujeme.
function houseEventHint(n) {
  const count = n.candidates?.length ?? 0;
  if (n.group || !count) return "";
  return count === 1 ? "; ověř, jestli je to tenhle byt" : `; v domě sledujeme ${count} bytů — ověř, který to je`;
}

// Věta o tom, co se stalo (druhá řádka upozornění).
function notificationHeadline(n) {
  if (n.type === "price") {
    const { oldPrice, newPrice } = n.detail;
    const diff =
      oldPrice != null && newPrice != null
        ? ` (${newPrice < oldPrice ? "−" : "+"}${formatCzk(Math.abs(newPrice - oldPrice))})`
        : "";
    return `Změna ceny: ${priceText(oldPrice)} → ${priceText(newPrice)}${diff}`;
  }
  if (n.type === "gone") return "Zmizelo z nabídky po rezervaci — možný prodej";
  if (n.type === "kn") {
    const d = n.detail;
    if (n.kind === "filing") return `Vklad podán v katastru — ${knUnitText(d)}, návrh přijat ${formatKnDay(d.filedAt)}${d.via === "building" ? " (odhad)" : ""}`;
    if (n.kind === "plomba") return `Nová plomba v domě — ${knUnitText(d)}, podáno ${formatKnDay(d.filedAt)}${houseEventHint(n)}`;
    if (n.kind === "ended")
      return n.group
        ? `Řízení o vkladu skončilo — ${knUnitText(d)}${d.state ? `, stav „${d.state}“` : ""}; ${
            d.stillRunning ? "na jednotce ale běží další řízení (skončit mohla zástava) — cena se připomene, až skončí i to" : "teď jde zjistit kupní cenu"
          }`
        : `Řízení o vkladu v domě skončilo — ${knUnitText(d)}${d.state ? `, stav „${d.state}“` : ""}${houseEventHint(n)}`;
  }
  return n.type === "reserved" ? "Rezervováno" : "Nová nabídka";
}

// Jedno upozornění jako odkaz — na zvoneček i na přehled. Změna v katastru vede na část "Prodej a katastr" v detailu
// bytu. Událost domu, kterou appka k bytu nepřiřadila, vede na jediný byt, kterého se může týkat (a v detailu se dá
// potvrdit); je-li jich víc, na hledání bytů podle adresy domu; není-li žádný, do fronty Katastr.
function notificationItemHtml(n, seenAt) {
  const sources = [...n.sources].map((s) => SOURCE_LABELS[s] || s).join(" + ");
  const isNew = n.occurredAt > seenAt ? " notif--new" : "";
  const meta = (extra = "") => [notificationHeadline(n), formatDate(n.occurredAt), sources].filter(Boolean).map(esc).join(" · ") + extra;
  const group = n.group ?? (n.candidates?.length === 1 ? n.candidates[0] : null);
  if (!group) {
    const place = n.detail?.address || "Dům ve sledovaném okolí";
    const street = String(n.detail?.address ?? "").split(",")[0].trim();
    const href = n.candidates?.length > 1 && street ? `/byty?q=${encodeURIComponent(street)}` : "/kontrola";
    return `<a class="notif${isNew}" href="${href}">
        <span class="notif-title">${NOTIFICATION_TYPES[n.type].icon} ${esc(place)}</span>
        <span class="notif-meta">${meta()}</span>
      </a>`;
  }
  const members = group.members;
  const rep = primaryListing(members);
  const title = cardTitle(rep, bestAddress(members), priceLabel(members));
  const status = mergedStatus(members);
  // Rezervace mohla mezitím skončit (zrušená, byt prodán/stažen) — ať to
  // upozornění neklame. Stejně tak zmizení po rezervaci, když se byt vrátil.
  const stale =
    (n.type === "reserved" && status !== "reserved") || (n.type === "gone" && status !== "removed" && status !== "sold");
  const now = stale ? ` · <em>nyní: ${esc((STATUS_LABELS[status] || { text: status }).text)}</em>` : "";
  const anchor = n.type === "kn" ? "#prodej" : "";
  return `<a class="notif${isNew}" href="/byt/${encodeURIComponent(rep.id)}${anchor}">
        <span class="notif-title">${NOTIFICATION_TYPES[n.type].icon} ${esc(title)}</span>
        <span class="notif-meta">${meta(now)}</span>
      </a>`;
}

// Stránka zvonečku: rezervace, změny cen a nové nabídky, nepřečtená
// zvýrazněná. Zobrazení stránky je NEoznačí jako přečtená — to dělá až
// tlačítko, ať upozornění nezmizí jen proto, že se stránka omylem otevřela.
function renderNotifications(db, typeFilter) {
  const all = getNotifications(db, { withCandidates: true });
  const seenAt = getNotificationsSeenAt(db);
  const unread = countUnread(all, seenAt);
  const notifications = typeFilter && NOTIFICATION_TYPES[typeFilter] ? all.filter((n) => n.type === typeFilter) : all;

  const items = notifications.map((n) => notificationItemHtml(n, seenAt)).join("");

  const pills = [["", "Vše"], ...Object.entries(NOTIFICATION_TYPES).map(([key, t]) => [key, t.label])]
    .map(([key, label]) => {
      const count = key ? all.filter((n) => n.type === key).length : all.length;
      return `<a class="filter ${(typeFilter || "") === key ? "active" : ""}" href="/upozorneni${key ? `?typ=${key}` : ""}">${esc(label)} (${count})</a>`;
    })
    .join("");

  const empty = typeFilter && NOTIFICATION_TYPES[typeFilter] ? NOTIFICATION_TYPES[typeFilter].empty : "Zatím žádná upozornění.";
  return `
    <h1>Upozornění</h1>
    <div class="filters">${pills}</div>
    ${
      unread
        ? `<form method="post" action="/upozorneni/precteno" class="mark-read-form"><button type="submit">Označit vše jako přečtené (${unread})</button></form>`
        : ""
    }
    <div class="notifs">${items || `<p class="empty">${esc(empty)}</p>`}</div>`;
}

// Malá karta bytu pro přehled (fotka, kde, za kolik, jedna poznámka).
function miniCardHtml(e, noteHtml = "") {
  const photo = e.thumb ? `<img src="/photos/${encodeURIComponent(e.thumb.replace(/^photos[\\/]/, ""))}" loading="lazy" alt="" onerror="this.remove()">` : "";
  const specs = [e.rep.disposition, e.rep.area_m2 ? `${e.rep.area_m2} m²` : null].filter(Boolean).join(", ");
  return `<a class="mini" href="/byt/${encodeURIComponent(e.rep.id)}">
      <div class="mini-photo">${photo}</div>
      <div class="mini-body">
        <div class="mini-title">${esc(specs ? `Byt ${specs}` : "Byt")}</div>
        <div class="mini-place">${esc(e.address || "")}</div>
        <div class="mini-price">${esc(e.priceLabel)}</div>
        ${noteHtml}
      </div>
    </a>`;
}

// Tlačítko "Aktualizovat teď" + stav sběru nad pásem čísel. Dokud sběr běží, je
// tlačítko neaktivní a stránka se sama obnovuje (viz layout, refresh), po
// dokončení ukáže výsledek.
function refreshPanelHtml(sub) {
  const running = trackRunning();
  const button = running
    ? `<button type="button" disabled>⏳ Aktualizuji…</button>`
    : `<form method="post" action="/aktualizovat" class="refresh-form"><button type="submit">🔄 Aktualizovat teď</button></form>`;
  let status = "";
  if (running) {
    status = `<p class="refresh-status refresh-status--running">Stahuji nové nabídky z portálů — obvykle to trvá pár minut, stránka se obnoví sama.</p>`;
  } else if (lastManualRun && Date.now() - Date.parse(lastManualRun.finishedAt) < 30 * 60 * 1000) {
    status = `<p class="refresh-status refresh-status--${lastManualRun.ok ? "done" : "error"}">${lastManualRun.ok ? "✅" : "⚠️"} ${esc(lastManualRun.message)}</p>`;
  }
  return `<div class="refresh-panel">${button}${sub ? `<span class="muted">${esc(sub)}</span>` : ""}</div>${status}`;
}

// Přehled (úvodní stránka): co je nového a co čeká na rozhodnutí. Počty a výběry
// počítá dashboard.js, tady se jen skládá HTML. Všechno vede do existujících
// pohledů (filtry přehledu bytů, zvoneček, fronta Katastr) — žádná nová data.
function renderDashboard(db) {
  const now = Date.now();
  const entries = computeEntries(db);
  const notifications = getNotifications(db, { withCandidates: true });
  const seenAt = getNotificationsSeenAt(db);
  const byListing = indexEntriesByListing(entries);

  const weekDrops = recentPriceDrops(notifications, byListing, { now, days: 7, limit: Infinity }).length;
  const snap = marketSnapshot(entries, { now, weekDrops });
  const todo = attention(entries);
  const offers = recentOffers(entries);
  const sales = recentSales(entries);
  const drops = recentPriceDrops(notifications, byListing, { now });
  const unread = countUnread(notifications, seenAt);

  const lastRun = relativeTime(db.prepare("SELECT MAX(last_seen_at) AS t FROM listings").get()?.t, now);
  const lastScan = relativeTime(db.prepare("SELECT MAX(scanned_at) AS t FROM kn_scans").get()?.t, now);
  // Cloudový sběrač (cloud/README.md): když je zapnutý a poslední snímek je starý, ať je to vidět hned.
  const cloudNote = process.env.TRH_SNAPSHOT_REPO ? staleSnapshotNote(latestSnapshotAt(process.env.TRH_SNAPSHOT_REPO, REGION.key)) : null;
  const sub = [lastRun ? `Poslední sběr nabídek: ${lastRun}` : null, lastScan ? `poslední kontrola katastru: ${lastScan}` : null, cloudNote ? `⚠ ${cloudNote}` : null].filter(Boolean).join(" · ");

  const kpi = (href, num, label, note = "") =>
    `<a class="kpi" href="${href}"><span class="kpi-num">${esc(num)}</span><span class="kpi-label">${esc(label)}</span>${note ? `<span class="kpi-note">${esc(note)}</span>` : ""}</a>`;
  const kpis = [
    kpi("/byty?status=active", String(snap.active), "v nabídce", snap.newThisWeek ? `+${snap.newThisWeek} nových za týden` : "žádné nové za týden"),
    kpi("/byty?status=reserved", String(snap.reserved), "rezervováno"),
    kpi("/byty?status=possible", String(snap.pending), "čeká na ověření", "prodané bez potvrzené ceny"),
    kpi("/byty?status=sold", String(snap.confirmed), "prodáno", "s potvrzenou cenou"),
    kpi("/upozorneni?typ=price", String(snap.dropsThisWeek), "slev za týden"),
    kpi("/stats", snap.medianPricePerM2 != null ? new Intl.NumberFormat("cs-CZ").format(snap.medianPricePerM2) : "—", "Kč/m² (medián)", "u bytů v nabídce"),
  ].join("");

  // Úkoly s pár byty ukážou rovnou odkazy na ně; u dlouhého seznamu (adresy,
  // chybějící údaje) stačí počet a odkaz na filtrovaný pohled.
  const flatName = (e) => [e.rep.disposition, e.rep.area_m2 ? `${e.rep.area_m2} m²` : null].filter(Boolean).join(" ") + (e.address ? `, ${e.address}` : "") || "Byt";
  // Adresy se vyřizují rovnou z úkolu: návrh jde potvrdit jedním kliknutím (stejná
  // akce jako "Použít návrh" v detailu) a adresu, která nejde zjistit, označit
  // jako nedohledatelnou — byt pak z úkolů zmizí (v detailu jde vrátit zpět přes
  // "Zkusit znovu automaticky"), ať úkol nevisí donekonečna.
  const ADDRESS_ROWS = 8;
  const unreachableForm = (encId) =>
    `<form class="ajax-form" method="post" action="/byt/${encId}/adresa"><button type="submit" name="mode" value="unknown" class="btn-secondary" title="Adresu nejde zjistit — byt z úkolů zmizí. Vrátit jde v detailu bytu (Zkusit znovu automaticky).">Nedohledatelná</button></form>`;
  const addressTaskList = (t) => {
    const rows = t.entries
      .slice(0, ADDRESS_ROWS)
      .map((e) => {
        const encId = encodeURIComponent(e.rep.id);
        const name = `<a href="/byt/${encId}">${esc(truncate(flatName(e), 40))}</a>`;
        if (t.key === "confirmAddress") {
          return `<li class="task-confirm">${name} → <strong>${esc(e.addressInfo.suggestion)}</strong> <span class="muted">(${esc(truncate(e.addressInfo.suggestionWhy ?? "", 80))})</span>
          <form class="ajax-form" method="post" action="/byt/${encId}/adresa"><input type="hidden" name="exact_address" value="${esc(e.addressInfo.suggestion)}"><button type="submit" name="mode" value="save">✓ Potvrdit</button></form>${unreachableForm(encId)}</li>`;
        }
        return `<li class="task-confirm">${name} <a class="muted" href="/byt/${encId}#adresa">doplnit v detailu</a>${unreachableForm(encId)}</li>`;
      })
      .join("");
    const more = t.count > ADDRESS_ROWS ? `<li class="muted"><a href="${t.href}">… a dalších ${t.count - ADDRESS_ROWS}</a></li>` : "";
    return `<ul class="task-confirm-list">${rows}${more}</ul>`;
  };
  const todoItems = todo.tasks
    .map((t) => {
      if (t.key === "confirmAddress") {
        return `<li><a href="${t.href}"><strong>${esc(t.label)}</strong> (${t.count})</a> <span class="muted">— ${esc(t.why)}</span>${addressTaskList(t)}</li>`;
      }
      if (t.key === "missingData") {
        const rows = t.entries
          .slice(0, ADDRESS_ROWS)
          .map((e) => {
            const encId = encodeURIComponent(e.rep.id);
            const keys = missingEssentials(e);
            return `<li class="task-confirm"><a href="/byt/${encId}">${esc(truncate(flatName(e), 40))}</a> <span class="muted">chybí: ${esc(labelsOf(keys).join(", "))}</span>
          <form class="ajax-form" method="post" action="/byt/${encId}/nezjistitelne"><input type="hidden" name="fields" value="${esc(keys.join(","))}"><button type="submit" name="mode" value="mark" class="btn-secondary" title="Tenhle údaj se nedá zjistit — byt z úkolu zmizí. Vrátit jde v detailu bytu.">Nezjistitelné</button></form></li>`;
          })
          .join("");
        const more = t.count > ADDRESS_ROWS ? `<li class="muted"><a href="${t.href}">… a dalších ${t.count - ADDRESS_ROWS}</a></li>` : "";
        return `<li><a href="${t.href}"><strong>${esc(t.label)}</strong> (${t.count})</a> <span class="muted">— ${esc(t.why)}</span>
          <details class="task-details" data-keep-open="missingData"${t.count <= 3 ? " open" : ""}><summary>zobrazit a vyřídit</summary><ul class="task-confirm-list">${rows}${more}</ul></details></li>`;
      }
      if (t.key === "noAddress") {
        // Dlouhý seznam je sbalený (progressive disclosure); rozbalení zůstane i po vyřízení bytu (viz app.js).
        return `<li><a href="${t.href}"><strong>${esc(t.label)}</strong> (${t.count})</a> <span class="muted">— ${esc(t.why)}</span>
          <details class="task-details" data-keep-open="noAddress"${t.count <= 3 ? " open" : ""}><summary>zobrazit a vyřídit</summary>${addressTaskList(t)}</details></li>`;
      }
      const flats =
        t.count <= 4
          ? `<div class="task-flats">${t.entries.map((e) => `<a href="/byt/${encodeURIComponent(e.rep.id)}">${esc(truncate(flatName(e), 52))}</a>`).join(" · ")}</div>`
          : "";
      return `<li><a href="${t.href}"><strong>${esc(t.label)}</strong> (${t.count})</a> <span class="muted">— ${esc(t.why)}</span>${flats}</li>`;
    })
    .join("");
  const attentionBox = todoItems ? `<section class="attention"><h2>Čeká na tebe</h2><ul>${todoItems}</ul></section>` : "";

  const feed = notifications.slice(0, 8).map((n) => notificationItemHtml(n, seenAt)).join("");
  const offerCards = offers
    .map((e) => miniCardHtml(e, `<div class="mini-note">${e.status === "reserved" ? "🔒 rezervováno · " : ""}objeveno ${esc(relativeTime(e.discoveredAt, now))}</div>`))
    .join("");
  const saleCards = sales
    .map((e) => {
      const at = saleMoment(e);
      const info = saleInfoLine(e);
      return miniCardHtml(e, `<div class="mini-note">${at ? `${esc(formatDateOnly(at))} · ` : ""}💰 ${esc(info)}</div>`);
    })
    .join("");
  const dropCards = drops
    .map(({ entry, oldPrice, newPrice, pct }) =>
      miniCardHtml(entry, `<div class="mini-note">−${Math.round(pct * 100)} % · ${esc(formatCzk(oldPrice))} → ${esc(formatCzk(newPrice))}</div>`)
    )
    .join("");

  const card = (title, bodyHtml, emptyText, moreHref, moreLabel, badge = "") =>
    `<section class="dash-card"><h2><span>${esc(title)}</span>${badge}</h2>${bodyHtml || `<p class="empty">${esc(emptyText)}</p>`}<a class="dash-more" href="${moreHref}">${esc(moreLabel)} →</a></section>`;

  return `
    <h1>Přehled</h1>
    ${refreshPanelHtml(sub)}
    <div class="kpis">${kpis}</div>
    ${attentionBox}
    <div class="dash-grid">
      ${card("Aktuality", feed ? `<div class="notifs">${feed}</div>` : "", "Zatím žádná upozornění.", "/upozorneni", "Všechna upozornění", unread ? `<span class="dash-count">${unread} nepřečtených</span>` : "")}
      ${card("Nejnovější nabídky", offerCards ? `<div class="minis">${offerCards}</div>` : "", "Zatím žádné nabídky.", "/byty?status=active", "Všechny nabídky")}
    </div>
    <div class="dash-grid">
      ${card("Nejnovější prodeje", saleCards ? `<div class="minis">${saleCards}</div>` : "", "Zatím žádný prodaný byt.", "/byty?status=possible", "Všechny prodeje a ověřování")}
      ${card("Největší slevy (30 dní)", dropCards ? `<div class="minis">${dropCards}</div>` : "", "Za posledních 30 dní žádný byt nezlevnil.", "/upozorneni?typ=price", "Všechny změny cen")}
    </div>`;
}






// Seznam bytů za jedním průměrem — rozklikávací `<details>` uvnitř buňky
// (žádný JS potřeba), ať jde ověřit, ze kterých konkrétních nabídek číslo
// vzniklo, místo slepé důvěry holému průměru.
function renderStatsItemsList(items, discount) {
  const rows = items
    .map((it) => {
      const verifiedBadge =
        it.basis === "verified"
          ? ` <span class="muted">(ověřeno)</span>`
          : it.basis === "assumed"
          ? ` <span class="muted">(nejde ověřit — poslední cena −${percent(discount.base)} %)</span>`
          : it.basis === "pending"
          ? ` <span class="muted">(čeká na ověření v katastru — poslední cena −${percent(discount.base)} %)</span>`
          : "";
      const areaLabel = it.areaM2 ? `, ${it.areaM2} m²` : "";
      const evidenceLabel = { sold: "prodáno", gone: "zmizelo po rezervaci", reserved: "rezervováno" }[it.evidence];
      return `<li><a href="/byt/${encodeURIComponent(it.id)}">${esc(it.address)}${areaLabel}</a> — ${formatCzk(Math.round(it.pricePerM2))}/m²${verifiedBadge}${evidenceLabel ? ` <span class="muted">· ${evidenceLabel}</span>` : ""}</li>`;
    })
    .join("");
  return `<details class="stats-items"><summary>${flatsCount(items.length)}</summary><ul>${rows}</ul></details>`;
}

// Průměr s rozpětím: odhady (poslední cena −X %) jsou nejistější než ověřené ceny, proto se vedle průměru
// ukáže, kam až se průměr dostane při slevě o 5 p. b. víc a míň (viz price-discount.js). Bez odhadů
// (všechny ceny ověřené) je rozpětí nulové a nezobrazuje se.
function renderAvgWithRange(d, discount) {
  const range = d.avgLow !== d.avgHigh ? `<div class="muted">při slevě ${discountRangeLabel(discount.base)}: ${formatCzk(d.avgLow)}–${formatCzk(d.avgHigh)}/m²</div>` : "";
  return `${formatCzk(d.avg)}/m²${range}`;
}

function renderCityStatsTable(cityStats, discount) {
  const body = cityStats.dispositions
    .map(
      (d) => `<tr>
        <td>${esc(d.disposition)}</td>
        <td>${renderStatsItemsList(d.items, discount)}${d.verifiedCount ? ` <span class="muted">(${d.verifiedCount}× ověřeno)</span>` : ""}${d.assumedCount ? ` <span class="muted">(${d.assumedCount}× nejde ověřit −${percent(discount.base)} %)</span>` : ""}${d.pendingCount ? ` <span class="muted">(${d.pendingCount}× čeká na ověření −${percent(discount.base)} %)</span>` : ""}</td>
        <td>${renderAvgWithRange(d, discount)}</td>
        <td class="muted">${formatCzk(d.min)}–${formatCzk(d.max)}/m²</td>
      </tr>`
    )
    .join("");
  return `<h3>${esc(cityStats.city)} <span class="muted">(${cityStats.totalCount})</span></h3>
    <table class="stats-table">
      <thead><tr><th>Dispozice</th><th>Počet</th><th>Průměr</th><th>Rozsah</th></tr></thead>
      <tbody>${body}</tbody>
    </table>`;
}

function renderStats(db) {
  // Skryté (křížkem vyřazené) položky se do statistik nepočítají — hidden
  // je uživatelovo "tohle mě nezajímá", stejná úvaha jako v přehledu.
  const entries = computeEntries(db).filter((e) => !e.hidden);

  // Počítáno na SKUPINY (skutečné nemovitosti), ne syrové řádky — jinak by
  // stejný byt nalezený na 2 portálech vyšel v součtu jako 2 byty.
  const counts = { active: 0, reserved: 0, sold: 0, removed: 0 };
  for (const e of entries) counts[e.status]++;
  const soldVerified = entries.filter((e) => e.status === "sold" && e.verifiedSalePrice != null).length;
  const soldAssumed = entries.filter((e) => e.status === "sold" && effectivePriceForStats(e).basis === "assumed").length;
  const soldPending = entries.filter((e) => e.status === "sold" && effectivePriceForStats(e).basis === "pending").length;
  const discountBase = entryDiscount(entries[0]);
  const countRows = Object.entries(counts)
    .map(
      ([k, n]) =>
        `<li>${esc(STATUS_LABELS[k].text)}: <strong>${n}</strong>${
          k === "sold" && n ? ` <span class="muted">(ověřená cena ${soldVerified}; odhad −${percent(discountBase)} % z poslední ceny: čeká na ověření ${soldPending}, nejde ověřit ${soldAssumed})</span>` : ""
        }</li>`
    )
    .join("");
  const mergedCount = entries.filter((e) => e.g.merged).length;

  const cutoff = Date.now() - 90 * 24 * 60 * 60 * 1000;
  const removedRecentWithData = entries.filter(
    (e) =>
      (e.status === "removed" || e.status === "sold") &&
      e.saleVerdict !== "withdrawn" &&
      e.removedAt &&
      new Date(e.removedAt).getTime() >= cutoff &&
      e.price != null &&
      e.rep.area_m2 != null
  );
  const avgPerM2 = removedRecentWithData.length
    ? Math.round(removedRecentWithData.reduce((sum, e) => sum + e.price / e.rep.area_m2, 0) / removedRecentWithData.length)
    : null;

  const renoStats = renovatedSaleStats(entries);
  const soldStats = almostSoldSaleStats(entries);
  const topStats = topSaleStats(entries);
  const topOverall = topStats.overall
    ? `Průměr ${formatCzk(topStats.overall.avg)}/m² (rozsah ${formatCzk(topStats.overall.min)}–${formatCzk(topStats.overall.max)}/m²${
        topStats.overall.verifiedCount ? `, ověřená cena u ${topStats.overall.verifiedCount}` : ""
      })${
        topStats.overall.avgLow !== topStats.overall.avgHigh
          ? `; při slevě ${discountRangeLabel(topStats.discount.base)} u odhadů ${formatCzk(topStats.overall.avgLow)}–${formatCzk(topStats.overall.avgHigh)}/m²`
          : ""
      }.`
    : "";
  // Kde se bere sleva u odhadů a jak spolehlivá je: pevná, dokud není dost ověřených prodejů (price-discount.js).
  const discountNote = soldStats.discount.calibrated
    ? `Sleva ${percent(discountBase)} % je odvozená z ${soldStats.discount.samples} ověřených prodejů (medián rozdílu mezi poslední inzerovanou a kupní cenou).`
    : `Sleva je zatím pevných ${percent(discountBase)} % — ověřených prodejů je ${soldStats.discount.samples} z ${MIN_CALIBRATION_SAMPLES} potřebných; od ${MIN_CALIBRATION_SAMPLES} ji appka odvodí sama ze skutečných cen.`;
  const goneAfterReservation = entries.filter((e) => e.almostSold && e.status === "removed").length;
  const justReserved = entries.filter((e) => e.almostSold && e.status === "reserved").length;

  return `
    <p><a href="/byty">← Zpět na seznam</a></p>
    <h1>Statistiky</h1>
    <ul>${countRows}</ul>
    <p class="muted">Z toho ${mergedCount} nemovitostí nalezeno na víc portálech zároveň — <a href="/slouceni">zkontrolovat sloučení</a>.</p>
    <h2>Zmizelé z nabídky za posledních 90 dní</h2>
    <p>${
      removedRecentWithData.length
        ? `${removedRecentWithData.length} bytů, průměr ${formatCzk(avgPerM2)}/m² (z poslední evidované ceny, ne nutně skutečná prodejní cena)`
        : "Zatím žádná data."
    }</p>

    <h2>Prodané a téměř jistě prodané byty</h2>
    <p class="muted">
      Byty, které jsou aspoň částečně prodané: prodané (podle katastru, nebo podle portálu), po rezervaci zmizelé z nabídky
      (${goneAfterReservation}× — téměř jistý prodej) a zatím jen rezervované (${justReserved}× — kupec už je, rezervace ale ještě může
      padnout; pak byt z přehledu sám zmizí). U každého bytu je vidět, na čem prodej stojí. Bez ohledu na stav bytu. Cena: ověřená
      z katastru (nebo zadaná ručně); dokud není, počítá se poslední inzerovaná cena snížená o ${percent(discountBase)} % (kupní cena
      bývá nižší než inzerovaná) — „čeká na ověření v katastru“, a u bytů, které se v katastru ověřit nedají (družstevní, dům bez
      jednotek), „nejde ověřit“. Jakmile cenu ověříš, nahradí odhad. Zmizelé byty bez rezervace sem
      nepatří, to je jen možný prodej. Skutečnou cenu můžeš zadat u bytu (Katastr → Vyřízené → Znám cenu, nebo v detailu).
      Celkem ${soldStats.totalEligible} bytů se známou cenou/m².
    </p>
    <p class="muted">
      <strong>Rozpětí:</strong> u průměrů s odhadem je pod číslem vidět, kam se průměr dostane při slevě ${discountRangeLabel(discountBase)} místo ${percent(discountBase)} %.
      Ověřené ceny se nehýbou, takže rozpětí vzniká jen z bytů s odhadem. ${discountNote}
    </p>
    ${soldStats.cities.length ? soldStats.cities.map((c) => renderCityStatsTable(c, soldStats.discount)).join("") : `<p class="muted">Zatím žádná data.</p>`}

    <h2>Byty v TOPu (prodané)</h2>
    <p class="muted">
      Za kolik se prodávají byty se stavem „V TOPu“ (nastavíš ve sloupci Stav v tabulce srovnání nebo v detailu bytu; nejde o
      ⭐ TOP z přehledu). Stejný vzorek a stejná cena jako v „Prodané a téměř jistě prodané byty“ výš, jen byty v TOPu. Nepočítají se
      do „Ceny po rekonstrukci“ — je to samostatný koš, ať se ceny levných a drahých rekonstrukcí nemíchají.
      Celkem ${topStats.totalEligible} bytů se známou cenou/m². ${topOverall}
    </p>
    ${topStats.cities.length ? topStats.cities.map((c) => renderCityStatsTable(c, topStats.discount)).join("") : `<p class="muted">Zatím žádný prodaný byt ve stavu „V TOPu“.</p>`}

    <h2>Ceny po rekonstrukci (prodané byty)</h2>
    <p class="muted">
      Byty zmizelé z nabídky nebo označené jako prodané, se stavem „Po rekonstrukci" (byty „V TOPu“ jsou zvlášť výš), případně ručně
      přehlasované přes sloupec „Ve statistice" v tabulce srovnání. Cena je ověřená prodejní, pokud ji máš dohledanou
      v katastru (nebo zadanou ručně). Jinak je to poslední inzerovaná cena před zmizením nebo u prodaného bytu snížená o
      ${percent(discountBase)} % (kupní cena bývá nižší než inzerovaná), označená „čeká na ověření v katastru“, případně „nejde ověřit“
      u družstevních bytů a domů bez jednotek. Celkem ${renoStats.totalEligible} bytů se známou cenou/m².
    </p>
    ${renoStats.cities.length ? renoStats.cities.map((c) => renderCityStatsTable(c, renoStats.discount)).join("") : `<p class="muted">Zatím žádná data.</p>`}`;
}

// Vývoj cen (/vyvoj, price-trend.js): parametry stránky česky v URL, ať se dá odkaz poslat nebo uložit.
const TREND_PERIOD_PARAMS = { tydny: "week", mesice: "month", ctvrtleti: "quarter" };

function trendRequest(searchParams) {
  const pick = (key) => (searchParams.get(key) || "").slice(0, 100) || null;
  const obdobi = pick("obdobi");
  const stav = pick("stav");
  return {
    obdobi: obdobi && Object.hasOwn(TREND_PERIOD_PARAMS, obdobi) ? obdobi : null,
    mesto: pick("mesto"),
    dispozice: pick("dispozice"),
    stav: CONDITION_FILTERS.some(([v]) => v === stav) ? stav : null,
  };
}

// Skryté byty se nepočítají (stejně jako ve Statistikách), začátek sledování se ale bere ze všech bytů — filtr
// ani skrytí ho nesmí posunout.
function computeTrend(db, req) {
  const all = computeEntries(db);
  const trackingStart = Math.min(...all.map((e) => toMs(e.discoveredAt)).filter((v) => v != null));
  const shown = all.filter((e) => !e.hidden);
  const entries = filterTrendEntries(shown, { city: req.mesto, disposition: req.dispozice, condition: req.stav });
  const period = req.obdobi ? TREND_PERIOD_PARAMS[req.obdobi] : autoPeriod(trackingStart);
  return { trend: priceTrend(entries, { period, trackingStart }), shown, entries, period, trackingStart };
}

const flatsCount = (n) => `${n} ${n === 1 ? "byt" : n >= 2 && n <= 4 ? "byty" : "bytů"}`;
const perM2Text = (v) => (v == null ? "—" : `${formatCzk(v)}/m²`);
const signedPercent = (v) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toLocaleString("cs-CZ", { maximumFractionDigits: 1 })} %`;
const shortDay = (ms) => `${new Date(ms).getDate()}. ${new Date(ms).getMonth() + 1}.`;

function renderTrend(db, req) {
  const { trend, shown, entries, period, trackingStart } = computeTrend(db, req);
  const rows = trend.rows;
  const current = { obdobi: req.obdobi, mesto: req.mesto, dispozice: req.dispozice, stav: req.stav };

  // Filtry v jednom řádku nad vším, co ovlivňují: délka období, pak město / dispozice / stav.
  const periodLinks = Object.entries(TREND_PERIOD_PARAMS)
    .map(([param, p]) => `<a class="filter${p === period ? " active" : ""}" href="${buildQuery(current, { obdobi: param }, "/vyvoj")}">${PERIODS[p]}</a>`)
    .join("");
  const options = trendFilterOptions(shown);
  const opt = (value, label, selected) => `<option value="${esc(value)}"${selected ? " selected" : ""}>${esc(label)}</option>`;
  const select = (name, label, allLabel, list, value) =>
    `<select name="${name}" onchange="this.form.submit()" aria-label="${label}">${opt("", allLabel, !value)}${list.map(([v, l]) => opt(v, l, value === v)).join("")}</select>`;
  const filtersHtml = `<div class="toolbar">
      <div class="filters">${periodLinks}</div>
      <form method="get" action="/vyvoj" class="select-filters trend-filters">
        ${req.obdobi ? `<input type="hidden" name="obdobi" value="${esc(req.obdobi)}">` : ""}
        ${select("mesto", "Město", "Všechna města", options.cities.map((c) => [c.value, `${c.value} (${c.count})`]), req.mesto)}
        ${select("dispozice", "Dispozice", "Všechny dispozice", options.dispositions.map((d) => [d.value, `${d.value} (${d.count})`]), req.dispozice)}
        ${select("stav", "Stav bytu", "Všechny stavy", CONDITION_FILTERS, req.stav)}
        <a class="filter" href="${buildQuery(current, {}, "/vyvoj.csv")}" title="Tabulka níž jako soubor pro Excel">⬇ CSV</a>
      </form>
    </div>`;

  const head = `<p><a href="/stats">← Statistiky</a></p><h1>Vývoj cen</h1>`;
  if (!rows.length) return `${head}${filtersHtml}<p class="empty">Zatím žádná data.</p>`;
  const weeks = Math.max(1, Math.round((Date.now() - trackingStart) / (7 * 24 * 60 * 60 * 1000)));
  const intro = `<p class="muted">Appka sleduje tuhle sekci od ${esc(formatDateOnly(new Date(trackingStart).toISOString()))} (${weeks} ${weeks === 1 ? "týden" : weeks <= 4 ? "týdny" : "týdnů"}) — dřív o trhu nic neví.
    Čím déle běží, tím víc graf řekne: za pár týdnů se průměr pohne i jen tím, které byty zrovna přibyly nebo zmizely, proto je u každého
    čísla vidět, z kolika bytů vzniklo.</p>`;
  if (!entries.length) return `${head}${filtersHtml}${intro}<p class="empty">Pro zvolené filtry tu nic není.</p>`;

  const first = rows[0];
  const last = rows.at(-1);
  const change = (key) => {
    const pct = rows.length > 1 ? percentChange(first.stock[key], last.stock[key]) : null;
    return pct == null ? "" : `${signedPercent(pct)} od ${shortDay(first.at)}`;
  };
  const allSales = rows.flatMap((r) => r.sales.items);
  const salesAvg = allSales.length ? Math.round(allSales.reduce((s, it) => s + it.pricePerM2, 0) / allSales.length) : null;
  const salesVerified = allSales.filter((it) => it.basis === "verified").length;
  const tile = (num, label, note) => `<div class="kpi kpi--static"><span class="kpi-num">${esc(num)}</span><span class="kpi-label">${esc(label)}</span>${note ? `<span class="kpi-note">${esc(note)}</span>` : ""}</div>`;
  const tiles = `<div class="kpis">
      ${tile(String(last.stock.count), "v nabídce teď", `s cenou a plochou ${last.stock.priced}`)}
      ${tile(last.stock.avgPerM2 != null ? formatCzk(last.stock.avgPerM2) : "—", "průměr za m² v nabídce", change("avgPerM2"))}
      ${tile(last.stock.medianPerM2 != null ? formatCzk(last.stock.medianPerM2) : "—", "medián za m² v nabídce", change("medianPerM2"))}
      ${tile(salesAvg != null ? formatCzk(salesAvg) : "—", "průměr za m² u prodejů", allSales.length ? `${flatsCount(allSales.length)}, ověřeno ${salesVerified}` : "zatím žádný prodej")}
    </div>`;

  const priceTicks = (v) => (v >= 1000 ? `${(v / 1000).toLocaleString("cs-CZ")} tis.` : String(v));
  const priceChart =
    rows.length > 1
      ? lineChartHtml({
          labels: rows.map((r) => r.short),
          series: [
            { label: "Průměr v nabídce", color: "var(--series-1)", kind: "line", values: rows.map((r) => r.stock.avgPerM2) },
            { label: "Medián v nabídce", color: "var(--series-2)", kind: "line", values: rows.map((r) => r.stock.medianPerM2) },
            { label: "Prodeje (průměr)", color: "var(--series-3)", kind: "dots", values: rows.map((r) => r.sales.avgPerM2) },
          ],
          tips: rows.map((r) => ({
            title: `${r.label}${r.partial ? " (probíhá)" : ""}`,
            rows: [
              { label: "průměr v nabídce", value: perM2Text(r.stock.avgPerM2), color: "var(--series-1)", kind: "line" },
              { label: "medián v nabídce", value: perM2Text(r.stock.medianPerM2), color: "var(--series-2)", kind: "line" },
              { label: r.sales.priced ? `prodeje (${flatsCount(r.sales.priced)})` : "prodeje", value: r.sales.priced ? perM2Text(r.sales.avgPerM2) : "žádný", color: "var(--series-3)", kind: "dots" },
              { label: "v nabídce s cenou a plochou", value: flatsCount(r.stock.priced) },
            ],
          })),
          formatTick: priceTicks,
          formatValue: perM2Text,
          ariaLabel: "Cena za m² po obdobích: průměr a medián v nabídce, průměr u prodejů",
        })
      : "";
  const countChart =
    rows.length > 1
      ? lineChartHtml({
          labels: rows.map((r) => r.short),
          series: [{ label: "V nabídce", color: "var(--series-1)", kind: "line", values: rows.map((r) => r.stock.count) }],
          tips: rows.map((r) => ({
            title: `${r.label}${r.partial ? " (probíhá)" : ""}`,
            rows: [
              { label: "v nabídce", value: flatsCount(r.stock.count), color: "var(--series-1)", kind: "line" },
              { label: "přibylo", value: r.initial ? `${r.added} (+ ${r.initial} z prvního sběru)` : String(r.added) },
              { label: "zmizelo", value: String(r.removed) },
            ],
          })),
          formatTick: (v) => String(v),
          formatValue: (v) => flatsCount(v),
          height: 180,
          zero: true,
          ariaLabel: "Počet bytů v nabídce po obdobích",
        })
      : "";
  const charts =
    rows.length > 1
      ? `<h2>Cena za m²</h2>${priceChart}<h2>Počet bytů v nabídce</h2>${countChart}`
      : `<p class="muted">Zatím je jen jedno období — graf se vykreslí, až přibude druhé${period === "week" ? "" : " (nebo přepni na Týdny)"}.</p>`;

  // Tabulka = totéž co grafy, v číslech (a jediné místo, kde je vidět, ze kterých prodaných bytů průměr vznikl).
  const discount = { base: entryDiscount(entries[0]) };
  const SMALL_SAMPLE = 5;
  const tableRows = [...rows]
    .reverse()
    .map((r) => {
      const small = r.stock.priced > 0 && r.stock.priced < SMALL_SAMPLE ? ` <span class="muted" title="Málo bytů — průměr je hodně náhodný">(jen ${r.stock.priced})</span>` : "";
      const added = r.initial ? `${r.added} <span class="muted">+ ${r.initial} z prvního sběru</span>` : String(r.added);
      const sales = r.sales.priced
        ? `${renderStatsItemsList(r.sales.items, discount)}${r.sales.verified ? ` <span class="muted">(${r.sales.verified}× ověřeno)</span>` : ""}${r.sales.estimated ? ` <span class="muted">(${r.sales.estimated}× odhad)</span>` : ""}`
        : r.sales.count
        ? `${r.sales.count} <span class="muted">bez ceny/plochy</span>`
        : "0";
      return `<tr>
        <td>${esc(r.label)}${r.partial ? ` <span class="muted">(probíhá)</span>` : ""}</td>
        <td class="num">${r.stock.count}</td>
        <td class="num">${perM2Text(r.stock.avgPerM2)}${small}</td>
        <td class="num">${perM2Text(r.stock.medianPerM2)}</td>
        <td class="num">${r.stock.medianPrice != null ? formatCzk(r.stock.medianPrice) : "—"}</td>
        <td class="num">${added}</td>
        <td class="num">${r.removed}</td>
        <td>${sales}</td>
        <td class="num">${perM2Text(r.sales.avgPerM2)}</td>
      </tr>`;
    })
    .join("");
  const table = `<h2>Po obdobích <span class="muted">(nejnovější nahoře)</span></h2>
    <div class="table-scroll"><table class="stats-table trend-table">
      <thead><tr><th>Období</th><th>V nabídce</th><th>Průměr za m²</th><th>Medián za m²</th><th>Medián ceny</th><th>Přibylo</th><th>Zmizelo</th><th>Prodáno</th><th>Prodej za m²</th></tr></thead>
      <tbody>${tableRows}</tbody>
    </table></div>`;

  const how = `<h2>Jak se to počítá</h2>
    <ul class="muted">
      <li><strong>Nabídka</strong> = volné byty v nabídce ke konci období (u probíhajícího k dnešku) — bez rezervovaných, ty už mají kupce —
        s inzerovanou cenou platnou v tu chvíli; appka si pamatuje každou změnu ceny. Průměr a medián jen z bytů se známou cenou i plochou. Medián je
        odolnější: jeden drahý byt průměr vytáhne nahoru, medián skoro nepohne.</li>
      <li><strong>Inzerovaná cena není prodejní</strong> — kupní cena bývá nižší, proto jsou prodeje zvlášť.</li>
      <li><strong>Prodeje</strong> = prodané a téměř jistě prodané byty (jako ve <a href="/stats">Statistikách</a>), zařazené podle data prodeje
        z katastru, jinak podle podání vkladu, zmizení inzerátu nebo začátku rezervace. Cena je ověřená z katastru, jinak odhad: poslední
        inzerovaná cena −${percent(discount.base)} %.</li>
      <li><strong>Přibylo</strong> = byty, které appka v období nově našla. Co našel úplně první sběr, na trhu už bylo, proto je to zvlášť.</li>
      <li>Skryté byty (✕) se nepočítají.</li>
    </ul>`;

  return `${head}${filtersHtml}${intro}${tiles}${charts}${table}${how}`;
}

// Formulář a tlačítko fronty Katastr — sdílí je karty ve frontě i sekce
// "Prodej a katastr" v detailu bytu (jeden zápis: POST /byt/:id/kn).
function knActionForm(encId, inner) {
  return `<form class="ajax-form kn-form" method="post" action="/byt/${encId}/kn">${inner}</form>`;
}
function knBtn(action, label, cls, confirmText = null) {
  const confirm = confirmText ? ` onclick="return confirm('${confirmText}')"` : "";
  return `<button type="submit" name="action" value="${action}" class="kn-btn ${cls}"${confirm}>${label}</button>`;
}
// Vrácení bytu mezi nerozhodnuté smaže i cenu a datum prodeje (sale-record.js) —
// když nějaké jsou, tlačítko se nejdřív zeptá.
const RESET_CONFIRM = "Vrátit byt mezi nerozhodnuté? Smaže se i zadaná cena a datum prodeje.";
// "Nebyl to prodej" ve fázi ceny (sale-record.js, notSale): řízení skončilo, ale kupní cena v katastru není.
// Byt prodaný jen podle portálu tlačítko nemá — jeho prodej na řízení nestojí.
const NOT_SALE_CONFIRM =
  "Řízení skončilo a kupní cena v katastru není, takže to nejspíš nebyl prodej (třeba zástava)? Zruší se „vklad podán“ i prodej a s nimi jednotka a LV, které appka podle řízení odhadla (ručně zapsaná jednotka zůstane). Appka dál hlídá dům a ozve se, až tam skončí další řízení.";
const notSaleBtn = () => knBtn("not-sale", "Nebyl to prodej", "kn-btn--later", NOT_SALE_CONFIRM);

// Co o domě ví API katastru (kn-scan.js): plomby po rezervaci. U bytu se
// zapsanou jednotkou je to přímý údaj, jinak jen nápověda — v domě se
// prodává víc bytů a plomba nemusí patřit tomuhle, rozhodne tlačítko.
function renderPlombaBlock(e, scan) {
  if (!scan) return "";
  const encId = encodeURIComponent(e.rep.id);
  // Jednotka zapsaná ručně má přednost; jinak ta, kterou appka odhadla podle
  // jediné plomby v domě (kn-scan.js) — u té se píše, že je to odhad.
  const manualUnit = parseUnitNumber(e.addressInfo.unit);
  const guessedUnit = manualUnit == null ? parseUnitNumber(e.knAutoUnit) : null;
  const a = analyzePlombas(scan, { reservedAt: e.track.reservedAt, unitNumber: manualUnit ?? guessedUnit });
  // Zmizelý byt bez rezervace: počátek je zmizení inzerátu (kn-scan.js, unreservedTrack).
  const since = e.track.unreserved ? "po zmizení inzerátu" : "po rezervaci";
  const stamp = `<span class="muted"> (API katastru, ${esc(formatKnDay(scan.scannedAt))})</span>`;
  const stavy = (c) => c.proceedings.map((r) => `${esc(formatKnDay(r.datumPrijeti))}${r.stav ? ` — ${esc(r.stav)}` : ""}`).join("; ");
  const closedText = (c, tail = "zjisti cenu") =>
    `řízení V-${esc(c.proceeding.cislo)}/${esc(c.proceeding.rok)} u č. ${esc(c.label)} skončilo${c.proceeding.stav ? ` (${esc(c.proceeding.stav)})` : ""} — ${tail}`;
  // "To je ten byt" zapíše jednotku a vklad podán; u skončeného řízení i konec plomby (den, kdy ho sken uviděl) —
  // cenu pak jde zjistit hned. Stejná pole jako u událostí domu (renderHouseEvents).
  const unitButton = (c, { filedAt, plombaEnd = null }) =>
    knActionForm(
      encId,
      `<input type="hidden" name="unit_number" value="${esc(c.label)}"><input type="hidden" name="kn_filed_at" value="${esc(filedAt ?? "")}"><input type="hidden" name="lv_number" value="${esc(c.lv ?? "")}">${plombaEnd ? `<input type="hidden" name="kn_plomba_end" value="${esc(plombaEnd)}">` : ""}${knBtn("unit", "To je ten byt", "kn-btn--sold")}`
    );
  const lines = [];
  if (a.mode === "unit") {
    if (a.unit.missing) lines.push(`⚠ Jednotka ${esc(a.unit.label)} v domě neexistuje — zkontroluj číslo v detailu bytu.`);
    else if (a.candidates.length)
      a.candidates.forEach((c) =>
        lines.push(
          `🔖 <strong>Jednotka ${esc(c.label)}${c.lv ? ` (LV ${esc(c.lv)})` : ""}: vklad podán</strong>${guessedUnit != null ? ` <em>(odhad — v domě je ${since} jediná plomba a tenhle byt je v domě jediný sledovaný; není-li to on, zruš vklad)</em>` : ""} — ${stavy(c)}`
        )
      );
    else lines.push(`Jednotka ${esc(a.unit.label)}: ${since} žádná plomba.`);
  } else if (a.unitCount === 0) {
    lines.push("Dům nemá v katastru vymezené jednotky (typicky družstevní byty) — vklad tu nevznikne, prodej v katastru nepůjde sledovat.");
  } else if (a.incomplete) {
    return "";
  } else if (a.candidates.length || a.closed.length) {
    lines.push(a.candidates.length ? `🔎 V domě je podaný vklad — je to tenhle byt?` : `🔎 V domě skončilo řízení o vkladu — je to tenhle byt?`);
    for (const c of a.candidates) {
      lines.push(`<div class="kn-plomba-row">č. <strong>${esc(c.label)}</strong>${c.lv ? ` (LV ${esc(c.lv)})` : ""}${c.share ? ` · podíl ${esc(c.share)}` : ""} — podáno ${stavy(c)} ${unitButton(c, { filedAt: c.filedAt })}</div>`);
    }
    for (const c of a.closed) {
      const filedAt = c.proceeding.datumPrijeti?.slice(0, 10) ?? null;
      const ended = c.seenAt ? c.seenAt.slice(0, 10) : null;
      lines.push(
        `<div class="kn-plomba-row"><span>č. <strong>${esc(c.label)}</strong>${c.lv ? ` (LV ${esc(c.lv)})` : ""} — řízení V-${esc(c.proceeding.cislo)}/${esc(c.proceeding.rok)}${filedAt ? ` podané ${esc(formatKnDay(filedAt))}` : ""} skončilo${c.proceeding.stav ? ` (${esc(c.proceeding.stav)})` : ""}${ended ? ` — zjištěno ${esc(formatKnDay(c.seenAt))}` : ""}; kupní cena je na LV</span> ${unitButton(c, { filedAt, plombaEnd: ended })}</div>`
      );
    }
    // V domě se prodává víc bytů a který je ten náš, často jde poznat až z kupní ceny po rozhodnutí o vkladu —
    // potvrzení jde odložit, dokud některé řízení v domě neskončí (kn-plomba.js, apiWatch `waitSince`).
    if (a.candidates.length) {
      const waitMs = e.knConfirmWait ? Date.parse(e.knConfirmWait) : NaN;
      const endedSinceWait = Number.isFinite(waitMs) && a.closed.some((c) => c.seenAt && Date.parse(c.seenAt) > waitMs);
      lines.push(
        Number.isFinite(waitMs) && !endedSinceWait
          ? `<div>⏳ <strong>Rozhodneš až po vkladu</strong> (odloženo ${esc(formatDateOnly(e.knConfirmWait))}) — připomenu se, až některé řízení v domě skončí; pak podle kupní ceny na LV poznáš, která jednotka je tenhle byt.</div>`
          : `<div class="kn-plomba-row">${knActionForm(encId, knBtn("wait-vklad", "Rozhodnu až po vkladu", "kn-btn--later"))} <span class="muted">nejde-li to teď poznat — připomenu se, až některé řízení v domě skončí a na LV bude kupní cena</span></div>`
      );
    }
  } else {
    lines.push(`V domě (${a.unitCount} jednotek) ${since} nikdo nepodal vklad. Zapíšeš-li jednotku bytu v detailu, appka ji pak sleduje sama.`);
  }
  // Na jednotce ještě běží jiné řízení: to skončené mohla být zástava (API převod a zástavu neodliší), cena počká.
  const stillRunning = a.mode === "unit" && a.candidates.length > 0;
  const runningTail = "na jednotce ale ještě běží další řízení; skončit mohla zástava, cenu nese převod — připomene se, až skončí i to";
  if (a.mode === "unit") for (const c of a.closed) lines.push(stillRunning ? closedText(c, runningTail) : closedText(c));
  return `<div class="kn-plomba">${lines.map((l) => (l.startsWith("<div") ? l : `<div>${l}</div>`)).join("")}${stamp}</div>`;
}

// Události domu z katastru, které appka nepřiřadila k žádnému bytu, ale mohou být tenhle (kn-event-flats.js): "V domě
// skončilo řízení o vkladu — je to tenhle byt?" s tlačítkem, které zapíše jednotku a vklad podán (totéž jako
// "To je ten byt" u plomby). `shownUnits` = jednotky, které už ukazuje blok plomby výš — ať se neopakují.
function renderHouseEvents(events, { rep, members, shownUnits }) {
  const encId = encodeURIComponent(rep.id);
  const removedAt = latestRemovedAt(members);
  const rows = events
    .map((event) => {
      const d = event.detail ?? {};
      const unit = parseUnitNumber(d.unit);
      if (unit == null || shownUnits.has(unit)) return "";
      const label = formatUnitNumber(unit);
      const lead = event.kind === "ended" ? "V domě skončilo řízení o vkladu" : "V domě je podaný vklad";
      const gap = describeFilingGap(filedBeforeRemovalDays(d.filedAt, removedAt));
      const timing = d.filedAt ? ` Podáno ${esc(formatKnDay(d.filedAt))}${gap ? ` — ${esc(gap)}` : ""}${removedAt ? ` (zmizel ${esc(formatDateOnly(removedAt))})` : ""}.` : "";
      // U skončeného řízení se zapíše i konec plomby (den, kdy to appka zjistila) — cenu pak jde zjistit hned.
      const plombaEnd = event.kind === "ended" ? `<input type="hidden" name="kn_plomba_end" value="${esc(event.occurred_at.slice(0, 10))}">` : "";
      const confirm = knActionForm(
        encId,
        `<input type="hidden" name="unit_number" value="${esc(label)}"><input type="hidden" name="kn_filed_at" value="${esc(d.filedAt ?? "")}"><input type="hidden" name="lv_number" value="${esc(d.lv ?? "")}">${plombaEnd}${knBtn("unit", "To je ten byt", "kn-btn--sold")}`
      );
      // "Není to ten byt" si appka zapamatuje — byt se k téhle události už nenabízí (kn-event-flats.js, candidateGroups).
      const dismiss = knActionForm(encId, `<input type="hidden" name="event_ref" value="${esc(event.ref)}">${knBtn("not-unit", "Není to ten byt", "kn-btn--later")}`);
      return `<div class="kn-plomba-row">🏛️ <strong>${lead}</strong> — č. <strong>${esc(label)}</strong>${d.lv ? ` (LV ${esc(d.lv)})` : ""}${d.state ? `, stav „${esc(d.state)}“` : ""}.${timing} <strong>Je to tenhle byt?</strong> ${confirm}${dismiss}<span class="muted">(zjištěno ${esc(formatKnDay(event.occurred_at))})</span></div>`;
    })
    .filter(Boolean);
  return rows.length ? `<div class="kn-plomba kn-house-event">${rows.join("")}</div>` : "";
}

// Stav prodeje jednou větou — v detailu bytu. Čte stejné údaje jako fronta
// Katastr a statistiky (sale-record.js), takže se nemůžou rozejít.
function saleStageText({ verdict, track, price, saleDate, filed, portalSold = false, lastPrice = null, unverifiable = false, countsInStats = false, discount = ASSUMED_PRICE_DISCOUNT }) {
  if (verdict === "withdrawn") return "Neprodáno — ověřeno v katastru";
  if (price != null) return `Prodáno za ${formatCzk(price)}${saleDate ? ` (${formatDateOnly(saleDate)})` : ""}`;
  if (track?.priceAssumed) return `Prodáno podle portálu — poslední cena ${formatCzk(lastPrice)}, v katastru ji nejde ověřit; do statistik se počítá snížená o ${percent(discount)} % (${formatCzk(assumedSalePrice(lastPrice, discount))})`;
  if (unverifiable && !verdict) {
    const counted = countsInStats && lastPrice != null ? `; ve statistikách se počítá poslední cena −${percent(discount)} % (${formatCzk(assumedSalePrice(lastPrice, discount))}), skutečnou cenu můžeš zadat níže` : "";
    return `Nejde ověřit v katastru (družstevní byt, novostavba před dokončením, nebo dům bez vymezených jednotek) — appka ho nehlídá${counted}`;
  }
  if (portalSold && !filed && lastPrice != null) return `Prodáno podle portálu — cena z inzerátu ${formatCzk(lastPrice)} zatím není ověřená v katastru`;
  if (verdict === "sold" || portalSold) return filed ? `Prodáno — vklad podán ${formatDateOnly(filed)}, cena se dohledá po rozhodnutí o vkladu` : "Prodáno — cena zatím neznámá";
  if (track) {
    if (track.expired) return "Vklad se nenašel — nezjištěno";
    if (track.watched && track.awaitingVklad) return "V domě je podaný vklad — který byt to je, potvrdíš po skončení řízení (appka se připomene)";
    if (track.watched) return track.unverifiable ? "Čeká na vklad — v katastru ho nejde ověřit" : "Čeká na vklad — plomby hlídá appka přes API katastru";
    return track.due ? `K vyřízení — ${track.reason}` : "Čeká na vklad";
  }
  return "zatím bez údajů o prodeji";
}

// Sekce "Prodej a katastr" v detailu bytu: stav, údaje z API katastru a
// formulář se všemi údaji o prodeji. Zapisuje přes stejný endpoint jako fronta
// Katastr (action "record"), takže cokoli se tu doplní, je hned vidět tam i ve
// statistikách — a naopak.
function renderSaleSection({ rep, members, status, verdict, track, addressInfo: ai, scan, unverifiable = false, discount = ASSUMED_PRICE_DISCOUNT, packet = "", houseEvents = [] }) {
  const price = pickOwnValue(members, "verified_sale_price_czk");
  const saleDate = pickOwnValue(members, "verified_sale_date");
  const filed = pickOwnValue(members, "kn_filed_at");
  const plombaEnd = pickOwnValue(members, "kn_plomba_end");
  const lv = pickOwnValue(members, "lv_number");
  const autoUnit = pickOwnValue(members, "kn_auto_unit");
  const encId = encodeURIComponent(rep.id);
  const hasData = Boolean(verdict || price != null || saleDate || filed || lv || track || unverifiable || members.some((m) => m.status === "sold"));
  const soldListing = members.find((m) => m.status === "sold");
  const stage = saleStageText({ verdict, track, price, saleDate, filed, portalSold: Boolean(soldListing), lastPrice: soldListing?.price_czk ?? bestPrice(members) ?? null, unverifiable, countsInStats: isAlmostSold({ status, verdict, wasReserved: Boolean(track) }), discount });
  const unitLine = ai.unit
    ? `Jednotka: <strong>${esc(ai.unit)}</strong> (mění se výš v „Přesná adresa“).`
    : autoUnit
    ? `Jednotka (odhad appky podle plomby): <strong>${esc(autoUnit)}</strong>. Zapsat ji napevno jde výš v „Přesná adresa“.`
    : "Jednotka: nezapsaná — zapíšeš ji výš v „Přesná adresa“, appka pak sama sleduje plombu na ní.";
  const plomba = track ? renderPlombaBlock({ rep, track, addressInfo: ai, knAutoUnit: autoUnit, knConfirmWait: pickOwnValue(members, "kn_confirm_wait") }, scan) : "";
  // Jednotky, které blok plomby výš už ukazuje (jednotka bytu je neznámá, takže všechny s plombou po rezervaci).
  const plombaView = track && scan && houseEvents.length ? analyzePlombas(scan, { reservedAt: track.reservedAt, unitNumber: null }) : null;
  const shownUnits = new Set(plombaView ? [...plombaView.candidates, ...plombaView.closed].map((c) => c.number) : []);
  const houseEventsHtml = renderHouseEvents(houseEvents, { rep, members, shownUnits });
  const form = knActionForm(
    encId,
    `<label class="kn-date">vklad podán <input type="date" name="kn_filed_at" value="${esc(filed ?? "")}" title="Den, kdy byl v katastru podán návrh na vklad (plomba)"></label>
      <label class="kn-date">konec plomby <input type="date" name="kn_plomba_end" value="${esc(plombaEnd ?? "")}" title="Kdy plomba (řízení o vkladu) končí nebo skončila — po něm jde v katastru zjistit kupní cenu. Můžeš zadat i budoucí termín; prázdné pole ho smaže."></label>
      <input type="text" name="lv_number" value="${esc(lv ?? "")}" placeholder="LV č." class="kn-lv" maxlength="20" title="Číslo listu vlastnictví">
      <input type="number" name="verified_sale_price_czk" min="0" step="1" value="${price ?? ""}" placeholder="kupní cena v Kč">
      <label class="kn-date">datum prodeje <input type="date" name="verified_sale_date" value="${esc(saleDate ?? "")}" title="Datum podpisu smlouvy nebo vkladu do katastru"></label>
      ${knBtn("record", "Uložit", "kn-btn--sold")}${track?.stage === "price" && !soldListing ? notSaleBtn() : ""}${verdict ? knBtn("reset", "Vrátit mezi nerozhodnuté", "kn-btn--later", price != null || saleDate ? RESET_CONFIRM : null) : ""}`
  );
  return `<details class="sale-section" id="prodej"${status !== "active" || hasData ? " open" : ""}>
      <summary><strong>🏛️ Prodej a katastr</strong> <span class="muted">— ${esc(stage)}</span></summary>
      <p class="muted">Cena, datum prodeje i podaný vklad znamenají, že je byt prodaný — appka ho tak označí všude (fronta Katastr, přehled, statistiky). Prázdné pole údaj smaže.</p>
      ${packet}
      ${plomba}
      ${houseEventsHtml}
      <p class="muted">${unitLine}</p>
      ${form}
    </details>`;
}

// Fronta "Kontrola v katastru" — zmizelé byty, u kterých appka neví, jestli
// se prodaly. Portály o tom po zmizení inzerátu nic neřeknou (viz
// sale-triage.js), jediná jistota je katastr; appka proto jen předřadí
// byty, u kterých je prodej nejpravděpodobnější, připraví údaje potřebné k
// nalezení bytu v katastru a zapíše výsledek ruční kontroly.
const KN_URL = "https://nahlizenidokn.cuzk.cz/";
const KN_RECHECK_DAYS = 7;

// --- Ruční sloučení a rozdělení bytů (manual-groups.js, group-review.js) ---
//
// Automatika spojuje nabídky téhož bytu z víc portálů podle ceny, výměry a textu; když se plete (RealityMIX se
// sklepem má jinou výměru, dva různé byty se stejným textem), má uživatel poslední slovo. Zásah se zapisuje do
// sloupce `manual_group` všech dotčených nabídek a vždy vyhrává nad automatikou.
const MERGE_STATUS = { active: "v nabídce", reserved: "rezervováno", sold: "prodáno", removed: "zmizelo" };

function mergeForm(encId, hidden, buttonHtml) {
  return `<form class="ajax-form kn-form" method="post" action="/byt/${encId}/slouceni">${hidden}${buttonHtml}</form>`;
}

// Jedna nabídka bytu s tlačítkem "Oddělit" (jen když má byt víc nabídek). `weakNotes` = v čem se rozchází s ostatními.
function mergeMemberRow(m, { encId, canDetach, weakNotes = null }) {
  const area = m.area_m2 ? `${m.area_m2} m²` : "výměra neznámá";
  const price = m.price_czk != null ? formatCzk(m.price_czk) : "bez ceny";
  const detach = canDetach
    ? mergeForm(
        encId,
        `<input type="hidden" name="listing" value="${esc(m.id)}">`,
        `<button type="submit" name="action" value="detach" class="kn-btn kn-btn--later" onclick="return confirm('Oddělit tuhle nabídku od ostatních? Zůstane jako samostatný byt a už se k ničemu automaticky nepřipojí.')">Oddělit</button>`
      )
    : "";
  return `<li class="merge-member${weakNotes ? " merge-member--weak" : ""}"><a href="${esc(m.url)}" target="_blank" rel="noopener">${esc(SOURCE_LABELS[m.source] || m.source)} ↗</a> <span class="muted">${esc(area)} · ${esc(price)} · ${esc(MERGE_STATUS[m.status] || m.status)}</span>${weakNotes && weakNotes.length ? ` <strong class="merge-why">${esc(weakNotes.join(", "))}</strong>` : ""} ${detach}</li>`;
}

// Sekce "Sloučení nabídek" v detailu bytu: nabídky bytu s možností oddělit, potvrzení a ruční sloučení s jiným bytem.
function renderMergeSection(group, allGroups) {
  const rep = primaryListing(group.members);
  const encId = encodeURIComponent(rep.id);
  const review = reviewGroup(group);
  const weakById = new Map(review.weak.map((w) => [w.id, w.notes]));
  const canDetach = group.members.length > 1;
  const rows = group.members.map((m) => mergeMemberRow(m, { encId, canDetach, weakNotes: weakById.get(m.id) })).join("");
  const candidates = mergeCandidates(allGroups, group);
  const options = candidates
    .map((g) => {
      const r = primaryListing(g.members);
      const portals = [...new Set(g.members.map((m) => SOURCE_LABELS[m.source] || m.source))].join(" + ");
      const label = [r.disposition, r.area_m2 ? `${r.area_m2} m²` : null, bestAddress(g.members), priceLabel(g.members), portals].filter(Boolean).join(" · ");
      return `<option value="${esc(r.id)}">${esc(label)}</option>`;
    })
    .join("");
  const state = group.manual
    ? `<p class="muted">✋ ${group.members.length === 1 ? "Nabídka je oddělená ručně — k žádnému jinému bytu se sama nepřipojí." : "Byt je sloučený ručně — tyhle nabídky appka nerozdělí a nové nabídky téhož bytu se k nim připojí samy."} ${mergeForm(encId, "", `<button type="submit" name="action" value="release" class="kn-btn kn-btn--later" onclick="return confirm('Vrátit byt automatice? Nabídky se znovu seskupí jen podle cen, výměr a textu — ručně sloučené nabídky se mohou rozdělit.')">Vrátit na automatiku</button>`)}</p>`
    : review.level === "check"
    ? `<p class="merge-check">⚠ Nabídky se v něčem rozcházejí (zvýrazněno). Je to opravdu týž byt? ${mergeForm(encId, "", `<button type="submit" name="action" value="lock" class="kn-btn kn-btn--sold">Ano, týž byt</button>`)}</p>`
    : "";
  const mergeFormHtml = options
    ? mergeForm(
        encId,
        `<select name="target" required><option value="">Sloučit s jiným bytem…</option>${options}</select>`,
        `<button type="submit" name="action" value="merge" class="kn-btn kn-btn--later" onclick="return confirm('Sloučit s vybraným bytem? Obě nabídky budou jeden byt. Další nabídky téhož bytu se k němu připojí samy a kteroukoli nabídku můžeš kdykoli oddělit.')">Sloučit</button>`
      )
    : "";
  return `<details class="merge-section"${review.level === "check" ? " open" : ""}>
      <summary><strong>🔗 Sloučení nabídek</strong> <span class="muted">— ${group.members.length === 1 ? "jediná nabídka" : `${group.members.length} nabídek jednoho bytu`}${group.manual ? ", ručně upraveno" : ""}${review.level === "check" ? ", ke kontrole" : ""}</span></summary>
      ${state}
      <ul class="merge-members">${rows}</ul>
      ${mergeFormHtml}
    </details>`;
}

// Stránka /slouceni: sloučené byty, kde se nabídky rozcházejí (ke kontrole), a ručně upravené byty.
function renderMergeReview(db) {
  const groups = groupListings(db.prepare("SELECT * FROM listings").all());
  const flagged = groups.filter((g) => g.merged && !g.manual).map((g) => ({ g, review: reviewGroup(g) })).filter((x) => x.review.level === "check");
  const manual = groups.filter((g) => g.manual);
  const card = ({ g, review }) => {
    const rep = primaryListing(g.members);
    const encId = encodeURIComponent(rep.id);
    const weakById = new Map(review ? review.weak.map((w) => [w.id, w.notes]) : []);
    const canDetach = g.members.length > 1;
    const rows = g.members.map((m) => mergeMemberRow(m, { encId, canDetach, weakNotes: weakById.get(m.id) })).join("");
    const action = g.manual
      ? mergeForm(encId, "", `<button type="submit" name="action" value="release" class="kn-btn kn-btn--later" onclick="return confirm('Vrátit byt automatice?')">Vrátit na automatiku</button>`)
      : mergeForm(encId, "", `<button type="submit" name="action" value="lock" class="kn-btn kn-btn--sold">Ano, týž byt</button>`);
    return `<div class="kn-item">
        <div class="kn-head"><a href="/byt/${encId}">${esc(cardTitle(rep, bestAddress(g.members), priceLabel(g.members)))}</a></div>
        <ul class="merge-members">${rows}</ul>
        ${action}
      </div>`;
  };
  return `
    <h1>Sloučení nabídek</h1>
    <p class="muted">
      Stejný byt inzerovaný na víc portálech appka spojuje sama podle ceny, výměry a textu inzerátu. Tady jsou byty, kde se
      nabídky v něčem rozcházejí — obvykle jiná výměra (RealityMIX ji uvádí se sklepem) nebo cena. Většinou jde o tentýž byt:
      potvrď ho, ať se už nepřipomíná. Když ne, oddělíš nabídku, která tam nepatří. Ruční zásah vždy vyhrává nad automatikou:
      ručně sloučené nabídky zůstanou jedním bytem a další nabídky téhož bytu se k nim připojí samy, ručně oddělená nabídka
      se k žádnému bytu sama nepřipojí, dokud ji nevrátíš zpět. Nabídky sloučíš i ručně — v detailu bytu, sekce
      „Sloučení nabídek“.
    </p>
    <h2>Ke kontrole (${flagged.length})</h2>
    ${flagged.length ? `<div class="kn-list">${flagged.map(card).join("")}</div>` : `<p class="muted">Nic ke kontrole — nabídky sloučených bytů si neprotiřečí.</p>`}
    <h2>Ručně upravené (${manual.length})</h2>
    ${manual.length ? `<div class="kn-list">${manual.map((g) => card({ g, review: null })).join("")}</div>` : `<p class="muted">Zatím žádný byt, který bys sloučil nebo rozdělil ručně.</p>`}`;
}

// Údaje, podle kterých se byt v katastru hledá, jednou větou (a ke zkopírování): přesná adresa zapsaná uživatelem
// (vč. jednotky) má přednost před přibližným místem z inzerátu; k tomu katastrální území z RÚIAN (v katastru se byt
// hledá podle k.ú. + čísla popisného, ne podle města), číslo LV a parametry bytu.
function knLookupText({ rep, params, address, city, ai, kn, lv }) {
  const specs = [rep.disposition, rep.area_m2 ? `${rep.area_m2} m²` : null, params?.floorInfo].filter(Boolean).join(" · ");
  const place =
    ai.state === "known"
      ? [ai.exact, ai.unit ? `jednotka ${ai.unit}` : null].filter(Boolean).join(", ")
      : `${address || city || ""} (${ai.state === "unknown" ? "přesná adresa nedohledatelná" : "jen přibližně — přesná adresa nebyla zapsána"})`;
  return [place, kn ? `k.ú. ${kn.ku.nazev} [${kn.ku.kod}]` : null, lv ? `LV ${lv}` : null, specs].filter(Boolean).join(" — ");
}

// Podklady k ověření ceny (kn-packet.js): odkaz rovnou na jednotku / dům v katastru, údaje ke zkopírování, jestli už jde
// cenu dohledat, a co je ve hře (odhad, který ověřená cena nahradí). Katastr ukáže vlastníka a další údaje až po
// CAPTCHA — tu řešíš ty. Sdílí ho fronta Katastr i sekce "Prodej a katastr" v detailu bytu.
function renderKnPacket({ members, lookup, scan, unitNumber, knFiledAt, plombaEnd, lastPrice, verifiedPrice, discount }) {
  const links = knLinks({ scan, unitNumber });
  const href = links.unit ?? links.building ?? KN_URL;
  const openLabel = links.unit ? "Otevřít jednotku v katastru" : links.building ? "Otevřít dům v katastru" : "Otevřít katastr";
  const ready = priceReadiness({ knFiledAt, plombaEnd });
  const readyText = ready
    ? ready.state === "ready"
      ? `✅ Cenu už jde dohledat — ${plombaEnd ? "plomba skončila" : "od podání vkladu uplynulo víc než měsíc"} (${formatDateOnly(ready.day)}).`
      : `⏳ Cenu zatím nehledej — dohledatelná bude zhruba od ${formatDateOnly(ready.day)}.`
    : "";
  const stake = priceStake({ lastPrice, verifiedPrice, discount });
  const stakeText = stake
    ? `Ve statistikách se teď počítá ~${formatCzk(stake.estimate)} (poslední cena ${formatCzk(stake.lastPrice)} −${percent(stake.discount)} %, rozpětí ${formatCzk(stake.low)}–${formatCzk(stake.high)}). Ověřená kupní cena odhad nahradí.`
    : "";
  const statusText = (m) => (m.status === "active" ? "v nabídce" : m.status === "sold" ? "prodáno" : m.status === "reserved" ? "rezervováno" : "zmizelo");
  const listingLinks = members
    .map((m) => `<li><a href="${esc(m.url)}" target="_blank" rel="noopener">${esc(SOURCE_LABELS[m.source] || m.source)} ↗</a> <span class="muted">${esc(statusText(m))}</span></li>`)
    .join("");
  return `<div class="kn-packet">
      <div class="kn-packet-row">
        <a class="kn-open" href="${esc(href)}" target="_blank" rel="noopener">${esc(openLabel)} ↗</a>
        <button type="button" class="kn-copy btn-secondary" data-copy="${esc(lookup)}" title="Zkopíruje k.ú., číslo domu a jednotky, LV a parametry bytu">Zkopírovat údaje</button>
      </div>
      ${links.unitMissing ? `<div class="muted">⚠ Zapsaná jednotka v domě podle katastru neexistuje — odkaz vede na dům.</div>` : ""}
      ${readyText ? `<div class="kn-ready kn-ready--${ready.state}">${esc(readyText)}</div>` : ""}
      ${stakeText ? `<div class="muted kn-stake">${esc(stakeText)}</div>` : ""}
      <details class="kn-direct"><summary>Původní inzeráty</summary><ul>${listingLinks}</ul></details>
    </div>`;
}

// Přehled "co ze zmizelých bytů bez rezervace se dá dohledat a co ne" (vanish-trace.js): číslo "zmizelo 27,
// hlídá se 7" samo o sobě nevypovídá — družstevní byty a stažené balíky se dohledat nedají z principu,
// k záchraně zůstávají jen byty bez adresy.
function renderVanishTrace(trace, liveWithoutAddress) {
  if (!trace.total) return "";
  const counts = Object.entries(trace.counts)
    .filter(([, n]) => n)
    .map(([key, n]) => `<li><strong>${n}</strong> — ${esc(TRACE_LABELS[key])}</li>`)
    .join("");
  const saveable = trace.actionable
    .map((a) => {
      const query = encodeURIComponent(`Prodej bytu ${a.label} ${a.address ?? ""}`.trim());
      return `<li><a href="/byt/${encodeURIComponent(a.id)}#adresa">${esc(a.label)}${a.address ? `, ${esc(a.address)}` : ""}</a> <span class="muted">· zmizel před ${a.daysGone ?? "?"} dny · ${esc(a.why)}</span> <a href="https://www.google.com/search?q=${query}" target="_blank" rel="noopener">hledat na webu</a></li>`;
    })
    .join("");
  const live = liveWithoutAddress
    ? `<p class="muted">Ať jich přibývá míň: živých bytů bez přesné adresy je teď ${liveWithoutAddress} — <a href="/byty?adresa=chybi">doplnit, dokud jsou v nabídce</a> (po zmizení inzerátu už adresu zjistit nejde).</p>`
    : "";
  return `<details class="kn-done kn-trace" ${trace.actionable.length ? "open" : ""}>
      <summary>Dohledatelnost: ze ${trace.total} zmizelých bytů se hlídá ${trace.traceable}${trace.actionable.length ? `, ${trace.actionable.length} jde zachránit adresou` : ""}</summary>
      <ul>${counts}</ul>
      ${saveable ? `<p class="muted">Jde zachránit (doplň adresu — pokud ji třeba najdeš na webu makléře nebo developera):</p><ul>${saveable}</ul>` : ""}
      ${live}
    </details>`;
}

function renderKnQueue(db) {
  const entries = computeEntries(db).filter((e) => !e.hidden);
  const vanishTrace = traceVanished(entries);
  const liveWithoutAddress = entries.filter((e) => (e.status === "active" || e.status === "reserved") && e.addressInfo.state === "missing").length;
  const knActx = buildAddressContext(db, db.prepare("SELECT * FROM listings").all());
  const knScans = loadKnScans(db);
  const DAY = 24 * 60 * 60 * 1000;
  const checkedRecently = (e) => e.knCheckedAt && Date.now() - new Date(e.knCheckedAt).getTime() < KN_RECHECK_DAYS * DAY;
  const known = (e) => e.addressInfo.state === "known";
  const actionForm = knActionForm;
  const btn = knBtn;
  // Dnešní datum (místní) jako výchozí den podání vkladu.
  const todayLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  // Co chceme z katastru zjistit: za kolik a kdy se byt prodal. Obojí
  // nepovinné — i samotné "Prodáno" je užitečné (viz POST /byt/:id/kn).
  // Předvyplněné tím, co už je zapsané (třeba v detailu bytu) — formuláře tu a
  // v detailu jsou dva pohledy na tytéž údaje.
  const saleFields = (e) =>
    `<input type="number" name="verified_sale_price_czk" min="0" step="1" value="${e.verifiedSalePrice ?? ""}" placeholder="kupní cena v Kč (nepovinné)"><label class="kn-date">datum prodeje <input type="date" name="verified_sale_date" value="${esc(e.verifiedSaleDate ?? "")}" title="Datum podpisu smlouvy nebo vkladu do katastru (nepovinné)"></label>`;
  const unitInput = (e) =>
    `<input type="text" name="unit_number" value="${esc(e.addressInfo.unit)}" placeholder="jednotka" class="kn-lv" maxlength="60" title="Číslo jednotky ve tvaru č.p./číslo, např. 412/12 — appka pak sama sleduje plombu na ní (nepovinné; je to totéž pole jako v detailu bytu)">`;
  const lvInput = (e) =>
    `<input type="text" name="lv_number" value="${esc(e.lvNumber)}" placeholder="LV č." class="kn-lv" maxlength="20" title="Číslo listu vlastnictví — příště stačí k.ú. + LV, bez dohledávání podle adresy (nepovinné)">`;

  // Fáze a rozvrh kontrol po rezervaci (viz kn-schedule.js): byt je ve frontě,
  // dokud není známá cena (nebo "neprodáno"). K vyřízení je, když nastal
  // kontrolní bod a po něm ještě nikdo nekontroloval.
  const inPipeline = entries.filter((e) => e.track && (e.track.stage === "filing" || e.track.stage === "price"));
  const dueNow = inPipeline.filter((e) => e.track.due && known(e)).sort((a, b) => a.track.dueAt - b.track.dueAt);
  const waiting = inPipeline.filter((e) => !e.track.due && !e.track.watched && !e.track.expired && known(e)).sort((a, b) => a.track.nextAt - b.track.nextAt);
  // Plomby hlídá API katastru — ruční kontrola nic nepřinese, ozve se samo.
  // Čerstvě zmizelý byt (do týdne) je nahoře a skupina je kvůli němu rozbalená:
  // zrovna o něm mohla přijít zpráva "možný prodej" a uživatel ho v Katastru hledá.
  const freshlyGone = (e) => Boolean(e.removedAt) && Date.now() - Date.parse(e.removedAt) < 7 * DAY;
  const watched = inPipeline
    .filter((e) => e.track.watched && !e.track.expired && known(e))
    .sort((a, b) => Number(freshlyGone(b)) - Number(freshlyGone(a)) || a.track.reservedAt.localeCompare(b.track.reservedAt));
  // Bez přesné adresy se byt v katastru dohledat nedá — takové byty jen
  // připomínáme, ať se adresa doplní, dokud je inzerát online.
  const noAddress = inPipeline.filter((e) => !e.track.expired && !known(e)).sort((a, b) => a.track.reservedAt.localeCompare(b.track.reservedAt));
  const expired = inPipeline.filter((e) => e.track.expired).sort((a, b) => b.track.reservedAt.localeCompare(a.track.reservedAt));
  // Zmizelé byty BEZ rezervace — o prodeji nic nenaznačuje, řadí je odhad
  // pravděpodobnosti (sale-triage.js). Do rozvrhu nepatří.
  const otherRemoved = entries
    .filter((e) => e.status === "removed" && !e.saleVerdict && !e.track)
    .sort(
      (a, b) =>
        (checkedRecently(a) ? 1 : 0) - (checkedRecently(b) ? 1 : 0) ||
        b.triage.score - a.triage.score ||
        (b.removedAt || "").localeCompare(a.removedAt || "")
    );
  // Plomba po zmizení bytu, kterou appka sama nepřiřadila (viz apiWatch) — k
  // potvrzení; "Zatím nic" ji odloží, dokud nepřijde novější.
  const confirmNeeded = (e) =>
    Boolean(e.unreservedWatch?.needsConfirm) && !(e.knCheckedAt && e.unreservedWatch.confirmAt <= Date.parse(e.knCheckedAt));
  // Dům se hlídá a nic se nenašlo: ruční kontrola nic nepřinese. Dům bez
  // jednotek (družstevní) hlídat nejde, ten zůstává mezi ručními.
  const otherWatched = otherRemoved.filter((e) => e.unreservedWatch && !e.unreservedWatch.unverifiable && !confirmNeeded(e));
  const otherManual = otherRemoved.filter((e) => !otherWatched.includes(e) && !e.unreservedWatch?.unverifiable).sort((a, b) => Number(confirmNeeded(b)) - Number(confirmNeeded(a)));
  // Jen výsledky zapsané touhle frontou — "Prodáno" z Telegramu se tu
  // zobrazovat nemá. Byt ve fázi "cena" (vklad podán) ještě hotový není.
  // Byt, který v katastru nejde ověřit (družstevní, nebo dům bez vymezených
  // jednotek): vklad tu nevznikne, nic se nedá dohledat, takže nemá smysl ho
  // hlídat ani připomínat — je vyřízený.
  const notVerifiable = (e) => Boolean(e.track?.stage === "done" && e.track.unverifiable && !e.track.priceAssumed) || Boolean(e.unreservedWatch?.unverifiable);
  const done = entries
    .filter((e) => notVerifiable(e) || e.track?.priceAssumed || (e.saleVerdict && e.g.members.some((m) => m.sale_verdict) && e.track?.stage !== "price"))
    .sort((a, b) => (b.knCheckedAt || "").localeCompare(a.knCheckedAt || ""));

  // Údaje, podle kterých se byt v katastru hledá: přesná adresa zapsaná
  // uživatelem (vč. jednotky) má přednost před přibližným místem z inzerátu;
  // bez ní appka řekne, že hledat bude muset jen podle odhadu. K tomu
  // katastrální území (a údaje o domě) z RÚIAN — v katastru se byt hledá
  // podle k.ú. + čísla popisného, ne podle názvu města — a číslo LV, když ho
  // uživatel při první kontrole zapsal.
  const lookupFor = (e) => {
    const ag = knActx.groups.find((g) => g.members.some((m) => m.id === e.rep.id));
    const kn = ag ? knInfoForGroup(knActx, ag, resolveForGroup(knActx, ag)) : null;
    const lookup = knLookupText({ rep: e.rep, params: e.params, address: e.address, city: e.city, ai: e.addressInfo, kn, lv: e.lvNumber });
    const houseFacts = kn?.building
      ? ` <span class="muted">(dům: č.p. ${esc(kn.building.cp.join(", "))}${kn.building.floors ? `, ${kn.building.floors} podlaží` : ""}${kn.building.flats ? `, ${kn.building.flats} bytů` : ""})</span>`
      : "";
    return { lookup, houseFacts, buildingId: kn?.building?.isknId ?? null };
  };

  // Podklady k ověření ceny (renderKnPacket): odkaz do katastru, údaje ke zkopírování, dohledatelnost ceny.
  const knPacket = (e, { lookup, buildingId }) =>
    renderKnPacket({
      members: e.g.members,
      lookup,
      scan: buildingId ? knScans.get(buildingId) : null,
      unitNumber: parseUnitNumber(e.addressInfo.unit) ?? parseUnitNumber(e.knAutoUnit),
      knFiledAt: e.knFiledAt,
      plombaEnd: e.plombaEnd,
      lastPrice: e.price,
      verifiedPrice: e.verifiedSalePrice,
      discount: entryDiscount(e),
    });

  // Časová osa bytu v jedné větě: co se kdy stalo.
  const timeline = (e) => {
    const t = e.track;
    const parts = [t.unreserved ? "Bez rezervace" : `Rezervováno od ${formatDateOnly(t.reservedAt)} (${t.ageDays} dní)`];
    if (e.removedAt) parts.push(`inzerát zmizel ${formatDateOnly(e.removedAt)}`);
    if (e.knFiledAt) parts.push(`vklad podán ${formatDateOnly(e.knFiledAt)}`);
    if (e.plombaEnd) parts.push(`plomba ${Date.parse(e.plombaEnd) <= Date.now() ? "skončila" : "do"} ${formatDateOnly(e.plombaEnd)}`);
    if (e.knCheckedAt) parts.push(`naposledy zkontrolováno ${formatDateOnly(e.knCheckedAt)}`);
    return esc(parts.join(" · "));
  };

  // Co o domě ví API katastru (kn-scan.js) — viz renderPlombaBlock.
  const plombaBlock = (e, buildingId) => renderPlombaBlock(e, buildingId ? knScans.get(buildingId) : null);

  // Tělo karty: kde hledat + formulář podle fáze. Ve fázi "filing" se zapisuje
  // buď podaný vklad (prodej potvrzený, cena později), nebo rovnou cena.
  const cardBody = (e) => {
    const encId = encodeURIComponent(e.rep.id);
    const t = e.track;
    const { lookup, houseFacts, buildingId } = lookupFor(e);
    const forms =
      t.stage === "price"
        ? actionForm(encId, `${lvInput(e)}${unitInput(e)}<label class="kn-date">vklad podán <input type="date" name="kn_filed_at" value="${esc(e.knFiledAt ?? "")}" title="Den podání vkladu — jde opravit"></label><label class="kn-date">konec plomby <input type="date" name="kn_plomba_end" value="${esc(e.plombaEnd ?? "")}" title="Kdy plomba (řízení o vkladu) končí nebo skončila — po něm jde v katastru zjistit kupní cenu. Můžeš zadat i budoucí termín; prázdné pole ho smaže."></label>${btn("plomba", "Uložit konec plomby", "kn-btn--later")}${saleFields(e)}${btn("sold", "Cena zjištěna", "kn-btn--sold")}${btn("check", "Zatím nic", "kn-btn--later")}${e.g.members.some((m) => m.status === "sold") ? "" : notSaleBtn()}`)
        : actionForm(
            encId,
            `${lvInput(e)}${unitInput(e)}<label class="kn-date">vklad podán <input type="date" name="kn_filed_at" value="${todayLocal}" title="Den, kdy byl v katastru podán návrh na vklad — plomba (nepovinné, výchozí dnes)"></label>${btn("filed", "Vklad podán", "kn-btn--sold")}${btn("check", "Zatím nic", "kn-btn--later")}${btn("withdrawn", "Neprodáno", "")}`
          ) +
          `<details class="kn-direct"><summary>Znám rovnou cenu</summary>${actionForm(encId, `${saleFields(e)}${btn("sold", "Prodáno", "kn-btn--sold")}`)}</details>`;
    return `<div class="kn-lookup"><strong>Do katastru:</strong> ${esc(lookup)}${houseFacts}</div>
        <div class="muted">${timeline(e)}</div>
        ${knPacket(e, { lookup, buildingId })}
        ${plombaBlock(e, buildingId)}
        ${forms}`;
  };

  const dueCard = (e) => {
    const encId = encodeURIComponent(e.rep.id);
    return `<div class="kn-item">
        <div class="kn-head">
          <a href="/byt/${encId}">${esc(cardTitle(e.rep, e.address, e.priceLabel))}</a>
          <span class="kn-level kn-level--${e.track.stage === "price" ? "likely" : "possible"}">${esc(e.track.reason)}</span>
        </div>
        ${cardBody(e)}
      </div>`;
  };

  const waitingItem = (e) => {
    const encId = encodeURIComponent(e.rep.id);
    const stage = e.track.stage === "price" ? `vklad podán, čeká na cenu${e.plombaEnd ? `; plomba ${Date.parse(e.plombaEnd) <= Date.now() ? "skončila" : "do"} ${formatDateOnly(e.plombaEnd)}` : ""}` : "čeká na vklad";
    return `<details class="kn-wait">
        <summary><a href="/byt/${encId}">${esc(cardTitle(e.rep, e.address, e.priceLabel))}</a> <span class="muted">— ${stage}; další kontrola ${esc(formatDateOnly(new Date(e.track.nextAt).toISOString()))}</span></summary>
        <div class="kn-item kn-item--wait">${cardBody(e)}</div>
      </details>`;
  };

  const watchedItem = (e) => {
    const encId = encodeURIComponent(e.rep.id);
    const scan = lookupFor(e).buildingId ? knScans.get(lookupFor(e).buildingId) : null;
    const note = e.track.unverifiable
      ? "dům nemá v katastru jednotky (družstevní?) nebo je to novostavba před dokončením — nejde ověřit"
      : `${e.removedAt ? `inzerát zmizel ${formatDateOnly(e.removedAt)}; ` : ""}${e.track.awaitingVklad ? "potvrzení plomby odloženo do konce vkladu v domě" : "čeká na plombu"}; API katastru naposledy ${scan ? formatKnDay(scan.scannedAt) : "—"}`;
    return `<details class="kn-wait">
        <summary><a href="/byt/${encId}">${esc(cardTitle(e.rep, e.address, e.priceLabel))}</a> <span class="muted">— ${esc(note)}</span></summary>
        <div class="kn-item kn-item--wait">${cardBody(e)}</div>
      </details>`;
  };

  const noAddressRows = noAddress
    .map(
      (e) =>
        `<li><a href="/byt/${encodeURIComponent(e.rep.id)}">${esc(cardTitle(e.rep, e.address, e.priceLabel))}</a> <span class="muted">— ${
          e.track.stage === "price"
            ? "prodáno, cenu jde v katastru ověřit až s přesnou adresou (doplň ji v detailu)"
            : `rezervováno ${e.track.ageDays} dní${e.status === "removed" ? ", inzerát už zmizel (adresu jde doplnit jen ručně v detailu)" : ", doplň přesnou adresu"}`
        }</span></li>`
    )
    .join("");

  const expiredRows = expired
    .map((e) => {
      const encId = encodeURIComponent(e.rep.id);
      return `<li><a href="/byt/${encId}">${esc(cardTitle(e.rep, e.address, e.priceLabel))}</a> <span class="muted">— ${
        e.track.stage === "price" ? "vklad podán, cena nezjištěna" : "vklad se nenašel"
      } (rezervováno ${esc(formatDateOnly(e.track.reservedAt))})</span> ${actionForm(encId, btn("reset", "Vrátit do fronty", "kn-btn--later"))}</li>`;
    })
    .join("");

  const otherCard = (e) => {
      const encId = encodeURIComponent(e.rep.id);
      const { lookup, houseFacts, buildingId } = lookupFor(e);
      const t = e.triage;
      const scan = e.unreservedWatch && buildingId ? knScans.get(buildingId) : null;
      const plomba = scan ? renderPlombaBlock({ ...e, track: { reservedAt: e.removedAt, unreserved: true } }, scan) : "";
      const checked = e.knCheckedAt ? ` · naposledy zkontrolováno ${esc(formatDateOnly(e.knCheckedAt))}` : "";
      return `<div class="kn-item${checkedRecently(e) ? " kn-item--checked" : ""}">
        <div class="kn-head">
          <a href="/byt/${encId}">${esc(cardTitle(e.rep, e.address, e.priceLabel))}</a>
          <span class="kn-level kn-level--${t.level}">${esc(SALE_LEVEL_LABELS[t.level])}</span>
        </div>
        <div class="kn-lookup"><strong>Do katastru:</strong> ${esc(lookup)}${houseFacts}</div>
        <div class="muted">Zmizel ${esc(formatDateOnly(e.removedAt))} · ${esc(t.reasons.join(" · ") || "bez zvláštního signálu")}${checked}</div>
        ${knPacket(e, { lookup, buildingId })}
        ${plomba}
        ${actionForm(encId, `${saleFields(e)}${btn("sold", "Prodáno", "kn-btn--sold")}${btn("withdrawn", "Neprodáno", "")}${btn("check", "Zatím nic", "kn-btn--later")}`)}
      </div>`;
  };
  const otherItems = otherManual.map(otherCard).join("");
  const otherWatchedItems = otherWatched
    .map((e) => {
      const scan = lookupFor(e).buildingId ? knScans.get(lookupFor(e).buildingId) : null;
      return `<details class="kn-wait">
        <summary><a href="/byt/${encodeURIComponent(e.rep.id)}">${esc(cardTitle(e.rep, e.address, e.priceLabel))}</a> <span class="muted">— zmizel ${esc(formatDateOnly(e.removedAt))}; API katastru naposledy ${scan ? formatKnDay(scan.scannedAt) : "—"}, ${e.unreservedWatch.awaitingVklad ? "potvrzení plomby odloženo do konce vkladu v domě" : "plomba zatím není"}</span></summary>
        ${otherCard(e)}
      </details>`;
    })
    .join("");

  const doneRows = done
    .map((e) => {
      const encId = encodeURIComponent(e.rep.id);
      const unverifiableOnly = notVerifiable(e);
      const verdictText = unverifiableOnly ? "Nejde ověřit v katastru" : e.saleVerdict === "withdrawn" ? "Neprodáno" : "Prodáno";
      const facts = unverifiableOnly
        ? [
            e.removedAt ? `inzerát zmizel ${formatDateOnly(e.removedAt)}` : e.status === "reserved" ? "rezervováno" : null,
            e.newBuildPending
              ? "novostavba před dokončením — dům zatím není v RÚIAN, prodej ani cenu z katastru zatím nezjistíme (appka to zkontroluje jednou za 3 měsíce)"
              : "dům nemá v katastru jednotky nebo je byt družstevní — prodej ani cenu z katastru nezjistíme",
            e.price != null && e.almostSold
              ? `ve statistikách se počítá poslední cena ${formatCzk(e.price)} −${percent(entryDiscount(e))} % (${formatCzk(assumedSalePrice(e.price, entryDiscount(e)))})`
              : null,
          ].filter(Boolean)
        : [
        e.verifiedSalePrice != null ? formatCzk(e.verifiedSalePrice) : null,
        e.track?.priceAssumed && e.verifiedSalePrice == null ? `poslední cena z portálu ${formatCzk(e.price)}, v katastru nejde ověřit — ve statistikách −${percent(entryDiscount(e))} % (${formatCzk(assumedSalePrice(e.price, entryDiscount(e)))})` : null,
        e.verifiedSaleDate ? `prodáno ${formatDateOnly(e.verifiedSaleDate)}` : null,
        e.knFiledAt ? `vklad podán ${formatDateOnly(e.knFiledAt)}` : null,
        e.lvNumber ? `LV ${e.lvNumber}` : null,
        e.knCheckedAt ? `zkontrolováno ${formatDateOnly(e.knCheckedAt)}` : null,
      ].filter(Boolean);
      return `<li><a href="/byt/${encId}">${esc(cardTitle(e.rep, e.address, e.priceLabel))}</a> — ${esc(verdictText)}${
        facts.length ? ` <span class="muted">(${esc(facts.join(" · "))})</span>` : ""
      } ${
        e.track?.priceAssumed || unverifiableOnly
          ? `<details class="kn-direct"><summary>Znám skutečnou cenu</summary>${actionForm(encId, `${saleFields(e)}${btn("sold", "Zadat cenu", "kn-btn--sold")}`)}</details>`
          : actionForm(encId, btn("reset", "Vrátit do fronty", "kn-btn--later", e.verifiedSalePrice != null || e.verifiedSaleDate ? RESET_CONFIRM : null))
      }</li>`;
    })
    .join("");

  // Jak to u tebe obvykle trvá — z vlastních dat, ať jde rozvrh časem doladit.
  const lags = entries.map((e) => (e.track && e.knFiledAt ? filingLagDays(e.track.reservedAt, e.knFiledAt) : null)).filter((v) => v != null);
  const lagNote = lags.length
    ? `<p class="muted">Z tvých dat: od rezervace k podání vkladu medián ${median(lags)} dní (${lags.length} ${lags.length === 1 ? "byt" : lags.length < 5 ? "byty" : "bytů"}, ${Math.min(...lags)}–${Math.max(...lags)} dní). Rozvrh výš je zatím nastavený odhadem — z těchhle čísel půjde doladit.</p>`
    : "";
  const nextUp = waiting[0];

  // Proč se ověřování vyplatí: ceny prodaných bytů jsou z velké části odhad a slevu u odhadů appka odvodí
  // ze skutečných cen, až jich bude dost (price-discount.js).
  const progress = verificationProgress(entries[0]?.discount, MIN_CALIBRATION_SAMPLES);
  const progressHtml = `<div class="kn-progress">
      <progress max="${progress.needed}" value="${Math.min(progress.verified, progress.needed)}"></progress>
      ${
        progress.calibrated
          ? `Ověřené prodejní ceny: <strong>${progress.verified}</strong> — sleva u odhadů (${percent(progress.discount)} %) je odvozená z nich, každá další ji zpřesní.`
          : `Ověřené prodejní ceny: <strong>${progress.verified} z ${progress.needed}</strong>. Až jich bude ${progress.needed}, odvodí appka slevu u odhadů ze skutečných cen (teď pevných ${percent(progress.discount)} %) a statistiky přestanou stát jen na odhadu.`
      }
    </div>`;

  return `
    <h1>Kontrola v katastru</h1>
    ${progressHtml}
    <p class="muted">
      Po rezervaci trvá, než se prodej v <a href="${KN_URL}" target="_blank" rel="noopener">katastru nemovitostí</a> vůbec
      ukáže — kupec s hotovostí podá návrh na vklad za 1–3 týdny, s hypotékou za 6–12 týdnů. Appka proto připomíná kontrolu
      jen ve chvílích, kdy má smysl, a ne po pevných týdnech.
    </p>
    <details class="kn-done"><summary>Jak appka plánuje kontroly</summary>
      <ul>
        <li><strong>Hlídá API katastru:</strong> u domů, které appka sama prochází přes API, se ruční kontrola nepřipomíná — ozve se, až najde plombu (a buď ji sama přiřadí k bytu, nebo tě požádá o potvrzení). Rozvrh níž platí jen tam, kam API nedosáhne: dům ještě bez kontroly, data starší než 8 dní, nebo byt bez přesné adresy.</li>
        <li><strong>Hotovostní kupec:</strong> 14. a 28. den od rezervace.</li>
        <li><strong>Hypotéka:</strong> od 45. do 100. dne jednou týdně, potom jednou měsíčně do půl roku — pak „nezjištěno“.</li>
        <li><strong>Inzerát zmizel:</strong> kontrola za 3 a za 10 dní (inzerát se stahuje často kolem podpisu smlouvy).</li>
        <li><strong>Vklad podán (plomba):</strong> prodej je potvrzený; cena se hledá od 25. dne po podání (rozhodnutí o vkladu bývá do měsíce), pak týdně.</li>
      </ul>
    </details>

    <h2 id="kontrola">Zkontrolovat teď (${dueNow.length})</h2>
    <div class="kn-list">${
      dueNow.map(dueCard).join("") ||
      `<p class="empty">Nic ke kontrole.${watched.length ? " Plomby hlídá appka sama přes API katastru (viz níž)." : ""}${nextUp ? ` Další kontrola: ${esc(formatDateOnly(new Date(nextUp.track.nextAt).toISOString()))} — ${esc(cardTitle(nextUp.rep, nextUp.address, nextUp.priceLabel))}.` : ""}</p>`
    }</div>
    ${watched.length ? `<details class="kn-done"${watched.some(freshlyGone) ? " open" : ""}><summary>Hlídá appka přes API katastru (${watched.length})</summary>${watched.map(watchedItem).join("")}</details>` : ""}
    ${waiting.length ? `<details class="kn-done"${waiting.some((e) => e.track.stage === "price") ? " open" : ""}><summary>Čeká na další kontrolu (${waiting.length})</summary>${waiting.map(waitingItem).join("")}</details>` : ""}
    ${
      noAddressRows
        ? `<details class="kn-done" open><summary>Bez přesné adresy (${noAddress.length})</summary><p class="muted">Bez adresy je v katastru nejde dohledat — doplň ji, dokud je inzerát online.</p><ul>${noAddressRows}</ul></details>`
        : ""
    }
    ${expiredRows ? `<details class="kn-done"><summary>Nezjištěno (${expired.length})</summary><p class="muted">Kalendářní kontroly skončily, ale dům se dál hlídá přes API katastru (až ~13 měsíců od rezervace) a byt zůstává ve filtru „Čeká na ověření“ — nezapadne. Cena po podaném vkladu se připomíná, dokud ji nezadáš.</p><ul>${expiredRows}</ul></details>` : ""}
    ${lagNote}

    <h2>Zmizelé byty bez rezervace (${otherManual.length})</h2>
    <p class="muted">
      Zmizely z nabídky a nic nenasvědčuje prodeji — portály o tom po zmizení inzerátu nic neříkají, jistota je jen
      katastr. Nahoře jsou ty, u kterých je prodej nejpravděpodobnější (odhad podle historie bytu, ne jistota); do rozvrhu
      kontrol nepatří. U bytů s přesnou adresou je prochází i API katastru (${UNRESERVED_HORIZON_DAYS} dní po zmizení): plomba se
      ukáže na kartě, a kde ji API nenašlo, byt leží ve sbalené skupině níž.
    </p>
    ${renderVanishTrace(vanishTrace, liveWithoutAddress)}
    <div class="kn-list">${otherItems || `<p class="empty">Nic ke kontrole.</p>`}</div>
    ${otherWatchedItems ? `<details class="kn-done"><summary>Zmizelé byty, které hlídá API katastru (${otherWatched.length})</summary>${otherWatchedItems}</details>` : ""}
    ${doneRows ? `<details class="kn-done"><summary>Vyřízené (${done.length})</summary><ul>${doneRows}</ul></details>` : ""}`;
}

function serveStatic(res, filePath, contentType) {
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  // Bez tohohle prohlížeč klidně nechá starý app.js/style.css ležet v cache
  // napříč dny (appka se mění průběžně, žádné cache-busting jméno souboru
  // ani verzování) — reálně zažito: fix skoku nahoru stránky fungoval na
  // serveru, ale v prohlížeči doběhl jen po tvrdém refreshi, protože si
  // prohlížeč držel předchozí verzi app.js. `no-cache` (ne `no-store`)
  // ať se dá ještě validovat přes podmíněný request, místo úplného zákazu.
  res.writeHead(200, { "Content-Type": contentType, "Cache-Control": "no-cache" });
  createReadStream(filePath).pipe(res);
}

function parseBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => {
      const params = new URLSearchParams(data);
      resolve(Object.fromEntries(params));
    });
  });
}

// Appka se mění průběžně (data i kód) a stránky jsou vždy čerstvě
// vyrenderované z aktuální DB — bez `no-store` by si prohlížeč klidně
// mohl ponechat včerejší snímek tabulky/statistik v cache a nikdy ho
// neobnovit, i když DB mezitím dostala nové inzeráty (reálně zažito:
// nahlášený "chybějící" byt appka evidovala v pořádku, jen ho prohlížeč
// ukazoval ze staré verze stránky).
function sendHtml(res, status, html) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(html);
}

const db = openDb();

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname === "/style.css") {
    return serveStatic(res, path.join(import.meta.dirname, "public", "style.css"), "text/css");
  }
  if (url.pathname === "/app.js") {
    return serveStatic(res, path.join(import.meta.dirname, "public", "app.js"), "text/javascript");
  }
  // Napovídání přesné adresy v detailu bytu (viz address-suggest.js). Selhání RÚIAN
  // není chyba stránky — pole zůstane obyčejné, jen bez nabídky.
  if (url.pathname === "/api/adresy" && req.method === "GET") {
    let body = { items: [], more: 0 };
    try {
      body = await suggestAddresses(url.searchParams.get("q") ?? "", { watch: REGION_WATCH, file: ADDRESS_INDEX_PATH, municipalities: REGION.municipalities });
    } catch (err) {
      console.log(`Napovídání adres: ${err.message}`);
      body.error = true;
    }
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(JSON.stringify(body));
  }
  if (url.pathname.startsWith("/photos/")) {
    const rel = decodeURIComponent(url.pathname.replace("/photos/", ""));
    const filePath = path.join(DATA_DIR, "photos", rel);
    if (!filePath.startsWith(path.join(DATA_DIR, "photos"))) {
      res.writeHead(400);
      return res.end("Bad path");
    }
    const ext = path.extname(filePath).toLowerCase();
    const type = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
    return serveStatic(res, filePath, type);
  }

  // Úvodní stránka je přehled. Staré odkazy na seznam s filtry (záložky,
  // "/?status=sold") se přesměrují na /byty, kde seznam teď žije.
  const LIST_PARAMS = ["status", "sort", "city", "ownership", "top", "hidden", "adresa"];
  if (url.pathname === "/" && req.method === "GET") {
    if (LIST_PARAMS.some((k) => url.searchParams.has(k))) {
      res.writeHead(302, { Location: `/byty${url.search}` });
      return res.end();
    }
    return sendHtml(res, 200, layout("Přehled — Trh bytů", renderDashboard(db), { refresh: trackRunning() ? 5 : 0 }));
  }

  if (url.pathname === "/prehled" && req.method === "GET") {
    res.writeHead(302, { Location: "/" });
    return res.end();
  }

  if (url.pathname === "/aktualizovat" && req.method === "POST") {
    startManualTrack();
    res.writeHead(302, { Location: "/" });
    return res.end();
  }

  if (url.pathname === "/byty" && req.method === "GET") {
    const filters = {
      status: url.searchParams.get("status") || null,
      sort: url.searchParams.get("sort") || "newest",
      city: url.searchParams.get("city") || null,
      ownership: url.searchParams.get("ownership") || null,
      top: url.searchParams.get("top") || null,
      hidden: url.searchParams.get("hidden") || null,
      adresa: url.searchParams.get("adresa") || null,
      q: (url.searchParams.get("q") || "").slice(0, 200) || null,
    };
    return sendHtml(res, 200, layout("Byty — Trh bytů", renderTable(db, filters)));
  }

  if (url.pathname === "/tabulka" && req.method === "GET") {
    const filters = {
      status: url.searchParams.get("status") || null,
      city: url.searchParams.get("city") || null,
      sort: url.searchParams.get("sort") || null,
      cols: url.searchParams.get("cols") === "all" ? "all" : null,
      chybi: url.searchParams.get("chybi") === "udaje" ? "udaje" : null,
      // Filtry tabulky (compare-filters.js): texty z URL, nebo null.
      ...Object.fromEntries(COMPARE_FILTER_PARAMS.map((key) => [key, (url.searchParams.get(key) || "").slice(0, 200) || null])),
    };
    return sendHtml(res, 200, layout("Srovnání — Trh bytů", renderComparisonTable(db, filters), { wide: true }));
  }

  if (url.pathname === "/upozorneni" && req.method === "GET") {
    return sendHtml(res, 200, layout("Upozornění — Trh bytů", renderNotifications(db, url.searchParams.get("typ"))));
  }

  if (url.pathname === "/upozorneni/precteno" && req.method === "POST") {
    markNotificationsSeen(db);
    res.writeHead(302, { Location: "/upozorneni" });
    return res.end();
  }

  if (url.pathname === "/kontrola" && req.method === "GET") {
    return sendHtml(res, 200, layout("Kontrola v katastru — Trh bytů", renderKnQueue(db)));
  }

  // Přesná adresa bytu (viz db.js exact_address, detail bytu). `save` zapíše
  // adresu a jednotku (prázdné obojí = vymazat i příznak "neznámá"),
  // `unknown` označí, že uživatel nabídku prošel a adresu nezjistil —
  // vymaže případný rozepsaný text, ať stav "neznámá" nemůže být s adresou
  // současně. Zapisuje se na VŠECHNY členy skupiny (stejná úvaha jako u
  // /notes).
  const adresaMatch = url.pathname.match(/^\/byt\/([^/]+)\/adresa$/);
  if (adresaMatch && req.method === "POST") {
    const id = decodeURIComponent(adresaMatch[1]);
    const fields = await parseBody(req);
    const mode = fields.mode;
    const group = mode === "save" || mode === "unknown" || mode === "auto" ? findGroupForListing(db.prepare("SELECT * FROM listings").all(), id) : null;
    if (group) {
      const clean = (v, max) => (v || "").replace(/\s+/g, " ").trim().slice(0, max) || null;
      const wasAuto = group.members.some((m) => m.address_auto === 1);
      let updates;
      if (mode === "unknown") {
        updates = { exact_address: null, unit_number: null, address_unknown: 1, address_auto: 0 };
      } else if (mode === "auto") {
        // "Zkusit znovu automaticky" — zruší ruční stav (neznámá / smazáno) a
        // nechá automat adresu znovu vyhodnotit.
        updates = { exact_address: null, address_unknown: null, address_auto: null };
      } else {
        const exact = clean(fields.exact_address, 200);
        const unit = clean(fields.unit_number, 60);
        // Ruční uložení vždy bere adresu z rukou automatu (address_auto = 0).
        // Smazání adresy, kterou doplnil automat, ho navíc vypne (-1) —
        // jinak by ji při příštím běhu doplnil znovu.
        updates = { exact_address: exact, unit_number: unit, address_unknown: 0, address_auto: !exact && !unit && wasAuto ? -1 : 0 };
      }
      for (const m of group.members) updateListingFields(db, m.id, updates);
      if (mode === "auto") applyAutoAddresses(db, () => {});
      // Právě zapsanou adresu hned ověřit v RÚIAN (k.ú. + dům), ať se údaje
      // v detailu ukážou ihned; při výpadku služby je doplní příští sběr.
      if (mode === "save" && updates.exact_address) {
        const parsed = parseExactAddress(updates.exact_address);
        if (parsed) {
          const key = addressKey(parsed.street, parsed.number, parsed.city);
          // Adresa, kterou RÚIAN dřív neznal, se při ručním uložení zkusí znovu — jinak by opravené hledání
          // (nebo dům, který mezitím dostal číslo) čekalo na čtvrtletní opakování (RECHECK_UNKNOWN_DAYS).
          const cached = db.prepare("SELECT result_json FROM ruian_cache WHERE key = ?").get(key);
          if (!cached || cached.result_json == null) {
            try {
              saveRuian(db, key, await ruianLookupAddress(parsed.street, parsed.number, parsed.city));
            } catch {
              // Služba nedostupná — doplní se při příštím sběru (ruianPending).
            }
          }
        }
        // Dům nově zapsané adresy hned projít přes API katastru (viz výš).
        // Čeká se nejvýš pár vteřin, ať stránka po přesměrování rovnou ukáže
        // výsledek; delší kontrola doběhne na pozadí.
        await Promise.race([refreshKnScansNow(db), new Promise((resolve) => setTimeout(resolve, 8000))]);
      }
    }
    res.writeHead(302, { Location: req.headers.referer || `/byt/${encodeURIComponent(id)}` });
    return res.end();
  }

  // Výsledek ruční kontroly bytu v katastru (viz renderKnQueue). `sold` /
  // `withdrawn` zapíšou verdikt, `check` jen odsune byt ve frontě dolů,
  // `reset` verdikt zruší. Zapisuje se na VŠECHNY členy skupiny (stejná
  // úvaha jako u /notes).
  const knMatch = url.pathname.match(/^\/byt\/([^/]+)\/kn$/);
  if (knMatch && req.method === "POST") {
    const id = decodeURIComponent(knMatch[1]);
    const fields = await parseBody(req);
    const action = fields.action;
    const group = ["filed", "unit", "not-unit", "sold", "withdrawn", "check", "wait-vklad", "not-sale", "reset", "record", "plomba"].includes(action) ? findGroupForListing(db.prepare("SELECT * FROM listings").all(), id) : null;
    if (group) {
      const now = nowIso();
      const today = now.slice(0, 10);
      const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || "") && !Number.isNaN(Date.parse(v));
      // Fronta Katastr: prázdné pole = beze změny (nic se jím nemaže). Detail
      // bytu (action "record") je naopak editor všech údajů: prázdné pole
      // údaj smaže. Samotná pravidla jsou v sale-record.js.
      const given = (v) => (v == null || String(v).trim() === "" ? undefined : v);
      const current = currentSaleState(group.members);
      let input = null;
      if (action === "reset") {
        input = { reset: true };
      } else if (action === "plomba") {
        // Jen konec plomby (řízení o vkladu): prázdné pole ho smaže.
        input = { plombaEnd: fields.kn_plomba_end ?? "" };
      } else if (action === "wait-vklad") {
        // "Rozhodnu až po vkladu": potvrzení plomby se odloží, dokud v domě neskončí řízení o vkladu (kn-plomba.js).
        input = { waitVklad: true };
      } else if (action === "not-sale") {
        // "Nebyl to prodej": řízení skončilo bez kupní ceny — zpět mezi čekající na vklad, dům se hlídá dál.
        input = { notSale: true };
      } else if (action === "check") {
        input = { checked: true, lv: given(fields.lv_number), unit: given(fields.unit_number) };
      } else if (action === "withdrawn") {
        input = { verdict: "withdrawn", lv: given(fields.lv_number), unit: given(fields.unit_number) };
      } else if (action === "filed") {
        // Podaný návrh na vklad (plomba): prodej je potvrzený, cena se zjistí
        // až po rozhodnutí o vkladu (viz kn-schedule.js, fáze "price"). Den
        // podání nesmí být v budoucnu — výchozí je dnešek.
        input = { verdict: "sold", filedAt: isDay(fields.kn_filed_at) ? fields.kn_filed_at : today, lv: given(fields.lv_number), unit: given(fields.unit_number) };
      } else if (action === "not-unit") {
        // "Není to ten byt" u události domu: nic se u bytu nemění, appka si jen zapamatuje, že mu ji nemá nabízet.
        dismissKnEvent(db, fields.event_ref, primaryListing(group.members).id);
      } else if (action === "unit") {
        // "To je ten byt" z nápovědy API katastru: zapíše jednotku (od teď ji
        // appka sleduje sama) a vklad podán. Už zapsaný den podání nepřepíše.
        input = unitConfirmInput(fields, current, today);
      } else if (action === "sold") {
        input = {
          verdict: "sold",
          price: given(fields.verified_sale_price_czk),
          saleDate: given(fields.verified_sale_date),
          filedAt: given(fields.kn_filed_at),
          lv: given(fields.lv_number),
          unit: given(fields.unit_number),
        };
      } else {
        input = { filedAt: fields.kn_filed_at, plombaEnd: fields.kn_plomba_end, lv: fields.lv_number, price: fields.verified_sale_price_czk, saleDate: fields.verified_sale_date };
      }
      const updates = input ? buildSaleRecordUpdates({ input, current, now }) : {};
      if (Object.keys(updates).length) for (const m of group.members) updateListingFields(db, m.id, updates);
    }
    res.writeHead(302, { Location: req.headers.referer || "/kontrola" });
    return res.end();
  }

  if (url.pathname === "/slouceni" && req.method === "GET") {
    return sendHtml(res, 200, layout("Sloučení nabídek — Trh bytů", renderMergeReview(db)));
  }

  // Ruční sloučení / rozdělení bytů (viz renderMergeSection). `action`: detach (nabídka `listing` samostatně), merge
  // (spojit s bytem, jehož nabídka je `target`), lock (potvrdit byt tak, jak je), release (zpět na automatiku).
  // Zapisuje se na všechny dotčené nabídky najednou (jedna transakce).
  const mergeMatch = url.pathname.match(/^\/byt\/([^/]+)\/slouceni$/);
  if (mergeMatch && req.method === "POST") {
    const id = decodeURIComponent(mergeMatch[1]);
    const fields = await parseBody(req);
    const groups = groupListings(db.prepare("SELECT * FROM listings").all());
    const groupOf = (listingId) => groups.find((g) => g.members.some((m) => m.id === listingId));
    const group = groupOf(id);
    let plan = null;
    if (group) {
      if (fields.action === "detach") plan = planDetach(group, fields.listing);
      else if (fields.action === "lock") plan = planLock([group]);
      else if (fields.action === "release") plan = planRelease(group);
      else if (fields.action === "merge") {
        const other = groupOf(fields.target);
        if (other && other !== group) plan = planLock([group, other]);
      }
    }
    if (plan) {
      db.exec("BEGIN");
      try {
        for (const listingId of plan.ids) updateListingFields(db, listingId, { manual_group: plan.token });
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    }
    res.writeHead(302, { Location: req.headers.referer || `/byt/${encodeURIComponent(id)}` });
    return res.end();
  }

  if (url.pathname === "/stats" && req.method === "GET") {
    return sendHtml(res, 200, layout("Statistiky — Trh bytů", renderStats(db)));
  }

  if (url.pathname === "/vyvoj" && req.method === "GET") {
    return sendHtml(res, 200, layout("Vývoj cen — Trh bytů", renderTrend(db, trendRequest(url.searchParams))));
  }

  // Tabulka vývoje cen jako soubor pro Excel — stejné filtry jako stránka.
  if (url.pathname === "/vyvoj.csv" && req.method === "GET") {
    const { trend, period } = computeTrend(db, trendRequest(url.searchParams));
    const periodName = Object.keys(TREND_PERIOD_PARAMS).find((k) => TREND_PERIOD_PARAMS[k] === period);
    const name = `vyvoj-cen-${REGION.key === "default" ? "" : `${REGION.key}-`}${periodName}-${new Date().toISOString().slice(0, 10)}.csv`;
    res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" });
    return res.end(trendCsv(trend));
  }

  const detailMatch = url.pathname.match(/^\/byt\/([^/]+)$/);
  if (detailMatch && req.method === "GET") {
    const id = decodeURIComponent(detailMatch[1]);
    const body = renderDetail(db, id);
    if (!body) {
      return sendHtml(res, 404, layout("Nenalezeno", "<p>Byt nenalezen.</p>"));
    }
    return sendHtml(res, 200, layout("Byt — Trh bytů", body));
  }

  const calcMatch = url.pathname.match(/^\/byt\/([^/]+)\/kalkulacka$/);
  if (calcMatch && req.method === "GET") {
    const id = decodeURIComponent(calcMatch[1]);
    const allListings = db.prepare("SELECT * FROM listings").all();
    const group = findGroupForListing(allListings, id);
    if (!group) {
      return sendHtml(res, 404, layout("Nenalezeno", "<p>Byt nenalezen.</p>"));
    }
    const rep = primaryListing(group.members);
    const inputs = parseFlipQuery(url.searchParams, rep);
    const result = calculateFlip(inputs);
    return sendHtml(res, 200, layout("Kalkulačka marže — Trh bytů", renderFlipCalculator(rep, inputs, result)));
  }

  // TOP (hvězdička) a Skrýt (křížek) jsou prosté toggly — přečti si
  // aktuální hodnotu a přehoď ji. Uloženo na LISTING, do kterého ukazuje
  // ID v URL (tj. primaryListing skupiny v okamžiku vykreslení stránky,
  // ze které se kliklo) — čtení je pak robustnější přes isStarred/isHidden
  // nad celou skupinou (viz group.js), takže se příznak "neztratí", i
  // kdyby se mezitím přerovnalo pořadí SOURCE_PRIORITY pro tu nemovitost.
  const starMatch = url.pathname.match(/^\/byt\/([^/]+)\/star$/);
  if (starMatch && req.method === "POST") {
    toggleFlag(decodeURIComponent(starMatch[1]), "starred");
    res.writeHead(302, { Location: req.headers.referer || "/byty" });
    return res.end();
  }

  const hideMatch = url.pathname.match(/^\/byt\/([^/]+)\/hide$/);
  if (hideMatch && req.method === "POST") {
    toggleFlag(decodeURIComponent(hideMatch[1]), "hidden");
    res.writeHead(302, { Location: req.headers.referer || "/byty" });
    return res.end();
  }

  // Vlastní poznámky a hodnocení (notes, ověřená prodejní cena/datum, viz
  // detail; own_condition/own_construction/own_revitalized, viz tabulka
  // srovnání) — JEDEN endpoint pro obě stránky, PARTIAL update: aktualizuje
  // se jen to pole, které tělo požadavku opravdu nese (detail posílá
  // všechno najednou z jednoho <form>, tabulka posílá jedno pole na
  // auto-submit <select>/<input>) — chybějící pole se NEpřepisuje na NULL,
  // jinak by uložení jednoho pole z tabulky smazalo zbytek. Zapisuje se na
  // VŠECHNY členy skupiny (ne jen na ID v URL), stejná úvaha jako u
  // isStarred/isHidden — přežije to i budoucí přerovnání SOURCE_PRIORITY.
  // "Nezjistitelné": základní údaj bytu (dispozice, plocha, vlastnictví, stav), který
  // se nedá zjistit — byt z úkolu "Doplnit chybějící údaje" zmizí (unknown-fields.js).
  // `mode=clear` ho vrátí zpět. Zapisuje se na VŠECHNY nabídky bytu.
  const unknownMatch = url.pathname.match(/^\/byt\/([^/]+)\/nezjistitelne$/);
  if (unknownMatch && req.method === "POST") {
    const id = decodeURIComponent(unknownMatch[1]);
    const fields = await parseBody(req);
    const group = findGroupForListing(db.prepare("SELECT * FROM listings").all(), id);
    if (group && (fields.mode === "mark" || fields.mode === "clear")) {
      const keys = parseFieldList(fields.fields);
      const current = parseUnknownFields(group.members);
      const next = fields.mode === "mark" ? addUnknownFields(current, keys) : removeUnknownFields(current, keys.length ? keys : null);
      for (const m of group.members) updateListingFields(db, m.id, { unknown_fields: serializeUnknownFields(next) });
    }
    res.writeHead(302, { Location: req.headers.referer || `/byt/${encodeURIComponent(id)}` });
    return res.end();
  }

  const notesMatch = url.pathname.match(/^\/byt\/([^/]+)\/notes$/);
  if (notesMatch && req.method === "POST") {
    const id = decodeURIComponent(notesMatch[1]);
    const fields = await parseBody(req);
    const allListings = db.prepare("SELECT * FROM listings").all();
    const group = findGroupForListing(allListings, id);
    if (group) {
      const updates = {};
      if ("notes" in fields) updates.notes = fields.notes || null;
      if ("seller_motivation" in fields) updates.seller_motivation = fields.seller_motivation || null;
      // Plocha, adresa a dispozice jsou normálně auto-parsované (viz
      // parse.js/track.js), ale appka je odjinud nedopočítá vždy — ruční
      // doplnění se zapisuje přímo do stejných sloupců, na VŠECHNY členy
      // skupiny (stejně jako ostatní pole tady), aby to viděl každý čtenář
      // dat bez ohledu na to, kdo je zrovna primaryListing.
      if ("area_m2" in fields) updates.area_m2 = fields.area_m2 ? Number(fields.area_m2) : null;
      if ("address" in fields) updates.address = fields.address || null;
      if ("disposition" in fields) updates.disposition = fields.disposition || null;
      // Cena a datum prodeje: stejná pravidla jako ve frontě Katastr (sale-record.js)
      // — zadaná cena znamená prodáno, takže zapíše i verdikt.
      if ("verified_sale_price_czk" in fields || "verified_sale_date" in fields) {
        Object.assign(
          updates,
          buildSaleRecordUpdates({
            input: { price: fields.verified_sale_price_czk, saleDate: fields.verified_sale_date },
            current: currentSaleState(group.members),
            now: nowIso(),
          })
        );
      }
      for (const { column, options } of OWN_FIELDS) {
        if (!(column in fields)) continue;
        // Neplatná hodnota (ručně upravené URL apod.) se bere jako "vymazat",
        // ne jako by nedorazila — appka si žádnou cizí hodnotu nevymýšlí.
        updates[column] = options.some(([v]) => v === fields[column]) ? fields[column] : null;
      }
      for (const m of group.members) updateListingFields(db, m.id, updates);
    }
    res.writeHead(302, { Location: req.headers.referer || `/byt/${encodeURIComponent(id)}` });
    return res.end();
  }

  // Ruční doplnění/oprava PARAM_FIELDS (viz PARAM_OVERRIDE_FIELDS) — na
  // rozdíl od /notes to NEJSOU sloupce tabulky, ale klíče v JEDNOM JSON
  // sloupci (params_override_json), takže partial update znamená
  // READ→MERGE→WRITE: přečíst existující override (z primárního záznamu
  // skupiny — appka ho vždy zapisuje shodně na všechny členy, viz níž),
  // domíchat jen pole, která tenhle request opravdu nese, prázdnou hodnotou
  // smazat jen TEN klíč (ne celý override), a zapsat na VŠECHNY členy
  // skupiny (stejná úvaha jako u /notes).
  const paramsMatch = url.pathname.match(/^\/byt\/([^/]+)\/params$/);
  if (paramsMatch && req.method === "POST") {
    const id = decodeURIComponent(paramsMatch[1]);
    const fields = await parseBody(req);
    const allListings = db.prepare("SELECT * FROM listings").all();
    const group = findGroupForListing(allListings, id);
    if (group) {
      const rep = primaryListing(group.members);
      let override = {};
      try {
        override = rep.params_override_json ? JSON.parse(rep.params_override_json) : {};
      } catch {
        override = {};
      }
      // Hodnota shodná s tím, co říká portál / text inzerátu, přepsání není —
      // formulář v detailu posílá VŠECHNA pole předvyplněná zobrazenou
      // hodnotou, takže jinak by každé uložení zmrazilo i to, co uživatel
      // nezměnil, a pozdější opravy čtení inzerátů (nebo změna na portálu) by
      // se k bytu už nikdy nedostaly.
      const portal = mergePortalParams(group.members);
      for (const field of PARAM_OVERRIDE_FIELDS) {
        if (!(field.column in fields)) continue;
        const raw = fields[field.column]?.trim();
        const valid = field.type === "select" ? field.options.some(([v]) => v === raw) : Boolean(raw);
        if (valid && raw !== portal[field.column]) override[field.column] = raw;
        else delete override[field.column];
      }
      const json = Object.keys(override).length ? JSON.stringify(override) : null;
      for (const m of group.members) updateListingFields(db, m.id, { params_override_json: json });
    }
    res.writeHead(302, { Location: req.headers.referer || `/byt/${encodeURIComponent(id)}` });
    return res.end();
  }

  sendHtml(res, 404, layout("Nenalezeno", "<p>Stránka nenalezena.</p>"));
});

// Další sekce (regiony, viz region.js) si web výchozího regionu pustí sám jako
// samostatné procesy s vlastní databází a vlastním portem — jedno spuštění appky
// tak obslouží všechny. TRH_NO_REGIONS=1 to vypne (např. při zkoušení).
const regionServers = [];
function startOtherRegions() {
  if (process.env.TRH_REGION || process.env.TRH_NO_REGIONS) return;
  for (const other of OTHER_REGIONS) {
    const child = spawn(process.execPath, [import.meta.filename], {
      env: { ...process.env, TRH_REGION: other.key },
      stdio: "inherit",
      windowsHide: true,
    });
    regionServers.push(child);
    child.on("exit", (code) => console.log(`Sekce „${other.label}“ skončila (kód ${code}).`));
  }
}
function stopOtherRegions() {
  for (const child of regionServers) {
    try {
      child.kill();
    } catch {
      // už neběží
    }
  }
}
process.on("exit", stopOtherRegions);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopOtherRegions();
    process.exit(0);
  });
}

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.log(`Port ${PORT} je obsazený — sekce „${REGION.label}“ nejspíš už běží.`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, () => {
  console.log(`Trh bytů [${REGION.label}] běží na http://localhost:${PORT}`);
  startOtherRegions();
  // Rejstřík adres se při prvním startu stáhne (pár sekund) hned, ne až při prvním psaní do pole.
  loadAddressIndex({ file: ADDRESS_INDEX_PATH, watch: REGION_WATCH }).catch((err) => console.log(`Napovídání adres: rejstřík se nepodařilo načíst (${err.message})`));
});
