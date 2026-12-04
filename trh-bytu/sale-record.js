// Jediné místo, které z údajů o prodeji bytu — z KTERÉHOKOLI formuláře (fronta
// Katastr, detail bytu, tabulka srovnání) — skládá zápis do databáze. Dřív si
// každý formulář řešil zápis po svém, takže cena zadaná v detailu nenastavila
// "prodáno" (byt pak zůstal ve frontě Katastr a mimo "Prodáno" ve statistikách)
// a naopak.
//
// Údaje o prodeji jsou tyhle sloupce, vždy zapsané na VŠECHNY nabídky jednoho
// bytu (group.js): `sale_verdict`, `kn_filed_at`, `lv_number`, `unit_number`,
// `verified_sale_price_czk`, `verified_sale_date`, `kn_checked_at`.
//
// Pravidlo, které drží pohromadě: cena, datum prodeje nebo podaný vklad
// znamenají, že je byt PRODANÝ — zapíšou i verdikt, pokud ho byt ještě nemá.
// Čistá logika bez DB, ať jde otestovat.

import { parseUnitNumber, formatUnitNumber } from "./kn-api.js";
import { saleVerdict, pickOwnValue } from "./group.js";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const LV_RE = /^[0-9A-Za-z/ -]{1,20}$/;

function isDay(value) {
  return typeof value === "string" && DAY_RE.test(value) && !Number.isNaN(Date.parse(value));
}

/**
 * Hodnota z formuláře → "beze změny" (`undefined`), "vymazat" (`null`), nebo
 * hodnota. Neplatná hodnota (ručně upravené URL, překlep) je "beze změny":
 * appka si žádnou hodnotu nevymýšlí ani kvůli ní nemaže správnou.
 */
function field(value, normalize) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const text = String(value).trim();
  if (text === "") return null;
  const normalized = normalize(text);
  return normalized == null ? undefined : normalized;
}

/**
 * @param input    každé pole: `undefined` = beze změny, `null` nebo prázdný text =
 *                 vymazat, jinak hodnota
 *   - `verdict`   'sold' | 'withdrawn' — výslovný verdikt
 *   - `filedAt`   den podání vkladu (YYYY-MM-DD, budoucnost se ořízne na dnešek)
 *   - `lv`        číslo LV
 *   - `unit`      číslo jednotky ("412/12" se sjednotí s číslem z API)
 *   - `price`     kupní cena v Kč (kladná)
 *   - `saleDate`  datum prodeje (YYYY-MM-DD)
 *   - `plombaEnd` konec plomby / řízení o vkladu (YYYY-MM-DD, i budoucí) — po něm
 *                 jde zjistit kupní cenu
 *   - `checked`   jen zapsat, že se kontrolovalo ("Zatím nic")
 *   - `waitVklad` potvrzení plomby odložit, dokud v domě neskončí řízení o vkladu ("Rozhodnu až po vkladu")
 *   - `notSale`   "Nebyl to prodej": řízení, podle kterého je vklad podán, skončilo bez kupní ceny — zpět mezi
 *                 čekající na vklad, dům se hlídá dál (viz níž)
 *   - `reset`     vrátit byt mezi nerozhodnuté (smaže verdikt, vklad, kontrolu, cenu, datum prodeje i odložení)
 * @param current  stav bytu před zápisem: `{ verdict, filedAt, autoUnit, unit }` (`unit` = ručně zapsaná jednotka)
 * @param now      ISO čas zápisu
 * @returns objekt sloupců ke zápisu (prázdný, když není co měnit)
 */
