// Sloučení "stejné nemovitosti" napříč portály pro ZOBRAZENÍ — dispozice +
// cena přesně + plocha S TOLERANCÍ (viz AREA_TOLERANCE_M2 níž) u 2+
// RŮZNÝCH zdrojů. Stejná úvaha jako fingerprint u hlídacího psa
// (cena+plocha), jen se tu nepersistuje do state, ale počítá se čerstvě
// při KAŽDÉM zobrazení — appka žádnou "group_id" neukládá, takže se nikdy
// nemůže rozejít se skutečností (funguje okamžitě i na datech nasbíraných
// předtím).
//
// Vědomě konzervativní: přesná shoda dispozice+cena u DVOU RŮZNÝCH
// portálů, plocha jen "dost blízko" (ne nutně přesně stejná po
// zaokrouhlení — reálný případ: tentýž byt na Dukelské má na Sreality
// uvedenou plochu 51 m², na iDNES/RealityMIX 52 m², protože portály
// evidentně měří/zaokrouhlují jinak). Shoda jen v rámci JEDNOHO portálu
// (dva různé byty na Bazoši náhodou se stejnými parametry) se NIKDY
// neslučuje — je to vzácná koincidence, ne signál duplicity, a sloučení
// by tiše smazalo jeden reálný byt z přehledu. Radši dva řádky pro tutéž
// nemovitost navíc, než jeden řádek omylem za dvě různé.

import { descriptionForDetection } from "./listing-text.js";
import { AREA_UNIT_SOURCE, mentionedDispositions } from "./parse.js";

// Max. rozdíl v ploše (m²), co appka ještě bere jako "tentýž byt" napříč
// portály. 1 m² pokrývá pozorovaný reálný rozdíl (51 vs 52 m² pro
// identický inzerát); víc než to už je riziko, že jde o dva různé byty se
// shodou disponice+ceny čistou náhodou (viz komentář výš).
export const AREA_TOLERANCE_M2 = 1;

function unionFind(size) {
  const parent = Array.from({ length: size }, (_, i) => i);
  function find(i) {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }
  function union(a, b) {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  }
  return { find, union };
}

// Rozdělí členy JEDNOHO bucketu (stejná dispozice+cena, viz níž) na shluky
// podle plochy — dva inzeráty se shlukují, když je jejich plocha od sebe
// max. AREA_TOLERANCE_M2. Union-find nad malým polem (typicky jednotky
// prvků na bucket), ne nad celým datasetem — výkonnostně bezvýznamné.
function clusterByArea(members) {
  const { find, union } = unionFind(members.length);
  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      if (Math.abs(members[i].area_m2 - members[j].area_m2) <= AREA_TOLERANCE_M2 && !differentCities(members[i], members[j])) union(i, j);
    }
  }
  const clusters = new Map();
  for (let i = 0; i < members.length; i++) {
    const root = find(i);
    if (!clusters.has(root)) clusters.set(root, []);
    clusters.get(root).push(members[i]);
  }
  return [...clusters.values()];
}

/**
 * Vrátí pole skupin `{ key, members, merged }` — `merged: true` jen když
 * skupina spojuje 2+ různé zdroje. Cokoli bez jednoznačného klíče (chybí
 * dispozice/plocha/cena) nebo se shodou jen v rámci jednoho zdroje zůstává
 * jako samostatná skupina o jednom členovi.
 */
export function groupListings(listings) {
  // Ruční zásah uživatele (sloupec `manual_group`) vždy vyhrává nad automatikou. Dva druhy:
  //  - SLOUČENÝ byt (token má 2+ nabídek): nabídky se stejným tokenem jsou vždy jeden byt, ať by je automatika
  //    spojila, nebo ne. Skupina ale zůstává OTEVŘENÁ — nová nabídka téhož bytu z jiného portálu se k ní připojí
  //    podle běžných pravidel (shoda s kteroukoli její nabídkou), takže ruční sloučení nezakládá další duplicity.
  //  - ODDĚLENÁ nabídka (token má jedinou nabídku): zůstane sama a automatika se jí netýká — ani ve prospěch, ani
  //    v neprospěch. Tím uživatel říká "tohle k ostatním nepatří".
  // Jinak platí pravidla výš, beze změny.
  const byToken = new Map();
  const pool = []; // k automatickému seskupení: nabídky bez zásahu + členové sloučených bytů
  for (const l of listings) {
    if (!l.manual_group) pool.push(l);
    else if (byToken.has(l.manual_group)) byToken.get(l.manual_group).push(l);
    else byToken.set(l.manual_group, [l]);
  }
  const detached = [];
  const forced = []; // dvojice nabídek, které uživatel spojil
  for (const members of byToken.values()) {
    if (members.length === 1) {
      detached.push(members[0]);
      continue;
    }
    pool.push(...members);
    for (let i = 1; i < members.length; i++) forced.push([members[0].id, members[i].id]);
  }
  const groups = automaticGroups(pool);
  for (const l of detached) groups.push({ key: `manual_${l.manual_group}`, members: [l], merged: false, manual: true });
  // Znovu vložený inzerát (`replaced_by`) je týž byt i u ruční skupiny; párování podle textu jen mezi nabídkami v `pool`.
  const result = mergeLinkedGroups(groups, listings, pool, forced);
  for (const group of result) {
    const token = group.members.find((m) => m.manual_group)?.manual_group;
    if (token && !group.manual) Object.assign(group, { key: `manual_${token}`, manual: true });
  }
  return result;
}

