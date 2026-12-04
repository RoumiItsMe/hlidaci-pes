// SQLite úložiště pro Trh bytů — čistě lokální (na rozdíl od hlídacího psa,
// který svůj stav commituje do gitu, protože běží na efemérním GitHub
// Actions runneru). Tady žádný GitHub Actions není, appka běží na uživatelově
// PC natrvalo, takže obyčejný souborový SQLite stačí a je nejjednodušší.
//
// `node:sqlite` je vestavěné v Node (ověřeno funkční, žádná nová npm
// závislost) — držíme se stejné "minimum závislostí" filozofie jako
// zbytek repa (cheerio je jediná).

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { KN_EVENTS_DDL } from "./kn-events.js";
import { REGION } from "./region.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Složka dat podle regionu (region.js): výchozí je "data", další regiony mají
// vlastní — databáze, fotky, log i zámek sběru se tak nikdy nemíchají.
export const DATA_DIR = path.join(__dirname, REGION.dataDir);
export const PHOTOS_DIR = path.join(DATA_DIR, "photos");
const DB_PATH = path.join(DATA_DIR, "trh-bytu.sqlite");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS listings (
  id TEXT PRIMARY KEY,              -- "<source>:<source_id>"
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT,
  disposition TEXT,
  area_m2 REAL,
  address TEXT,
  description TEXT,
  price_czk INTEGER,
  status TEXT NOT NULL DEFAULT 'active',   -- active | reserved | sold | removed
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  removed_at TEXT,                         -- konec doby v nabídce: zmizení (removed) i zjištěný prodej (sold)
  notes TEXT,
  verified_sale_price_czk INTEGER,
  verified_sale_date TEXT,
  params_json TEXT          -- strukturované parametry (vlastnictví, stav, podlaží...) jako JSON, viz params.js
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id TEXT NOT NULL REFERENCES listings(id),
  event_type TEXT NOT NULL,   -- created | price_change | reserved | removed | reactivated
  old_price_czk INTEGER,
  new_price_czk INTEGER,
  occurred_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_listing ON events(listing_id);

CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id TEXT NOT NULL REFERENCES listings(id),
  local_path TEXT NOT NULL,
  source_url TEXT,
  downloaded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_photos_listing ON photos(listing_id);

-- Mezipaměť zpětného geokódování (souřadnice -> nejbližší adresa, viz
-- geo.js) — jeden dotaz na jeden bod, výsledek se nikdy nestahuje znovu.
CREATE TABLE IF NOT EXISTS geocode_cache (
  key TEXT PRIMARY KEY,          -- "lat,lon" na 6 desetinných míst
  result_json TEXT,              -- odpověď geokodéru; NULL = dotaz proběhl, nic nenašel
  fetched_at TEXT NOT NULL
);

-- Mezipaměť dotazů do RÚIAN (viz ruian.js) — katastrální území, budova a
-- adresní místa k bodu nebo k adrese. Klíč "pt:lat,lon" nebo "adr:ulice|číslo|obec".
CREATE TABLE IF NOT EXISTS ruian_cache (
  key TEXT PRIMARY KEY,
  result_json TEXT,              -- NULL = dotaz proběhl a nic nenašel
  fetched_at TEXT NOT NULL
);

-- Poslední kontrola domu přes bezplatné API katastru (viz kn-scan.js): jednotky
-- domu, plomby (podané vklady) a řízení k nim. Jeden řádek na dům, klíč je id
-- stavby v ISKN (RÚIAN: isknbudovaid). JSON drží jen to, co appka zobrazuje.
CREATE TABLE IF NOT EXISTS kn_scans (
  building_id INTEGER PRIMARY KEY,
  scanned_at TEXT NOT NULL,
  result_json TEXT NOT NULL
);

-- Drobný stav appky (zatím: kdy uživatel naposledy přečetl upozornění)
CREATE TABLE IF NOT EXISTS app_state (
  key TEXT PRIMARY KEY,
  value TEXT
);
${KN_EVENTS_DDL}`;

let db;

// `CREATE TABLE IF NOT EXISTS` nedoplní nový sloupec do UŽ existující
// tabulky (DB tady žije napříč verzemi appky, ne že by se zakládala
// pokaždé znovu) — nové sloupce se proto přidávají tady, idempotentně
// (kontrola existence, ne "IF NOT EXISTS" — SQLite ho u ADD COLUMN nemá).
const COLUMN_MIGRATIONS = [
  { table: "listings", column: "params_json", ddl: "TEXT" },
  { table: "listings", column: "hidden", ddl: "INTEGER NOT NULL DEFAULT 0" },
  { table: "listings", column: "starred", ddl: "INTEGER NOT NULL DEFAULT 0" },
  { table: "listings", column: "replaced_by", ddl: "TEXT" }, // ID inzerátu, který tenhle nahradil při opětovném vložení na portálu, viz relist.js
  { table: "listings", column: "missed_since", ddl: "TEXT" }, // kdy se inzerát poprvé nenašel ve výpisu; "zmizel" se potvrdí až dalším během, viz relist.js
  { table: "listings", column: "price_from_text", ddl: "INTEGER NOT NULL DEFAULT 0" }, // 1 = cenu portál neuvedl, appka ji vyčetla z popisu (může být zastaralá)
  // Vlastní hodnocení uživatele — NIKDY z portálu (na rozdíl od params_json
  // condition/buildingType, které jsou skoro vždy prázdné, viz params.js).
  // Hodnoty jsou stabilní anglické klíče, viz OWN_FIELDS v params.js pro
  // popisky a povolené volby; NULL = zatím nezhodnoceno.
  { table: "listings", column: "own_condition", ddl: "TEXT" }, // needs_reno | maintained | renovated | top | novostavba
  { table: "listings", column: "own_construction", ddl: "TEXT" }, // panel | brick
  { table: "listings", column: "own_revitalized", ddl: "TEXT" }, // yes | no
  // Volný text — proč prodávající prodává (dědictví, rozvod, stěhování...),
  // zjištěné typicky až prvním telefonátem. Nikdy z portálu, appka na to
  // pole jen ukládá to, co uživatel sám vyplní (stejná úvaha jako notes).
  { table: "listings", column: "seller_motivation", ddl: "TEXT" },
  // Ruční přehlasování automatického zařazení do statistik "ceny po reko"
  // (viz OWN_FIELDS v params.js a renderRenovatedStats v server.js). NULL =
  // auto (rozhodne kritérium status=removed + own_condition=renovated),
  // "include"/"exclude" = uživatel to vědomě přehlasoval podle vlastního
  // úsudku (např. prodej mezi příbuznými pod cenou, nebo naopak byt bez
  // nálepky "renovated", který se prodal jako plně zrekonstruovaný).
  { table: "listings", column: "stats_include", ddl: "TEXT" },
  // Ruční doplnění/oprava strukturovaných parametrů (patro, výtah, sklep,
  // vlastnictví...), kde portál nic nedal a appka to ani nevytěžila z textu
  // (viz extract-params.js) — JSON objekt `{ pole: hodnota }`, stejný tvar
  // jako params_json, jen PSANÝ uživatelem. Má vždy přednost před
  // params_json, viz mergeParams v group.js.
  { table: "listings", column: "params_override_json", ddl: "TEXT" },
  // Skutečné datum zveřejnění inzerátu PODLE PORTÁLU (Sreality "Vloženo:",
  // Bazoš "[D.M. RRRR]" u nadpisu) — na rozdíl od `first_seen_at` (kdy ho
  // poprvé uviděla APPKA, může být klidně týdny/měsíce po skutečném
  // vystavení). NULL, když ho zdroj neumí dát (iDNES/RealityMIX/
  // Bezrealitky nemají tohle pole vůbec, viz detail/*.js) — appka pak
  // padá zpátky na first_seen_at, nikdy netvrdí datum, které nezná.
  { table: "listings", column: "listed_at", ddl: "TEXT" },
  // Telegram připomínky na rezervaci (viz reservation-reminders.js) —
  // `reservation_followup_due`: kdy poslat DALŠÍ připomínku "pořád
  // rezervováno?" (NULL = žádná naplánovaná — buď nikdy nebyl rezervovaný,
  // nebo uživatel potvrdil "Prodáno"). `reservation_sold_at`: kdy uživatel
  // kliknutím na Telegram tlačítko potvrdil prodej — NENÍ totéž jako
  // `verified_sale_price_czk`/`verified_sale_date` (to je přesná částka a
  // datum dohledané v katastru), jen rychlé "ano, potvrzuju" z telefonu.
  { table: "listings", column: "reservation_followup_due", ddl: "TEXT" },
  { table: "listings", column: "reservation_sold_at", ddl: "TEXT" },
  // Fronta "Kontrola v katastru" (viz server.js /kontrola) — výsledek ruční
  // kontroly zmizelého bytu. `sale_verdict`: 'sold' (v katastru prodáno) |
  // 'withdrawn' (zkontrolováno, neprodáno — stažené/jiný důvod) | NULL (bez
  // verdiktu). `kn_checked_at`: kdy se naposledy kontrolovalo, i bez
  // verdiktu ("zatím nic") — fronta podle toho řadí byty, které už dnes
  // kontrolované byly, dolů. Zapisuje se na VŠECHNY členy skupiny.
  { table: "listings", column: "sale_verdict", ddl: "TEXT" },
  { table: "listings", column: "kn_checked_at", ddl: "TEXT" },
  // Přesná adresa bytu zapsaná RUČNĚ (viz server.js /byt/:id/adresa) — na
  // rozdíl od `address` (přibližné místo odhadnuté z inzerátu) je to to, z
  // čeho se byt dá dohledat v katastru, a uživatel ji potřebuje mít zapsanou
  // dřív, než inzerát zmizí. `exact_address`: ulice, č.p./č.o., obec;
  // `unit_number`: číslo jednotky / bytu; `address_unknown` = 1: uživatel
  // nabídku prošel a adresu se zjistit nepodařilo (odlišné od "ještě nikdo
  // nekoukal", NULL). Zapisuje se na VŠECHNY členy skupiny.
  { table: "listings", column: "exact_address", ddl: "TEXT" },
  { table: "listings", column: "unit_number", ddl: "TEXT" },
  { table: "listings", column: "address_unknown", ddl: "INTEGER" },
  // Poloha z portálu — appka ji musí zachytit, dokud je inzerát online:
  // souřadnice (a strukturovaná adresa u Sreality/Bezrealitky) ze stránky
  // zmizelého inzerátu zmizí spolu s ním. `lat`/`lon`: bod bytu od portálu
  // (u části inzerátů jen střed ulice/obce, viz geo-suggest.js); `geo_json`:
  // co portál o poloze říká strukturovaně ({ precision, street, houseNumber,
  // streetNumber, zip, ... }). Per inzerát (každý portál má vlastní).
  { table: "listings", column: "lat", ddl: "REAL" },
  { table: "listings", column: "lon", ddl: "REAL" },
  { table: "listings", column: "geo_json", ddl: "TEXT" },
  // 1 = `exact_address` doplnila appka sama z polohy (ne uživatel) — viz
  // auto-address.js. Ruční uložení v detailu to vždy vynuluje; automat
  // přepisuje/maže jen adresy, které sám zapsal.
  { table: "listings", column: "address_auto", ddl: "INTEGER" },
  // Telegram upozornění "rezervovaný byt zmizel z nabídky — možný prodej"
  // (viz reservation-reminders.js notifyPossibleSales): kdy už se o zmizení
  // upozornilo, ať se neposílá při každém běhu. Zapisuje se na všechny členy
  // skupiny, při návratu bytu do nabídky se maže (další zmizení = nové
  // upozornění). `backfill` proběhne jen při založení sloupce: už zmizelé
  // inzeráty se berou za vyřízené, aby první běh nezaplavil Telegram
  // starými zmizeními.
  {
    table: "listings",
    column: "possible_sale_notified_at",
    ddl: "TEXT",
    backfill: "UPDATE listings SET possible_sale_notified_at = COALESCE(removed_at, first_seen_at) WHERE status = 'removed'",
  },
  // Fáze prodeje po rezervaci (viz kn-schedule.js). `kn_filed_at`: den, kdy
  // uživatel v katastru viděl podaný návrh na vklad (plombu), YYYY-MM-DD — to
  // už prodej potvrzuje, i když cena ještě není známá. `lv_number`: číslo LV,
  // ať se další kontroly dělají jen podle k.ú. + LV a ne znovu podle adresy.
  // `kn_digest_cp`: kontrolní bod, o kterém už šlo upozornění do Telegramu (ať
  // se tentýž bod neohlašuje při každém běhu). Zapisuje se na všechny členy
  // skupiny jako ostatní pole kolem katastru.
  { table: "listings", column: "kn_filed_at", ddl: "TEXT" },
  { table: "listings", column: "lv_number", ddl: "TEXT" },
  { table: "listings", column: "kn_digest_cp", ddl: "TEXT" },
  // Automatické přiřazení plomby k bytu (kn-scan.js): když je v domě po
  // rezervaci jediná plomba a jediný sledovaný byt, appka je spojí sama.
  // `kn_auto_unit`: jednotka (např. "412/12"), kterou appka ODHADLA — na rozdíl
  // od `unit_number`, který je vždy ruční. `kn_auto_off` = 1: uživatel odhad
  // zrušil, tomuhle bytu se už automaticky nepřiřazuje nic.
  { table: "listings", column: "kn_auto_unit", ddl: "TEXT" },
  { table: "listings", column: "kn_auto_off", ddl: "INTEGER" },
  // Konec plomby (řízení o vkladu), YYYY-MM-DD, jak ho uživatel zná z katastru —
  // i budoucí. Kupní cenu jde zjistit až po něm (viz kn-schedule.js, fáze ceny).
  { table: "listings", column: "kn_plomba_end", ddl: "TEXT" },
  // Potvrzení plomby odložené "až po vkladu" (ISO čas odložení): v domě je víc
  // plomb a který byt je ten náš, jde poznat až z kupní ceny po rozhodnutí o
  // vkladu. Úkol se vrátí, až některé řízení v domě po tomhle čase skončí
  // (kn-plomba.js, apiWatch `waitSince`). NULL = neodloženo.
  { table: "listings", column: "kn_confirm_wait", ddl: "TEXT" },
  // Základní údaje, které uživatel označil jako nezjistitelné (JSON pole klíčů,
  // viz unknown-fields.js) — úkol "Doplnit chybějící údaje" je u bytu pak nehlídá.
  { table: "listings", column: "unknown_fields", ddl: "TEXT" },
  // Ruční sloučení / rozdělení bytů (group.js, manual-groups.js): nabídky se stejným tokenem tvoří jeden byt
  // a automatické spojování se jich netýká. NULL = automatika. Oddělená nabídka má token jen pro sebe.
  { table: "listings", column: "manual_group", ddl: "TEXT" },
  // Ceny, které nabídka kdy měla (JSON pole čísel), pro slučování bytů (group.js, pricesOf): zlevněný byt, který
  // realitka vložila znovu pod novým ID, má ve staré nabídce starou cenu. Udržuje ho trigger nad `events`
  // (PRICE_HISTORY_TRIGGER), ať se nemusí hlídat v každé cestě, která cenu mění.
  { table: "listings", column: "price_history", ddl: "TEXT", backfill: `UPDATE listings SET price_history = ${priceHistorySql("listings.id")}` },
];

// Události s cenou nabídky: vznik, změna ceny, prodej (iDNES ukazuje cenu prodaného bytu).
function priceHistorySql(listingIdExpr) {
  return `(SELECT json_group_array(p) FROM (SELECT DISTINCT p FROM (
      SELECT new_price_czk AS p FROM events WHERE listing_id = ${listingIdExpr} AND event_type IN ('created', 'price_change', 'sold') AND new_price_czk IS NOT NULL
      UNION SELECT old_price_czk FROM events WHERE listing_id = ${listingIdExpr} AND event_type = 'price_change' AND old_price_czk IS NOT NULL
    ) ORDER BY p))`;
}

const PRICE_HISTORY_TRIGGER = `CREATE TRIGGER IF NOT EXISTS events_price_history AFTER INSERT ON events
  WHEN NEW.event_type IN ('created', 'price_change', 'sold')
  BEGIN
    UPDATE listings SET price_history = ${priceHistorySql("NEW.listing_id")} WHERE id = NEW.listing_id;
  END;`;

function runMigrations(db) {
  for (const { table, column, ddl, backfill } of COLUMN_MIGRATIONS) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
      if (backfill) db.exec(backfill);
    }
  }
  db.exec(PRICE_HISTORY_TRIGGER);
  // Cena, datum prodeje nebo podaný vklad znamenají, že je byt prodaný (viz
  // sale-record.js) — zapíše se i verdikt. Starší záznamy, kde se cena
  // zapsala jen v detailu bytu, ho nemají a byt pak zůstával ve frontě Katastr
  // i mimo "Prodáno". Idempotentní: bere jen řádky bez verdiktu, takže
  // "neprodáno" (withdrawn) nikdy nepřepíše.
  db.exec(
    "UPDATE listings SET sale_verdict = 'sold' WHERE sale_verdict IS NULL AND (verified_sale_price_czk IS NOT NULL OR verified_sale_date IS NOT NULL OR kn_filed_at IS NOT NULL)"
  );
}

/** Otevře (a při prvním spuštění založí) SQLite databázi + schéma. */
export function openDb() {
  if (db) return db;
  mkdirSync(DATA_DIR, { recursive: true });
  mkdirSync(PHOTOS_DIR, { recursive: true });
  db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA journal_mode = WAL;");
  return initDb(db);
}

/** Založí schéma a migrace v dané databázi (pro testy v paměti: `initDb(new DatabaseSync(":memory:"))`). */
export function initDb(database) {
  database.exec(SCHEMA);
  runMigrations(database);
  return database;
}

export function nowIso() {
  return new Date().toISOString();
}

export function getListing(db, id) {
  return db.prepare("SELECT * FROM listings WHERE id = ?").get(id);
}

export function insertListing(db, listing) {
  db.prepare(
    `INSERT INTO listings
      (id, source, source_id, url, title, disposition, area_m2, address, description,
       price_czk, status, first_seen_at, last_seen_at, removed_at, params_json, price_from_text)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    listing.id,
    listing.source,
    listing.source_id,
    listing.url,
    listing.title ?? null,
    listing.disposition ?? null,
    listing.area_m2 ?? null,
    listing.address ?? null,
    listing.description ?? null,
    listing.price_czk ?? null,
    listing.status,
    listing.first_seen_at,
    listing.last_seen_at,
    listing.removed_at ?? null,
    listing.params_json ?? null,
    listing.price_from_text ? 1 : 0
  );
}

export function updateListingFields(db, id, fields) {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const setClause = keys.map((k) => `${k} = ?`).join(", ");
  db.prepare(`UPDATE listings SET ${setClause} WHERE id = ?`).run(...keys.map((k) => fields[k]), id);
}

export function insertEvent(db, event) {
  db.prepare(
    `INSERT INTO events (listing_id, event_type, old_price_czk, new_price_czk, occurred_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(event.listing_id, event.event_type, event.old_price_czk ?? null, event.new_price_czk ?? null, event.occurred_at);
}

export function insertPhoto(db, photo) {
  db.prepare(
    `INSERT INTO photos (listing_id, local_path, source_url, downloaded_at) VALUES (?, ?, ?, ?)`
  ).run(photo.listing_id, photo.local_path, photo.source_url ?? null, photo.downloaded_at);
}

/** Všechna ID inzerátů daného zdroje, co dnes máme v DB jako active/reserved. */
export function getActiveListingIdsForSource(db, source) {
  return db
    .prepare("SELECT id FROM listings WHERE source = ? AND status IN ('active','reserved')")
    .all(source)
    .map((r) => r.id);
}
