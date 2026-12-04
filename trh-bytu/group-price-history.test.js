// node --test trh-bytu/group-price-history.test.js
// Slučování podle ceny (i dřívější), ulice a města (12/2026). Reálný případ: byt 3+1, 73 m², Dukelská 970, Žamberk.
// Bazoš u něj výměru neuvádí, takže zůstával sám, i když seděla cena, ulice, město i text — a v nabídce "Sloučit
// s jiným bytem" byl až za limitem, takže nešel sloučit ani ručně. Realitka byt navíc zlevnila z 3 590 000 na
// 3 410 000 Kč a znovu vložila pod novými ID, takže staré nabídky visely jako "zmizelý" byt. A automatika podle
// ceny a výměry k němu přidala Mazánkovu 1204 v Ústí (stejná dispozice a cena, 72 m²).
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { groupListings, streetKey, samePrice, pricesCompatible, differentCities } from "./group.js";
import { mergeCandidates, reviewGroup } from "./group-review.js";
import { initDb, insertListing, insertEvent } from "./db.js";

const TEXT_OLD =
  "Nabízíme k prodeji slunný byt 3+1 v Žamberku v klidné části obce, který se nachází v prvním nadzemním poschodí bytového domu. " +
  "Byt se prodává vybavený, což novým majitelům nabízí jedinečný komfort – stačí se jen nastěhovat bez jakýchkoliv dalších starostí.";
// RK při novém vložení text upravila — tak, že se úsek, podle kterého se texty porovnávají, už neshoduje.
const TEXT_NEW = TEXT_OLD.replace("v prvním nadzemním poschodí bytového domu", "ve zvýšeném přízemí menšího cihlového domu");

function listing(overrides) {
  return {
    id: "x:1",
    source: "x",
    status: "active",
    disposition: "3+1",
    area_m2: 73,
    price_czk: 3_410_000,
    price_history: null,
    address: "Dukelská, Žamberk",
    exact_address: null,
    description: TEXT_NEW,
    geo_json: null,
    replaced_by: null,
    manual_group: null,
    ...overrides,
  };
}
const history = (...prices) => JSON.stringify(prices);
const groupOf = (groups, id) => groups.find((g) => g.members.some((m) => m.id === id));
const together = (groups, a, b) => groupOf(groups, a) === groupOf(groups, b);

test("klíč ulice: 'ul.' i pořadí částí nevadí, přesná adresa se bere bez čísla domu, samotné město nestačí", () => {
  assert.equal(streetKey({ address: "Žamberk, ul. Dukelská" }), "dukelská|žamberk");
  assert.equal(streetKey({ address: "Dukelská, Žamberk, okr. Ústí nad Orlicí" }), "dukelská|žamberk");
  assert.equal(streetKey({ exact_address: "Dukelská 970, Žamberk", address: "Žamberk" }), "dukelská|žamberk");
  assert.equal(streetKey({ exact_address: "V Aleji 744/3, Letohrad" }), "letohrad|v aleji");
  assert.equal(streetKey({ address: "Letohrad - Kunčice" }), streetKey({ exact_address: "Kunčice 89, Letohrad" }));
  assert.equal(streetKey({ address: "Žamberk" }), null);
});

test("cena: shoda i v dřívější ceně; bez ceny spojení nebrání, ale shodu netvoří", () => {
  const now = listing({ price_czk: 3_410_000, price_history: history(3_410_000, 3_590_000) });
  assert.equal(samePrice(now, listing({ price_czk: 3_590_000 })), true);
  assert.equal(samePrice(listing({ price_czk: 3_410_000 }), listing({ price_czk: 3_590_000 })), false);
  assert.equal(samePrice(listing({ price_czk: null }), now), false);
  assert.equal(pricesCompatible(listing({ price_czk: null }), now), true);
  assert.equal(pricesCompatible(listing({ price_czk: 3_100_000 }), now), false);
  assert.equal(samePrice(listing({ price_history: "rozbité" }), listing()), true); // nečitelná historie = jen aktuální cena
});

