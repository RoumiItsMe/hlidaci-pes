# 🏠 Trh bytů

Lokální appka vedle hlídacího psa — dlouhodobě eviduje byty na prodej v
sledované oblasti (stejná lokalita jako watch `byty` v [`../config.js`](../config.js)):
kdy se objevily, jak se jim vyvíjela cena, kdy zmizely z nabídky
(pravděpodobně prodáno/rezervováno jinde/staženo z jiného důvodu —
appka to nikdy netvrdí jistě). U každého bytu drží dispozici, plochu,
popis, fotky a odkaz na inzerát.

**Stejná nemovitost inzerovaná na víc portálech se ukáže jen jednou**
(shoda dispozice+plochy+ceny napříč zdroji, viz [`group.js`](group.js)) —
appka ji spojí do jednoho záznamu se všemi odkazy, **jedním popisem**,
**jednou sadou parametrů**, sloučenou galerií fotek (když jeden portál
fotky nemá — typicky Sreality, viz níž — appka je ukáže z jiného portálu
se stejnou nemovitostí) a společnou časovou osou napříč portály.

**Pořadí důvěryhodnosti zdrojů** (`SOURCE_PRIORITY` v `group.js`):
**Sreality → iDNES → Bezrealitky → RealityMIX → Bazoš**. U sloučené
nemovitosti se popis/parametry/adresa/základní údaje berou vždy od
nejvýš postaveného zdroje, co je má — teprve když ho nemá (např. Sreality
u téhle konkrétní nemovitosti žádný popis nestáhla), sestoupí appka níž.
Sreality a iDNES uživatel označil za nejspolehlivější zdroj dat;
Bezrealitky je zařazená hned za ně, protože je to jediný další portál se
stejně strukturovanými daty jako Sreality (viz Parametry níž) — v tomhle
regionu má ale appka zatím jen 1 její inzerát, takže v praxi rozhoduje
většinou jen Sreality vs. iDNES vs. zbytek.