// Automatické seskupení (bez ručních zásahů): dispozice + cena přesně, plocha s tolerancí, viz výš.
function automaticGroups(listings) {
  // Bucket = přesná shoda dispozice+cena (silný signál sám o sobě —
  // plocha se pak řeší až uvnitř bucketu s tolerancí, viz clusterByArea).
  const buckets = new Map();
  const groups = [];

  for (const l of listings) {
    if (l.disposition == null || l.area_m2 == null || l.price_czk == null) {
      groups.push({ key: l.id, members: [l], merged: false });
      continue;
    }
    const bucketKey = `${l.disposition}_${l.price_czk}`;
    if (!buckets.has(bucketKey)) buckets.set(bucketKey, []);
    buckets.get(bucketKey).push(l);
  }

  for (const [bucketKey, bucketMembers] of buckets) {
    for (const cluster of clusterByArea(bucketMembers)) {
      const distinctSources = new Set(cluster.map((m) => m.source));
      if (distinctSources.size > 1) {
        groups.push({ key: `${bucketKey}_${cluster.map((m) => m.id).sort().join(",")}`, members: cluster, merged: true });
      } else {
        for (const m of cluster) groups.push({ key: m.id, members: [m], merged: false });
      }
    }
  }

  return groups;
}

// --- Shoda inzerátů podle textu (ne podle ceny) ---
//
// Cena je nejsilnější signál "tentýž byt", jenže RK ji u části bytů na
// portálech vůbec neuvádějí ("Cena na vyžádání", "Dohodou") — reálný
// případ: byt 3+1 na Křibu je na Sreality, iDNES, Bazoši i RealityMIX a u
// žádného není cena, takže by se z něj bez jiné shody stalo 4 samostatné
// řádky (a ty, co portál stáhl, by hlásily "zmizelo", i když byt na jiných
// portálech pořád je).

// Popisy se porovnávají úsekem z JEJICH VNITŘKU (od znaku 60, délka 100), ne
// od začátku: iDNES popisu předsazuje titulek ("Prodej byt 3+1, 63m²,
// Česká Třebová Velmi pěkný byt…"), ostatní portály začínají rovnou
// textem, takže začátky se u téhož inzerátu neshodují. Kratší popis
// ("Prodám byt") nic neodliší, proto se nerozhoduje z popisů pod 100 znaků.
const MIN_DESCRIPTION_LEN = 100;
const DESCRIPTION_SNIPPET_START = 60;
const DESCRIPTION_SNIPPET_LEN = 100;