test("Bazoš bez výměry se spojí: stejná dispozice, cena, ulice a město — i když text upravený", () => {
  assert.equal(TEXT_NEW === TEXT_OLD, false);
  const groups = groupListings([
    listing({ id: "sreality:s", source: "sreality", exact_address: "Dukelská 970, Žamberk", address: "Žamberk", description: TEXT_OLD }),
    listing({ id: "bazos:b", source: "bazos", area_m2: null, address: "Žamberk, ul. Dukelská" }),
  ]);
  assert.equal(groups.length, 1);
});

test("Bazoš bez výměry: jiná ulice a jiný text, nebo jiná cena ve stejné ulici, jsou dva byty", () => {
  const sreality = listing({ id: "sreality:s", source: "sreality", description: TEXT_OLD });
  const otherText = "Prodej bytu 3+1 po rekonstrukci, třetí patro, výtah, balkon, sklep. V dosahu škola, školka i obchody, klidná lokalita a dobrá dostupnost centra města.";
  assert.equal(groupListings([sreality, listing({ id: "bazos:b", source: "bazos", area_m2: null, address: "Žamberk, ul. Nádražní", description: otherText })]).length, 2);
  assert.equal(groupListings([sreality, listing({ id: "bazos:b", source: "bazos", area_m2: null, price_czk: 3_100_000, description: otherText })]).length, 2);
  // Bez ceny (na vyžádání) a s jiným textem ulice sama nestačí.
  assert.equal(groupListings([sreality, listing({ id: "bazos:b", source: "bazos", area_m2: null, price_czk: null, description: otherText })]).length, 2);
  // Krátký text se nedá porovnat — bez stejné ulice to nic nerozhodne.
  assert.equal(groupListings([sreality, listing({ id: "bazos:b", source: "bazos", area_m2: null, address: "Žamberk, ul. Nádražní", description: "Prodám byt." })]).length, 2);
});

test("stejný text v jiném městě se nespojí (bez výměry, kde rozhoduje text)", () => {
  const groups = groupListings([
    listing({ id: "sreality:s", source: "sreality", exact_address: "Dukelská 970, Žamberk" }),
    listing({ id: "bazos:b", source: "bazos", area_m2: null, price_czk: null, address: "Letohrad, ul. Nádražní" }),
  ]);
  assert.equal(groups.length, 2);
});

test("Bazoš bez výměry se stejným textem se spojí i bez ulice v adrese", () => {
  const groups = groupListings([
    listing({ id: "sreality:s", source: "sreality" }),
    listing({ id: "bazos:b", source: "bazos", area_m2: null, address: "Žamberk", price_czk: null }),
  ]);
  assert.equal(groups.length, 1);
});