export function buildSaleRecordUpdates({ input, current, now }) {
  const today = now.slice(0, 10);

  if (input.notSale) {
    // Řízení, podle kterého je byt "vklad podán", prodej nebylo — skončilo a kupní cena v katastru není (zástava,
    // darování…; API katastru předmět řízení neříká). Padá všechno, co se z něj odvodilo: prodej, vklad, konec
    // plomby, a bez ručně zapsané jednotky i odhadnutá jednotka s LV (byly to údaje toho řízení). Ruční jednotka
    // zůstává — byt je dál její, jen se na ní zatím neprodávalo. Kontrola proběhla teď. Bez jednotky se dům hlídá
    // celý a úkol se vrátí, až v něm skončí další řízení (`kn_confirm_wait`, jako "Rozhodnu až po vkladu"): který
    // byt to je, jde poznat jen z kupní ceny na LV. Odhad jednotky zůstává zapnutý.
    const updates = { sale_verdict: null, kn_filed_at: null, kn_digest_cp: null, verified_sale_price_czk: null, verified_sale_date: null, kn_plomba_end: null, kn_checked_at: now };
    if (current.unit) return { ...updates, kn_confirm_wait: null };
    return { ...updates, kn_auto_unit: null, lv_number: null, kn_confirm_wait: now };
  }

  if (input.reset) {
    // Smaže i cenu a datum prodeje: cena znamená prodáno, takže byt, který se
    // vrací mezi nerozhodnuté, ji mít nesmí (jinak by ho příští start appky
    // zase označil jako prodaný). LV a jednotka zůstávají — patří bytu.
    const updates = { sale_verdict: null, kn_checked_at: null, kn_filed_at: null, kn_digest_cp: null, verified_sale_price_czk: null, verified_sale_date: null, kn_plomba_end: null, kn_confirm_wait: null };
    // Vrací-li uživatel odhad appky ("není to ten byt"), appka mu už automaticky
    // nic nepřiřadí (kn-scan.js, matchFilings).
    if (current.autoUnit) Object.assign(updates, { kn_auto_unit: null, kn_auto_off: 1 });
    return updates;
  }

  // Odložení je samostatný úkon — nic jiného se jím nemění (ani čas kontroly:
  // úkol se vrací podle konce řízení v domě, ne podle "Zatím nic").
  if (input.waitVklad) return { kn_confirm_wait: now };

  const updates = {};
  const price = field(input.price, (t) => {
    const n = Number(t);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
  });
  const saleDate = field(input.saleDate, (t) => (isDay(t) ? t : null));
  const filedAt = field(input.filedAt, (t) => (isDay(t) ? (t <= today ? t : today) : null));
  const lv = field(input.lv, (t) => (LV_RE.test(t) ? t : null));
  const plombaEnd = field(input.plombaEnd, (t) => (isDay(t) ? t : null));
  const unit = field(input.unit, (t) => {
    const clipped = t.slice(0, 60);
    const parsed = parseUnitNumber(clipped);
    return parsed != null ? formatUnitNumber(parsed) : clipped;
  });

  if (price !== undefined) updates.verified_sale_price_czk = price;
  if (saleDate !== undefined) updates.verified_sale_date = saleDate;
  if (filedAt !== undefined) updates.kn_filed_at = filedAt;
  if (lv !== undefined) updates.lv_number = lv;
  if (plombaEnd !== undefined) updates.kn_plomba_end = plombaEnd; // sám o sobě prodej neimplikuje
  if (unit !== undefined) {
    updates.unit_number = unit;
    // Ručně zapsaná jednotka nahrazuje odhad appky.
    if (current.autoUnit) updates.kn_auto_unit = null;
  }

  const impliesSale = price != null || saleDate != null || filedAt != null;
  if (input.verdict) updates.sale_verdict = input.verdict;
  else if (impliesSale && current.verdict !== "sold") updates.sale_verdict = "sold";

  if (updates.sale_verdict || input.checked) updates.kn_checked_at = now;
  // Nový nebo změněný konec plomby je nová informace: dřívější "Zatím nic" /
  // kontrola se zruší, ať se cena po konci plomby opravdu připomene (jinak by
  // starší čas kontroly zadaný konec plomby v minulosti "přehlasoval").
  if (plombaEnd !== undefined && plombaEnd !== (current.plombaEnd ?? null)) updates.kn_checked_at = null;
  return updates;
}

/**
 * Vstup pro buildSaleRecordUpdates z tlačítka "To je ten byt" (nápověda z API katastru — plomba nebo skončené řízení
 * v domě): zapíše jednotku a vklad podán, od teď appka jednotku sleduje sama. `fields` jsou pole formuláře
 * (`unit_number`, `kn_filed_at`, `lv_number`, `kn_plomba_end`), `null` = jednotka se nedá přečíst (nic se nezapíše).
 *  - už zapsaný den podání se nepřepíše; bez dne (nebo s neplatným) platí dnešek;
 *  - konec plomby (jen u skončeného řízení) se zapíše, když ještě není a není v budoucnu — cenu pak jde zjistit hned.
 */