// Bez interpunkce: portály tentýž text liší jen tečkou nebo vykřičníkem ("…v Ústí nad Orlicí!" ×
// "…v Ústí nad Orlicí.") a doslovná shoda úseku by je pak rozlišila (reálný případ: Dukelská,
// iDNES × RealityMIX).
function normalizedText(text) {
  return (text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Popis inzerátu pro porovnávání: `description`, u RealityMIX (ten ho do sloupce neukládá, viz
// detail/realitymix.js) text z geo_json. Bez toho RealityMIX nešlo poznat podle textu a
// duplicita se rozpoznala jen při shodě plochy v toleranci — RealityMIX ji má často jinou
// (sklep, balkon: 58 m² místo 52 m²).
const textOf = (listing) => descriptionForDetection(listing);

/**
 * Stejná dispozice, plocha v toleranci a shodný úvod popisu. Použité
 * jak pro znovu vložený inzerát téhož portálu (relist.js), tak pro shodu
 * napříč portály u inzerátů bez ceny. Popis se musí shodovat (ne jen
 * dispozice+plocha), aby se nespojily dva různé byty téhož typu v jednom
 * domě. Vrací `null`, když se to z popisů rozhodnout nedá (jeden nebo oba
 * chybí/jsou příliš krátké), jinak true/false.
 */
export function sameAdByDescription(a, b) {
  if (a.disposition == null || a.disposition !== b.disposition) return false;
  if (a.area_m2 == null || b.area_m2 == null || Math.abs(a.area_m2 - b.area_m2) > AREA_TOLERANCE_M2) return false;
  return descriptionsMatch(a, b);
}

// Jen text: true/false, nebo null, když se z popisů rozhodnout nedá.
function descriptionsMatch(a, b) {
  const da = normalizedText(textOf(a));
  const db = normalizedText(textOf(b));
  if (da.length < MIN_DESCRIPTION_LEN || db.length < MIN_DESCRIPTION_LEN) return null;
  const [shorter, longer] = da.length <= db.length ? [da, db] : [db, da];
  return longer.includes(shorter.slice(DESCRIPTION_SNIPPET_START, DESCRIPTION_SNIPPET_START + DESCRIPTION_SNIPPET_LEN));
}

// Plochy (m²) zmíněné v popisu ("…nabízí pohodlných 75 m² podlahové
// plochy…"). Portály uvádějí u téhož bytu různou plochu — podlahová ×
// užitná × celková: pole inzerátu říká 68 m², jeho popis 75 m² a druhý
// portál má 75 m². Rozumný rozsah odfiltruje drobnosti (balkon 5 m², sklep).
const AREA_MENTION_RE = new RegExp(`(\\d{2,3}(?:[,.]\\d{1,2})?)\\s?${AREA_UNIT_SOURCE}`, "gi");
function mentionedAreas(description) {
  const areas = [];
  for (const m of (description || "").matchAll(AREA_MENTION_RE)) {
    const value = parseFloat(m[1].replace(",", "."));
    if (value >= 15 && value <= 400) areas.push(value);
  }
  return areas;
}

// Plocha je "slučitelná", když se shoduje v toleranci, NEBO když ji uvádí
// popis druhého inzerátu (viz mentionedAreas).
function areasCompatible(a, b) {
  if (a.area_m2 == null || b.area_m2 == null) return false;
  if (Math.abs(a.area_m2 - b.area_m2) <= AREA_TOLERANCE_M2) return true;
  const near = (areas, x) => areas.some((v) => Math.abs(v - x) <= AREA_TOLERANCE_M2);
  return near(mentionedAreas(textOf(a)), b.area_m2) || near(mentionedAreas(textOf(b)), a.area_m2);
}

// Adresa rozložená na části bez okresního dovětku ("okr. Ústí nad Orlicí"
// je v adrese na všech regionálních inzerátech, nic nerozlišuje).
function addressParts(address) {
  if (!address) return null;
  return address
    .toLowerCase()
    .replace(/,?\s*okr(?:es)?\.?\s+[^,]+/g, "")
    .split(/,| - /) // "Česká Třebová - Parník" je totéž co "Parník, Česká Třebová"
    .map((s) => s.trim())
    .filter(Boolean);
}

// Ulice (nebo část obce) a město nabídky jako klíč, nebo null. Aspoň 2 části, např. "Křib, Česká Třebová" — jen
// město nestačí, to sdílí desítky bytů. Na pořadí částí nezáleží: portály je řadí různě ("U Stadionu, Parník, Česká
// Třebová" × "U Stadionu, Česká Třebová - Parník"), a "ul." před ulicí nic neznamená (Bazoš: "Žamberk, ul.
// Dukelská" × iDNES "Dukelská, Žamberk"). Přesná adresa ("Dukelská 970, Žamberk", ruian.js) má přednost — bez
// čísla domu, ať se potká s adresou z inzerátu, která číslo nemá.
const streetPart = (part) => part.replace(/^(?:ul\.|ulice)\s*/, "").trim();
export function streetKey(listing) {
  const exact = /^(.+?)\s+\d{1,5}(?:\s*\/\s*\d{1,3}[a-z]?)?\s*,\s*(.+)$/i.exec(String(listing.exact_address ?? "").trim());
  const parts = exact ? [exact[1], exact[2]].map((p) => p.toLowerCase().trim()) : (addressParts(listing.address) ?? []).map(streetPart).filter(Boolean);
  return parts.length >= 2 ? [...parts].sort().join("|") : null;
}

// Město z přesné adresy ("Dukelská 970, Žamberk", i "Růžová 1963, 54701 Náchod"), nebo null.
function exactCity(listing) {
  const city = String(listing.exact_address ?? "")
    .split(",")[1]
    ?.replace(/^\s*\d{3}\s?\d{2}\s+/, "")
    .trim()
    .toLowerCase();
  return city && city.length >= 3 ? city : null;
}
const addressText = (listing) =>
  [listing.address, listing.exact_address]
    .filter(Boolean)
    .join(", ")
    .replace(/,?\s*okr(?:es)?\.?\s+[^,]+/gi, "") // "okr. Ústí nad Orlicí" mají všechny regionální inzeráty
    .toLowerCase();

/**
 * Nabídky jsou podle adres v různých městech: přesná adresa jedné uvádí město, které adresa druhé vůbec nezmiňuje.
 * Takové se nikdy nespojí, ani při shodě dispozice, ceny a výměry (Mazánkova 1204 v Ústí a Dukelská v Žamberku,
 * obě 3+1 za 3 590 000 Kč, 72 a 73 m², byly jeden byt). Bez přesné adresy (nebo bez adresy u druhé) se nerozhoduje.
 */
export function differentCities(a, b) {
  const missing = (x, y) => {
    const city = exactCity(x);
    const text = addressText(y);
    return city != null && text !== "" && !text.includes(city);
  };
  return missing(a, b) || missing(b, a);
}

function sameStreet(a, b) {
  const ka = streetKey(a);
  return ka != null && ka === streetKey(b);
}

// Ceny, které nabídka kdy měla: aktuální a historie (sloupec `price_history`, JSON pole — udržuje ho db.js z událostí).
// Realitka byt často zlevní a vloží znovu pod novým ID; stará nabídka má pak starou cenu, ale je to tentýž byt.
function pricesOf(listing) {
  const prices = new Set(listing.price_czk != null ? [listing.price_czk] : []);
  try {
    for (const p of JSON.parse(listing.price_history || "[]")) if (Number.isFinite(p)) prices.add(p);
  } catch {
    // nečitelná historie = jen aktuální cena
  }
  return prices;
}

/** Obě nabídky mají cenu a některou měly obě (i dřív, viz pricesOf). */
export function samePrice(a, b) {
  if (a.price_czk == null || b.price_czk == null) return false;
  const pb = pricesOf(b);
  return [...pricesOf(a)].some((p) => pb.has(p));
}

/** Cena spojení nebrání: jedna z nabídek cenu nemá, nebo měly obě některou stejnou (viz samePrice). */
export function pricesCompatible(a, b) {
  return a.price_czk == null || b.price_czk == null || samePrice(a, b);
}

// Dispozice, kterou poli portálu opravuje vlastní text inzerátu: pole říká jednu, text zmiňuje jedinou jinou a tu
// z pole vůbec ne. RK u téhož bytu občas vyplní na jednom portálu pole špatně (reálný případ: Letohrad, Podměstí
// 219 — iDNES má v polích 5+kk a 279 m², text stejný jako na Sreality/Bazoši/RealityMIX říká "byt 5+1, 133 m²").
// Text, který zmiňuje i dispozici z pole, nebo víc různých dispozic ("byty 2+kk až 4+kk"), nic neopravuje.
function textDisposition(listing) {
  if (listing.disposition == null) return null;
  const mentioned = mentionedDispositions(textOf(listing));
  return mentioned.length === 1 && mentioned[0] !== listing.disposition ? mentioned[0] : null;
}

// Dispozice, pod kterými se inzerát porovnává s ostatními: z pole portálu a případně opravená textem.
function dispositionsOf(listing) {
  const corrected = textDisposition(listing);
  return corrected ? [listing.disposition, corrected] : [listing.disposition];
}

// Tentýž byt na DVOU RŮZNÝCH portálech, i bez shody v ceně. Popisy jsou
// spolehlivější signál; adresa se použije jen tam, kde popis nejde
// porovnat (RealityMIX ho appka nezískává, viz README) — a musí být přesná
// včetně ulice, protože stejné byty v jednom panelovém domě jsou běžné.
// Výměru jeden z inzerátů neuvádí (Bazoš ji často nemá): pak nerozhoduje a spojí shoda textu, nebo stejná cena
// (i z historie cen) ve stejné ulici téhož města — u stejné dispozice to náhoda je jen výjimečně (Žamberk,
// Dukelská 970, 12/2026: Bazoš bez výměry zůstával sám, i když cena, ulice i text seděly).
// Dispozice se musí shodovat v polích portálů, nebo ji pole jednoho z nich opravuje vlastní text (textDisposition)
// — pak ale rozhoduje jen shoda textů, adresa nestačí.
function sameFlatAcrossPortals(a, b) {
  if (a.source === b.source) return false;
  if (a.disposition == null || b.disposition == null) return false;
  if (differentCities(a, b)) return false;
  const sameField = a.disposition === b.disposition;
  if (!sameField && !dispositionsOf(a).some((d) => dispositionsOf(b).includes(d))) return false;
  if (a.area_m2 == null || b.area_m2 == null) return descriptionsMatch(a, b) === true || (sameField && samePrice(a, b) && sameStreet(a, b));
  if (!areasCompatible(a, b)) return false;
  const byDescription = descriptionsMatch(a, b);
  if (byDescription !== null) return byDescription;
  return sameField && sameStreet(a, b);
}

// Spojí skupiny, které patří k sobě, ale ve výše spočítaném klíči
// (dispozice+cena+plocha) se nepotkaly:
//  - znovu vložené inzeráty (viz relist.js: starý inzerát má `replaced_by`
//    ukazující na nový) — nový bývá bez ceny ("Dohodou");
//  - inzeráty bez ceny napříč portály (viz sameFlatAcrossPortals) — cenu
//    neuvádí RK, ne appka, takže je nemá čím spojit jinak.
// Porovnávají se dvojice, kde aspoň jeden inzerát cenu nemá, NEBO mají obě
// stejnou cenu (i dřívější, viz pricesOf — zlevněný a znovu vložený byt) — dva
// inzeráty s cenou, které se v ceně nikdy neshodovaly, jsou vědomě dva byty.
// (Stejná cena ale RŮZNÁ plocha napříč portály typicky znamená, že RK uvedla dvě různá čísla plochy ve svém inzerátu — např.
// "66 m2 s příslušenstvím, z toho 61 m2 vlastní plocha" — a různé portály
// si vybraly každý jiné; `sameFlatAcrossPortals`/`areasCompatible` to musí
// dostat šanci rozpoznat, ne to rovnou zavřít na vstupu.)
// `merged` (= nalezeno na víc PORTÁLECH) se přepočítá — dvě ID téhož portálu
// ho nezapínají.
// `listings` = všechny nabídky (pro `replaced_by`), `pairwise` = jen ty, které se smí spojovat automaticky podle
// textu/adresy (bez oddělených nabídek), `forced` = dvojice id, které uživatel spojil ručně.
function mergeLinkedGroups(groups, listings, pairwise = listings, forced = []) {
  const groupIndexById = new Map();
  groups.forEach((g, i) => g.members.forEach((m) => groupIndexById.set(m.id, i)));

  const { find, union } = unionFind(groups.length);
  let anyLink = false;
  const link = (idA, idB) => {
    const a = groupIndexById.get(idA);
    const b = groupIndexById.get(idB);
    if (a == null || b == null) return;
    union(a, b);
    anyLink = true;
  };

  for (const l of listings) {
    if (l.replaced_by) link(l.id, l.replaced_by);
  }
  for (const [idA, idB] of forced) link(idA, idB);

  // Inzerát s dispozicí opravenou textem (textDisposition) se porovná i s inzeráty té opravené dispozice.
  const byDisposition = new Map();
  // Inzerát bez výměry se porovnává taky (sameFlatAcrossPortals ho spojí jen podle textu, nebo ceny a ulice).
  for (const l of pairwise) {
    if (l.disposition == null) continue;
    for (const d of dispositionsOf(l)) {
      if (!byDisposition.has(d)) byDisposition.set(d, []);
      byDisposition.get(d).push(l);
    }
  }
  for (const same of byDisposition.values()) {
    for (let i = 0; i < same.length; i++) {
      for (let j = i + 1; j < same.length; j++) {
        if (!pricesCompatible(same[i], same[j])) continue;
        if (sameFlatAcrossPortals(same[i], same[j])) link(same[i].id, same[j].id);
      }
    }
  }
  if (!anyLink) return groups;

  const byRoot = new Map();
  groups.forEach((g, i) => {
    const root = find(i);
    if (!byRoot.has(root)) byRoot.set(root, []);
    byRoot.get(root).push(g);
  });

  return [...byRoot.values()].map((parts) => {
    if (parts.length === 1) return parts[0];
    const members = parts.flatMap((g) => g.members);
    return {
      key: `linked_${members.map((m) => m.id).sort().join(",")}`,
      members,
      merged: new Set(members.map((m) => m.source)).size > 1,
      ...(parts.some((g) => g.manual) ? { manual: true } : {}),
    };
  });
}

// Pořadí důvěryhodnosti dat napříč portály, u sloučené nemovitosti se z
// něj odvozuje "primární" zdroj — na výslovné přání uživatele ("brát
// primárně data z Sreality/iDNES, až potom Bazoš nebo RealityMIX — na
// těch 2 serverech bývá nejvíc dat"). Bezrealitky uživatel nejmenoval
// (v tomhle regionu má appka zatím jen 1 její inzerát), ale datově patří
// vedle Sreality — je to jediný další zdroj se strukturovanými parametry
// (viz params.js) — takže je zařazená hned za dvojici, kterou uživatel
// výslovně chtěl nahoře.
const SOURCE_PRIORITY = ["sreality", "idnes", "bezrealitky", "realitymix", "bazos"];

function sourceRank(source) {
  const idx = SOURCE_PRIORITY.indexOf(source);
  return idx === -1 ? SOURCE_PRIORITY.length : idx;
}

/** Členové skupiny seřazení podle důvěryhodnosti zdroje (viz SOURCE_PRIORITY), s deterministickým rozstřelem podle ID. */
export function byPriority(members) {
  return [...members].sort((a, b) => sourceRank(a.source) - sourceRank(b.source) || a.id.localeCompare(b.id));
}

/**
 * Deterministický "hlavní" záznam skupiny — nejdůvěryhodnější zdroj podle
 * SOURCE_PRIORITY (pro poznámky, URL a základní údaje v titulku dlaždice).
 */
export function primaryListing(members) {
  return byPriority(members)[0];
}

/**
 * Nabídka, na kterou vede odkaz "Inzerát" z přehledů: nejdůvěryhodnější z těch, které jsou teď v nabídce (aktivní,
 * rezervovaná), jinak hlavní záznam. U bytu, který se po rezervaci vrátil, je hlavní záznam podle zdroje a ID často
 * STARÁ, už smazaná nabídka (Sreality ji nezná) — odkaz na ni by nikam nevedl, i když byt na jiném inzerátu je.
 */
export function liveListing(members) {
  return byPriority(members).find((m) => m.status === "active" || m.status === "reserved") ?? primaryListing(members);
}

/**
 * Prodáno, pokud je prodaný ALESPOŇ na jednom portálu; jinak rezervováno,
 * pokud je rezervovaný aspoň na jednom; jinak v nabídce, pokud je aktivní
 * aspoň na jednom; jinak zmizelo všude.
 * Prodej i rezervace mají přednost před "aktivní", protože jsou to fakta o
 * bytu, ne o portálu: jiný portál ho může dál nabízet jako volný (Sreality
 * a Bazoš rezervaci ani prodej ve výpisu neukazují, iDNES ano) a byt to
 * nedělá volným. Prodej přebíjí i rezervaci — prodaný byt už rezervovat
 * nejde.
 */
export function mergedStatus(members) {
  if (members.some((m) => m.status === "sold") || saleVerdict(members) === "sold") return "sold";
  if (members.some((m) => m.status === "reserved")) return "reserved";
  if (members.some((m) => m.status === "active")) return "active";
  return "removed";
}

/**
 * Výsledek ruční kontroly bytu v katastru (viz fronta /kontrola):
 * 'sold' | 'withdrawn' | null. Za "prodáno" se bere i tlačítko "Prodáno" z
 * Telegram připomínky (`reservation_sold_at`) — je to totéž rozhodnutí
 * uživatele po kontrole v katastru, jen jinou cestou.
 *
 * "Neprodáno" (withdrawn) platí jen do doby, než se stav bytu změní: byt,
 * který se po kontrole vrátil do nabídky a pak znovu zmizel, má NOVÉ
 * zmizení a verdikt z doby před ním už o něm nic neříká — bez toho by se
 * z fronty ztratil napořád.
 */
export function saleVerdict(members) {
  if (members.some((m) => m.sale_verdict === "sold" || m.reservation_sold_at)) return "sold";
  const withdrawn = members.filter((m) => m.sale_verdict === "withdrawn");
  if (withdrawn.length === 0) return null;
  const checkedAt = withdrawn.reduce((max, m) => (m.kn_checked_at && m.kn_checked_at > max ? m.kn_checked_at : max), "");
  const lastRemoved = members.reduce((max, m) => (m.removed_at && m.removed_at > max ? m.removed_at : max), "");
  return checkedAt && lastRemoved && lastRemoved > checkedAt ? null : "withdrawn";
}

// Nejstarší ZNÁMÉ datum, kdy byl byt v nabídce — přednost má portálovo
// vlastní `listed_at` (Sreality/Bazoš, viz db.js), u členů BEZ něj appka
// padá na `first_seen_at` (kdy ho poprvé zaevidovala ona sama — o dost
// pozdější horní odhad, ale jediný, co má). Min napříč CELOU skupinou, ne
// jen primárním záznamem — u sloučeného bytu dá i inzerát na portálu bez
// `listed_at` k dispozici aspoň svoje `first_seen_at`, které může být
// dřívější než `listed_at` jiného člena (appka ho tam prostě zahlédla dřív).
export function earliestListedAt(members) {
  return members.reduce((min, m) => {
    const at = m.listed_at ?? m.first_seen_at;
    return at < min ? at : min;
  }, members[0].listed_at ?? members[0].first_seen_at);
}

/**
 * Kdy skupina naposledy zmizela z nabídky — `null`, dokud je aktivní/
 * rezervovaná aspoň na jednom portálu (mergedStatus by pak nebyl "removed").
 * Bere se NEJPOZDĚJŠÍ `removed_at` napříč členy, ne první — dokud byl byt
 * vidět aspoň na jednom portálu, na trhu pořád byl (stejná úvaha jako
 * `removedRecentWithData` dřív počítal inline v renderStats).
 */
export function latestRemovedAt(members) {
  return members.reduce((max, m) => (m.removed_at && m.removed_at > max ? m.removed_at : max), "") || null;
}

/**
 * Souhrn vývoje ceny napříč danými událostmi (typicky spojené ze všech členů
 * skupiny, jako u latestChange) — kolikrát cena SKUTEČNĚ klesla (ne stoupla —
 * zdražení je vzácné a pro re-flip kalkulaci nezajímavé) a jaká byla úplně
 * PRVNÍ zaznamenaná cena (z `created` eventu). Volající si z toho dopočítá
 * "sleva celkem" = originalPrice − aktuální cena (viz server.js). `null`
 * originalPrice, když appka ani jeden `created` event s cenou nemá (cena na
 * vyžádání od začátku).
 */
export function priceDropSummary(events) {
  let dropCount = 0;
  let earliestCreated = null;
  for (const e of events) {
    if (e.event_type === "price_change" && e.old_price_czk != null && e.new_price_czk != null && e.new_price_czk < e.old_price_czk) {
      dropCount++;
    }
    if (e.event_type === "created" && e.new_price_czk != null) {
      if (!earliestCreated || e.occurred_at < earliestCreated.occurred_at) earliestCreated = e;
    }
  }
  return { dropCount, originalPrice: earliestCreated?.new_price_czk ?? null };
}

// Typy událostí, co appka počítá jako SKUTEČNOU pozdější změnu u už
// zaevidovaného inzerátu — výhradně z VLASTNÍ historie appky (změna ceny,
// zmizení z nabídky, návrat do nabídky, znovu vložení inzerátu pod novým
// ID, a Bezrealitky-only "označeno jako
// rezervováno", jediný spolehlivý reserved příznak napříč portály — viz
// detail/bezrealitky.js). "created" (prvotní zaevidování) se nepočítá,
// to není změna, to je začátek historie.
//
// Záměrně NIKDY "naposledy upraveno od portálu" (Sreality `params.edited`
// apod.) — realitky si tohle pole bumpují i bez reálné změny nabídky
// (přesně důvod, proč to hlídací pes taky nikdy nebral jako signál "nová
// nabídka", viz sources/sreality.js). Appka věří jen tomu, co sama
// zaznamenala.
const CHANGE_EVENT_TYPES = new Set(["price_change", "removed", "reactivated", "reserved", "unreserved", "relisted", "sold"]);

/**
 * Poslední skutečná změna napříč danými událostmi (viz CHANGE_EVENT_TYPES
 * výš) — `null`, když k žádné zatím nedošlo. Bere se přímo pole `events`
 * (typicky spojené ze všech členů skupiny), ne mapa — volající si eventy
 * pro skupinu poskládá sám (viz server.js).
 */
export function latestChange(events) {
  let best = null;
  for (const e of events) {
    if (!CHANGE_EVENT_TYPES.has(e.event_type)) continue;
    if (!best || e.occurred_at > best.occurred_at) best = e;
  }
  return best;
}

/** Skupinu, do které patří daný listing (podle ID), z pole VŠECH inzerátů. */
export function findGroupForListing(allListings, listingId) {
  const groups = groupListings(allListings);
  return groups.find((g) => g.members.some((m) => m.id === listingId)) || null;
}

/**
 * Jeden popis za skupinu, ne od každého portálu zvlášť — uživatel ho
 * nepotřebuje vícekrát. Bere se od nejdůvěryhodnějšího zdroje, co popis
 * MÁ (viz SOURCE_PRIORITY) — když ho nemá Sreality/iDNES, ale má ho
 * Bazoš/RealityMIX, appka radši ukáže ten, než nic. Vrací `null`, když
 * popis nemá žádný člen skupiny.
 */
export function pickDescription(members) {
  return byPriority(members).find((m) => m.description) || null;
}

/**
 * Nejlepší dostupná adresa napříč členy skupiny — nejkonkrétnější (s
 * ulicí), při shodě od nejdůvěryhodnějšího zdroje.
 */
export function bestAddress(members) {
  // Nejkonkrétnější adresa (nejvíc částí: ulice + město > jen město), při
  // shodě rozhoduje důvěryhodnost zdroje — jinak by Sreality s adresou "jen
  // město" přebilo iDNES s ulicí u téhož bytu.
  let best = null;
  let bestPartCount = 0;
  for (const m of byPriority(members)) {
    const partCount = addressParts(m.address)?.length ?? 0;
    if (partCount > bestPartCount) {
      best = m;
      bestPartCount = partCount;
    }
  }
  return best ? best.address : null;
}

/**
 * Nejlepší známá cena skupiny — od nejdůvěryhodnějšího zdroje, který nějakou
 * cenu má. Jeden portál může cenu neuvádět ("Dohodou"), zatímco jiný ano;
 * primární (nejdůvěryhodnější) inzerát by pak ukázal "bez ceny", i když
 * appka cenu zná. Nabídka, která teď běží (v nabídce, rezervovaná), má přednost
 * před smazanou: byt, který se vrátil s novou cenou, jinak ukazoval cenu staré
 * smazané nabídky, protože její zdroj nebo ID vyšly v pořadí dřív (Dukelská,
 * 10/2026: 3,29 M místo nové 2,99 M). Když žádná běžící nabídka cenu nemá,
 * platí poslední známá cena ze smazaných. `null`, když ji nemá žádný člen skupiny.
 */
export function bestPrice(members) {
  return bestPriceListing(members)?.price_czk ?? null;
}

/** Inzerát, ze kterého `bestPrice` bere cenu (kvůli příznaku "cena z textu"), nebo null. */
export function bestPriceListing(members) {
  const ordered = byPriority(members);
  const hasPrice = (m) => m.price_czk != null;
  return ordered.find((m) => hasPrice(m) && (m.status === "active" || m.status === "reserved")) || ordered.find(hasPrice) || null;
}

// Skrytí (křížek) a TOP (hvězdička) jsou uživatelovy vlastní příznaky, ne
// data z portálu — ukládají se na jednotlivé listingy (stejně jako
// notes/verified_sale_*, viz db.js), ale ČTOU se přes CELOU skupinu, ne jen
// z primaryListing. Důvod: kdyby se pořadí SOURCE_PRIORITY pro danou
// nemovitost v čase přerovnalo (např. přibude Sreality inzerát tam, kde
// dřív byl primární jen Bazoš), příznak zapsaný na starém primárním
// listingu by jinak "zmizel", i když ho uživatel nikdy nezrušil.
export function isStarred(members) {
  return members.some((m) => m.starred);
}
export function isHidden(members) {
  return members.some((m) => m.hidden);
}

/**
 * Přepnutí příznaku bytu (`starred` = TOP, `hidden` = skryto): nová hodnota a ID VŠECH nabídek, na které se zapíše.
 * Čte se z celé skupiny (viz isStarred/isHidden výš), takže se musí i zapisovat na celou skupinu — dřív se přepínala
 * jen nabídka z URL, a když příznak zůstal na jiné nabídce téhož bytu (po sloučení portálů), nešel odebrat:
 * hlavní nabídka ho neměla, klik ho nastavil znovu a byt zůstal TOP / skrytý.
 */
export function planFlagToggle(members, column) {
  return { ids: members.map((m) => m.id), value: members.some((m) => m[column]) ? 0 : 1 };
}

/**
 * Hodnota vlastního pole uživatele (own_condition/own_construction/
 * own_revitalized, notes, verified_sale_*, viz db.js) přes CELOU skupinu,
 * stejná úvaha jako u isStarred/isHidden výš — appka na tahle pole vždy
 * zapisuje na VŠECHNY členy skupiny (viz server.js), takže čtení odsud
 * najde hodnotu bez ohledu na to, který člen je zrovna primaryListing.
 * Když se hodnoty mezi členy přesto rozejdou (např. stará data z doby před
 * touhle opravou), vyhrává ta od nejdůvěryhodnějšího zdroje.
 */
export function pickOwnValue(members, column) {
  const found = byPriority(members).find((m) => m[column] != null && m[column] !== "");
  return found ? found[column] : null;
}

function mergeJsonColumn(merged, members, column) {
  for (const m of byPriority(members)) {
    if (!m[column]) continue;
    let params;
    try {
      params = JSON.parse(m[column]);
    } catch {
      continue;
    }
    for (const [key, value] of Object.entries(params)) {
      if (value != null && merged[key] == null) merged[key] = value;
    }
  }
}

/**
 * Sloučí strukturované parametry (vlastnictví, stav, podlaží...) napříč
 * členy skupiny — pro každé pole se bere hodnota od nejdůvěryhodnějšího
 * zdroje, co ho má (v praxi jde skoro vždy jen o volbu mezi Sreality a
 * Bezrealitky — jediné dva zdroje s params vůbec, viz params.js — a
 * Sreality je v SOURCE_PRIORITY výš). RUČNÍ doplnění uživatelem
 * (`params_override_json`, viz db.js) má VŽDY přednost před portálovými
 * daty — proto se slučuje jako první, portálová data pak doplní jen to, co
 * override nemá. Vrací obyčejný objekt `{ pole: hodnota }` bez `null`
 * položek.
 */
export function mergeParams(members) {
  const merged = {};
  mergeJsonColumn(merged, members, "params_override_json");
  mergeJsonColumn(merged, members, "params_json");
  return merged;
}

/**
 * Družstevní byt: v katastru se nepřevádí vkladem vlastnického práva (mění se
 * členský podíl), takže tam nejde ověřit ani vklad, ani cenu. Podle vlastnictví
 * z inzerátu (portál nebo text, viz extract-params.js) nebo ručně opraveného v
 * "Doplnit parametry" (mergeParams).
 */
export function isCooperativeOwnership(members) {
  return /družstev/i.test(mergeParams(members).ownership ?? "");
}

/**
 * Totéž BEZ ručního přepsání — to, co o bytě říká portál / text inzerátu.
 * Slouží k poznání, jestli se ruční hodnota od zdrojů vůbec liší (viz POST
 * /params: uložení formuláře nesmí zmrazit hodnoty, které uživatel nezměnil).
 */
export function mergePortalParams(members) {
  const merged = {};
  mergeJsonColumn(merged, members, "params_json");
  return merged;
}