test("zlevněný a znovu vložený byt: staré nabídky za starou cenu patří k němu (cena z historie)", () => {
  const live = (from, to = null) => ({ first_seen_at: from, removed_at: to, ...(to ? { status: "removed" } : {}) });
  const rows = [
    // Sreality a RealityMIX zlevnily pod stejným ID — historie obsahuje i starou cenu.
    listing({ id: "sreality:s", source: "sreality", price_history: history(3_410_000, 3_590_000), exact_address: "Dukelská 970, Žamberk", description: TEXT_OLD, ...live("2026-10-30T14:42:00Z") }),
    listing({ id: "idnes:new", source: "idnes", exact_address: "Dukelská 970, Žamberk", ...live("2026-11-27T14:30:00Z") }),
    // Starý inzerát iDNES za starou cenu, starý text: spojí ho text s nabídkou Sreality.
    listing({ id: "idnes:old", source: "idnes", price_czk: 3_590_000, description: TEXT_OLD, ...live("2026-10-30T14:43:00Z", "2026-11-27T03:01:00Z") }),
    // Starý Bazoš bez výměry za starou cenu.
    listing({ id: "bazos:old", source: "bazos", area_m2: null, price_czk: 3_590_000, address: "Žamberk, ul. Dukelská", description: TEXT_OLD, ...live("2026-10-30T14:43:00Z", "2026-11-27T06:53:00Z") }),
  ];
  const groups = groupListings(rows);
  assert.equal(groups.length, 1);
  // Stará nabídka za starou cenu skončila dřív, než přišla nová za novou: historie, ne spor.
  assert.equal(reviewGroup(groups[0]).level, "ok");
  // Nová nabídka objevená pár sekund před zmizením staré (znovu vložení v jednom sběru) taky není spor.
  const touching = rows.map((r) => (r.id === "idnes:old" ? { ...r, removed_at: "2026-11-27T14:30:03Z" } : r));
  assert.equal(reviewGroup(groupListings(touching)[0]).level, "ok");
  // Kdyby ale běžely současně za různé ceny (déle než den), je to ke kontrole.
  const overlapping = rows.map((r) => (r.id === "idnes:old" ? { ...r, removed_at: "2026-11-29T00:00:00Z" } : r));
  assert.equal(reviewGroup(groupListings(overlapping)[0]).level, "check");
});

test("ceny, které se nikdy neshodovaly, jsou dva byty i se stejným textem", () => {
  const groups = groupListings([
    listing({ id: "sreality:s", source: "sreality", price_history: history(3_410_000) }),
    listing({ id: "idnes:i", source: "idnes", status: "removed", price_czk: 3_590_000 }),
  ]);
  assert.equal(groups.length, 2);
});

test("různá města se nespojí ani při shodě dispozice, ceny a výměry (Mazánkova, Ústí × Dukelská, Žamberk)", () => {
  const mazankova = listing({ id: "bazos:m", source: "bazos", area_m2: 72, price_czk: 3_590_000, exact_address: "Mazánkova 1204, Ústí nad Orlicí", address: "Ústí nad Orlicí, ul. Mazánkova", description: "Jiný byt v Ústí, třetí patro." });
  const zamberk = listing({ id: "idnes:z", source: "idnes", price_czk: 3_590_000, address: "Dukelská, Žamberk", description: "Byt v Žamberku." });
  assert.equal(differentCities(mazankova, zamberk), true);
  assert.equal(groupListings([mazankova, zamberk]).length, 2);
  // Kontrola: stejné město (část obce, PSČ, okres v adrese) nevadí.
  assert.equal(differentCities(listing({ exact_address: "Kunčice 89, Letohrad" }), listing({ address: "Letohrad - Kunčice" })), false);
  assert.equal(differentCities(listing({ exact_address: "Kostelecká 1828, 54701 Náchod, Nách" }), listing({ address: "Kostelecká, Náchod" })), false);
  // "okr. Ústí nad Orlicí" mají v adrese i nabídky z jiných měst okresu — město Ústí to není.
  assert.equal(differentCities(listing({ exact_address: "Mazánkova 1204, Ústí nad Orlicí" }), listing({ address: "Dukelská, Žamberk, okr. Ústí nad Orlicí" })), true);
  assert.equal(differentCities(listing({ exact_address: null, address: "Dukelská, Žamberk" }), listing({ address: "Mazánkova, Ústí nad Orlicí" })), false); // bez přesné adresy se nerozhoduje
  assert.equal(differentCities(listing({ exact_address: "Dukelská 970, Žamberk" }), listing({ address: null })), false); // druhá bez adresy
  // Stejná dispozice, cena a výměra ve stejném městě se spojí jako dřív.
  assert.equal(groupListings([zamberk, listing({ id: "bazos:z", source: "bazos", price_czk: 3_590_000, area_m2: 72, exact_address: "Dukelská 970, Žamberk" })]).length, 1);
});

