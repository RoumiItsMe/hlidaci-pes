// node --test trh-bytu/kn-not-sale.test.js
// "Nebyl to prodej" ve fázi ceny (12/2026): u bytů Trávník 1906 (Česká Třebová) a V Aleji 744 (Letohrad) skončilo
// řízení, podle kterého byly "vklad podán", provedením vkladu — ale kupní cena v katastru žádná, nejspíš to prodej
// nebyl (zástava…). Úkol "Zadat cenu prodeje" nešel odbýt a uživatel chce byt dál sledovat. API katastru předmět
// řízení neříká, takže to rozhoduje uživatel.
import test from "node:test";
import assert from "node:assert/strict";
import { buildSaleRecordUpdates } from "./sale-record.js";
import { apiWatch } from "./kn-plomba.js";
import { selectBuildingsToScan } from "./kn-scan.js";

const NOW_ISO = "2026-12-04T10:00:00.000Z";
const NOW = Date.parse(NOW_ISO);
const DAY = 24 * 60 * 60 * 1000;
const build = (current) => buildSaleRecordUpdates({ input: { notSale: true }, current, now: NOW_ISO });

test("Nebyl to prodej, jednotka odhadnutá appkou: padá prodej, vklad, odhad jednotky i LV; dům se hlídá do konce dalšího řízení", () => {
  assert.deepEqual(build({ verdict: "sold", filedAt: "2026-11-11", autoUnit: "743/17", unit: null }), {
    sale_verdict: null,
    kn_filed_at: null,
    kn_digest_cp: null,
    verified_sale_price_czk: null,
    verified_sale_date: null,
    kn_plomba_end: null,
    kn_checked_at: NOW_ISO,
    kn_auto_unit: null,
    lv_number: null,
    kn_confirm_wait: NOW_ISO,
  });
});

test("Nebyl to prodej bez jednotky, jen s LV zapsaným z plomby (Trávník): LV padá taky", () => {
  const u = build({ verdict: "sold", filedAt: "2026-11-05", autoUnit: null, unit: null });
  assert.equal(u.lv_number, null);
  assert.equal(u.kn_confirm_wait, NOW_ISO);
});

test("Nebyl to prodej s ručně zapsanou jednotkou: jednotka i LV zůstanou, na odložení se nečeká (jednotku appka hlídá sama)", () => {
  const u = build({ verdict: "sold", filedAt: "2026-11-05", autoUnit: null, unit: "1906/38" });
  assert.equal("lv_number" in u, false);
  assert.equal("unit_number" in u, false);
  assert.equal("kn_auto_unit" in u, false);
  assert.equal(u.kn_confirm_wait, null);
  assert.equal(u.kn_filed_at, null);
  assert.equal(u.sale_verdict, null);
});

test("Nebyl to prodej nevypíná odhad jednotky (jednotka ze stejného domu smí přijít znovu)", () => {
  assert.equal("kn_auto_off" in build({ verdict: "sold", filedAt: "2026-11-11", autoUnit: "743/17", unit: null }), false);
});

// Dům po "Nebyl to prodej": staré skončené řízení úkol nevrátí, další ano.
const proc = (id, day, stav = "Probíhá zpracování") => ({ id, typ: "V", cislo: id, rok: 2026, datumPrijeti: `${day}T10:00:00`, stav, operace: [], fetchedAt: null });
function houseScan({ plomby = [], closed = [], at = NOW + DAY }) {
  return {
    buildingId: 379769611,
    scannedAt: new Date(at).toISOString(),
    full: true,
    units: [19060038, 19060055].map((n, i) => ({ id: 10 + i, number: n, lv: 7977 - i * 35, share: "1/89" })),
    plomby: plomby.map(([unit, day], i) => ({ unit, lv: 7942, rizeni: [proc(9000 + i, day)] })),
    closed: closed.map(([unit, day, seenAt], i) => ({ unit, lv: 7977, proceeding: proc(8000 + i, day, "Odesláno vyrozumění o provedeném vkladu"), closedSeenAt: seenAt })),
  };
}
const REMOVED = "2026-10-07T06:00:58.371Z";

test("po Nebyl to prodej: skončené řízení, které prodej nebylo, ani běžící plomba úkol nevrátí; konec dalšího řízení ano", () => {
  const oldEnded = [19060038, "2026-11-05", "2026-11-30T15:38:18.370Z"];
  const waiting = apiWatch(houseScan({ plomby: [[19060055, "2026-11-12"]], closed: [oldEnded] }), { reservedAt: REMOVED, waitSince: NOW_ISO, now: NOW + DAY });
  assert.equal(waiting.needsConfirm, false);
  assert.equal(waiting.awaitingVklad, true);
  const nextEnded = [19060055, "2026-11-12", new Date(NOW + 20 * DAY).toISOString()];
  const back = apiWatch(houseScan({ closed: [oldEnded, nextEnded], at: NOW + 20 * DAY }), { reservedAt: REMOVED, waitSince: NOW_ISO, now: NOW + 20 * DAY });
  assert.equal(back.needsConfirm, true);
  assert.equal(back.vkladEnded, true);
  assert.equal(back.confirmAt, NOW + 20 * DAY);
});

test("dům, který je potřeba projít celý, ale naposledy se skenovaly jen jednotky, se projde hned", () => {
  const scans = new Map([
    [1, { scannedAt: new Date(NOW - 1 * DAY).toISOString(), full: false }], // po "Nebyl to prodej": dřív jen odhadnutá jednotka
    [2, { scannedAt: new Date(NOW - 1 * DAY).toISOString(), full: false }], // jednotka pořád známá
    [3, { scannedAt: new Date(NOW - 1 * DAY).toISOString(), full: true }],
  ]);
  const picked = selectBuildingsToScan([{ id: 1, full: true }, { id: 2, full: false }, { id: 3, full: true }], scans, NOW);
  assert.deepEqual(picked.map((b) => b.id), [1]);
});