**Strukturované parametry** (vlastnictví, stav, typ budovy, podlaží,
energetická náročnost, výtah, balkón/lodžie/terasa/sklep/parkování/garáž)
— podobně jako je Sreality/Bazoš ukazují u vlastní nabídky, viz
[`params.js`](params.js). Strukturovaně je dávají Sreality a Bezrealitky
(strukturovaný JSON na detailu) a **RealityMIX** (blok „Podrobné informace“ na detailu: vlastnictví, druh objektu,
stav, balkon, lodžie, terasa, sklep, výtah, parkování, garáž, třída PENB; patro se záměrně nečte — „číslo podlaží“
nerozlišuje patro a nadzemní podlaží); u ostatních je appka
**vytěží z textu inzerátu** ([`extract-params.js`](extract-params.js)):
patro, výtah, sklep (i plochu), balkon/lodžii/terasu a vlastnictví — z
formulací jako „bez výtahu", „Výtah: ne", „K bytu náleží sklep o výměře 9 m²",
„družstevní byt", „v OV", „3. NP". Pravidla jsou poměřená proti inzerátům,
které strukturovaná data mají (výtah a vlastnictví sedí ve 100 % případů,
sklep v ~80 %, zbytek jsou chyby portálu). „Ne" appka napíše jen tehdy, když to
text řekne výslovně — nezmínění věci neznamená, že tam není. Portálové
„Ne" u sklepa/balkonu/lodžie/terasy ale ustoupí textu, který tvrdí opak
(prodejce nezaškrtne políčko a v popisu píše „K bytu náleží sklep"). Starší
záznamy dopočítá `node trh-bytu/backfill-parse.js --params-only` (jen
parametry z textu a ulice, bez sítě).

**Podlaží se vždy píše oběma číslováními** — „1. patro (2. NP) z 4", „Přízemí
(1. NP)". V češtině se míchají dvě: NP (nadzemní podlaží) počítá přízemí jako 1,
„patro" ho nepočítá, takže 2. NP je 1. patro. Sreality i Bezrealitky dávají číslo
podlaží (NP) — appka ho dřív psala jako „patro", z textu naopak převáděla na
patro, a v jedné tabulce tak seděla dvě číslování lišící se o jedno (u
inzerátů s oběma údaji se číslo ze Sreality rovnalo NP ve 17 z 17 případů, a
u čtyř bytů, o kterých text říká „přízemí", je u Sreality „1. patro"). Starší
záznamy převedl `backfill-parse.js --params-only` (fáze 4); sloupec Patro je
v tabulce kvůli délce širší.

**Ruční přepsání parametrů** (výběr/pole v tabulce nebo v detailu) se ukládá jen
tehdy, když se hodnota liší od toho, co říká portál nebo text inzerátu —
formulář v detailu dřív posílal všechna pole předvyplněná zobrazenou hodnotou
a každé uložení tak zmrazilo i to, co uživatel nezměnil (pozdější opravy čtení
inzerátů se k bytu pak nikdy nedostaly). Zmrazené kopie, které už v databázi
byly, zahodila fáze 4b backfillu; skutečně ruční hodnoty zůstaly.

**Ulice v adrese:** když inzerát ulici nedává strukturovaně, appka ji hledá v
titulku a popisu („ulice X", „ul. X", „na ulici X") a připojí k městu
(„Česká Třebová, ul. Litomyšlská"). **Přesná adresa** (zapsaná ručně nebo určená
automaticky z polohy, viz Přesná adresa) je v tabulce srovnání pod přibližnou
jako štítek „📍 …"; u nabídek, kde chybí, je tam odkaz „📍 doplnit adresu" na
formulář v detailu.

**Tabulka srovnání (`/tabulka`) je ve výchozím stavu zúžená na 15 sloupců** —
to, podle čeho se byty porovnávají (adresa, dispozice, plocha, patro, výtah,
balkón, sklep, vlastnictví, cena, Kč/m², sleva, přidáno, doba v nabídce, odkazy).
Sloupce, které appka vyplňuje sama nebo se do nich sahá zřídka (Stav, Konstrukce,
Revitalizace, Ve statistice, Ověřená cena, Poznámka, Motivace prodávajícího),
jsou za přepínačem **Víc sloupců (+7)**; všechno z toho je i v detailu bytu.
Přepínač je v adrese (`?cols=all`), takže se zachová při filtrování a řazení.
Filtry stavu a řazení v tabulce se vracejí do tabulky a drží zvolené město a
sloupce (dřív odkaz filtru stavu vedl na přehled a řazení zapomnělo filtr).

**Filtry tabulky srovnání** (panel nad tabulkou, `compare-filters.js`, testy `compare-filters.test.js`). Vedle stavu
nabídky, „Chybí údaje“ a města jde tabulku zúžit podle:

- **vlastnictví** (osobní / družstevní / … — jen hodnoty, které v datech opravdu jsou; „bez údaje“ najde byty, kterým
  vlastnictví chybí, ať je můžeš doplnit), **dispozice** (od nejmenší: 1+kk, 1+1, 2+kk, …) a **hledání** (stejné jako na
  stránce Byty — ulice, popis, ID…);
- v **Další filtry**: stav bytu (vč. „bez hodnocení“), **cena od–do**, **plocha od–do**, **v nabídce aspoň N dní** a **jen
  zlevněné**. Částku stačí napsat jako `3000000`, `3 000 000`, `3,5m` nebo `2500k`; neplatná hodnota filtr nezapne.

Filtry se kombinují s řazením: třeba **jen osobní vlastnictví seřazené podle „Doba v nabídce“ sestupně** (nejdéle ležící
byty nahoře), případně ještě „v nabídce aspoň 60 dní“ a pilulka *V nabídce* (ta vyřadí už zmizelé byty, jejichž doba je
doba do zmizení). Aktivní filtry jsou pod panelem jako **odznaky s ✕** (zrušíš jeden) a „Zrušit všechny filtry“; v nadpisu
je „17 z 79“. Byt bez ceny / plochy / doby rozsah nesplní (nevíme, kam patří). Filtry jsou v adrese
(`/tabulka?vlastnictvi=Osobní&sort=days_dir_desc`), takže se drží při řazení kliknutím na hlavičku a jde si pohled uložit
jako záložku v prohlížeči.

**Hlavní přehled je řádkový** — 1 nemovitost = 1 řádek, ale hustší než
holá tabulka: náhledová fotka (nebo "Bez fotky", když ji appka nemá u
žádného sloučeného zdroje), čitelný nadpis ve tvaru
`Byt 2+1, 55 m², Letohrad, ul. U dvora — 3 750 000 Kč`, kompaktní shrnutí
parametrů (jen popisné hodnoty + vybavení, co je "Ano" — ne "Ne"), úryvek
popisu (~220 znaků, uťatý na hranici slova) a řádek **"V nabídce od" +
"Poslední změna"** (viz níž), ať je na první pohled jasné, o co jde, kde
to je a jak dlouho/jestli se s tím něco děje — bez nutnosti klikat do
detailu.

## "V nabídce od" a "Poslední změna" — jen vlastní historie appky

"V nabídce od" = kdy appka nemovitost poprvé zaevidovala (nejstarší
`first_seen_at` napříč sloučenými zdroji). "Poslední změna" je datum
poslední **skutečné** události, co appka SAMA zaznamenala do vlastní
historie (`events`, viz `db.js`) — změna ceny, zmizení z nabídky, návrat
do nabídky, znovu vložení inzerátu, rezervace (i její zrušení, viz
"Rezervace" níž). Nikdy ne
"naposledy upraveno" od portálu (Sreality `params.edited` apod.) — to si
realitky bumpují i bez reálné změny nabídky, přesně ten samý problém,
kvůli kterému hlídací pes dřív hlásil roky staré inzeráty jako "nové" (viz
komentáře v `sources/sreality.js` a `group.js`). Appka věří jen tomu, co
sama uviděla se vlastníma očima mezi dvěma sběrnými běhy — když se od
zaevidování nic takového nestalo, řádek ukáže "Poslední změna: zatím
žádná", ne vymyšlené/portálové datum.

Vizuálně jde o dva odznaky, ne splývající text — "V nabídce od" je vždy
modrý; "Poslední změna" je **šedý/tečkovaný**, dokud se opravdu nic
nestalo ("Zatím beze změny"), a **zežloutne**, jakmile appka zaznamená
skutečnou událost — v přehledu tak jde okem snadno najít, u kterých bytů
se od zaevidování něco děje.

## Filtrování a řazení

Nad seznamem bytů: stavové filtry (Vše/V nabídce/Rezervováno/Zmizelo z
nabídky, jako dřív), řazení **podle ceny** (nebo nejlevnější/nejdražší
první — výchozí "Nejnovější" je popsané níž) a dva výběry — **město** a
**vlastnictví** — co se automaticky naplní jen hodnotami, které se v
datech opravdu vyskytují (appka nikdy nenabídne volbu, po které by nic
nenašla). Všechny filtry/řazení se kombinují a odkazy mezi sebou
zachovávají zvolený stav ostatních (klik na "Cena ↑" nezruší zvolené
město).

**Hledání** (pole nad filtry, `search.js`, testy `search.test.js`): najde konkrétní byt podle ulice, názvu, ID
inzerátu nebo čehokoli z popisu. Hledá se **bez ohledu na diakritiku a velikost písmen** („sporitelni“ najde
„Spořitelní“) a **každé zadané slovo musí v bytu být** (kdekoli — slova se nemusí držet pohromadě). Prohledává se adresa
(i přesná adresa zapsaná v detailu), název, ID a odkaz inzerátu (z odkazu se dá najít i ulice), poznámka, LV, dispozice,
výměra, cena (i „3 450 000“ s mezerami) a **celý popis všech nabídek bytu** — každý portál má jiný text, takže stačí, aby
slovo uvedl kterýkoli. Slovo můžeš zadat jen zčásti („dukel“).

- Kombinuje se se všemi filtry a řazením (stav, město, vlastnictví, ⭐ TOP…); odkazy mezi filtry hledání zachovávají,
  „✕ Zrušit hledání“ ho odebere a nechá ostatní.
- **Při hledání se ukážou i skryté byty** (označené „skryto“): kdo hledá konkrétní byt, chce ho najít, i když ho dřív vyřadil.
  Jen pohled „Skryté“ zůstává pohledem na skryté.
- Pořadí: nejdřív byty, kde slova sedí už v adrese / názvu / ID, pak ty, kde jen v popisu (u nich je pod názvem **úryvek
  se zvýrazněnou shodou**, ať je vidět, proč byt vyšel). Výslovně zvolené řazení podle ceny se nemění.

**Výchozí řazení ("Nejnovější") jde ve čtyřech skupinách za sebou:**
1. byty **se změnou, které jsou zároveň TOP** (viz níž),
2. byty **se změnou**,
3. byty **TOP** bez změny,
4. ostatní.

"Se změnou" = appka u bytu zaznamenala skutečnou událost (změna ceny,
zmizení/návrat do nabídky, znovu vložený inzerát — viz "Poslední změna"
výš). Uvnitř každé skupiny rozhoduje **poslední aktivita** = novější z
dvojice (kdy byl byt zaevidován, kdy u něj proběhla poslední změna), takže
nejčerstvější změna je vždy nahoře. Řazení podle ceny naopak změny ani TOP
nijak nezvýhodňuje — je to čistě cena, jak by čtenář čekal.

## Vyřadit (✕) a TOP (⭐)

Každý řádek (i detail bytu) má dvě malá kolečka v pravém horním rohu:

- **✕ Skrýt z přehledu** — byt zmizí ze VŠECH běžných pohledů (appka nic
  nemaže, jen ho přestane defaultně ukazovat, stejná filozofie jako u
  `status = removed`, viz níž). Skryté byty jdou zpátky najít přes pilulku
  **"🚫 Skryté (N)"** nad seznamem, kde má tlačítko místo ✕ **↺ Obnovit**.
  **Jediná výjimka: rezervovaný byt** se ukáže v pohledu **"Rezervováno"**
  i když je skrytý (rezervace je důležitá informace o trhu) — řádek je
  označený *"skryto"* a jde vrátit tlačítkem ↺. V ostatních pohledech
  (Vše, V nabídce, ...) zůstává skrytý. Skrytí je o **seznamech a
  statistikách**, ne o sběru údajů: i **skrytý zmizelý byt se dál hlídá v
  katastru** (plomba, cena prodeje) — nález se zapíše k bytu, takže po
  ↺ Obnovit je prodej i cena hotové; do Telegramu o něm ale nic nepřijde a v
  Přehledu ani ve statistikách se neobjeví.
- **⭐/☆ Označit jako TOP** — byty, které uživatel sleduje nejvíc. Pilulka
  **"⭐ TOP"** nad seznamem je filtruje na jedno kliknutí; TOP byty navíc
  dostávají zlatý okraj řádku a hvězdičku před titulkem, ať jsou vidět i
  bez filtru.

Obě jsou nezávislé na sobě i na stavu appky (aktivní/rezervováno/zmizelo)
a ukládají se stejně jako poznámky v detailu — appka o nich nikdy nic
sama nerozhoduje. Příznak platí pro **celý byt**: čte se z kterékoli jeho nabídky a přepnutí se zapíše na všechny
najednou (`planFlagToggle` v `group.js`). Dřív se přepínala jen nabídka z URL, a když příznak zůstal na jiné nabídce
téhož bytu (po sloučení portálů), nešel odebrat — hlavní nabídka ho neměla, klik ho nastavil znovu (22. 10. 2026: 4 byty
s TOP a 2 skryté v Ústí).

Město se vytahuje z adresy (viz `extractCity` v `parse.js`) — nejdřív
zkusí, jestli adresa obsahuje jméno některého ze 4 hlavních sledovaných
měst (i uvnitř delšího řetězce jako "Česká Třebová, okr. Ústí nad
Orlicí"), jinak spadne na poslední rozumný segment adresy (typicky
zachytí i okolní města mimo hlavní 4, např. Pardubice). Vlastnictví jde
jen ze strukturovaných parametrů (tedy jen ze Sreality/Bezrealitky, viz
Parametry výš) — u zbylých portálů je pole ownership prázdné, takže
tahle skupina bytů se v konkrétním výběru vlastnictví neukáže (ale
zůstane vidět u "Vlastnictví (vše)").

**Chybějící dispozice/plocha/cena/adresa se zkusí dohledat i v popisu**
(viz `parse.js`), ne jen v titulku — u nového inzerátu appka detail
stejně stahuje kvůli fotkám, takže popis má vždy k dispozici. Pořadí
zdrojů dat pro jedno pole: pole od portálu → titulek → popis. U adresy,
když se nenajde ani ulice v titulku, zkusí appka v popisu aspoň JMÉNO
sledovaného města — přesná adresa ne vždy, ale "aspoň víme, kde to je".
Nic z toho není zaručené (fail-soft) — když ani popis nic neříká, políčko
v řádku prostě chybí.

**Na rozdíl od hlídacího psa běží čistě lokálně** — žádný GitHub Actions,
žádné Telegram notifikace. Data (SQLite databáze + stažené fotky) zůstávají
jen na tomhle počítači v `data/` (gitignored, negitovaná).

## Spuštění

```bash
npm run track-sales   # sběrný běh — stáhne aktuální nabídku, zaeviduje nové byty, zaznamená změny
npm run sales-app     # spustí lokální web na http://localhost:4321
```

První `track-sales` běh zaeviduje VŠECHNY aktuálně aktivní byty v regionu
najednou (desítky, ne jednotky) — o dost víc detail-page requestů a
stažených fotek než běžný den. To je v pořádku a jednorázové, další běhy
už zpracovávají jen skutečné nové přírůstky.

## Naplánované denní spouštění (Windows Task Scheduler)

Ať appka sbírá data sama, bez ručního spouštění, nastav naplánovanou úlohu:

**Přes PowerShell (jednorázově, jako správce nebo běžný uživatel):**

```powershell
$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument '"C:\Users\roman\Documents\Hlídací pes\scripts\run-hidden.vbs" "trh-bytu\track.js"'
$trigger = New-ScheduledTaskTrigger -Daily -At 8:00am
Register-ScheduledTask -TaskName "Trh bytu - sber dat" -Action $action -Trigger $trigger -Description "Denni sber dat o bytech na prodej (Trh bytu appka)"
```

Akce jde přes `scripts/run-hidden.vbs` (`wscript.exe <vbs> <skript>`), ne
přímo `node <skript>` — Task Scheduler jinak při každém běhu na vteřinu
bliká černé okno příkazové řádky, viz "Spuštění bez blikajícího okna" níž.

**Nebo přes GUI:** Otevři *Plánovač úloh* (Task Scheduler) → *Vytvořit
základní úlohu* → název „Trh bytů — sběr dat" → spouštět *Denně*, čas dle
uvážení (např. 8:00) → akce *Spustit program* → Program: `node`, Argumenty:
`trh-bytu\track.js`, Spustit v: `C:\Users\roman\Documents\Hlídací pes`.

Ověření, že úloha běží: *Plánovač úloh* → *Knihovna plánovače úloh* → najdi
úlohu → záložka *Historie*. Log samotného sběru je v `data/track.log`.

### Dohnání zmeškaného běhu (PC spal/byl vypnutý v 8:00)

Prostý denní spouštěč se **nespustí**, když počítač v 8:00 spí nebo je
vypnutý — `StartWhenAvailable` v praxi nedožene spolehlivě ani po probuzení
(ověřeno naostro: 10 minut po probuzení se úloha pořád nespustila). Řešení
bez nutnosti budit počítač: přidat úloze DALŠÍ dva spouštěče — "probuzení ze
spánku" (event trigger na Event ID 1 / `Microsoft-Windows-Power-Troubleshooter`)
a "start počítače" (pro úplné vypnutí) — vedle stávajícího denního v 8:00.
`track.js` je idempotentní (ověřeno), takže občasné vícenásobné spuštění za
den nevadí.

**Registrace event/startup spouštěče vyžaduje administrátorská práva**
(na rozdíl od prostého denního spouštěče výše) — spusť v PowerShellu
**jako správce** (pravým tlačítkem → Spustit jako správce):

```powershell
$taskName = "Trh bytu - sber dat"
$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument '"C:\Users\roman\Documents\Hlídací pes\scripts\run-hidden.vbs" "trh-bytu\track.js"'

$dailyTrigger = New-ScheduledTaskTrigger -Daily -At 8:00am

$startupTrigger = New-ScheduledTaskTrigger -AtStartup
$startupTrigger.Delay = "PT2M"   # 2 min zpoždění, ať je síť připravená

$eventTriggerClass = Get-CimClass -ClassName MSFT_TaskEventTrigger -Namespace Root/Microsoft/Windows/TaskScheduler
$eventTrigger = New-CimInstance -CimClass $eventTriggerClass -ClientOnly
$eventTrigger.Subscription = '<QueryList><Query Id="0" Path="System"><Select Path="System">*[System[Provider[@Name=''Microsoft-Windows-Power-Troubleshooter''] and EventID=1]]</Select></Query></QueryList>'
$eventTrigger.Enabled = $true

$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($dailyTrigger, $startupTrigger, $eventTrigger) -Settings $settings -Description "Denni sber dat o bytech na prodej (Trh bytu appka) - 8:00 + dohani start/probuzeni PC" -Force
```

Ověření: `(Get-ScheduledTask -TaskName "Trh bytu - sber dat").Triggers` má
mít 3 položky (`MSFT_TaskDailyTrigger`, `MSFT_TaskBootTrigger`,
`MSFT_TaskEventTrigger`).

### Když je PC vypnuté déle (cloudový sběrač)

Naplánovaná úloha sbírá jen tehdy, když PC běží. Po týdnu dovolené je v datech týdenní mezera a změny z té doby se
zapíšou, jako by se staly až při startu. Tu mezeru zmenší **cloudový sběrač** ([`cloud/README.md`](cloud/README.md)):
jednou denně stáhne výpisy portálů na GitHub Actions do soukromého repozitáře a appka je při dalším sběru přehraje
se skutečným časem (`scout.js`, `snapshot.js`, `snapshot-replay.js`). Vypnuté, dokud v `.env.local` není
`TRH_SNAPSHOT_REPO` (cesta k lokálnímu klonu repa se snímky).

### Spuštění bez blikajícího okna

Naplánovaná úloha s akcí `node <skript>` při každém běhu na vteřinu
bliknou černým oknem příkazové řádky — otravné hlavně u úlohy, co běží
každých 5 minut (viz "Telegram tlačítka" níž). Řešení: `scripts/run-hidden.vbs`
— spustí se přes `wscript.exe` místo přímo `node`, skript pak node spustí
v úplně skrytém okně (`objShell.Run ..., 0, True`):

```powershell
$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument '"C:\Users\roman\Documents\Hlídací pes\scripts\run-hidden.vbs" "trh-bytu\<skript>.js"'
```

**Past, na kterou appka narazila naostro:** `run-hidden.vbs` má v sobě
natvrdo cestu k repu, a "Hlídací pes" obsahuje české znaky — klasický
VBScript engine (cscript/wscript) čte `.vbs` soubor v ANSI kódové stránce,
ne UTF-8, takže "í" v cestě dokázal rozbít natolik, že `objShell.Run`
hlásil `Systém nemůže nalézt uvedený soubor` (kód 80070002), i když cesta
evidentně existovala. Oprava: použít KRÁTKOU (8.3) variantu cesty, ta je
vždy čistě ASCII:

```powershell
$fso = New-Object -ComObject Scripting.FileSystemObject
$fso.GetFolder("C:\Users\roman\Documents\Hlídací pes").ShortPath
# → C:\Users\roman\DOCUME~1\HLDACP~1
```

`run-hidden.vbs` tuhle krátkou cestu už má zapsanou — při přesunu repa
jinam (jiný PC, jiná složka) je potřeba vygenerovat ji znovu a soubor
upravit.

## Kde jsou data

- `data/trh-bytu.sqlite` — databáze (inzeráty, časová osa událostí, fotky).
- `data/photos/<zdroj>_<id>/` — stažené fotky, max. 10 na inzerát. Jen fotky
  samotného bytu: detail RealityMIX, iDNES i Bazoše má vedle galerie i fotku
  makléře, logo realitky a „podobné nabídky" (jiné byty), takže parsery v
  `detail/` berou jen galerii bytu (RealityMIX podle ID nabídky v cestě, iDNES
  jen `.b-gallery`, Bazoš podle ID inzerátu). Starší záznamy s cizími fotkami
  vyčistil `node trh-bytu/cleanup-foreign-photos.js` (bez `--apply` jen vypíše).
  **iDNES fotky jsou v plné velikosti** (cca 1333×1000, stovky kB): berou se z
  odkazů galerie pro lightbox, ne z miniatur (pár kB), a je jich víc než dřív
  (galerie má i fotky, které miniatury neukazovaly). Miniatury u inzerátů, které
  byly ještě v nabídce, nahradil `node trh-bytu/upgrade-idnes-photos.js` (maže
  miniatury až po úspěšném stažení všech plných fotek); u zmizelých inzerátů už
  plné adresy nejdou získat, zůstávají miniatury.
  **Videa v galerii iDNES se nestahují.** iDNES míchá mezi fotky videa
  (`…/thumbs/video/<id>.mp4`, desítky MB); dřív se uložila jako `1.jpg`, prohlížeč je v
  `<img>` nezobrazí, a byt tak zůstal bez miniatury (22. 10. 2026: 20 inzerátů, asi 700 MB;
  např. Dukelská v Hylvátech). `detail/idnes.js` je přeskakuje a `fetchImageBuffer` v
  `photos.js` navíc odmítne cokoli, co podle hlavičky odpovědi i prvních bajtů není
  jpeg/png/webp/gif/avif. Už uložené odstranil `node trh-bytu/cleanup-non-image-photos.js`
  (bez `--apply` jen vypíše; před smazáním zálohuje databázi, rozhoduje obsah souboru, ne
  přípona).
- `data/track.log` — log každého sběrného běhu.

Nic z `data/` se necommituje do gitu (viz `.gitignore`) — je to čistě
lokální evidence.

## Data zůstávají i po zmizení z nabídky

Appka nikdy nic nemaže. Když byt zmizí z nabídky (pravděpodobně prodáno/
rezervováno/staženo), zapíše se jen `status = "removed"` + datum — popis,
fotky, parametry a celá časová osa zůstávají v databázi navždy, přesně tak,
jak byly naposledy zaznamenané. V běžném kódu appky (`track.js`, `server.js`,
`db.js`) není jediný `DELETE` nad tabulkami `listings`/`photos`/`events`;
výjimkou jsou dva ručně spouštěné úklidové skripty: jednorázový úklid cizích fotek
(`cleanup-foreign-photos.js`, viz „Kde jsou data"), který maže jen fotky, o kterých
je jisté, že nejsou z galerie bytu, a `purge-outside-region.js` (viz „Nabídky mimo
sledovanou oblast").

## Nabídky mimo sledovanou oblast

RealityMIX u malého města (např. Letohradu) doplní výpis nabídkami odjinud — z
okresu (Králíky, Červená Voda) i z jiného kraje (Pardubice). Sdílený zdroj
(`sources/realitymix.js`, používá ho i hlídací pes) je nefiltruje, proto si appka
oblast hlídá sama (`region-guard.js`), ve dvou krocích:

1. **Adresa z výpisu (jen RealityMIX):** adresa, která nejmenuje žádnou sledovanou
   lokalitu (okres „okr. Ústí nad Orlicí“ ji jmenuje), se vyřadí ještě před
   stažením detailu. Do `track.log` se zapíše „mimo sledovanou oblast
   (přeskočeno): …“.
2. **Poloha z detailu (všechny portály):** nová nabídka, jejíž bod leží dál než
   okruh lokality + 8 km od **každého** středu, se nezaeviduje (Králíky ~19 km,
   Pardubice ~45 km). Zapíše se „mimo sledovanou oblast (N km od nejbližší
   lokality), přeskočeno“.

Nabídka bez adresy nebo bez (použitelné) polohy se nevylučuje — nejistota nesmí
schovat skutečnou nabídku. Sekce Náchod už obce filtruje přesně
(`region-sources.js`), její nabídky se hlídají stejně podle polohy.

**Úklid už uložených:** `node trh-bytu/purge-outside-region.js` jen vypíše, co by
smazal; `--apply` nejdřív zkopíruje databázi do `data/backup-purge-<čas>.sqlite` a
pak smaže nabídku, její události, fotky a události z katastru (jen když neběží
sběr). Smazat je potřeba **před** dalším sběrem — cizí nabídka, která by v databázi
zůstala, by se po vyfiltrování z výpisu tvářila jako „zmizela z nabídky“.

## Kdy appka řekne „zmizelo z nabídky"

Že se inzerát nenašel ve výpisu portálu, ještě neznamená, že zmizel — appka
to dřív brala jako jistotu a mýlila se ve třech případech:

- **Neúplný výpis (Sreality).** Sreality řadí výsledky podle poslední úpravy
  a má jich v okrese přes 100 po ~21 na stránku. Appka stahovala jen 1.
  stránku, takže inzerát, který novější úpravy vytlačily na 2. stránku, se
  tvářil jako zmizelý, i když byl pořád v nabídce (a navíc appka většinu
  Sreality bytů vůbec neevidovala). Teď se stahují **všechny stránky**
  (`fetchSrealityAllPages` v `sources/sreality.js`); pokud by některá
  stránka byla prázdná nebo chyběla, sběr u Sreality raději selže, než aby
  vyhodnotil zmizení z neúplného seznamu. Ostatní portály (iDNES,
  RealityMIX, Bazoš, Bezrealitky) mají v těchto lokalitách všechny výsledky
  na jedné stránce — ověřeno porovnáním s počtem výsledků, které portál uvádí.
- **Znovu vložený inzerát.** Portál (typicky Bazoš) dá při opětovném vložení
  inzerátu nové ID. Když se ve stejném běhu u téhož portálu objeví nový
  inzerát se stejnou dispozicí, plochou (±1 m²) a stejným začátkem popisu,
  appka je spojí (`replaced_by`) a do časové osy zapíše událost **„Inzerát
  znovu vložen pod novým ID"** i s případnou změnou ceny (např. `2 290 000 Kč
  → na vyžádání`) — místo falešného „zmizelo z nabídky". Obě ID pak tvoří
  jeden řádek. Při nejednoznačné shodě (víc kandidátů) appka nespojuje nic.
- **Přechodný výpadek.** Zmizení se potvrzuje až tím, že inzerát chybí ve
  **dvou po sobě jdoucích bězích** (`missed_since` v DB). Mezitím zůstává v
  nabídce; potvrzené zmizení se datuje od prvního nenalezení.

## Přesná adresa bytu (a jednotka) — zapsat, dokud je inzerát online

Adresa v appce je jen **přibližná** (odhad z inzerátu, často jen „Česká
Třebová"). Až inzerát zmizí, jde byt v katastru dohledat mnohem hůř než dokud
je online, proto si u každé nabídky zapiš přesnou adresu hned, jak ji zjistíš:

- **Detail bytu → 📍 Přesná adresa:** pole *Adresa* (ulice, č.p./č.o., obec) a
  *Jednotka* (číslo jednotky nebo bytu). *Uložit adresu* uloží obojí (prázdné
  uložení vymaže), *Adresa nedohledatelná* (dřív „neznámá“) znamená „nabídku jsem prošel a adresu se
  zjistit nepodařilo" — to je jiný stav než „ještě jsem se nekoukal".
- **Napovídání adresy.** Pole *Adresa* napovídá jako v e-shopu: po napsání začátku
  ulice (stačí i bez diakritiky, „smilov“ najde „Šmilovského“) se nabídnou ulice,
  části obce a obce v okolí sledovaných lokalit a po výběru rovnou **čísla
  popisná** („Truby 1737, Česká Třebová“). Šipky + Enter nebo klik vyberou, Esc
  zavře; nabídka nic neukládá. Zdroj je RÚIAN (úřední registr, stejný jako při
  ověření adresy při uložení), takže nabízené adresy existují. Rejstřík názvů se
  stáhne jednou (pár sekund při prvním startu, soubor `address-index.json` ve
  složce dat sekce) a po 30 dnech se obnoví; čísla se dotahují živě. Sekce Náchod
  nabízí jen Náchod a Nové Město n. M. Evidenční čísla (rekreační objekty) se
  nenabízejí. Když RÚIAN neodpovídá, pole je obyčejné, jen bez nabídky.
- **Přehled:** u každého bytu ve stavu V nabídce/Rezervováno je štítek
  **📍 doplnit adresu**, u vyplněného rovnou adresa, u nedohledatelné „adresa
  nedohledatelná". Filtr **📍 Bez adresy (N)** ukáže jen nabídky, které ještě
  nemáš prošlé (řazené od nejnovějších, takže nové jsou nahoře).
- **Družstevní byty přesnou adresu nepotřebují.** Družstevní byt se v katastru
  nepřevádí vkladem, takže ho nejde ověřit ani s přesnou adresou, a k odlišení
  bytu stačí lokalita z inzerátu („Popradská, Ústí nad Orlicí“, „Česká Třebová
  (centrum)“). Družstevní se pozná z vlastnictví (portál, slovo „družstevní“ v
  titulku či popisu, nebo ruční oprava v *Doplnit parametry*); má-li byt aspoň
  nějakou lokalitu, appka po něm adresu nechce: místo „📍 doplnit adresu“ je u
  něj jen tlumené **„družstevní · adresa netřeba“**, nepočítá se do filtru
  *Bez adresy* ani do úkolu „Doplnit přesnou adresu“ na Přehledu a Telegram po
  rezervaci o adresu nežádá (jen řekne, že družstevní byt nejde v katastru
  ověřit). Zapsat ji dál můžeš. Stav počítá `address-info.js`.
- **Kontrola v katastru** (níž) bere do řádku „Do katastru" tuhle adresu
  s jednotkou; bez ní jen přibližné místo a upozornění.
- Zapisuje se na byt jako celek (všechny portály, kde je). Je to samostatné
  pole vedle „Adresa / lokalita" z tabulky srovnání — to zůstává přibližným
  místem z inzerátu, které appka sama dohledává.

### Automatické určení adresy z polohy

Appka adresu zkouší určit sama, hned při prvním spatření inzerátu — ze stránky
zmizelého inzerátu souřadnice i adresa zmizí (ověřeno), takže pozdější
dohledání je mnohem těžší. Sbírá tři druhy důkazů (`geo-suggest.js`):

| Důkaz | Odkud | Důvěra |
|---|---|---|
| **Adresa od portálu** | Sreality: ulice + číslo popisné, **jen když prodejce zadal adresu** (`entityType: address`; „jen ulice / část obce / obec" Sreality řekne taky a číslo pak není). Bezrealitky: ulice, číslo jen občas | silný |
| **Text inzerátu** | „ulice Kubelkova 1759", „v ulici U Dvora 661, Letohrad" (jen s klíčovým slovem před ulicí; číslo před m², Kč, minutami nebo s desetinnou čárkou se nebere) | střední — sám je jen návrh, **potvrdí ho** stejná ulice od portálu, bod se stejným číslem, nebo **RÚIAN** (viz níž) |
| **Bod** | souřadnice z iDNES, RealityMIX, Bezrealitky, Sreality → nejbližší dům z OpenStreetMap, ověřený v RÚIAN | silný jen při splnění všech pojistek níž |

**Pojistky u bodu** (prodejce někdy zadá jen ulici — bod pak leží na silnici a
sdílí ho víc bytů): bod se bere, jen když (1) leží **uvnitř obrysu budovy podle
RÚIAN** (oficiální registr ČÚZK, `ruian.js`), (2) **žádný jiný byt nemá bod do 8 m**
(sdílený bod = ulice, nebo stejný dům, což z bodu nepoznáme — radši nic), (3)
ulice z bodu se **objevuje v inzerátu**, (4) číslo domu z mapy se **shoduje s
čísly popisnými té budovy v RÚIAN** a (5) dům **nemá víc čísel popisných**.
**Část obce bez ulic („Knapovec 6“).** Spousta bytů je v částech obce, které
nemají ulice — adresa je „část obce + číslo popisné“ (Knapovec 6, Říčky 91,
Kunčice 89). Sreality to pošle jako číslo popisné a část obce bez ulice. Appka
z toho složí adresu „Knapovec 6, Ústí nad Orlicí“ (v RÚIAN je „Knapovec 6, 56201
Ústí nad Orlicí“, část obce tam hraje roli ulice) a doplní ji sama, **když ji
RÚIAN potvrdí**. Bez potvrzení je to jen návrh („Použít návrh“): ve městě s
ulicemi by v takových datech chyběla ulice, ne část obce, a adresa by byla
nepřesná. Obec bez částí i ulic („Dolní Dobrouč 181“) RÚIAN zapisuje jako „č.p.
181, 56102 Dolní Dobrouč“ — i tenhle zápis appka zkouší. Číslo, které neodpovídá
budově v bodě z inzerátu, je pořád spor a nepřiřadí se nic. Bod, který míří na
dům s číslem, u kterého ale mapa nezná ulici, appka už nehlásí jako „míří na
ulici“ — důvod říká, že jde o část obce bez ulic.

**Text potvrzený RÚIAN.** Adresa z textu („v ulici U Dvora 661“) sama o sobě
byla jen návrh, který u zmizelého bytu nikdo nepotvrdil — a zmizelý byt bez
adresy se v katastru nedá hledat ani hlídat. Appka proto adresu z textu ověří
v RÚIAN (`ruianPendingTextAddresses` v `auto-address.js`, součást denního sběru
i tlačítka Aktualizovat teď): když tam adresní místo **s touhle ulicí a číslem
v téže obci** existuje, adresa se doplní sama jako **(auto)** s důvodem „adresa z
textu inzerátu existuje v RÚIAN“. Bez známé obce se nepotvrdí nic (RÚIAN by mohl
trefit stejnou ulici jinde), dvě různé adresy v textu pořád znamenají spor a
RÚIAN, který adresu nezná, nechá jen návrh. Ruční adresa se nepřepisuje.

Poslední bod je důležitý: panelový blok má často víc vchodů s vlastním číslem
(např. Jilemnického 295–299 je jeden dům) a bod ukáže dům, ne vchod — takový
byt z bodu dostane jen **návrh**, adresu doplní až další důkaz (číslo od
Sreality, text inzerátu). Když si zdroje odporují (jiné číslo domu, číslo od
Sreality neodpovídá budově v bodě), nepřiřadí se nic.

### Katastrální území a údaje o domě (RÚIAN)

V katastru se byt nehledá podle města, ale podle **katastrálního území (k.ú.) +
čísla popisného** — a k.ú. se od města často liší (U Stadionu v České Třebové
leží v k.ú. *Parník*, Dukelská v Ústí v k.ú. *Hylváty*). Appka ho proto k
bytu dohledá v RÚIAN (kód i název) spolu s údaji o domě: všechna čísla
popisná, počet podlaží a bytů. Bere se z adresy bytu, jinak z bodu v inzerátu.
Ukazuje se v detailu pod adresou a ve frontě **🏛️ Katastr** v řádku „Do
katastru". Adresu zapsanou ručně appka ověří v RÚIAN hned po uložení.

**Budova podle adresy se bere z adresního místa, ne z polohy.** Adresní místo v
RÚIAN samo ví, do kterého stavebního objektu patří; appka si budovu načte podle
jeho kódu. Dřív se hledala podle souřadnic adresního bodu, a ten často leží v
obrysu víc objektů najednou (sousední sekce, přístavba) — budova pak vyšla jako
„nejednoznačná“ a v detailu stálo „budova v bodě nenalezena“, ačkoli adresa byla
správně (reálně J. Drobného 1620, Česká Třebová). Obec se při hledání porovnává
bez PSČ („560 02 Česká Třebová“ i „56002 Česká Třebová“ je totéž). Starší záznamy
v mezipaměti, které budovu nenašly, se při příštím sběru zopakují samy
(`ADDRESS_LOOKUP_VERSION` v `ruian.js`).

**Novostavba před dokončením.** Adresa z webu developera („Lhotka 51, Česká
Třebová“, projekt Rezidence Na Rovině Lhotka) v RÚIAN často není: číslo popisné
a adresní místo se v registru objeví až po dokončení domu, a do té doby není ani
budova s jednotkami v katastru. Byt, který je **novostavba** (stav bytu
„Novostavba“ — z portálu „Novostavba“ / „Ve výstavbě“, nebo ručně) a jehož zapsanou
adresu RÚIAN nezná, appka označí **🏗️ novostavba · zatím nejde ověřit** (v
seznamu, v tabulce Srovnání i v detailu s vysvětlením) a chová se k němu jako k
družstevnímu: nehlídá ho v katastru a neskenuje (bod z inzerátu může ležet u
sousedního domu), po jeho zmizení patří mezi „Vyřízené — nejde ověřit“ a v
Telegramu se píše, že ho nejde ověřit. Adresu appka po tobě chce dál (jen u
družstevních ne), protože je potřeba, až dům v registru vznikne.

**Kontrola jednou za 3 měsíce.** Adresa, kterou RÚIAN neznal, se při sběru zkusí
znovu po 90 dnech (`RECHECK_UNKNOWN_DAYS` v `ruian.js`). Jakmile dům v registru je,
appka ho **tiše** doplní (jen řádek v `track.log`, žádná zpráva ani zvoneček) a byt
se sám zařadí tam, kam podle stavu patří: nabídka se prostě sleduje dál, zmizelý
nebo rezervovaný byt se začne hlídat v katastru jako každý jiný (plomba, cena).
Stav „zatím nejde ověřit“ se totiž nikam neukládá, počítá se z toho, co RÚIAN o
adrese zrovna ví.

- **Vysoká jistota** → adresa se doplní sama a v přehledu je u ní „(auto)", v
  detailu je vidět **důvod** (které zdroje se shodly). Střední jistota je jen
  **návrh** s tlačítkem „Použít návrh". Když se nepřiřadilo nic, detail řekne
  proč („bod sdílí další byt", „prodejce označil jen ulici"…).
- **Jednotku appka nikdy nedoplňuje** — není v inzerátech ani v registrech.
- Co zapsal uživatel (adresa, „neznámá"), automat nikdy nepřepíše. Adresu, kterou
  doplnil sám, při každém běhu přepočítává a když přestane být jistá (např.
  bod začal sdílet další byt), **odvolá**. Smazáš-li automatickou adresu,
  nevrátí se; tlačítko **🔄 Zkusit znovu automaticky** automat znovu zapne.
- Dva byty ve stejném domě (stejné číslo popisné od Sreality) dostanou oba tu
  adresu — to je správně. Pojistka „sdílený bod" se týká jen adresy odvozené z
  bodu.
- Geokodér je veřejná služba OpenStreetMap: max. 1 dotaz/s, výsledek se ukládá
  (`geocode_cache`), posílají se jen souřadnice veřejných inzerátů. Starší
  nabídky, které jsou ještě online, doplní `node trh-bytu/backfill-geo.js`
  (vypíše přehled — co se přiřadilo, co ne a proč). U **už zmizelých** inzerátů
  souřadnice nejsou a doplnit se nedají.

## Kontrola v katastru — jestli se zmizelý byt prodal (`/kontrola`)

Po zmizení inzerátu portál o prodeji nic neřekne (Sreality vrací 404, RealityMIX
a Bazoš přesměrují na výpis, iDNES napíše jen „nabídka již není aktivní" a
štítek „prodáno" zmizí spolu s ní), takže jediná jistota je katastr. Stránka
**🏛️ Katastr** ho nenahrazuje, jen práci kolem něj zkrátí:

- **Údaje o prodeji jsou jedny, ať je zadáš kdekoli** (`sale-record.js`, testy
  `sale-record.test.js`). Fronta Katastr, detail bytu (sekce **🏛️ Prodej a
  katastr**), tabulka srovnání i Telegram zapisují přes jeden kód do týchž sloupců a
  vždy na všechny nabídky jednoho bytu, takže se nic nerozejde:

  | Údaj | Zadáš v | Vidíš v |
  |---|---|---|
  | prodáno / neprodáno | Katastr (tlačítka), detail (vyplývá z níž), Telegram „Prodáno“ | štítek v přehledu a tabulce, detail, statistiky, Katastr |
  | vklad podán (datum) | Katastr, detail; automaticky z API katastru | Katastr, detail, souhrn na Telegramu |
  | LV | Katastr, detail | Katastr, detail, Telegram |
  | jednotka | detail („Přesná adresa“), Katastr (pole „jednotka“, „To je ten byt“); odhad appky z API je zvlášť | všude |
  | kupní cena, datum prodeje | Katastr, detail, tabulka (Víc sloupců) | statistiky (ceny/m² prodaných bytů), Katastr (Vyřízené), detail, tabulka |

  **Pravidlo, které to drží pohromadě:** cena, datum prodeje i podaný vklad
  znamenají, že je byt **prodaný** — zapíše se i verdikt (dřív cena zadaná v detailu
  nechala byt „zmizelý“ ve frontě a mimo „Prodáno“ ve statistikách). Prázdné pole v
  detailu údaj smaže, ve frontě Katastr se prázdné pole ignoruje (nic nemaže).
  **Vrátit mezi nerozhodnuté** smaže verdikt, vklad, kontrolu **i cenu a datum
  prodeje** (cena by jinak byt hned zase označila za prodaný; tlačítko se na to
  zeptá); LV a jednotka zůstávají, ty patří bytu. Formuláře ve frontě Katastr jsou
  předvyplněné tím, co už je zapsané jinde. Při startu se jednorázově dopočítá
  verdikt u starších záznamů, které mají cenu, datum nebo vklad, ale verdikt ne.
- **Podklady k ověření ceny** (`kn-packet.js`, testy `kn-packet.test.js`; v kartě bytu ve frontě i v sekci
  **🏛️ Prodej a katastr** v detailu bytu po prodeji či zmizení). Katastr cenu přes API nedává, takže ji
  zapisuješ ručně — appka ti jen připraví, ať to je rychlé:
  - **Odkaz rovnou na jednotku** („Otevřít jednotku v katastru ↗“), když je číslo jednotky známé a v domě
    existuje, jinak **na dům** (`ZobrazObjekt.aspx?typ=Jednotka|Budova&id=…` na nahlizenidokn.cuzk.cz;
    id vrací API katastru při skenu domu). Bez skenu jen obecný odkaz do katastru. Vlastníka a další údaje katastr
    ukáže až po vyřešení CAPTCHA — to appka nedělá a dělat nebude. Zapsaná jednotka, která v domě podle
    katastru neexistuje, se označí varováním.
  - **„Zkopírovat údaje“**: k.ú., číslo domu / jednotka, LV a parametry bytu jedním řádkem do schránky (totéž
    jako řádek „Do katastru“).
  - **Kdy cenu hledat:** po konci plomby, nebo když od podání vkladu uplynulo víc než ~měsíc (rozhodnutí o
    vkladu), je cena „už dohledatelná“ (✅); dřív „zatím nehledej, dohledatelná bude od …“ (⏳).
  - **Co je ve hře:** kolik se bytu teď počítá do statistik (poslední cena −X %, s rozpětím) a že ho ověřená cena
    nahradí. U bytu s ověřenou cenou se nezobrazuje.
  - **Původní inzeráty** (odkazy na všechny portály bytu) — k porovnání adresy, patra a popisu.
  - Nahoře na stránce je **ukazatel postupu**: kolik ověřených cen appka má z 10 potřebných pro odvození slevy
    ze skutečných dat (viz „Rozpětí odhadu a odvozená sleva“).
- **Rozvrh kontrol** (nahoře na stránce, štítek **🔎 kandidát prodeje** v
  přehledu u bytů, které jsou právě k vyřízení): po rezervaci trvá, než se prodej
  v katastru vůbec ukáže — kupec s hotovostí podá návrh na vklad za 1–3 týdny,
  kupec s hypotékou za 6–12 týdnů (schválení úvěru, podpis kupní smlouvy). Pevná
  připomínka „po 21 dnech a pak každé 3 týdny“ proto chodila u hypotéky zbytečně
  a u hotovosti pozdě. Appka teď plánuje **kontrolní body** podle dnů od
  rezervace (`kn-schedule.js`, čistá logika s testy `kn-schedule.test.js`):
  - **Hotovostní kupec:** 14. a 28. den od rezervace.
  - **Hypotéka:** od 45. do 100. dne jednou týdně, potom 130., 160. a 190. den;
    kdo se nezjistí ani pak, přesune se do „Nezjištěno“.
  - **Inzerát zmizel:** kontrola 3 a 10 dní po zmizení (inzerát se stahuje často
    kolem podpisu smlouvy, takže plomba bývá dny až týdny po něm).
  - **Vklad podán (plomba v katastru):** prodej je potvrzený, zbývá cena. Ta jde
    zjistit až po rozhodnutí o vkladu (ochranná lhůta, rozhodnutí většinou do
    měsíce), proto první kontrola ceny **25. den po podání**, pak týdně do 90. dne.
  Byt je „k vyřízení“, když existuje kontrolní bod v minulosti, po kterém ještě
  nebyla kontrola. *Zatím nic* proto byt odsune **až k dalšímu bodu**, ne o pevný
  počet dní, a vynechaný běh nic nestlačí. Sekce **Zkontrolovat teď** ukazuje jen
  byty k vyřízení; ostatní jsou sbalené v „Čeká na další kontrolu“ (s datem další
  kontroly). Pod rozvrhem je nenápadně vidět **medián z tvých dat** (dny od
  rezervace k podání vkladu), ať jde konstanty časem doladit.
  Karta bytu má řádek „Do katastru“ (adresa, k.ú., dům, jednotka) a pole
  **LV č.** (nepovinné — příště pak stačí k.ú. + LV, bez dohledávání podle
  adresy). Rezervované byty **bez adresy** jsou zvlášť jako připomínka „doplň
  adresu, dokud je inzerát online“ — bez adresy je v katastru nejde najít.
- **Telegram souhrn:** místo jedné zprávy na byt chodí **jedna souhrnná zpráva**
  „🏛️ Kontrola v katastru (N)“ ve chvíli, kdy nějakému bytu s přesnou adresou
  nastal kontrolní bod (adresa, jednotka, LV, k.ú., důvod „14. den od
  rezervace…“). Každý bod se ohlásí jen jednou (sloupec `kn_digest_cp`), takže
  zpráva nechodí při každém běhu; v jedné zprávě je max. 8 bytů, zbytek příště.
  Výsledek se zapisuje v appce (tlačítka ve zprávě nejsou); selhání Telegramu
  body neoznačí a zkusí se další běh.
- **Plomby z bezplatného API katastru** (`kn-api.js`, `kn-plomba.js`,
  `kn-scan.js`; testy `kn-api.test.js`, `kn-plomba.test.js`, `kn-scan.test.js`):
  po každém sběru (`track.js`) appka projde domy rezervovaných bytů s přesnou
  adresou a zjistí, které jednotky mají **plombu** (podaný návrh na vklad). Z řízení
  čte přesné **datum podání** a stav. Cenu API nedává — ta zůstává na tobě (výpis
  z katastru za 50 Kč, nebo ručně).
  - **Klíč** `KN_API_KEY=…` patří do `.env.local` v kořeni repa (stejný soubor
    jako Telegram; jedna řádka, bez uvozovek, nikdy do gitu ani do chatu).
    Bez klíče se tahle část přeskočí. Klíč má **omezenou platnost** (aktuální
    vyprší 12. 4. 2027 — vygeneruj nový v portálu `api-kn.cuzk.gov.cz`).
  - **Limit volání** je 500 za období (den) a plomby jsou vidět jen u jednotky, ne u
    domu: sken domu stojí 1 + počet bytů volání (22 bytů ≈ 23), dům s jednotkou
    bytu zapsanou nebo odhadnutou 1–3. Proto se **dávkuje**: dům se znovu prochází
    nejdřív po **5 dnech** a denně se vezme nejvýš pětina domů, nejstarší první
    (`CYCLE_DAYS`, `selectBuildingsToScan`). Plomba trvá týdny (řízení o vkladu),
    takže ji pětidenní cyklus nepropásne, jen oznámí o pár dní později. Nový byt
    se zkontroluje hned: při dalším sběru, nebo **ihned po uložení adresy v appce**
    (server k tomu načte `KN_API_KEY` z `.env.local`; ať byt s právě doplněnou
    adresou nevisí v „Zkontrolovat teď“ do dalšího sběru). Garáže a nebytové
    prostory se při dalších skenech přeskakují. Navíc je tvrdý strop 350 volání
    denně (100 zůstává v rezervě) a dům, na který by rozpočet nestačil celý, se
    neskenuje — neúplný sken by prohlásil nezkontrolované jednotky za čisté. Když
    rozpočet nestačí na všechny domy, track.log to napíše („nejstarší kontrola domu
    je N dní stará“). Limit klíče sdílí i sekce Náchod; ta má až druhou přednost
    (viz „Přednost Ústí u katastru“ níže).
  - **Jednotka bytu zapsaná** (v detailu bytu jako `č.p./číslo`, např. `412/12`):
    plomba po rezervaci na ní je silný důkaz → appka sama zapíše „Vklad podán“
    s datem z řízení (i LV), pošle zprávu na Telegram a byt přejde do fáze ceny
    (první kontrola ceny 25. den po podání).
  - **Cena po podání vkladu a konec plomby.** Kupní cenu jde v katastru zjistit až
    po rozhodnutí o vkladu, tedy po konci plomby. Byt s podaným vkladem proto
    zůstává v Katastru v evidenci (skupina „Čeká na další kontrolu“, rozbalená) i
    **během** plomby a připomene se podle kalendáře (25., 32., 39. den po podání…).
    U karty (i v detailu bytu) je pole **konec plomby**: zadáš datum, které vidíš v
    katastru — i budoucí — a cena se pak připomene **až od něj** („Plomba skončila
    D. M. — zjisti kupní cenu“); dřívější připomínky se do té doby odloží. Zadání
    nebo změna konce plomby ruší dřívější „Zatím nic“. Když plomba na známé
    jednotce zmizí a API to zachytí, cena je k vyřízení hned i bez zadaného data. Po
    zjištění ceny je byt „Prodáno“ s ověřenou cenou (tu pak statistiky použijí).
    **Prodej na hypotéku** má na jednotce dvě řízení o vkladu — převod vlastnictví a
    zástavu. API katastru je neodliší (řízení nenese, co se zapisuje; ověřeno ve
    specifikaci API KN) a kupní cenu nese jen převod. Signál z API proto platí, až
    když na jednotce **neběží žádné** řízení podané po rezervaci; skončí-li jen jedno,
    karta i zvoneček napíšou, že další ještě běží (skončit mohla zástava).
  - **Jednotka neznámá → shoda na úrovni domu.** V malé lokalitě se v domě za pár
    týdnů neprodávají dva byty, proto se plomba spojí s bytem **sama**, když je
    jasno: dům má právě **jeden** sledovaný byt (rezervovaný nebo zmizelý) bez
    jednotky a vkladu a právě **jednu** volnou jednotku s plombou po rezervaci
    (`matchFilings`). Zapíše se „Vklad podán“ a odhadnutá jednotka (`kn_auto_unit`,
    ruční `unit_number` to nikdy není), zpráva na Telegramu i karta to označí
    jako **odhad**. Nespojí se, když v domě jiný sledovaný byt čeká na plombu taky,
    když plomby jsou dvě, když jiný byt v domě má vklad zapsaný bez jednotky, nebo
    když uživatel odhad už jednou zrušil, nebo když má dům víc než **30 bytů**
    (`AUTO_LINK_MAX_FLATS`; garáže se nepočítají) — ve velkém domě se za pár týdnů
    běžně prodá i jiný byt, takže plomba bez potvrzení k bytu nepatří. V těch
    případech karta ukáže **nápovědu**
    (č., LV, podíl na společných částech, datum podání, stav) s tlačítkem **To je
    ten byt**, které zapíše jednotku, vklad i LV.
  - **Zmizelé byty bez rezervace** (Sreality rezervaci vůbec neukazuje a inzerát se
    mohl stáhnout dřív, než ji někdo zapsal) hlídá API taky. Místo začátku
    rezervace se bere **zmizení inzerátu** (plomba podaná do 14 dní před ním se
    ještě počítá) a hlídá se **120 dní** po něm (`UNRESERVED_HORIZON_DAYS`,
    `unreservedTrack`). Podmínka je stejná jako jinde: přesná adresa a dům v ISKN —
    zmizelý byt bez adresy se zkontrolovat nedá, dokud se adresa nedoplní (ukládání
    adresy pak dům prohledá hned). Pravidla jsou taky stejná: ve domě do 30 bytů a
    s jedinou volnou plombou se přiřadí sama, jinak je byt v seznamu **nahoře** s
    nápovědou a tlačítkem „To je ten byt“; kde API nic nenašlo, leží byt ve sbalené
    skupině „Zmizelé byty, které hlídá API katastru“. Po potvrzení (nebo
    automatickém přiřazení) je byt „Prodáno — vklad podán“ a jde do fáze ceny jako
    rezervovaný, s časovou osou „Bez rezervace · inzerát zmizel …“.
  - **Ruční kontrola se tam, kde hlídá API, nepřipomíná.** Pokud se dům
    prochází a sken je čerstvý (do 8 dnů), nemá smysl chodit do katastru
    „zkontrolovat, jestli je podaný vklad“ — appka už ví, že není. Takový byt
    nepatří do „Zkontrolovat teď“ ani do Telegram souhrnu a leží ve sbalené
    skupině **Hlídá appka přes API katastru**. Ozve se jen když najde plombu,
    kterou nedokázala jednoznačně přiřadit („V domě je podaný vklad — potvrď,
    jestli je to tenhle byt“; „Zatím nic“ to odloží do příchodu novější plomby).
  - **„Rozhodnu až po vkladu“** — když jsou v domě dvě plomby (nebo víc) a který
    byt je ten tvůj, poznáš až z kupní ceny na LV po rozhodnutí o vkladu. Tlačítko
    úkol odloží (`kn_confirm_wait`, čas odložení): byt leží mezi hlídanými („potvrzení
    plomby odloženo do konce vkladu v domě“) a nepřipomíná se, ani když v domě
    přibude další plomba. Jakmile sken uvidí, že některé řízení v domě **po
    odložení** skončilo, úkol se vrátí („Řízení o vkladu v domě skončilo — podle
    kupní ceny na LV potvrď, která jednotka je tenhle byt“). Skončené řízení má
    v bloku plomb vlastní řádek s **To je ten byt** (zapíše jednotku, vklad podán,
    LV i konec plomby — cenu pak jde zadat hned). Když to pořád nejde poznat, odlož
    znovu: počká se na konec dalšího řízení. Se zapsanou jednotkou odložení
    neplatí (plombu na ní appka sleduje sama); „Vrátit mezi nerozhodnuté“ ho smaže.
  - **„Nebyl to prodej“** (fáze ceny) — řízení, podle kterého je u bytu „vklad podán“,
    skončilo, ale kupní cena v katastru není: nejspíš to byla zástava, darování nebo
    něco jiného než prodej. API katastru předmět řízení neříká (vrací jen úkony —
    plombování, povolení a provedení vkladu), takže to rozhodne uživatel. Zruší se
    prodej, vklad i konec plomby; bez ručně zapsané jednotky i jednotka a LV, které
    appka podle řízení odhadla (ruční jednotka zůstane a hlídá se dál). Kontrola se
    zapíše jako provedená a byt se vrátí mezi čekající na vklad. Dům bez jednotky se
    hned znovu projde celý (`selectBuildingsToScan`, do té doby se hlídala jen
    odhadnutá jednotka) a úkol se vrátí, až v domě skončí další řízení — jako
    u „Rozhodnu až po vkladu“, protože který byt to je, se pozná z kupní ceny na LV.
    Odhad jednotky zůstává zapnutý. Byt prodaný podle portálu tlačítko nemá. Případ:
    12/2026, Trávník 1906 (Česká Třebová) a V Aleji 744 (Letohrad) — řízení skončila
    provedením vkladu, cena v katastru žádná.
    Rozvrh dnů od rezervace platí dál jen tam, kam API nedosáhne: dům bez skenu
    (bez klíče, nový, rozpočet nestačil), starší sken, byt bez přesné adresy.
    Po půl roce bez plomby byt skončí jako „nezjištěno“ jako dřív. Fáze ceny se
    nemění: cena se hledá až po podání vkladu.
  - **Vrácení:** „Zrušit vklad podán“ u odhadnutého vkladu smaže odhad a tomuhle
    bytu už se nic automaticky nepřiřadí (`kn_auto_off`). Vklad podán před
    rezervací (s rezervou 14 dní) se nepočítá.
  - Když plomba z minula zmizela, řízení skončilo (vklad proveden, nebo
    zamítnut) — karta to napíše i se stavem řízení („zjisti cenu“); u bytu bez
    zapsané jednotky s tlačítkem „To je ten byt“.
  - **Družstevní byty** v katastru žádný vklad nemají (převádí se členský
    podíl), API u nich nic nenajde: dům Křib 1807 je družstevní a API u něj nevrací
    žádné jednotky. Karta to napíše („Dům nemá v katastru vymezené jednotky“);
    cena ani prodej se tu ověřit nedají. Takový byt proto **jde rovnou do
    „Vyřízených“** jako „Nejde ověřit v katastru“ (s důvodem a datem zmizení) a
    nikde se nehlídá ani nepřipomíná. Týká se to bytů, které jsou družstevní podle
    portálu (nebo ručně opraveného vlastnictví), i bytů v domě, který API nezná s
    jednotkami; platí pro rezervované i zmizelé, s rezervací i bez ní. Dům bez
    jednotek se přestane prohledávat (znovu jen jednou za 60 dní,
    `NO_UNITS_RECHECK_DAYS`), ať se nepálí volání zbytečně. Stav se nemění, když
    uživatel byt ručně označí jako prodaný (vklad podán / cena) — pak platí jeho
    údaj. Portálem prodaný družstevní byt je vyřízený s poslední cenou −10 %
    (viz výš).
  - **Neověřitelný byt se nezahazuje — jde o aspoň částečně prodaný byt.** Hlavní
    účel appky je přehled o prodaných a téměř jistě prodaných bytech, takže i byt,
    který v katastru nejde ověřit, má cenu a počítá se (`isAlmostSold`,
    `statsSalePrice` v `sale-record.js`): **poslední cena −10 %**, označená „nejde
    ověřit“. Ve „Vyřízených“ řádek říká, kolik se ve statistikách počítá, a má
    formulář **Znám skutečnou cenu** — zadáš-li ji (od makléře, z družstva…), byt je
    „Prodáno“ s ověřenou cenou a koeficient se přestane používat. Stejně se dá cena
    zadat v detailu bytu.
  - **Statistiky: „Prodané a téměř jistě prodané byty“** (bez ohledu na stav
    bytu, po městech a dispozicích): prodané (z katastru, nebo podle portálu), **po
    rezervaci zmizelé** (téměř jistý prodej) a **zatím jen rezervované** (kupec už
    je, ale rezervace může padnout; pak byt z přehledu sám zmizí). U každého bytu je
    vidět, na čem prodej stojí („prodáno“ / „zmizelo po rezervaci“ /
    „rezervováno“) a odkud je cena („ověřeno“ / „nejde ověřit — poslední cena −10 %“ /
    „čeká na ověření v katastru — poslední cena −10 %“; neověřená cena se tedy
    počítá −10 % vždy, dokud ji neověříš — skutečná cena pak odhad nahradí).
    Zmizelý byt **bez** rezervace sem nepatří
    (je to jen možný prodej), byt bez ceny v inzerátu („cena na vyžádání“) taky ne,
    dokud nezadáš skutečnou, a ručně skrytý byt (křížek) se nepočítá nikdy. Starší
    sekce „Ceny po rekonstrukci“ zůstává, jen užší.
  - Výsledky skenu leží v tabulce `kn_scans` (jeden řádek na dům).
- **Možný prodej:** byt, který byl těsně před zmizením **rezervovaný** a do
  nabídky se nevrátil, má v přehledu štítek **Možný prodej** (a ve filtru „Čeká na ověření“) místo obyčejného „Zmizelo z nabídky" — po rezervaci se inzerát
  typicky stahuje, takže poslední známá informace je „rezervováno". Vrátí-li se
  inzerát do nabídky, byt je zase „V nabídce" a štítek zmizí sám; zadáš-li
  výsledek z katastru, štítek nahradí „Prodáno" / „Staženo (neprodáno)". Filtr
  „Zmizelo z nabídky" dál ukazuje všechny zmizelé včetně možných prodejů.
  Když se byt **30 dní** (`PROBABLE_SALE_AFTER_DAYS` v `sale-triage.js`) nevrátil,
  štítek se změní na **Pravděpodobně prodáno** (oba jsou ve filtru „Čeká na ověření“).
  Verdikt dál dává jen katastr.
- **Rychlý přehled prodaných bytů: dva filtry ve stránce Byty i v tabulce
  srovnání.**
  - **Prodáno** je přísné: jen byty s **potvrzenou cenou** — cena z katastru
    (nebo zadaná ručně) a družstevní byty, které se v katastru ověřit nedají a
    portál je označil za prodané (platí poslední cena, ve statistice −10 %).
  - **Čeká na ověření** je všechno ostatní, co má šanci být prodané: byty
    zmizelé po rezervaci („Možný prodej“ / „Pravděpodobně prodáno“) a byty
    prodané podle portálu nebo s podaným vkladem, kterým zatím chybí potvrzená
    cena. Jakmile cenu potvrdíš (z katastru, nebo ručně v detailu / ve frontě
    Katastr / ve statistikách), byt do filtru **Prodáno** **přeskočí sám**.
  - Každý řádek má údaj **💰 cena prodeje**: ověřená („2 850 000 Kč (ověřeno)“),
    nebo odhad („~3 420 000 Kč (odhad −10 %, čeká na ověření)“ / „nejde
    ověřit“), k tomu stav vkladu („vklad podán …“, „plomba do …“). V tabulce je
    sloupec **Cena prodeje** (u filtrů Prodáno a Čeká na ověření rovnou vidět,
    jinak za „Víc sloupců“). Je to tentýž soubor bytů a stejné ceny jako ve
    statistikách („Prodané a téměř jistě prodané byty“), jen bez bytů, které
    jsou zatím jen rezervované (ty mají vlastní filtr „Rezervováno“).
  - **Byt nezapadne, ani když řízení na katastru trvá měsíce.** Po podání
    vkladu se na cenu ptá plán kontrol (25.–90. den) a pak **dál každých 30 dní
    (`PRICE_TAIL_DAYS`), dokud cenu nezjistíš** — fáze ceny nikdy neskončí jako
    „Nezjištěno“. Dům se hlídá přes API katastru ještě 400 dní
    (`SCAN_HORIZON_DAYS`) i po konci kalendářních kontrol, takže se plomba a
    vklad zachytí i s velkým zpožděním. Do té doby je byt vidět ve filtru
    „Čeká na ověření“ (a ve frontě Katastr, i ve skupině „Nezjištěno“).
- **Telegram upozornění na zmizení:** když rezervovaný byt zmizí ze **všech**
  portálů, ve stejném běhu přijde zpráva „Zmizel z nabídky po rezervaci — možný
  prodej" s adresou (nebo upozorněním, že chybí), k.ú. a obdobím „rezervováno od
  → zmizelo". Poslední řádek zprávy říká, co dál, podle toho, jestli byt umí
  hlídat API katastru: **hlídá se** (dům má sken) → „Plomby v domě hlídá appka
  sama a ozve se; byt je v Katastr → Hlídá appka přes API katastru“; **dům se
  prohledá při tomhle sběru** (nový dům); **nejde ověřit** (družstevní byt, dům
  bez jednotek) → appka nic nehlídá; **bez přesné adresy** → „doplň ji v detailu,
  appka pak dům prohledá hned“. Zmizení bytu navíc dům **přeskenuje hned** (ne až
  za 5 dní): vklad se čeká právě teď. Zpráva přichází, až byt zmizí ze všech
  portálů, takže může přijít o pár dní později než zmizení prvního inzerátu. Jednou na zmizení
  (`possible_sale_notified_at`); vrátí-li se byt do nabídky a znovu zmizí, přijde
  nové upozornění. Byty, které zmizely před zavedením upozornění, se
  neupozorňují zpětně, a byt s verdiktem z katastru taky ne. Neodešle-li se
  zpráva (výpadek Telegramu), zkusí se další běh.
- **Fronta zmizelých** = zmizelé byty bez verdiktu. U každého je řádek „Do katastru:"
  (adresa, dispozice, plocha, podlaží — z toho se byt v katastru dohledá) a
  „Rezervováno od … → zmizelo …" (nebo jen datum zmizení), ať je jasné, v jakém
  období převod hledat.
- **Odhad pravděpodobnosti prodeje** řadí frontu, nic netvrdí
  (`sale-triage.js`, každý bod má viditelný důvod): byl rezervovaný (+3),
  zmizel z víc portálů najednou (+1), před zmizením zlevnil (+1); proti mluví,
  že se po zmizení už jednou vrátil (−2) nebo visel jen pár dní (−1).
- **Tlačítka u rezervovaného bytu:** *Vklad podán* (den podání, výchozí dnes,
  nesmí být v budoucnu; byt je pak „Prodáno“ a plánuje se kontrola ceny),
  *Cena zjištěna* (kupní cena a datum prodeje z katastru → uloží se jako
  „Ověřená cena“ a „Datum prodeje“ a cena se započítá do statistik; prázdné pole
  nikdy nepřepíše dřív zapsanou hodnotu), *Zatím nic* (odsune k dalšímu
  kontrolnímu bodu), *Neprodáno* (byt je „Staženo (neprodáno)“ a ze statistik
  cen prodejů se vyřadí), *Nebyl to prodej* (ve fázi ceny, i v detailu bytu; viz výš)
  a *Vrátit do fronty* u
  vyřízených. U zmizelých bytů **bez** rezervace jsou *Prodáno* / *Neprodáno* /
  *Zatím nic* jako dřív. Výsledek se zapisuje na všechny portály, kde byt je.
- „Neprodáno" platí jen do dalšího zmizení: když se byt po kontrole vrátí do
  nabídky a znovu zmizí, spadne do fronty znovu.
- „Prodáno" z Telegram připomínky se bere jako stejný verdikt (byt je pak
  „Prodáno"). Prodej označený z katastru nemá cenu, dokud ji nezadáš — na
  rozdíl od iDNES „prodáno", kde je poslední cena inzerátu prodejní.

## Vlastní poznámky u bytu

V detailu bytu (`/byt/<id>`) jde doplnit **ověřenou prodejní cenu, datum
prodeje a volnou poznámku** — až si sám dohledáš skutečnou cenu (např. v
katastru nemovitostí), zapiš si ji tam. Appka sama žádná data z katastru
nestahuje.

## Sloučení stejné nemovitosti napříč portály

**Inzeráty bez ceny** (RK ji nezveřejní — "Cena na vyžádání", "Dohodou";
reálný případ: byt 3+1 na Křibu je na Sreality, iDNES, Bazoši i RealityMIX a
u žádného ceny není) se neslučují podle ceny, ale **podle textu**: stejná
dispozice, plocha (±1 m²) a shodný úsek popisu (porovnává se úsek z
vnitřku popisu, protože iDNES předsazuje titulek). Text se porovnává **bez
interpunkce** (portály liší jen tečku × vykřičník) a u RealityMIX se bere z
`geo_json.text`, kam se jeho popis ukládá. Jen když se z textu rozhodnout
nedá (žádný nebo příliš krátký), spojí se přes **přesnou shodu adresy včetně
ulice** (na pořadí částí nezáleží, „ul.“ nic neznamená a přesná adresa se bere
bez čísla domu: „Žamberk, ul. Dukelská“ = „Dukelská 970, Žamberk“) — jen město
nestačí. Porovnávají se jen inzeráty z různých portálů a jen dvojice, kde aspoň
jeden cenu nemá, nebo mají stejnou — **i dřívější** (viz níž); dva inzeráty,
jejichž ceny se nikdy neshodovaly, jsou vždy dva byty.

**Inzerát bez výměry** (Bazoš ji často neuvádí) se porovnává taky: spojí ho
shoda textu, nebo stejná dispozice, stejná cena a stejná ulice téhož města.
Dřív bez výměry zůstával vždycky sám (Žamberk, Dukelská 970, 12/2026: cena,
ulice, město i text seděly).

**Zlevněný a znovu vložený byt.** Realitka byt zlevní a vloží znovu pod novým
ID; staré nabídky mají starou cenu a appka z nich dělala druhý, „zmizelý“ byt.
Každá nabídka proto nese **historii cen** (`listings.price_history`, JSON pole —
vznik, změny ceny, prodej; udržuje ho trigger nad `events` v `db.js`, pro stará
data se doplnil při migraci) a „stejná cena“ znamená, že obě nabídky **někdy**
měly stejnou cenu (`samePrice` / `pricesCompatible` v `group.js`). Při zavedení
to spojilo 9 bytů v Ústí a 3 v Náchodě — samé zlevněné a znovu vložené byty
(Dukelská 970 Žamberk, Lhotka 195, Knapovec 6, Říčky 91, Pražská 1527, Růžová
1963, Kostelecká 1828…).

**Různá města se nespojí nikdy** (`differentCities`): když přesná adresa jedné
nabídky uvádí město, které adresa druhé vůbec nezmiňuje (bez okresního dovětku),
nespojí je ani shoda dispozice, ceny a výměry. Dřív automatika podle ceny a
výměry přidala k Žamberku byt z Mazánkovy v Ústí (3+1 za 3 590 000 Kč, 72 a
73 m²). Bez přesné adresy se nerozhoduje. Testy `group-price-history.test.js`.

**Stejná cena, ale jiná výměra.** Portály uvádějí u téhož bytu různou plochu
(RealityMIX počítá se sklepem: 58 m² místo 52 m², 54 místo 36 m²). Takový
inzerát se spojí, když text sedí a plocha druhého inzerátu se v něm zmiňuje
("…52 m²…"). Jako hlavní záznam se pak bere důvěryhodnější portál (Sreality,
iDNES), takže se zobrazí jeho výměra; fotky se sloučí ze všech inzerátů.

**Jiná dispozice v polích portálu.** RK občas vyplní u téhož bytu na jednom portálu pole špatně (Letohrad, Podměstí
219, 11/2026: iDNES má 5+kk a 279 m², text stejný jako na ostatních portálech říká "byt 5+1, 133 m²"). Když text
inzerátu zmiňuje jedinou dispozici a tu z pole vůbec ne, platí pro porovnání i dispozice z textu (`textDisposition`
v `group.js`, testy `group-text-disposition.test.js`). Rozhoduje pak jen shoda textů, shoda adresy nestačí; text,
který zmiňuje i dispozici z pole nebo víc různých dispozic (developerský text pro víc bytů), nic neopravuje. Při
zavedení to v reálných datech spojilo tři byty, všechny skutečně tytéž: Podměstí, Dukelská 319/320 (RK byt po padlé
rezervaci vložila znovu jako 2+kk, text dál říká 2+1) a Černčická 219 v Novém Městě (pole 3+1, text 3+kk).

### Ruční sloučení a rozdělení (`/slouceni`)

Automatika se občas plete (RealityMIX se sklepem má jinou výměru; dva různé byty se stejným textem), a
heuristiku nejde doladit pro každý případ. Proto má uživatel **poslední slovo**:

- **Oddělit** — u každé nabídky bytu (v detailu, sekce 🔗 *Sloučení nabídek*, i na stránce Sloučení). Nabídka zůstane
  jako samostatný byt a už se k ničemu automaticky nepřipojí; ostatní nabídky bytu se nedotkne.
- **Sloučit s jiným bytem** — výběr z bytů téže dispozice; byty ve stejném domě (přesná adresa) se nabízejí vždy, i
  s jinou dispozicí — portál ji může mít špatně. Pořadí podle toho, co s bytem sdílejí: dům, ulice téhož města, cena
  (i dřívější), pak nejbližší výměra (dřív rozhodovala hlavně výměra a nabídka bez výměry skončila za limitem 30
  položek, takže nešla sloučit ani ručně). Obě nabídky jsou pak jeden byt.
- **Ano, týž byt** — potvrzení sloučeného bytu tak, jak je; byt se zamkne a přestane se připomínat.
- **Vrátit na automatiku** — ruční zásah se zruší a nabídky se znovu seskupí podle cen, výměr a textu.

Technicky je to sloupec `listings.manual_group` (token; `group.js`, `manual-groups.js`, testy `group-manual.test.js`).
Ruční zásah vždy vyhrává nad automatikou, ale dvěma způsoby:

- **Sloučený byt** (token mají 2+ nabídky): nabídky se stejným tokenem jsou vždy jeden byt, ať by je automatika spojila,
  nebo ne. Byt zůstává **otevřený** — nová nabídka téhož bytu z jiného portálu se k němu připojí sama podle běžných
  pravidel, stačí shoda s kteroukoli jeho nabídkou. (Původně byl uzavřený a každý další portál vyráběl novou duplicitu,
  kterou bylo třeba spojit znovu; viz Kovářů 1412, 10/2026.)
- **Oddělená nabídka** (token má jediná nabídka): zůstane sama a automatika se jí netýká ani ve prospěch, ani
  v neprospěch — to je jediný „uzavřený“ případ.

Znovu vložený inzerát (`replaced_by`) je týž byt vždy. Zásah se zapisuje na všechny dotčené nabídky v jedné transakci
a bez ručních zásahů je seskupení bajt po bajtu stejné jako dřív (ověřeno porovnáním seskupení před/po na obou sekcích).

Bazoš si v textu rozbije „m²“ na „m and sup2;“ (tak to posílá v HTML). Parser výměry to zná (`AREA_UNIT_SOURCE` v
`parse.js`, testy `parse-area.test.js`); dřív u takových nabídek výměra chyběla a nešly spojit s ostatními portály.
Plochu jde v detailu bytu opravit ručně — ruční hodnotu sběr nepřepisuje.

**Co jde ke kontrole** (`group-review.js`, testy `group-review.test.js`): sloučené byty, kde si nabídky **protiřečí** —
jiná výměra (mimo toleranci 1 m²) nebo jiná známá cena u nabídek, které **běžely současně** (déle než den; stará
nabídka zlevněného bytu, která skončila před novou, je historie, ne spor — a shoda v dřívější ceně spor není nikdy).
Chybějící údaj (RK cenu nezveřejnila, portál plochu neuvádí)
rozpor není, jinak by byla podezřelá každá nabídka „na vyžádání“. Spory se hledají mezi dvojicemi, ne přes souvislé
komponenty: nabídka bez ceny by jinak „přemostila“ dvě nabídky s různou cenou. Pak se postupně vyřazuje nabídka s nejvíc
spory (při shodě ta méně důvěryhodného portálu), vyřazené jsou ve výpisu zvýrazněné s důvodem („výměra 58 m² místo 52 m²“,
„dispozice 5+kk místo 5+1“).
V reálných datech to bylo při zavedení 8 bytů v Ústí a 7 v Náchodě — samé skutečně sporné případy.

V řádku se takový byt jmenuje **"… — cena na vyžádání"**; znamená to, že
cena není na žádném z portálů zveřejněná (appka ji nemá odkud přečíst),
ne že by se nevyčetla. U Bazoše, který k takové ceně připisuje vlastní
slovo, se ukáže i to: *"cena na vyžádání (Dohodou)"*, *(Nabídněte)*,
*(V textu)*. Jakmile ji některý portál uvede, ukáže se cena (bere se z
nejdůvěryhodnějšího portálu, který ji má). Skutečnou prodejní cenu si
můžeš doplnit ručně v detailu bytu.

**Cena z textu inzerátu.** Když portál cenu neuvádí, appka ji zkusí vyčíst
z popisu (tvary jako "Cena: 3.950.000 Kč", "za cenu 2 990 000 kč",
"cena 4 200 000,-", "cena 3,5 mil. Kč"; částka bez slova "cena" před
sebou se nebere, stejně jako částky pod 300 000 Kč). Taková cena se
v přehledu značí **"(z textu inzerátu)"**, protože text bývá zastaralý —
reálný příklad: v popisu stojí 3 950 000 Kč, na portálech už je 3 750 000
Kč (RK cenu snížila a text nechala). Bez zmínky ceny v textu (např. Bazoš
"V textu" jen píše, že je inzerent ochotný se o ceně dohodnout) se nic
nevymýšlí.

**Jak se cena aktualizuje** ([`price-update.js`](price-update.js), testy `price-update.test.js`). Každý sběr projde
všechny nabídky, porovná je s uloženým stavem a zapíše rozdíl jako událost „změna ceny“:

- cena se změnila (zlevnění i zdražení) → nová cena;
- z „Dohodou“ (bez ceny) se stala konkrétní cena → nová cena (původní je prázdná, časová osa napíše „na vyžádání →
  2 990 000 Kč“). Dřív se zapsala jen změna u nabídky, která už nějakou cenu měla, takže nabídka založená bez ceny
  zůstala bez ní navždy, i když ji portál mezitím uvedl (Dukelská, 10/2026);
- cena z textu inzerátu přestane být „z textu“, jakmile ji portál uvádí sám;
- **cena → „Dohodou“ se nezapisuje**: appka drží poslední známou cenu, stejně jako u nabídky, která zmizela.

**Která cena se u bytu ukáže.** Ta z nabídky, která teď běží (v nabídce, rezervovaná); mezi běžícími rozhoduje
důvěryhodnost zdroje (Sreality, iDNES, …). Cena smazané nabídky se ukazuje jen jako poslední známá, když žádná běžící
nabídka cenu nemá (`bestPrice` v `group.js`). Totéž platí pro odkaz „Inzerát ↗“ ve Srovnání (`liveListing`) — vede
na nabídku, která ještě existuje.

**Byt na víc portálech se ukáže jednou** — data (adresa, popis, parametry)
z nejdůvěryhodnějšího portálu, který je má, a fotky z kteréhokoli, který je
má (Sreality fotky nedává, viz níž). V řádku je vidět, kde byt ještě je a kde
už ne: *"Sreality.cz + Reality.iDNES.cz · zmizelo: RealityMIX.cz + Bazoš.cz"*.

U bytu na víc portálech říká odznak "Poslední změna", **u kterých portálů**
se změna stala (např. "Zmizelo z nabídky (Bazoš.cz + RealityMIX.cz)") —
zmizení ze dvou portálů ze čtyř není zmizení z trhu, byt je dál v nabídce.

Ostatní inzeráty (s cenou): appka je porovnává podle dispozice a ceny **přesně** — a
plochy **s tolerancí do 1 m²** (`AREA_TOLERANCE_M2` v `group.js`). Přesná
shoda plochy nestačí, protože portály evidentně měří/zaokrouhlují jinak —
reálný případ: tentýž byt na Dukelské v Ústí nad Orlicí má na Sreality
uvedenou plochu 51 m², na iDNES a RealityMIX 52 m². Bez tolerance appka
tenhle byt ukazovala jako dva samostatné řádky (a horší — Sreality bez
fotky, protože jejich CDN appce fotky nedá, viz níž — takže jeden ze
řádků byl zbytečně "Bez fotky", i když appka fotku odjinud měla).

Vědomě konzervativní i tak: shoda v rámci JEDNOHO portálu (dva různé byty
na Bazoši náhodou se stejnými parametry) se nikdy neslučuje — radši dva
řádky pro tutéž nemovitost navíc, než omylem sloučit dva různé byty do
jednoho a jeden tiše "zmizet" z přehledu. Bazoš navíc u stejného bytu
občas uvádí plochu o dost víc odlišnou (např. "CP 57 m²" u bytu, který má
jinde 51–52 m²) — to je za hranicí tolerance schválně, ať appka nesloučí
dva různé byty jen proto, že náhodou vyšly na stejnou dispozici a cenu.

Počítá se vždy čerstvě při zobrazení (appka si nikde neukládá "tohle patří
k tamtomu") — funguje okamžitě i na starších datech a nemůže se rozejít
se skutečností.

Důsledek pro stav: **rezervace na kterémkoli portálu = byt je rezervovaný**
("Rezervováno"), i kdyby ho jiný portál pořád nabízel jako volný — rezervace
je fakt o bytu, ne o portálu, a většina portálů ji vůbec neukazuje. Jinak
platí: pokud je nemovitost aktivní byť jen na JEDNOM portálu, appka ji
ukáže jako "V nabídce" (dá se pořád reálně sehnat), i kdyby na jiném
portálu mezitím zmizela. Řádek říká, kde je byt rezervovaný a kde zmizel
("· rezervováno: Reality.iDNES.cz", "· zmizelo: Bazoš.cz"), detail bytu
ukazuje stav KAŽDÉHO portálu zvlášť.

## Rezervace

Appka zaznamenává rezervaci při **každém** běhu a ze všech portálů, které ji
ukazují, do časové osy i odznaku "Poslední změna" ("Označeno jako
rezervováno (Reality.iDNES.cz)", a když se zruší, "Rezervace zrušena"):

| Portál | Kde je rezervace vidět |
|---|---|
| iDNES | štítek "Rezervováno" na kartě ve výpisu |
| RealityMIX | text "Rezervováno" na kartě ve výpisu |
| Bezrealitky | příznak `reserved` ve výpisu |
| Sreality | jen na detailu inzerátu (`stateCb` = Rezervováno); ve výpisu ne, filtr "Bez rezervovaných nabídek" je u nich prémiový — proto appka u Sreality čte detail všech sledovaných inzerátů |
| Bazoš | rezervaci vůbec nemá |

Když portál rezervaci v daném běhu nesdělil (Bazoš, nebo selhalo stažení
detailu Sreality), stav se nemění — chybějící informace rezervaci ani
nevytvoří, ani nezruší. Datum události je okamžik, kdy ji appka poprvé
uviděla (ne kdy ji zadala RK).

### Prodáno (iDNES)

iDNES u prodaného bytu dá na **detail** inzerátu štítek "prodáno" a prodejce
tam nechá skutečnou prodejní cenu (obvykle sníženou). Ve výpisu štítek není —
karta má jen "Zlevněno" a štítek "Rezervováno" z ní zmizí, takže bez detailu by
appka prodej vyhodnotila jako zrušenou rezervaci s další slevou. Proto appka u
iDNES čte detail i u známých inzerátů, dokud nejsou prodané.

Prodej je **konečný stav** "Prodáno" (vlastní filtr a štítek, událost "Prodáno
— prodejní cena X Kč" v časové ose, datum = kdy ho appka zjistila). Přebíjí
rezervaci i "v nabídce" (stejně jako rezervace je to fakt o bytu, ne o portálu),
zmizení z výpisu ho už nepřepíše, a souhrn kontrol v katastru se u něj zastaví, jakmile je cena ověřená. Do statistik "ceny po rekonstrukci" se prodaný byt počítá
(se stavem "Po rekonstrukci"). **Cena z inzerátu, který portál označil jako
„prodáno“, ale ověřená NENÍ** — je to poslední inzerovaná cena, ne kupní (po
slevě a vyjednávání se byt prodá jinak). Takový byt jde do fronty Katastr (fáze
ceny, první kontrola 25 dní po prodeji, nebo po podání vkladu podle API) a ve
statistikách se počítá jako „odhad“, dokud se cena neověří. **Výjimka: družstevní
byt** — v katastru se nepřevádí vkladem a cena ani vklad se tam ověřit nedají, proto
je byt rovnou vyřízený a bere se poslední cena z portálu. Ta je ale **inzerovaná, ne
kupní** (po vyjednávání se byt prodá níž), takže se do statistik počítá **snížená o
10 %** (`ASSUMED_PRICE_DISCOUNT` v `sale-record.js`) a všude je označená jako
odhad: ve statistikách „družstevní — poslední cena −10 %“ (a zvlášť v počtech), v
detailu i ve „Vyřízených“ s oběma částkami. Cena se nikam neukládá, počítá se při
čtení; jakmile zadáš skutečnou cenu, platí ta (a koeficient se už nepoužije).
Družstevní byt se pozná podle vlastnictví z inzerátu (nebo ručně opraveného v
„Doplnit parametry“), případně podle toho, že dům v katastru nemá jednotky; takové
byty se přes API ani nekontrolují.

### Rozpětí odhadu a odvozená sleva

Ověřených prodejních cen je zatím pár (katastr ceny nedává, zapisuješ je ručně), takže ceny
u většiny prodaných bytů jsou odhad „poslední cena −10 %“. Aby číslo nepůsobilo jistěji, než je:

- **Rozpětí.** U každého průměru, za kterým stojí aspoň jeden odhad, se pod číslem ukáže, kam
  se průměr dostane při slevě o 5 procentních bodů víc a míň („při slevě 5–15 %: 44 619 Kč–49 869
  Kč/m²“). Ověřené ceny se nehýbou, takže rozpětí vzniká jen z bytů s odhadem; když jsou všechny
  ceny ověřené, rozpětí se nezobrazuje. Počítá `soldSaleStats` v `sale-stats.js`
  (`avgLow` = vyšší sleva, `avgHigh` = nižší).
- **Sleva se odvodí z dat.** Pevných 10 % platí jen do doby, než je **aspoň 10 ověřených prodejů**
  (`MIN_CALIBRATION_SAMPLES` v `price-discount.js`). Pak se použije **medián** skutečného rozdílu
  mezi poslední inzerovanou a ověřenou kupní cenou, na celá procenta a v mezích 0–30 %. Medián
  proto, aby jeden extrémní prodej slevu neodvedl; zjevné překlepy (rozdíl mimo −10 až 50 %) se do
  vzorku nepočítají. Stránka Statistiky a MCP píšou, kolik ověřených prodejů appka má
  a zda je sleva pevná, nebo odvozená.
- **Jedna sleva pro celou sekci.** Spočítá ji `computeEntries` jednou a připojí k bytům
  (`entry.discount`), takže statistiky, detail bytu, fronta Katastr i chat počítají stejně. Každá sekce
  (Ústí, Náchod) má vlastní, protože data jsou oddělená.

**Telegram upozornění:** appka na rezervaci pošle i zprávu přes stejného
Telegram bota jako hlídací pes (`TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` v
`.env.local` v kořeni repa — appka na ně jinak nesahá, jen kvůli týhle jedné
notifikaci). Důvod: zvoneček v appce uvidíš, jen když appku zrovna otevřeš,
ale "je rezervováno" je signál na okamžitou akci (zkontrolovat převod v
katastru), ne něco, co počká do příští návštěvy appky. Posílá se při nové
rezervaci na kterémkoli portálu (i u bytu, který appka zaeviduje už jako
rezervovaný), nikdy při zrušení rezervace. Chybějící `.env.local` nebo
výpadek Telegramu sběrný běh nezastaví, jen se zaloguje.

### Kontrola v katastru po rezervaci (Telegram souhrn)

Dřív appka u každé rezervace posílala za 21 dní zprávu „⏰ Pořád rezervováno?“ s
tlačítky a pak každé 3 týdny znovu. To je pryč — nahradil to **rozvrh kontrol**
(viz kapitola „Kontrola v katastru“ výš): ozve se jen ve chvíli, kdy má smysl se
v katastru na byt podívat, a o všech bytech najednou jednou zprávou.

Zprávy se posílají na konci každého sběrného běhu (`track.js`). Výsledek kontroly
(*Vklad podán*, *Cena zjištěna*, *Zatím nic*…) se zapisuje v appce na stránce
**🏛️ Katastr**, ne tlačítkem ve zprávě.

**Starší zprávy s tlačítky** (✅ Prodáno / ⏳ Odložit o 3 týdny), které už máš
v chatu z dřívějška, appka dál zpracuje: *Prodáno* označí byt jako prodaný,
*Odložit* ho odsune k dalšímu kontrolnímu bodu.

**Zpracování kliknutí NENÍ okamžité** — appka nemá žádný server běžící na
pozadí (na rozdíl od webhooku by to vyžadovalo appku vystavenou na
veřejnou adresu, což tahle appka záměrně nedělá), takže Telegram jen čeká,
až se appka sama zeptá, jestli něco nového přišlo (`getUpdates`). K tomu
slouží **samostatná naplánovaná úloha** `trh-bytu/process-telegram.js` —
na rozdíl od `track.js` (jednou denně, plný sběr) tahle neumí nic jiného
než přečíst čekající kliknutí, takže se dá spouštět často beze zátěže na
sledované portály:

```powershell
$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument '"C:\Users\roman\Documents\Hlídací pes\scripts\run-hidden.vbs" "trh-bytu\process-telegram.js"'
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
Register-ScheduledTask -TaskName "Trh bytu - telegram tlacitka" -Action $action -Trigger $trigger -Description "Kazdych 5 minut zpracuje kliknuti na tlacitka ze starsich Telegram pripominek (Trh bytu appka)"
```

(`-RepetitionDuration ([TimeSpan]::MaxValue)` tady NEJDE — Task Scheduler jeho
XML hodnotu odmítne jako "mimo rozsah"; 10 let je dost dlouho a je to platná
hodnota.)

S během po 5 minutách se kliknutí projeví do ~5 minut (ne okamžitě, ale ne
ani "až zítra"). Po zpracování appka: smaže tlačítka z původní zprávy (ať
nejdou zmáčknout podruhé) a pošle novou, TRVALOU zprávu do chatu s
potvrzením — Telegramova vlastní "načítá se" bublina po kliknutí totiž zmizí
po pár vteřinách a snadno unikne pozornosti. Protože nové zprávy tlačítka
nemají, je tahle úloha už jen dobíhající pojistka pro staré zprávy; jinak ji
nepotřebuješ.

## Přehled (úvodní stránka `/`) — co je nového na jedné stránce

Po otevření appky (`http://localhost:4321`, nebo **🏠 Trh bytů** v hlavičce) se
ukáže **Přehled**: nástěnka, na které za pár vteřin uvidíš, co se od posledně
stalo a co čeká na tebe. Seznam bytů s fotkami a filtry je vedle ve stránce
**🏘️ Byty** (`/byty`). Staré odkazy (`/?status=sold`, `/prehled`) fungují dál —
přesměrují se na nové adresy. Přehled nemá vlastní data — všechno bere z toho,
co appka už ví, a každý blok vede do pohledu, odkud pochází:

- **🔄 Aktualizovat teď** — tlačítko úplně nahoře spustí sběr nabídek hned, ne
  až zítra v 8:00 (tentýž sběr jako plánovaná úloha, včetně Telegram zpráv a
  kontroly katastru). Po dobu běhu (obvykle pár minut) je tlačítko neaktivní a
  stránka se sama obnovuje; po dokončení ukáže výsledek („Hotovo: 2 nových
  bytů zaevidováno, 1 změn ceny.“). Víc sběrů najednou appka nepustí
  (`data/track.lock`) — tlačítko, plánovaná úloha a dohánění po startu PC se
  vzájemně nepřetlačí. Zmizení inzerátu, který se nenašel ve výpisu, appka
  potvrdí dvěma způsoby:
  - **Přímým důkazem ze stránky inzerátu** (`gone-probe.js`, testy `gone-probe.test.js`, `relist-probe.test.js`) —
    hned při prvním výpadku, bez čekání. Portál u smazaného inzerátu říká jednoznačně: Sreality HTTP 404, Bazoš
    přesměruje na výpis kategorie, iDNES píše „Nabídka již není aktivní“, RealityMIX „Požadovaný inzerát již není v naší
    databázi“ (ostatní portály HTTP 404/410). Datum zmizení je okamžik, kdy ho appka poprvé nenašla. Chyba sítě,
    403/429/5xx ani běžná stránka důkaz nejsou. Dotazů je nejvýš 10 na zdroj a běh (`MAX_GONE_PROBES_PER_RUN`) — když
    „chybí“ desítky inzerátů, je to spíš výpadek výpisu než úklid portálu a ten se potvrzuje pomalu.
  - **Pojistkou po odstupu**: když stránka nic neprokáže, potvrdí se zmizení až při dalším sběru **po alespoň 6
    hodinách** od prvního výpadku (`MIN_CONFIRM_GAP_MS` v `relist.js`), takže dva sběry těsně po sobě nevyrobí falešné
    „zmizelo z nabídky“. Dukelská 320 (10/2026) byla pryč ze všech čtyř portálů, ale appka ji několik hodin vedla jako
    „v nabídce“ jen kvůli téhle pojistce.

- **Pás čísel nahoře** (každé číslo je odkaz na odpovídající filtr): v nabídce
  (+ kolik jich přibylo za týden), rezervováno, **čeká na ověření**, **prodáno**
  (s potvrzenou cenou), slevy za týden, medián Kč/m² u bytů v nabídce.
- **Čeká na tebe** — žlutý rámeček se **všemi úkoly na jednom místě**; ukáže se
  jen když je co dělat a úkoly jsou od nejdůležitějších:
  1. **Zadat cenu prodeje** (vklad podán / řízení skončilo),
  2. **Potvrdit plombu**, kterou appka nepřiřadila k bytu,
  3. **Zkontrolovat v katastru** podle rozvrhu,
  3b. **Potvrdit navrženou adresu** — adresu, kterou appka odhadla, ale sama si
     není dost jistá (střední jistota, viz „Přesná adresa bytu“). Návrh je
     rovnou v úkolu s tlačítkem **✓ Potvrdit** (jedno kliknutí, totéž co
     „Použít návrh“ v detailu; zapíše se jako tvoje adresa a hned se ověří v
     RÚIAN). Týká se i zmizelých bytů — s adresou se začnou hlídat v katastru.
     Pilulka **💡 Návrh adresy (N)** ve stránce Byty ukáže celý seznam a štítek
     „📍 potvrdit návrh adresy“ je u příslušných bytů v řádku. Byt s návrhem se
     nepočítá podruhé do „Doplnit přesnou adresu“.
  **Adresy se dají vyřídit rovnou z úkolů.** U návrhu je vedle **✓ Potvrdit** i
  **Nedohledatelná**; seznam bytů v úkolu „Doplnit přesnou adresu“ (od nejnovějších,
  sbalený, rozbalení zůstane i po vyřízení bytu) má u každého **Nedohledatelná** a
  odkaz „doplnit v detailu“. **Nedohledatelná** je totéž co „Adresa nedohledatelná“
  v detailu: byt se označí, že adresu nejde zjistit, a z úkolů zmizí. Nic se
  nemaže — v detailu jde stav vrátit tlačítkem **🔄 Zkusit znovu automaticky**, a
  appka adresu u takového bytu sama nedoplňuje, dokud ho nevrátíš. Zmizelý byt s
  nedohledatelnou adresou se v katastru nehlídá, zůstává mezi ručními ve frontě
  Katastr.
  4. **Doplnit chybějící údaje** — dispozice, plocha, vlastnictví, stav
     (před/po rekonstrukci), pokud je appka nevyčetla z inzerátu; v úkolu je
     vidět, co chybí nejčastěji. Vede do tabulky Srovnání s filtrem
     **📝 Chybí údaje** (`/tabulka?chybi=udaje`), kde jsou chybějící buňky
     žlutě zvýrazněné a vyplní se rovnou výběrem (uloží se hned, byt pak ze
     seznamu zmizí). Sleduje se u bytů v nabídce, rezervovaných a prodaných /
     téměř jistě prodaných (bez stavu by byt vypadl ze statistiky po
     rekonstrukci); skryté a obyčejně zmizelé ne. Žlutá buňka se ukazuje i v
     běžné tabulce, ne jen ve filtru.
     **Nezjistitelné.** Úkol „Doplnit chybějící údaje“ jde rozbalit („zobrazit a
     vyřídit“, rozbalení zůstane po vyřízení bytu): u každého bytu je vidět, co
     chybí, a tlačítko **Nezjistitelné** označí chybějící údaje bytu za
     nezjistitelné — byt z úkolu zmizí (a ze žlutého zvýraznění v tabulce). Nic se
     nemaže: v detailu bytu je „Označeno jako nezjistitelné: … **Vrátit do úkolů**“.
     Označení se týká jen údajů, které v tu chvíli chybí; když později chybět
     začne jiný, úkol ho hlídá dál. Ukládá se na byt jako celek (sloupec
     `unknown_fields`, viz `unknown-fields.js`).
  5. **Doplnit přesnou adresu** (bez ní se byt v katastru nedá hledat ani
     hlídat).

  U úkolu, který se týká nejvýš čtyř bytů, jsou rovnou odkazy na ně; u delšího
  seznamu stačí počet a odkaz. Počty katastru jsou stejné jako ve frontě
  Katastr. Co appka dělá sama (hlídání plomb přes API, čekání na vklad), tu
  není — ozve se, až bude na tobě řada.
- **Aktuality** — osm nejnovějších upozornění ze zvonečku (nepřečtená
  zvýrazněná).
- **Nejnovější nabídky** — šest naposledy objevených bytů (v nabídce nebo
  rezervovaných), s fotkou a stářím objevu.
- **Nejnovější prodeje** — prodané a téměř jistě prodané byty od nejnovějšího
  (podle data prodeje z katastru, jinak podle podání vkladu, jinak podle
  zmizení inzerátu) s cenou prodeje a stavem ověření. Skryté byty se tu
  neukazují, stejně jako jinde.
- **Největší slevy (30 dní)** — byty, které jsou pořád na trhu, podle procenta
  slevy; víc změn ceny jednoho bytu se spojí do jedné slevy (zlevnění, po kterém
  cena zase vyrostla na původní, slevou není).
- Pod nadpisem je, kdy naposledy proběhl sběr nabídek a kontrola katastru — ať
  je vidět, jestli appka běží.

## Zvoneček (upozornění)

V hlavičce appky je **🔔** — červené číslo u něj říká, kolik upozornění
přibylo od doby, kdy jsi je naposledy přečetl. Klik otevře stránku
**Upozornění** (`/upozorneni`): všechna upozornění od nejnovějšího,
nepřečtená zvýrazněná, u každého byt (s cenou / poslední známou cenou), co se
stalo, kdy a na kterém portálu; klik vede na detail bytu. Pilulky nahoře
filtrují podle druhu. Tlačítko **"Označit vše jako přečtené"** zvoneček
vynuluje — samotné otevření stránky upozornění nepřečte, ať žádné nezmizí
omylem.

Pět druhů upozornění:

| | Kdy vznikne |
|---|---|
| 🔒 **Rezervace** | byt přešel z "nerezervovaný" na "rezervovaný" (na kterémkoli portálu) |
| 🚪 **Zmizelo po rezervaci** | poslední inzerát bytu zmizel, ačkoli byl rezervovaný (nevrátil se mezitím do nabídky) — "možný prodej" |
| 🏛️ **Katastr** | změna zjištěná kontrolou domů přes API katastru: **vklad podán** u bytu, **nová plomba** v domě, **konec řízení** o vkladu (→ jde zjistit cena) |
| 💰 **Změna ceny** | byt má novou cenu — "3 900 000 Kč → 3 800 000 Kč (−100 000 Kč)"; i "cena → na vyžádání" u znovu vloženého inzerátu |
| 🆕 **Nová nabídka** | byt, který appka dřív neznala |

**Katastr ve zvonečku.** Sken domu (denní dávka, viz Kontrola v katastru) drží
jen aktuální stav, proto appka každý nový sken porovná s předchozím a změny
zapíše do tabulky `kn_events`. Událost, která patří k bytu (podaný vklad,
plomba na jeho jednotce), vede na část **Prodej a katastr** v detailu bytu.
První sken domu nic nehlásí (nemáme s čím porovnat) a plomba podaná dávno před
minulým skenem se za novou nepočítá. Historie z doby před touhle funkcí se
zpětně nedoplňuje — vklady, které jsi zapsal ručně, ve zvonečku nejsou (o těch
víš).

**Událost domu — který byt to je?** Dokud u žádného bytu v domě není zapsaná
jednotka, appka nepozná, kterého bytu se plomba nebo konec řízení týká
(`kn_events.listing_id` zůstane prázdné). Upozornění proto dohledá byty domu,
kterých by se mohla týkat (`kn-event-flats.js`): zmizelé nebo rezervované,
neprodané, bez ověřené ceny a bez *jiné* jednotky, než jakou událost nese.
Rezervovaný byt je první, pak zmizelé od nejnovějšího.

- **Jediný kandidát:** karta ukáže ten byt, řekne „ověř, jestli je to tenhle
  byt“ a vede rovnou na jeho **Prodej a katastr**.
- **Víc kandidátů:** karta říká, kolik bytů v domě sledujeme, a vede na hledání
  v Bytech podle ulice a čísla popisného (najde i zmizelé).
- **Žádný kandidát:** vede do fronty Katastr jako dřív.

V detailu kandidátního bytu je pak nad formulářem blok „V domě skončilo řízení o
vkladu — č. 93/4 (LV 6797), stav …. Podáno 1. 10. 2026 — 20 dní před zmizením
inzerátu. **Je to tenhle byt?**“ (u nové plomby „V domě je podaný vklad“).
Odstup od zmizení inzerátu je jediná nápověda, jestli se vklad k bytu hodí —
rozhodnutí je na tobě. **To je ten byt** zapíše jednotku, vklad podán a LV (a u
skončeného řízení i konec plomby, takže byt hned ukáže „cenu už jde dohledat“);
od té chvíle appka jednotku sleduje sama a upozornění patří tomu bytu. **Není to
ten byt** si zapamatuje, že tomuhle bytu událost nemá nabízet (tabulka
`kn_event_dismissals`, per událost a byt, nic se u bytu nemění); kartě v
upozornění tím zmizí „ověř…“ a vrátí se k obecné události domu. Prodej, který
patří bytu, jehož inzerát appka nikdy neviděla (eviduje nabídky jen od svého
spuštění), se k žádnému bytu přiřadit nedá — takové události zůstávají v
upozornění jako události domu. Blok se ukazuje 90 dní, jen u bytu bez
jednotky, a jednotku, kterou už zapsal jiný byt v domě, nenabízí. Pokud ho už ukazuje blok plomb výš (plomba po rezervaci), vypíše
se jen jednou.

Pravidla, ať zvoneček nezahltí šumem:

- **Jeden byt = jedno upozornění**, i když se změna projeví na třech
  portálech (události z jednoho sběrného běhu se slučují). A vždy jen **nová
  informace**: když další portál později "dožene" rezervaci nebo cenu, kterou
  appka už hlásila, nové upozornění nevzniká.
- **Nové nabídky se sledují od zapnutí upozornění** — jinak by zhruba 100 bytů
  z prvního sběru bylo "nových". Nová nabídka je jen byt, jehož NEJSTARŠÍ
  inzerát (napříč portály) appka zaevidovala až po tom; byt, který jiný portál
  znal dřív, novou nabídkou není.
- **Skryté byty (✕)** hlásí **rezervace i pohyb ceny** (viz "Vyřadit") — to
  jsou informace o trhu, které chceš vidět i u vyřazeného bytu. Nehlásí jen
  nové nabídky (skrýt jde jen byt, který jsi už viděl).
- Upozornění se objeví po **dalším sběrném běhu**, který změnu uvidí (denně,
  případně po probuzení PC) — appka portály nesleduje průběžně.
- Když rezervace mezitím skončila, upozornění to říká (*"nyní: V nabídce"*).
- Zvoneček hlásí i **nově nalezený byt, který už je rezervovaný**.
- Přečteno/nepřečteno a "nové od" jsou jediné údaje navíc, co se ukládají
  (tabulka `app_state`); samotná upozornění se počítají z historie událostí.

## Další sekce: Náchod a Nové Město nad Metují (oddělená data)

Vedle Ústí nad Orlicí a okolí appka hlídá i **Náchod** a **Nové Město nad
Metují** — přímo tyto obce, ne okolí. Je to **úplně oddělená sekce**, 1:1 s tou
původní (Přehled, Byty, Srovnání, Statistiky, Katastr, zvoneček, ruční
aktualizace), ale s vlastními daty a **bez Telegramu**:

| | Ústí n. O. a okolí (původní) | Náchod a Nové Město n. M. |
|---|---|---|
| Adresa | http://localhost:4321 | http://localhost:4323 |
| Data | `trh-bytu/data/` | `trh-bytu/data-nachod/` (vlastní databáze, fotky, log, zámek sběru) |
| Telegram | ano | **ne** (ani rezervace, možný prodej, vklad, souhrn kontrol) |
| Katastr (API) | ano — **má přednost** | ano — až druhý v pořadí, denní strop 150 volání (viz „Přednost Ústí u katastru“) |

**Přednost Ústí u katastru (tvrdé pravidlo).** Limit API katastru (500 volání za
den) je jeden na klíč, takže ho sdílí obě sekce. Když by nestačil, data z katastru
dostane vždy Ústí n. O.; Náchod si bere jen to, co Ústí nemůže potřebovat
(`kn-priority.js`):

- Dokud Ústí dnes s kontrolou katastru nedoběhlo, Náchod nechává Ústí celý jeho
  denní strop (350 volání) a rezervu 100 — zbývá mu tedy nanejvýš **50 volání**
  (např. při ručním „Aktualizovat teď“ v Náchodě ráno, před plánovaným sběrem).
- Jakmile Ústí doběhlo (zapíše to do společného souboru
  `trh-bytu/kn-shared-state.json`, gitignorovaného), smí Náchod až **150 volání**,
  ale vždy nad rezervou 100 a **zálohou 100 volání pro Ústí** (nový byt s rezervací
  během dne, ruční obnovení). V den, kdy Ústí spotřebuje svých 350, Náchod nedostane
  nic a v jeho logu je „přednost má Ústí nad Orlicí“.
- Neví-li se, zda Ústí dnes doběhlo (soubor chybí nebo nejde přečíst, záznam je ze
  včerejška, kontrola Ústí selhala), bere se to jako „nedoběhlo“ — chyba je vždy
  na straně Ústí. Den se počítá v pražském čase.
- Ústí samo se nijak neomezuje víc než dřív (350 volání, rezerva 100); pravidlo mu
  jen zaručuje, že mu Náchod nic nevezme.

**Jak se to používá.** `npm run sales-app` spustí původní web a sám k němu
pustí i sekci Náchod (samostatný proces); v hlavičce je odkaz **↔ Náchod** a zpět
**↔ Ústí n. O.**, sekce Náchod má jinou barvu hlavičky (zelenou) a štítek, ať se
nepletou. Vypnout jde `TRH_NO_REGIONS=1`. Každá sekce má vlastní **🔄 Aktualizovat
teď**, který obnoví jen ji.

**Sběr.** Plánovaná úloha (`node trh-bytu/track.js`, viz Task Scheduler) se nemění:
nejdřív proběhne původní region úplně jako dřív, potom jako **samostatný proces**
Náchod (s časovým limitem 25 minut). Chyba nebo zaseknutí Náchodu původní data nijak
neovlivní. Jen jednu sekci pustí `TRH_REGION=nachod node trh-bytu/track.js`.

**Odkud se nabídky berou („přímo tyto obce“).** Sreality: výpis celého okresu
Náchod přes všechny stránky, ale zůstanou jen byty z Náchoda (včetně jeho částí,
např. Běloves, Staré Město n. M.) a Nového Města podle pole „město“. iDNES a
RealityMIX: výpis po obcích. Bezrealitky: okruh kolem středu obce, pak filtr podle
obce z adresy. Bazoš: PSČ + 3 km a vyřazení inzerátů, jejichž titulek jmenuje jiné
místo okresu (Bazoš adresu nedává, jen titulek — je to nejméně přesný zdroj).
Kód: `region.js` (regiony, lokality, port, Telegram), `region-sources.js` (čtení
portálů). Sdílené zdroje v `../sources/` a `../config.js` (hlídací pes) se kvůli
tomu **neupravují** — nový region by tam okamžitě začal posílat Telegram.

**Nemíchání dat.** Region se volí proměnnou `TRH_REGION` při startu procesu a řídí
složku dat, watch, port i Telegram; bez ní je to původní chování beze změny.
Region bez Telegramu navíc při startu zahodí `TELEGRAM_BOT_TOKEN`, takže ani
chybná cesta v kódu nemá čím poslat zprávu. Test `region.test.js` hlídá, že obě
sekce mají různé složky dat. Další region = položka v `REGIONS` a jeho zdroje.

## Dohledatelnost zmizelých bytů bez rezervace

Byt, který zmizel z nabídky **bez rezervace**, nic neříká o prodeji (mohl být stažený, vypršel,
nebo se prodal) a jistotu dá jen katastr. Číslo „zmizelo 27, hlídá se 7“ ale samo nevypovídá —
část z nich dohledat nejde z principu a část nikdy prodej nebyla. Nahoře v sekci „Zmizelé byty
bez rezervace“ na stránce **Kontrola v katastru** je proto rozbalovací přehled **Dohledatelnost**
(`vanish-trace.js`), který je třídí:

| Skupina | Význam |
|---|---|
| hlídá API katastru | má přesnou adresu a dům v RÚIAN; plomba se ukáže na kartě (okno 120 dní po zmizení) |
| hlídání skončilo | okno po zmizení uplynulo |
| nejde ověřit | družstevní byt, novostavba před dokončením, dům bez jednotek — v katastru se vklad nevede |
| stažený balík | ≥ 3 byty z jednoho portálu a města zmizely týž den a dva jsou stejného typu (dispozice + plocha) — typicky developerský projekt; nejspíš ne prodej. Byt na víc portálech se do balíku nepočítá |
| adresa nedohledatelná | označeno ručně |
| dům nenalezen | adresa je, ale appka k ní v katastru nenašla dům |
| **chybí adresa** | jediná skupina, kterou jde **zachránit** — je vypsaná s odkazem na doplnění a „hledat na webu“ (web makléře nebo developera někdy drží adresu i po prodeji) |

Zkoumáno a **nejde** (aby se to nezkoušelo znovu):
- **Důvod zmizení z portálu zjistit nejde.** Sreality vrací 404, Bazoš přesměruje na výpis, RealityMIX napíše
  „není v naší databázi“, Bezrealitky „Inzerát již není v nabídce“ a iDNES „Nabídka již není aktivní. Ode dne
  … evidujeme nabídku jako neaktivní“ — tedy jen datum, ne prodáno / staženo.
- **Katastr jde hledat jen podle domu.** API neumí hledat podle ulice ani území a `Rizeni/PrijateDne` vrací jen
  hlavičky řízení bez dotčených nemovitostí, takže z nových vkladů se byt bez adresy zpětně určit nedá.
- **Webový archiv** (Wayback Machine) automatické dotazy blokuje (HTTP 429).
- **Jednotku z podílu a plochy** (`podíl na společných částech` × podlahová plocha domu) odhadovat nelze ověřit:
  v databázi není jediná ručně zapsaná jednotka, takže není s čím hypotézu porovnat. Až bude pár ověřených
  jednotek, má smysl to zkusit.

**Pronájmy** se mezi nabídkami k prodeji občas objeví (agentura zvolí špatnou kategorii): reálně 3+kk v Letohradě za
19 200 Kč na Sreality, iDNES i RealityMIX, který se po zmizení tvářil jako prodej. Pozná se podle slova „pronájem“
v URL nebo na začátku titulku, nebo podle ceny pod 100 000 Kč (měsíční nájem). Takový inzerát se nezaeviduje
(`track.log`: „není nabídka k prodeji (pronájem)“) a už uložené odstraní `purge-outside-region.js`.

V chatu přes MCP: nástroj `dohledatelnost_zmizelych`.

## Doplňování údajů z textů a z portálu

Stav, konstrukci a parametry bytu (patro, sklep, vlastnictví…) appka vyčítá z titulku a popisu
inzerátu a u nových nabídek to dělá sama (`detect-own-fields.js`, `extract-params.js`). Pravidlo je
**„raději nic než špatně“** — co text nebo portál neřekne jednoznačně, zůstane prázdné pro tvé hodnocení.

- **Stav z portálového „Stav“ (Sreality, Bezrealitky) — jen jednoznačné hodnoty.** Novostavba /
  Ve výstavbě → Novostavba, Po rekonstrukci → Po rekonstrukci, Před rekonstrukcí → Nutná rekonstrukce.
  „Velmi dobrý“ a „Dobrý“ se **nemapují**: na tvých 146 ručních hodnoceních v Ústí se dělí všemi směry
  („Velmi dobrý“: 7× po rekonstrukci, 9× udržovaný, 1× k rekonstrukci). Říká-li text něco jiného než portál,
  zůstane stav prázdný.
- **RealityMIX:** popis je na stránce, ale neukládá se do `description` (ovlivnil by slučování bytů napříč
  portály), proto leží v `geo_json.text`. Stav, konstrukce i parametry se čtou i z něj (`listing-text.js`).
- **„Zrekonstruovaná koupelna“ není byt po rekonstrukci:** zrekonstruovaná součást (koupelna, kuchyň, okna,
  podlahy, rozvody…) se jako celková rekonstrukce nebere. Na datech v Ústí to nic nemění.
- **Poptávky:** inzerát typu „Poptávka bytu v …“ nebo „Koupím byt …“ (občas se objeví mezi nabídkami na Bazoši)
  se nezaeviduje; do `track.log` se zapíše „není nabídka (poptávka)“. Už uložené odstraní
  `purge-outside-region.js` (viz „Nabídky mimo sledovanou oblast“).
- **Podíly na bytě:** inzerát, který prodává jen část bytu („id. 1/2“, „spoluvlastnický podíl o velikosti
  1/2 bytové jednotky“, dražba poloviny bytu), se nezaeviduje — cena je za podíl a zkreslila by přehled
  cen i statistiky. Pozná se z titulku a popisu (u RealityMIX z `geo_json.text`), takže až po stažení
  detailu; `track.log`: „není nabídka k prodeji (jen podíl na bytě)“. Hledá se **zlomek u slova
  byt / jednotka / nemovitost / dům nebo za „id.“ / „ideální“**. Holé „podíl“ ne: podíl na společných
  částech domu (`1656/10000`) nebo na pozemku je u běžného bytu normální a patro (`2/5`) taky. Družstevní
  podíl (převod celého bytu) se nevylučuje. Už uložené odstraní `purge-outside-region.js`. Hlídací pes
  (Telegram) tohle pravidlo nemá, takže takový inzerát může dál přijít jako oznámení.
- **RealityMIX: vlastnictví a další údaje z portálu** (`detail/realitymix.js`, testy `realitymix-params.test.js`).
  Dřív se z RealityMIX žádné strukturované údaje nečetly, takže družstevní byt (Habrmanova, Česká Třebová:
  „Vlastnictví: družstevní“) se vedl bez vlastnictví a po rezervaci k němu přišla kontrola katastru, kde se družstevní
  byt ověřit nedá. Doplnění už uložených inzerátů: `node trh-bytu/backfill-realitymix-params.js` (bez `--apply` jen
  vypíše; s ním zazálohuje databázi a zapíše; stáhne každý inzerát v nabídce jednou, s pauzou). Údaj z portálu má
  přednost před textem (stejné pravidlo jako při sběru), **ruční přepsání se nikdy nemění** — když se liší od portálu,
  skript to vypíše. Spuštěno 23. 10. 2026: Ústí 20 inzerátů (z toho 8 družstevních), Náchod 17.
- **Doplnění už uložených:** `node trh-bytu/backfill-parse.js --offline` (sekce podle `TRH_REGION`, bez sítě) —
  bezpečně opakovatelné, doplňuje jen prázdná pole a nikdy nepřepíše uloženou hodnotu, ani ručně zadanou.
  Spuštěno pro Náchod 21. 10. 2026: stav +21, konstrukce +8, parametry z textů RealityMIX (patro +15, sklep +12,
  vlastnictví +11, balkón +5, výtah +5, lodžie +3); chybějící údaje zůstaly u 27 z 55 bytů (před: 39 z 56),
  hlavně stav, který text ani portál neříká. Ten je na tobě (podle fotek).

## Záloha dat do Dropboxu

Historii nabídek nejde zpětně dohledat (portály ji nedrží), takže databáze na tomhle počítači je
jediná kopie. Proto se po **každém sběru** (plánovaném i ručním „Aktualizovat teď“) zálohuje
databáze každé sekce do složky v Dropboxu — `backup.js`:

- **Kam:** `Dropbox\Trh bytu - zaloha\usti-nad-orlici` a `…\nachod` — Dropbox ji synchronizuje
  sám. Složku appka najde podle vlastního `info.json` Dropboxu; jinou cestu (jiný Dropbox, OneDrive,
  disk) nastavíš `TRH_BACKUP_DIR=…` v `.env.local`. Bez cíle se záloha přeskočí a do `track.log`
  se to zapíše.
- **Co:** konzistentní **snímek** databáze (`VACUUM INTO`), ne kopie živého souboru — živá databáze
  v Dropboxu by se poškodila. Snímek se před uložením ověří (`integrity_check`) a teprve pak
  přejmenuje. Jeden snímek na den (`trh-bytu-RRRR-MM-DD.sqlite`, další běh téhož dne ho nahradí),
  drží se posledních 30; cizí soubory ve složce se nikdy nemažou.
- **Fotky** (stovky MB, dohromady asi 1 GB) se zálohují **jen na požádání**: `TRH_BACKUP_PHOTOS=1`
  v `.env.local`, nebo jednorázově `node trh-bytu/backup.js --photos`. Kopírují se jen nové soubory
  a ze zálohy se nikdy nemaže (záloha není zrcadlo). Zapni, jen když to Dropbox unese.
- **Ruční záloha:** `node trh-bytu/backup.js` (sekce podle `TRH_REGION`).
- **Obnovení:** zavři appku, zkopíruj vybraný snímek jako `data/trh-bytu.sqlite` (u Náchodu
  `data-nachod/`), smaž vedle něj `trh-bytu.sqlite-wal` a `-shm`, spusť appku. Zkouška obnovy
  proběhla: snímek dá stejné počty bytů, prodejů i událostí jako živá databáze.
- Záloha nikdy neshodí sběr — selhání se jen zapíše do logu.

## Stav bytu „V TOPu“ — za kolik se prodávají nejlepší byty

Rekonstrukce má spoustu podob — někdy levná, někdy drahá. Ve výběru **Stav** (tabulka
srovnání za „Víc sloupců“, detail bytu → Vlastní hodnocení) proto přibyla volba **V TOPu**
(vedle Nutná rekonstrukce / Udržovaný / Po rekonstrukci / Novostavba): byt v nejlepším
stavu, po kvalitní rekonstrukci. Je to subjektivní hodnocení, takže se nastavuje **ručně** —
appka ho z textu inzerátu nehádá.

- **Statistiky → „Byty v TOPu (prodané)“:** stejný vzorek a stejná cena jako v „Prodané a téměř
  jistě prodané byty“ (prodané, po rezervaci zmizelé, zatím rezervované; cena ověřená, jinak
  odhad −10 %), jen byty v TOPu — po městech a dispozicích, nahoře souhrn (průměr, rozsah,
  kolik cen je ověřených). Ruční „Ve statistice: vyřadit“ platí.
- **Samostatný koš:** stav je jedna hodnota, takže byt v TOPu **není** „Po rekonstrukci“ a do
  statistiky „Ceny po rekonstrukci“ se nepočítá (ceny levných a drahých rekonstrukcí se
  nemíchají). Chceš-li konkrétní TOP byt přesto zahrnout i tam, přehlasuj ho ve sloupci
  „Ve statistice“ → Zahrnout.
- **Nezaměnit s ⭐ TOP** z přehledu — to je označení zajímavého bytu, ne jeho stav.
- **V chatu (MCP):** filtr `stav_bytu=v_topu` u `prodane_byty`, `statistiky_cen` a `nabidky`,
  a členění `clenit_podle=stav_bytu` ve `statistiky_cen`; byty v seznamech mají `stavBytu`.

## Vývoj cen (`/vyvoj`) — průměry po obdobích a graf

Stránka **📈 Vývoj cen** skládá všechna data sekce do období (**Týdny / Měsíce / Čtvrtletí**;
výchozí podle délky sledování — do ~4 měsíců týdny, pak měsíce) a ukáže je jako graf a tabulku.
Filtry nad grafem: město, dispozice, stav bytu (i „Bez novostaveb“). **⬇ CSV** stáhne tabulku
pro Excel (středníky, stejné filtry). Výpočet je v `price-trend.js`, graf v `trend-chart.js`
(SVG bez knihovny, bublina s hodnotami po najetí myší nebo Tabem).

- **Nabídka ke konci období** (u probíhajícího k dnešku): volné byty bez rezervovaných, s cenou
  platnou v tu chvíli — appka ji skládá zpětně z historie změn cen. Průměr a medián za m² jen
  z bytů s cenou i plochou; dnešní hodnoty sedí s Přehledem.
- **Prodeje** = prodané a téměř jistě prodané jako ve Statistikách, podle data prodeje (katastr →
  podání vkladu → zmizení → začátek rezervace); cena ověřená, jinak odhad −10 %. Tabulka u každého
  období ukáže, ze kterých bytů průměr vznikl.
- **Přibylo** nepočítá byty z úplně prvního sběru (na trhu už byly) — jsou zvlášť.
- **Před začátkem sledování** nic není: o bytech prodaných dřív appka neví, průměr by byl zkreslený.
  U každého čísla je vidět, z kolika bytů vzniklo — za pár týdnů ho pohne i jeden byt.

## Chat přes MCP — ptát se na data v Claude Desktop

Appka má MCP server (`mcp-server.js`), přes který se dá v Claude Desktop (nebo jiném
MCP klientovi) ptát na data běžnou řečí: „Které byty se prodaly v září a za kolik?“,
„Průměrná cena za m² podle dispozice za poslední 3 měsíce?“, „Kolik nabídek zlevnilo?“,
„Co nového se objevilo v Letohradě?“. **Všechno jen čte** (databáze se otevírá
`readOnly`), nepotřebuje internet ani žádné klíče a appka (web) přitom nemusí běžet.

**Nástroje** (`mcp-tools.js`):

| Nástroj | K čemu |
|---|---|
| `trh_prehled` | počty nabídek, rezervací, prodejů a čekajících na ověření, medián ceny za m², stáří dat |
| `prodane_byty` | prodané a téměř jistě prodané byty v období (od–do), filtr stavu, města, dispozice; cena prodeje s uvedením, zda je ověřená, nebo odhad |
| `statistiky_cen` | průměr / medián / min / max ceny, ceny za m² a doby v nabídce; členění podle města, dispozice nebo měsíce; prodané i aktuální nabídky |
| `nabidky` | aktuální nabídky s filtry (město, dispozice, cena, plocha) a řazením |
| `zmeny_cen` | zlevnění a zdražení v období (řetěz změn jednoho bytu se spojí) |
| `detail_bytu` | jeden byt: parametry, prodej, katastr, poznámka, celá časová osa |

**Čísla jsou stejná jako v appce.** Nástroje používají tutéž logiku jako web
(`entries.js` — byt = skupina nabídek napříč portály, stavy, ceny; `sale-status.js` — co je
„Prodáno“ a co „Čeká na ověření“; `sale-stats.js` — cena prodeje: ověřená, jinak odhad
poslední inzerované ceny −10 %, případně sleva odvozená z ověřených prodejů). Chat tak neříká jiná čísla
než Statistiky. U každé statistiky nástroj vrací, kolik bytů je za číslem a kolik z toho jsou odhady
(`zakladCeny`), **rozpětí průměru za m² při jiné slevě** (`rozpetiPrumeruZaM2Kc`), odkud se sleva bere
(`slevaOdhadu`) a upozorní na malý vzorek; model je instruován, ať to řekne.

**Dvě sekce = dva servery.** Sekce se volí proměnnou `TRH_REGION` (jako všude), takže se
do nastavení klienta zapíšou dva servery a model může sekce porovnávat:

```json
{
  "mcpServers": {
    "trh-bytu-usti": {
      "command": "node",
      "args": ["C:/Users/roman/Documents/Hlídací pes/trh-bytu/mcp-server.js"]
    },
    "trh-bytu-nachod": {
      "command": "node",
      "args": ["C:/Users/roman/Documents/Hlídací pes/trh-bytu/mcp-server.js"],
      "env": { "TRH_REGION": "nachod" }
    }
  }
}
```

Do Claude Desktop: *Nastavení → Vývojář → Upravit konfiguraci* (soubor
`%APPDATA%Claudeclaude_desktop_config.json`; k existujícím serverům jen přidej tyto
dva), pak Claude Desktop **úplně restartuj**. Cesta musí být absolutní a `node` v PATH.

**Co se děje s daty.** Do chatu jdou jen výsledky nástrojů (u `detail_bytu` i tvoje
poznámka k bytu); soubory ani klíče se nečtou. Odkazy na byty (`http://localhost:4321/byt/…`)
fungují, když appka běží.

**Bez závislostí.** Protokol (JSON-RPC po řádcích přes stdio: `initialize`, `ping`,
`tools/list`, `tools/call`) je napsaný ručně v `mcp-protocol.js` — oficiální SDK by do
`package.json` (sdíleného s hlídacím psem, který ho instaluje na GitHub Actions) přitáhla
desítky balíčků. Kompatibilita je ověřená oficiálním klientem SDK (mimo repo).
Ruční spuštění `node trh-bytu/mcp-server.js` vypíše jen jeden řádek „připraven“ (na
stderr) a čeká na zprávy na vstupu — ukončí se Ctrl+C; k běžnému používání ho spouští
klient sám.

## Vědomá omezení (v1)

- **Rezervaci u Bazoše appka nepozná** — Bazoš ji nemá. U bytu, který je jen
  na Bazoši, se stav pozná až zmizením z nabídky (`removed`) — bez
  rozlišení, jestli šlo o rezervaci, prodej, nebo že majitel inzerát prostě
  stáhl z jiného důvodu.
- **Popis u RealityMIX appka nezíská** — na jejich detailu se dotahuje až
  přes JavaScript na klientovi, v syrovém HTML není. Fotky a základní údaje
  (dispozice, m², cena) u RealityMIX fungují normálně.
- **Fotky u Sreality appka nezíská** — jejich CDN vrací na každý pokus o
  stažení "401 Unauthorized", bez ohledu na hlavičky (ověřeno naostro).
  Zbytek (popis, dispozice, m², cena) u Sreality funguje normálně. U
  ostatních 4 portálů se fotky stahují bez problémů.