export function unitConfirmInput(fields, current, today) {
  const unitNumber = parseUnitNumber(fields.unit_number);
  if (unitNumber == null) return null;
  const givenDay = (value) => (isDay(value) ? value : undefined);
  const lv = fields.lv_number == null || String(fields.lv_number).trim() === "" ? undefined : fields.lv_number;
  const plombaEnd = givenDay(fields.kn_plomba_end);
  return {
    verdict: "sold",
    unit: formatUnitNumber(unitNumber),
    filedAt: current.filedAt ? undefined : givenDay(fields.kn_filed_at) ?? today,
    lv,
    plombaEnd: !current.plombaEnd && plombaEnd && plombaEnd <= today ? plombaEnd : undefined,
  };
}

/** Stav bytu před zápisem — z nabídek skupiny (viz group.js). */
export function currentSaleState(members) {
  return {
    verdict: saleVerdict(members),
    filedAt: pickOwnValue(members, "kn_filed_at"),
    autoUnit: pickOwnValue(members, "kn_auto_unit"),
    plombaEnd: pickOwnValue(members, "kn_plomba_end"),
    unit: pickOwnValue(members, "unit_number"),
  };
}

// Dokud kupní cenu neznáme (nejde ověřit, nebo ještě čeká na ověření v
// katastru), bere se poslední INZEROVANÁ cena. Ta ale bývá o pár procent vyšší
// než kupní (po vyjednávání se byt prodá níž), proto se do statistik počítá
// snížená o tohle. Cena se nikam neukládá, počítá se při čtení: jakmile
// uživatel zadá skutečnou cenu (nebo se ověří v katastru), platí ta.
export const ASSUMED_PRICE_DISCOUNT = 0.1;

// `discount` je výchozí ASSUMED_PRICE_DISCOUNT; jakmile je ověřených prodejů dost, předá se sleva odvozená
// z nich (price-discount.js), případně posunutá o rozpětí.
export function assumedSalePrice(lastPrice, discount = ASSUMED_PRICE_DISCOUNT) {
  return lastPrice == null ? null : Math.round(lastPrice * (1 - discount));
}

/**
 * Cena bytu pro statistiky a její původ:
 *  - `verified`: kupní cena (z katastru, nebo zadaná ručně) — platí vždy;
 *  - `assumed`: v katastru se ověřit nedá (družstevní, dům bez jednotek) —
 *    poslední inzerovaná cena snížená o ASSUMED_PRICE_DISCOUNT;
 *  - `pending`: jde ověřit, jen se to ještě nestalo — totéž snížení, dokud se
 *    cena neověří;
 *  - `none`: žádná cena není (inzerát jen "na vyžádání").
 */
export function statsSalePrice({ verified, price, assumed, discount = ASSUMED_PRICE_DISCOUNT }) {
  if (verified != null) return { price: verified, basis: "verified" };
  if (price == null) return { price: null, basis: "none" };
  return { price: assumedSalePrice(price, discount), basis: assumed ? "assumed" : "pending" };
}

/**
 * "Aspoň částečně prodaný" byt — to, o co v appce hlavně jde: je prodaný
 * (verdikt z katastru, nebo to říká portál), po rezervaci zmizel ze všech
 * portálů (inzerát se po rezervaci stahuje), nebo je zatím rezervovaný.
 * Zmizelý byt BEZ rezervace sem nepatří, je to jen "možný prodej".
 * "Neprodáno" z katastru tohle vylučuje. Rezervace, která padne, byt vrátí do
 * nabídky, takže z přehledu sama zmizí.
 */
export function isAlmostSold({ status, verdict, wasReserved }) {
  if (verdict === "withdrawn") return false;
  return status === "sold" || status === "reserved" || (status === "removed" && Boolean(wasReserved));
}

/** Na čem prodej bytu stojí: "sold" (prodáno) | "gone" (po rezervaci zmizelo) | "reserved" (rezervováno). */
export function saleEvidence(status) {
  return status === "sold" ? "sold" : status === "reserved" ? "reserved" : "gone";
}
