// Fabrique les fichiers des bornes d'Alvolt : france.bin, europe.bin et leur résumé, bornes.json.
//
//   node bornes.mjs <dossier de travail> [dossier de sortie]
//
// Le robot (.github/workflows/actualiser.yml) le lance deux fois par semaine. À la main,
// sans dossier de sortie, il met à jour ceux livrés avec l'appli (assets/bornes). Les
// sources manquantes du dossier de travail sont téléchargées (environ 350 Mo) ; vider ce
// dossier pour tout rafraîchir.
//
// Sources, toutes libres et sans clé :
//   - France : base nationale (transport.data.gouv.fr), Licence Ouverte 2.0
//   - Allemagne : registre de la Bundesnetzagentur, CC BY 4.0
//   - Pays-Bas : opendata.ndw.nu, données ouvertes
//   - complément en France et autres pays : © les contributeurs d'OpenStreetMap, ODbL
//   - noms de villes : geo.api.gouv.fr et GeoNames (CC BY 4.0)
// Mélanger OpenStreetMap à d'autres bases oblige à garder le résultat libre : les
// fichiers produits sont sous licence ODbL et doivent être fournis à qui les demande.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const WORK = process.argv[2];
if (!WORK) throw new Error('usage : node bornes.mjs <dossier de travail> [dossier de sortie]');
const OUT = process.argv[3] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'bornes');
/** Change avec la forme des fichiers : une appli qui en attend une autre garde les siens. */
const FORMAT = 2;
/** Baisse au-delà de laquelle une source est sûrement incomplète : rien n'est écrit. */
const MAX_DROP = 0.1;
const COUNTRIES = ['FR', 'MC', 'AD', 'BE', 'LU', 'CH', 'IT', 'ES', 'PT', 'DE', 'NL', 'AT', 'GB'];
/** Pays placés dans le fichier ouvert d'office ; les autres ne se chargent qu'en sortant de France. */
const HOME = new Set(['FR', 'MC', 'AD']);

// ---- Téléchargement ----