test("ruční sloučení: byt ve stejné ulici za stejnou cenu je nahoře, i bez výměry a mezi spoustou jiných bytů", () => {
  const g = (id, overrides) => ({ key: id, members: [listing({ id, source: id.split(":")[0], ...overrides })] });
  const self = g("sreality:s", { exact_address: "Dukelská 970, Žamberk" });
  // Ostatní mají stejnou cenu i výměru, ale jinou ulici — nahoře musí být ten ze stejné ulice.
  const others = Array.from({ length: 40 }, (_, i) => g(`idnes:o${i}`, { area_m2: 73, address: `Ulice ${i}, Ústí nad Orlicí` }));
  const bazos = g("bazos:b", { area_m2: null, address: "Žamberk, ul. Dukelská" });
  const candidates = mergeCandidates([self, ...others, bazos], self);
  assert.equal(candidates[0], bazos);
});

test("databáze: historie cen se zapíše z událostí (trigger) a u starých dat se doplní při migraci", () => {
  const db = new DatabaseSync(":memory:");
  initDb(db);
  const base = { source: "sreality", source_id: "1", url: "u", status: "active", first_seen_at: "2026-10-30T00:00:00Z", last_seen_at: "2026-10-30T00:00:00Z" };
  insertListing(db, { ...base, id: "sreality:1", price_czk: 3_590_000 });
  insertEvent(db, { listing_id: "sreality:1", event_type: "created", new_price_czk: 3_590_000, occurred_at: "2026-10-30T00:00:00Z" });
  insertEvent(db, { listing_id: "sreality:1", event_type: "reserved", occurred_at: "2026-11-01T00:00:00Z" });
  insertEvent(db, { listing_id: "sreality:1", event_type: "price_change", old_price_czk: 3_590_000, new_price_czk: 3_410_000, occurred_at: "2026-11-27T00:00:00Z" });
  assert.deepEqual(JSON.parse(db.prepare("SELECT price_history FROM listings WHERE id = 'sreality:1'").get().price_history), [3_410_000, 3_590_000]);

  // Nabídka, u které appka zná jen změnu ceny (vznikla "na vyžádání"): stará cena se bere ze změny.
  insertListing(db, { ...base, id: "bazos:3", source: "bazos", source_id: "3", price_czk: 2_390_000 });
  insertEvent(db, { listing_id: "bazos:3", event_type: "created", occurred_at: "2026-10-01T00:00:00Z" });
  insertEvent(db, { listing_id: "bazos:3", event_type: "price_change", old_price_czk: 2_490_000, new_price_czk: 2_390_000, occurred_at: "2026-11-01T00:00:00Z" });
  assert.deepEqual(JSON.parse(db.prepare("SELECT price_history FROM listings WHERE id = 'bazos:3'").get().price_history), [2_390_000, 2_490_000]);

  // Databáze z doby před sloupcem: migrace ho přidá a historii doplní z existujících událostí.
  db.exec("DROP TRIGGER events_price_history; ALTER TABLE listings DROP COLUMN price_history;");
  insertListing(db, { ...base, id: "idnes:2", source: "idnes", source_id: "2", price_czk: 2_850_000 });
  insertEvent(db, { listing_id: "idnes:2", event_type: "created", new_price_czk: 3_100_000, occurred_at: "2026-09-22T00:00:00Z" });
  insertEvent(db, { listing_id: "idnes:2", event_type: "price_change", old_price_czk: 3_100_000, new_price_czk: 2_850_000, occurred_at: "2026-09-30T00:00:00Z" });
  initDb(db);
  assert.deepEqual(JSON.parse(db.prepare("SELECT price_history FROM listings WHERE id = 'idnes:2'").get().price_history), [2_850_000, 3_100_000]);
  assert.deepEqual(JSON.parse(db.prepare("SELECT price_history FROM listings WHERE id = 'sreality:1'").get().price_history), [3_410_000, 3_590_000]);
});