const file = (...p) => path.join(WORK, ...p);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, to) {
  if (fs.existsSync(to)) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} : HTTP ${r.status}`);
  fs.writeFileSync(to, Buffer.from(await r.arrayBuffer()));
  console.log('téléchargé', path.basename(to));
}
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
async function osm(country) {
  const to = file('osm', `${country}.json`);
  if (fs.existsSync(to)) return;
  const q = `[out:json][timeout:170];area["ISO3166-1"="${country}"][admin_level=2]->.a;nwr[amenity=charging_station](area.a);out center tags qt;`;
  for (let i = 0; i < 10; i++) {
    try {
      const r = await fetch(OVERPASS[i % OVERPASS.length], { method: 'POST', body: new URLSearchParams({ data: q }), headers: { 'user-agent': 'charger-base-builder/1.0' } });
      const text = await r.text();
      const data = JSON.parse(text);
      if (data.remark || !data.elements?.length) throw new Error(data.remark ?? 'réponse vide');
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, text);
      console.log('téléchargé OpenStreetMap', country, data.elements.length);
      return;
    } catch {
      await pause(6000 * (i + 1)); // serveurs partagés et gratuits : on insiste sans les bousculer
    }
  }
  throw new Error(`OpenStreetMap ${country} : serveurs occupés, relancer plus tard`);
}
async function german() {
  const to = file('de', 'register.csv');
  if (fs.existsSync(to)) return;
  const page = await fetch('https://www.bundesnetzagentur.de/DE/Fachthemen/ElektrizitaetundGas/E-Mobilitaet/start.html').then((r) => r.text());
  const link = page.match(/href="([^"]+Ladesaeulenregister[^"]+\.csv[^"]*)"/i)?.[1];
  if (!link) throw new Error('registre allemand : lien introuvable');
  await get(new URL(link.replace(/&amp;/g, '&'), 'https://www.bundesnetzagentur.de/').href, to);
}
await Promise.all([
  get('https://proxy.transport.data.gouv.fr/resource/consolidation-transport-irve-statique', file('fr', 'statique.csv')),
  get('https://proxy.transport.data.gouv.fr/resource/consolidation-nationale-irve-dynamique', file('fr', 'etat.csv')),
  get('https://geo.api.gouv.fr/communes?fields=nom,code,centre,population&format=json', file('communes', 'communes.json')),
  get('https://download.geonames.org/export/dump/cities500.zip', file('villes', 'cities500.zip')),
  get('https://opendata.ndw.nu/charging_point_locations.geojson.gz', file('nl', 'points.geojson.gz')),
  german(),
]);
for (const c of COUNTRIES) await osm(c);

// ---- Lecture ----

/** Lignes d'un CSV, guillemets compris, sans tout garder en mémoire. */
async function* csv(from, separator) {
  const sep = separator.charCodeAt(0);
  let field = '';
  let row = [];
  let quoted = false;
  for await (const chunk of fs.createReadStream(from, { encoding: 'utf8', highWaterMark: 1 << 20 })) {
    let start = 0;
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk.charCodeAt(i);
      if (quoted) {
        if (c !== 34) continue;
        field += chunk.slice(start, i);
        start = i + 1;
        if (chunk.charCodeAt(i + 1) === 34) {
          field += '"';
          start = ++i + 1;
        } else quoted = false;
      } else if (c === 34) {
        field += chunk.slice(start, i);
        start = i + 1;
        quoted = true;
      } else if (c === sep || c === 10) {
        row.push((field + chunk.slice(start, i)).replace(/\r$/, ''));
        field = '';
        start = i + 1;
        if (c === 10) {
          yield row;
          row = [];
        }
      }
    }
    field += chunk.slice(start);
  }
  if (field || row.length) yield [...row, field];
}

/** Points dont l'état (libre, occupé, hors service) est publié en direct. */
const followed = new Set();
for await (const row of csv(file('fr', 'etat.csv'), ',')) if (row[0]) followed.add(row[0]);
followed.delete('id_pdc_itinerance');
/** Empreinte d'un identifiant sur 32 bits (FNV-1a) ; l'appli fait le même calcul (live.ts). */
function print(id) {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return h >>> 0;
}
// Deux identifiants de même empreinte seraient confondus : mieux vaut ne suivre aucun des deux.
const prints = new Map();
for (const id of followed) prints.set(print(id), (prints.get(print(id)) ?? 0) + 1);
for (const id of followed) if (prints.get(print(id)) > 1) followed.delete(id);

const RAD = Math.PI / 180;
const meters = (a, b) => Math.hypot((a.lat - b.lat) * 111_195, (a.lng - b.lng) * 111_195 * Math.cos(((a.lat + b.lat) / 2) * RAD));

/** Recherche rapide autour d'un point (cases d'environ `size` mètres). */
class Grid {
  constructor(size) {
    this.step = size / 111_195;
    this.cells = new Map();
  }
  key(i, j) {
    return i * 10_000_000 + j;
  }
  add(p) {
    const k = this.key(Math.floor(p.lat / this.step), Math.floor(p.lng / this.step));
    const cell = this.cells.get(k);
    if (cell) cell.push(p);
    else this.cells.set(k, [p]);
  }
  /** Points à moins de `radius` mètres, avec leur distance. */
  near(p, radius) {
    const i = Math.floor(p.lat / this.step);
    const j = Math.floor(p.lng / this.step);
    const di = Math.ceil(radius / 111_195 / this.step);
    const dj = Math.ceil(radius / (111_195 * Math.cos(p.lat * RAD)) / this.step);
    const out = [];
    for (let a = -di; a <= di; a++)
      for (let b = -dj; b <= dj; b++)
        for (const q of this.cells.get(this.key(i + a, j + b)) ?? []) {
          const d = meters(p, q);
          if (d <= radius) out.push({ q, d });
        }
    return out;
  }
  nearest(p, radii) {
    for (const r of radii) {
      const found = this.near(p, r);
      if (found.length) return found.reduce((a, b) => (b.d < a.d ? b : a));
    }
    return null;
  }
}

// Villes : communes françaises, et GeoNames ailleurs (noms ramenés à la langue du pays).
const LOCAL = { Rome: 'Roma', Milan: 'Milano', Turin: 'Torino', Florence: 'Firenze', Naples: 'Napoli', Venice: 'Venezia', Genoa: 'Genova', Padua: 'Padova', Mantua: 'Mantova', Syracuse: 'Siracusa', Seville: 'Sevilla', Munich: 'München', Cologne: 'Köln', Nuremberg: 'Nürnberg', Hanover: 'Hannover', Vienna: 'Wien', Geneva: 'Genève', Lucerne: 'Luzern', Brussels: 'Bruxelles', Antwerp: 'Antwerpen', Ghent: 'Gent', Bruges: 'Brugge', Lisbon: 'Lisboa', 'The Hague': 'Den Haag' };
const communes = new Map();
const frenchTowns = new Grid(4000);
for (const c of JSON.parse(fs.readFileSync(file('communes', 'communes.json'), 'utf8'))) {
  if (!c.centre) continue;
  const town = { lng: c.centre.coordinates[0], lat: c.centre.coordinates[1], name: c.nom, code: c.code };
  communes.set(c.code, town);
  frenchTowns.add(town);
}
function unzipFirst(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const dir = buf.readUInt32LE(end + 16);
  const size = buf.readUInt32LE(dir + 20);
  const local = buf.readUInt32LE(dir + 42);
  const data = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  return zlib.inflateRawSync(buf.subarray(data, data + size)).toString('utf8');
}
const otherTowns = new Grid(4000);
for (const line of unzipFirst(fs.readFileSync(file('villes', 'cities500.zip'))).split('\n')) {
  const c = line.split('\t');
  if (COUNTRIES.includes(c[8]) && c[8] !== 'FR') otherTowns.add({ lat: +c[4], lng: +c[5], name: LOCAL[c[1]] ?? c[1] });
}
const ordinal = (n) => (n === 1 ? '1er' : `${n}e`);
function townOf(p, country, code) {
  if (country !== 'FR') return otherTowns.nearest(p, [3000, 9000, 25_000])?.q.name;
  const district = /^(75|69|13)([123]\d\d)$/.exec(code ?? '');
  if (district && !communes.has(code)) {
    const n = +code % (district[1] === '69' ? 380 : 100);
    if (n >= 1 && n <= 20) return `${{ 75: 'Paris', 69: 'Lyon', 13: 'Marseille' }[district[1]]} ${ordinal(n)}`;
  }
  const town = communes.get(code) ?? frenchTowns.nearest(p, [4000, 12_000, 40_000])?.q;
  // Le département suit le nom : il distingue les homonymes et sert à vérifier les adresses.
  return !town || town.name === 'Paris' ? town?.name : `${town.name} (${town.code.slice(0, town.code.startsWith('97') ? 3 : 2)})`;
}

// Enseignes : une seule écriture par réseau.
const ALIAS = [
  [/tesla/i, 'Tesla Supercharger'], [/ionity/i, 'Ionity'], [/^electra\b/i, 'Electra'], [/fastned/i, 'Fastned'], [/fres?h?mile/i, 'Freshmile'],
  [/power ?dot/i, 'Power Dot'], [/\blidl\b/i, 'Lidl'], [/\baldi\b/i, 'Aldi'], [/leclerc/i, 'E.Leclerc'], [/carrefour/i, 'Carrefour'], [/intermarch|^ITM\b/i, 'Intermarché'],
  [/auchan/i, 'Auchan'], [/\bikea\b/i, 'Ikea'], [/indigo/i, 'Indigo'], [/q-?park/i, 'Q-Park'], [/effia/i, 'Effia'], [/saemes/i, 'Saemes'],
  [/total ?energies|^total\b/i, 'TotalEnergies'], [/engie/i, 'Engie Vianeo'], [/izivia|sodetrel/i, 'Izivia'], [/allego/i, 'Allego'], [/driveco/i, 'Driveco'], [/^bump/i, 'Bump'],
  [/e[- ]?totem/i, 'e-Totem'], [/ze-?watt/i, 'Zewatt'], [/electric 55|\be55c\b|^fr\*y55$/i, 'Electric 55'], [/qovoltis/i, 'Qovoltis'], [/belib/i, "Belib'"], [/mobive/i, 'Mobive'],
  [/ouest charge/i, 'Ouest Charge'], [/\be-?born\b/i, 'eborn'], [/r[ée]v[ée]o/i, 'Révéo'], [/pass ?pass/i, 'Pass Pass Électrique'], [/easy ?charge/i, 'Easy Charge'],
  [/stations?-e\b/i, 'Stations-e'], [/zunder/i, 'Zunder'], [/shell/i, 'Shell Recharge'], [/\bbp pulse|aral pulse/i, 'bp pulse'], [/enbw/i, 'EnBW'], [/enel ?x/i, 'Enel X Way'],
  [/be ?charge|plenitude/i, 'Plenitude On The Road'], [/iberdrola/i, 'Iberdrola'], [/endesa/i, 'Endesa X Way'], [/repsol/i, 'Repsol'], [/wenea/i, 'Wenea'], [/atlante/i, 'Atlante'],
  [/\bmodulo\b/i, 'Modulo'], [/50 ?five/i, '50five'], [/chargelec 36/i, 'Chargelec 36'], [/^r3 spv/i, 'R3'], [/mousquetaires/i, 'Les Mousquetaires'], [/^waat\b/i, 'WAAT'],
  [/bouygues/i, 'Bouygues Énergies'], [/eiffage/i, 'Eiffage Énergie'], [/citeos/i, 'Citeos'], [/porsche/i, 'Porsche'], [/milence/i, 'Milence'], [/(super|hyper|syst[eè]me) ?u\b/i, 'Système U'],
  [/partage ma borne/i, 'Partage Ma Borne'], [/zeenco/i, 'Zeenco'], [/bornevo/i, 'Bornevo'], [/^sor[ée]gies/i, 'Sorégies'], [/\bla ?recharge\b/i, 'La Recharge'], [/e-?motum/i, 'e-motum'],
  [/saint-[ée]tienne/i, 'Saint-Étienne Métropole'], [/^seeyousun/i, 'SeeYouSun'], [/evzen/i, 'EVzen'], [/qwello/i, 'Qwello'], [/e-?flux/i, 'E-Flux by Road'], [/^carglass/i, 'Carglass'], [/^edf-/i, 'EDF'],
  [/\bie ?charge\b/i, 'IECharge'], [/chargepoint/i, 'ChargePoint'], [/vattenfall/i, 'Vattenfall InCharge'], [/e\.on/i, 'E.ON'], [/\bewe go/i, 'EWE Go'], [/pod ?point/i, 'Pod Point'], [/instavolt/i, 'InstaVolt'], [/gridserve/i, 'Gridserve'],
];
const NOTHING = /^(inconnu|mairie|non concern[ée]|n\/?a|null|none|unknown|aucun|sans|-|\.|\d+|[a-z]+_\d+)?$/i;
/** Réseaux qui exploitent leurs propres stations, mais déclarent souvent comme enseigne la ville, la rue, le parking ou leur prestataire. */
const OWN_NETWORK = /\bie ?charge\b|shell recharge|plenitude|^electra\b|^e\.? ?leclerc\b/i;
function brandOf(...names) {
  for (const raw of names) {
    let s = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (NOTHING.test(s)) continue;
    const known = ALIAS.find(([test]) => test.test(s));
    if (known) return known[1];
    s = s
      .split(/\s*[|;]\s*/)[0]
      .replace(/^(CPO|SASU?|SARL|SCI)\s+/i, '')
      .replace(/^r[ée]seau de (re)?charge( groupe)?\s+/i, '')
      .replace(/\(?\bFR\*\w+\)?/g, '')
      .replace(/[\s,]+(SAS|SARL|SA|SASU|GmbH( & Co\.? ?KG)?|mbH|AG|e\.? ?K\.?|KG|UG|S\.?r\.?l\.?|S\.?p\.?A\.?|S\.?L\.?U?\.?|B\.?V\.?|N\.?V\.?|Ltd\.?|Limited|SE)\.?$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    // « MAIRIE DE BLOIS » → « Mairie de Blois » ; les sigles restent en capitales.
    if (s === s.toUpperCase() && /[A-ZÀ-Ý]{4,}.* .*[A-ZÀ-Ý]{2,}|^[A-ZÀ-Ý-]{7,}$/.test(s)) s = s.toLowerCase().replace(/(^|[\s'’-])(?!(?:de|du|des|la|le|les|et|en|sur|d|l)\b)(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
    if (s.length > 34) s = s.slice(0, 33).replace(/\s+\S*$/, '') + '…';
    if (s.length > 1 && !NOTHING.test(s)) return s;
  }
  return '';
}

const number = (v) => (Number.isFinite(+v) ? +v : 0);
/** Puissance écrite librement (« 22 kW », « 22000 », « 7,4kW;22 kW ») → kW. */
function power(text) {
  let best = 0;
  for (const part of String(text ?? '').split(/[;/|]/)) {
    const m = /(\d+(?:[.,]\d+)?)\s*(k?)\s*(w|va)?/i.exec(part);
    if (!m) continue;
    let kw = +m[1].replace(',', '.');
    if (kw > 1000 || (m[3] && !m[2])) kw /= 1000;
    if (kw >= 1 && kw <= 1000) best = Math.max(best, kw);
  }
  return best;
}

/** Relevés bruts : un par point de charge, borne ou lieu selon la source. */
const raw = [];
const stats = {};
const skip = (why) => (stats[why] = (stats[why] ?? 0) + 1);

const frenchOsm = new Grid(200);
for (const e of JSON.parse(fs.readFileSync(file('osm', 'FR.json'), 'utf8')).elements) {
  const p = { lat: e.lat ?? e.center?.lat, lng: e.lon ?? e.center?.lon };
  if (p.lat != null) frenchOsm.add(p);
}

let head = null;
for await (const row of csv(file('fr', 'statique.csv'), ',')) {
  if (!head) {
    head = Object.fromEntries(row.map((name, i) => [name, i]));
    continue;
  }
  if (row.length < 40) continue;
  const v = (name) => row[head[name]] ?? '';
  const p = { lat: number(v('consolidated_latitude')), lng: number(v('consolidated_longitude')) };
  let kw = number(v('puissance_nominale'));
  if (kw > 1000) kw /= 1000;
  const yes = (name) => v(name) === 'true';
  if (kw <= 0) kw = yes('prise_type_combo_ccs') || yes('prise_type_chademo') ? 50 : yes('prise_type_2') ? 22 : 3;
  if (yes('station_deux_roues') && kw < 7) {
    skip('FR deux-roues');
    continue;
  }
  let code = v('code_insee_commune');
  const town = communes.get(code);
  // Loin de la commune déclarée (Guyane : communes immenses) : l'un des deux est faux. La
  // position est gardée si le code postal ou OpenStreetMap la confirme. Des réseaux
  // entiers ont leurs adresses mélangées alors que tous leurs emplacements sont bons.
  if (!town || meters(p, town) > (code.startsWith('973') ? 200_000 : 30_000)) {
    const real = frenchTowns.nearest(p, [4000, 20_000])?.q;
    const post = /\b(\d{2})\d{3}\b/.exec(v('adresse_station'))?.[1];
    if (!real || (town && !real.code.startsWith(post) && !frenchOsm.near(p, 200).length)) {
      skip('FR position fausse');
      continue;
    }
    if (town) code = '';
  }
  const id = v('id_pdc_itinerance');
  // `delete` : un point écrit deux fois n'est suivi qu'à un endroit.
  const live = followed.delete(id) ? print(id) : null;
  const names = [v('nom_enseigne'), v('nom_operateur'), v('nom_amenageur')];
  const brand = OWN_NETWORK.test(names[1]) ? brandOf(names[1]) : brandOf(...names);
  raw.push({ ...p, country: 'FR', code, brand, kw, n: 1, reserved: v('condition_acces') === 'Accès réservé', live });
}
const french = raw.length;

head = null;
for await (const row of csv(file('de', 'register.csv'), ';')) {
  if (!head) {
    if (row.includes('Breitengrad')) head = Object.fromEntries(row.map((name, i) => [name.trim(), i]));
    continue;
  }
  const v = (name) => row[head[name]] ?? '';
  const p = { lat: number(v('Breitengrad').replace(',', '.')), lng: number(v('Längengrad').replace(',', '.')) };
  if (!(p.lat > 47 && p.lat < 55.2 && p.lng > 5.5 && p.lng < 15.3) || (v('Status') && !/betrieb/i.test(v('Status')))) {
    skip('DE écartées');
    continue;
  }
  const plugs = [1, 2, 3, 4, 5, 6].map((i) => power(v(`Nennleistung Stecker${i}`))).filter(Boolean);
  const n = Math.max(1, Math.min(60, number(v('Anzahl Ladepunkte'))));
  const kw = plugs.length ? Math.max(...plugs) : power(v('Nennleistung Ladeeinrichtung [kW]').replace(',', '.'));
  raw.push({ ...p, country: 'DE', brand: brandOf(v('Anzeigename (Karte)'), v('Betreiber')), kw: kw || 22, n, reserved: false });
}

for (const f of JSON.parse(zlib.gunzipSync(fs.readFileSync(file('nl', 'points.geojson.gz'))).toString('utf8')).features) {
  const [lng, lat] = f.geometry?.coordinates ?? [];
  const o = f.properties ?? {};
  if (!(lat > 50.7 && lat < 53.7 && lng > 3.2 && lng < 7.3)) {
    skip('NL écartées');
    continue;
  }
  const brand = brandOf(o.operator_name, o.owner_name, o.suboperator_name);
  for (const a of o.availabilities ?? []) raw.push({ lat, lng, country: 'NL', brand, kw: (a.power_max ?? 0) / 1000 || 11, n: Math.max(1, a.total ?? 1), reserved: false });
}

// ---- Regroupement par lieu ----

const SAME_BRAND_M = 60;
const SAME_PLACE_M = 25;
const key = (brand) => brand.toLowerCase();
/** 0 : normale, 1 : rapide (dès 50 kW), 2 : très rapide (dès 150 kW). */
const speed = (kw) => (kw >= 149 ? 2 : kw >= 49 ? 1 : 0);

function gather(rows) {
  const sites = [];
  const byBrand = new Map();
  for (const r of rows) {
    const k = `${r.country}/${key(r.brand)}`;
    let grid = byBrand.get(k);
    if (!grid) byBrand.set(k, (grid = new Grid(SAME_BRAND_M)));
    let site = grid.nearest(r, [SAME_BRAND_M])?.q;
    if (!site) {
      site = { lat: r.lat, lng: r.lng, country: r.country, code: r.code, brand: r.brand, points: [0, 0, 0], kw: 0, open: 0, total: 0, osm: !!r.osm, live: [] };
      grid.add(site);
      sites.push(site);
    }
    site.points[speed(r.kw)] += r.n;
    site.kw = Math.max(site.kw, r.kw);
    site.total += r.n;
    if (!r.reserved) site.open += r.n;
    if (r.live != null) site.live.push(r.live);
  }
  // Même endroit, enseignes différentes : un seul repère, au nom de la plus grande.
  sites.sort((a, b) => b.total - a.total);
  const grid = new Grid(SAME_PLACE_M);
  const out = [];
  for (const s of sites) {
    const same = grid.nearest(s, [SAME_PLACE_M])?.q;
    if (!same) {
      grid.add(s);
      out.push(s);
      continue;
    }
    s.points.forEach((n, i) => (same.points[i] += n));
    same.kw = Math.max(same.kw, s.kw);
    same.total += s.total;
    same.open += s.open;
    same.live.push(...s.live);
    same.brand ||= s.brand;
  }
  return out;
}

const official = gather(raw);
const officialCount = Object.fromEntries(['FR', 'DE', 'NL'].map((c) => [c, official.filter((s) => s.country === c).length]));

// ---- OpenStreetMap : ce que les registres officiels n'ont pas ----

function fromOsm(e, country) {
  const t = e.tags ?? {};
  const lat = e.lat ?? e.center?.lat;
  const lng = e.lon ?? e.center?.lon;
  if (lat == null || lng == null) return null;
  if (/^(no|private|employees|members|residents)$/.test(t.access ?? '') || t.motorcar === 'no') return null;
  const socket = (name) => Object.keys(t).some((k) => k.startsWith(`socket:${name}`) && t[k] !== 'no' && t[k] !== '0');
  const car = t.motorcar === 'yes' || t.motorcar === 'designated' || ['type2', 'chademo', 'type3', 'type1', 'tesla'].some(socket);
  if (!car && (/^(yes|designated|only)$/.test(t.bicycle ?? '') || t.scooter === 'yes' || /bike|v[ée]lo|bici|fahrrad|trottinette|bosch/i.test([t.name, t.operator, t.brand, t.network, t.description, t.manufacturer].join(' ')))) return null;
  const count = (name) => Math.min(100, parseInt(t[`socket:${name}`], 10) || 0);
  const dc = socket('type2_combo') || socket('chademo') || socket('tesla_supercharger');
  const dcKw = Math.max(power(t['socket:type2_combo:output']), power(t['socket:tesla_supercharger_ccs:output']), power(t['socket:tesla_supercharger:output']), power(t['socket:chademo:output'])) || (dc ? Math.max(50, power(t['charging_station:output'])) : 0);
  const dcCount = dc ? Math.max(1, count('type2_combo'), count('tesla_supercharger_ccs'), count('tesla_supercharger'), count('chademo')) : 0;
  const acCount = count('type2') + count('type2_cable');
  const told = parseInt(t['capacity:motorcar'] ?? t.capacity, 10) || 0;
  // Plus de 40 places, sans autant de prises : presque toujours une puissance ou une tension notée au mauvais endroit.
  const places = told > 40 && told > 3 * (dcCount + acCount) ? 0 : told;
  const total = Math.max(dcCount, places || acCount || 1);
  const acKw = Math.min(43, Math.max(power(t['socket:type2:output']), power(t['socket:type2_cable:output']), dc ? 0 : power(t['charging_station:output'])));
  const base = { lat, lng, country, osm: true, brand: brandOf(t.brand, t.operator, t.network, t.name), reserved: /^(customers|permit)$/.test(t.access ?? '') };
  const out = [];
  if (dcCount) out.push({ ...base, kw: dcKw, n: dcCount });
  const ac = total - dcCount;
  if (ac > 0) out.push({ ...base, kw: acKw || (socket('type2') || !socket('typee') ? 22 : 3), n: ac });
  return out;
}

const words = (s) => key(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length > 3);
const alike = (a, b) => key(a) === key(b) || words(a).some((w) => words(b).includes(w));
const known = new Grid(150);
official.forEach((s) => known.add(s));
const extra = [];
for (const country of COUNTRIES) {
  const found = [];
  for (const e of JSON.parse(fs.readFileSync(file('osm', `${country}.json`), 'utf8')).elements) {
    const rows = fromOsm(e, country);
    if (rows) found.push(...rows);
    else skip(`${country} OpenStreetMap écartées`);
  }
  let added = 0;
  const sites = gather(found);
  for (const s of sites) {
    // Déjà connue : même réseau à 250 m, réseau non précisé à 120 m, ou n'importe lequel à 50 m.
    if (known.near(s, 250).some(({ q, d }) => d <= 50 || (d <= 120 && (!s.brand || !q.brand)) || alike(s.brand, q.brand))) continue;
    extra.push(s);
    added++;
  }
  console.log(`OpenStreetMap ${country} : ${sites.length} lieux, ${added} ajoutés`);
}

// ---- Écriture ----

const WORLD = 2 ** 24; // la carte du monde, côté en unités : environ 1,6 m chez nous
function place(s) {
  const sin = Math.sin(s.lat * RAD);
  s.x = Math.min(WORLD - 1, Math.max(0, Math.round(((s.lng + 180) / 360) * WORLD)));
  s.y = Math.min(WORLD - 1, Math.max(0, Math.round((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * WORLD)));
  // Ordre en « Z » : les lieux d'une même case de carte se suivent, à tous les zooms.
  let code = 0;
  for (let bit = 0; bit < 16; bit++) code += (((s.x >> (bit + 8)) & 1) + 2 * ((s.y >> (bit + 8)) & 1)) * 4 ** bit;
  s.z = code;
}

// Écriture la plus courante de chaque enseigne.
const spellings = new Map();
for (const s of [...official, ...extra]) {
  const forms = spellings.get(key(s.brand)) ?? spellings.set(key(s.brand), new Map()).get(key(s.brand));
  forms.set(s.brand, (forms.get(s.brand) ?? 0) + 1);
}
const spell = (brand) => [...spellings.get(key(brand))].sort((a, b) => (b[0] !== b[0].toUpperCase()) - (a[0] !== a[0].toUpperCase()) || b[1] - a[1])[0][0];

function pack(sites) {
  sites.forEach(place);
  sites.sort((a, b) => a.z - b.z || a.x - b.x || a.y - b.y);
  const table = () => {
    const index = new Map([['', 0]]);
    return { of: (v) => index.get(v ?? '') ?? index.set(v, index.size).get(v), list: () => [...index.keys()] };
  };
  const brands = table();
  const towns = table();
  const powers = table();
  const n = sites.length;
  // Une colonne après l'autre, octets de poids fort à part : le fichier se compresse bien mieux.
  const cols = Array.from({ length: 17 }, () => new Uint8Array(n));
  const many = {}; // plus de 255 prises : trop pour un octet
  let last = 0;
  sites.forEach((s, i) => {
    const step = s.z - last;
    last = s.z;
    for (let b = 0; b < 4; b++) cols[b][i] = Math.floor(step / 256 ** b) % 256;
    cols[4][i] = s.x & 255;
    cols[5][i] = s.y & 255;
    for (let k = 0; k < 3; k++) cols[6 + k][i] = Math.min(255, s.points[k]);
    if (s.points.some((p) => p > 255)) many[i] = s.points;
    cols[9][i] = powers.of(s.kw > 100 ? Math.round(s.kw / 5) * 5 : Math.round(s.kw));
    cols[10][i] = (s.osm ? 1 : 0) + (s.open ? 0 : 2);
    const brand = brands.of(spell(s.brand));
    const town = towns.of(townOf(s, s.country, s.code));
    cols[11][i] = brand & 255;
    cols[12][i] = brand >> 8;
    cols[13][i] = town & 255;
    cols[14][i] = town >> 8;
    cols[15][i] = s.live.length & 255;
    cols[16][i] = s.live.length >> 8;
  });
  // Points suivis en direct : leurs empreintes, lieu après lieu.
  const live = Uint32Array.from(sites.flatMap((s) => s.live.sort((a, b) => a - b)));
  if (powers.list().length > 256 || brands.list().length > 65_535 || towns.list().length > 65_535) throw new Error('tables trop grandes');
  const head = { n, date: DATE, live: live.length, powers: powers.list().map(Number), brands: brands.list(), towns: towns.list(), many };
  // Texte en ASCII pur : l'appli le relit sans décodeur.
  const text = Buffer.from(JSON.stringify(head).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`), 'latin1');
  const size = Buffer.alloc(8);
  size.write(`BRN${FORMAT}`, 'latin1');
  size.writeUInt32LE(text.length, 4);
  // Rien de suivi (pays voisins) : les deux dernières colonnes ne serviraient à rien.
  const all = Buffer.concat([size, text, ...(live.length ? cols : cols.slice(0, 15)), Buffer.from(live.buffer)]);
  const points = sites.reduce((t, s) => t + s.total, 0);
  console.log(`${n} lieux, ${points} points de charge dont ${live.length} suivis en direct, ${brands.list().length} enseignes, ${towns.list().length} villes, ${Math.round(all.length / 1024)} Ko (${Math.round(zlib.deflateSync(all, { level: 9 }).length / 1024)} Ko compressé)`);
  return { all, sum: { size: all.length, places: n, points, live: live.length } };
}

console.log('relevés France', french, '| lieux officiels', JSON.stringify(officialCount), '| écartés', JSON.stringify(stats));
const DATE = new Date().toISOString().slice(0, 10);
const made = {
  france: pack([...official, ...extra].filter((s) => HOME.has(s.country))),
  europe: pack([...official, ...extra].filter((s) => !HOME.has(s.country))),
};

// Une source tombée en panne donnerait une base à trous : mieux vaut garder la précédente.
const INDEX = path.join(OUT, 'bornes.json');
const before = fs.existsSync(INDEX) ? JSON.parse(fs.readFileSync(INDEX, 'utf8')) : null;
for (const [name, { sum }] of Object.entries(made)) {
  for (const key of ['places', 'points', 'live']) {
    const had = before?.[name]?.[key] ?? 0;
    if (sum[key] < had * (1 - MAX_DROP)) throw new Error(`${name} : ${sum[key]} ${key} au lieu de ${had}, rien n'est remplacé`);
  }
}
fs.mkdirSync(OUT, { recursive: true });
for (const [name, { all }] of Object.entries(made)) fs.writeFileSync(path.join(OUT, `${name}.bin`), all);
fs.writeFileSync(INDEX, `${JSON.stringify({ format: FORMAT, date: DATE, france: made.france.sum, europe: made.europe.sum }, null, 2)}\n`);
