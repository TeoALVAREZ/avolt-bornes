// Les offres suivies : où est leur grille officielle, comment la lire, et à quels moments
// chaque prix s'applique. Rien ici ne vient d'un comparateur.
//
// Une offre se décrit par des « créneaux », essayés dans l'ordre ; le premier qui convient
// donne le prix « ligne.niveau » de la grille :
//   row     year, summer, winter, week, rest (week-end et fériés), chosen (jour choisi), blue, white, red
//   tier    super (super creuses), off (creuses), full (pleines)
//   months  mois concernés ; hours : plages « HH:MM », ou « own » = heures creuses du compteur
//   days    « rest » ou « chosen » ; colors : couleurs du jour publiées par RTE
//
// kind : fixed   = prix hors taxes bloqué à la signature, chacun garde sa grille
//        indexed = suit le tarif réglementé ; free = révisable par le fournisseur

const SUMMER = [4, 5, 6, 7, 8, 9, 10];
const WINTER = [11, 12, 1, 2, 3];
const MONTHS = ['janv', 'fevr', 'mars', 'avri', 'mai', 'juin', 'juil', 'aout', 'sept', 'octo', 'nove', 'dece'];

const number = (s) => Number(s.replace(',', '.'));
/** Nombres d'une ligne de tableau. */
const numbers = (line) => (line.match(/\d+(?:,\d+)?/g) ?? []).map(number);
const plain = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[’`]/g, "'").replace(/[\s|]+/g, ' ');

/** La grille a changé de forme : mieux vaut ne rien lire que lire de travers. */
export function must(text, ...patterns) {
  for (const p of patterns) if (!p.test(text)) throw new Error(`texte attendu introuvable : ${p}`);
}
function line(lines, pattern) {
  const found = lines.find((l) => pattern.test(l));
  if (!found) throw new Error(`ligne introuvable : ${pattern}`);
  return found;
}

/** « 15 septembre 2026 », « 1er | aout 2026 », « 1 déc. 2026 », « 21/10/2026 », « août 2026 » → AAAA-MM-JJ. */
export function dateIn(text) {
  const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const t = plain(text);
  const digits = /(\d{2})\/(\d{2})\/(\d{4})/.exec(t);
  if (digits) return iso(digits[3], +digits[2], +digits[1]);
  const words = /(?:(\d{1,2}) ?(?:er)? )?(janv|fevr|mars|avri|mai|juin|juil|aout|sept|octo|nove|dec)[a-z.]* (\d{4})/.exec(t);
  if (!words) throw new Error(`date introuvable : ${text.slice(0, 80)}`);
  return iso(words[3], MONTHS.findIndex((m) => m.startsWith(words[2])) + 1, +(words[1] ?? 1));
}

// --- EDF : une page par offre, prix TTC en centimes ---

const EDF = 'https://particulier.edf.fr/content/dam/2-Actifs/Documents/Offres/';
const EDF_PAGE = 'https://particulier.edf.fr/fr/accueil/electricite-gaz/';
/** Prix de la ligne « 6 kVA », après la puissance et l'abonnement. */
const edfRow = (lines, start, count) => {
  const all = numbers(line(lines, start));
  const at = all.indexOf(6);
  const prices = all.slice(at + 2, at + 2 + count).map((c) => c / 100);
  if (prices.length !== count) throw new Error('colonnes manquantes');
  return prices;
};
const edfDate = (lines) => dateIn(line(lines, /applicable/i).replace(/.*applicable/i, ''));
const same = (...v) => {
  if (new Set(v).size !== 1) throw new Error(`prix attendus identiques : ${v.join(' ')}`);
  return v[0];
};

const own = [
  { row: 'year', tier: 'off', hours: 'own' },
  { row: 'year', tier: 'full' },
];
const REST = { row: 'rest', tier: 'off', days: 'rest' };
const CHOSEN = { row: 'chosen', tier: 'off', days: 'chosen' };
const WEEK_OFF = { row: 'week', tier: 'off', hours: 'own' };
const WEEK = { row: 'week', tier: 'full' };

/** Horaires et mois de Zen Estival, écrits en toutes lettres sur la page de l'offre. */
export function estivalSlots(page) {
  const t = plain(page);
  const slots = [];
  for (const [row, from, to] of [['summer', /ete du 1er (\w+) au \d+ (\w+)/, /hiver du 1er/], ['winter', /hiver du 1er (\w+) au \d+ (\w+)/, /pilotez|$/]]) {
    const start = from.exec(t);
    if (!start) throw new Error(`saison introuvable : ${row}`);
    const rest = t.slice(start.index + start[0].length);
    const part = rest.slice(0, to.exec(rest)?.index ?? 900);
    const [a, b] = [start[1], start[2]].map((m) => MONTHS.findIndex((x) => m.startsWith(x.slice(0, 3))) + 1);
    if (!a || !b) throw new Error('mois illisibles');
    const months = [];
    for (let m = a; ; m = (m % 12) + 1) {
      months.push(m);
      if (m === b) break;
    }
    const hours = { super: [], off: [], full: [] };
    for (const m of part.matchAll(/(\d\d:\d\d) - (\d\d:\d\d) heures (pleines|super creuses|creuses)/g)) {
      hours[m[3] === 'pleines' ? 'full' : m[3] === 'creuses' ? 'off' : 'super'].push([m[1], m[2]]);
    }
    if (!hours.super.length || !hours.off.length || !hours.full.length || !wholeDay([...hours.super, ...hours.off, ...hours.full])) throw new Error(`horaires incomplets : ${row}`);
    slots.push({ row, tier: 'super', months, hours: hours.super }, { row, tier: 'off', months, hours: hours.off }, { row, tier: 'full', months });
  }
  return slots;
}

const minutes = (h) => +h.slice(0, 2) * 60 + +h.slice(3);
/** Les plages couvrent-elles exactement 24 heures ? */
const wholeDay = (ranges) => ranges.reduce((sum, [a, b]) => sum + ((minutes(b) - minutes(a) + 1440) % 1440), 0) === 1440;

/** Horaires de Charge'Heures, écrits sur la page de l'offre. */
export function chargeHeuresSlots(page) {
  const t = plain(page);
  const h = (v) => `${String(+v % 24).padStart(2, '0')}:00`;
  const cheap = /super creuses entre (\d+) ?h et (\d+) ?h/.exec(t);
  const off = /heures creuses de (\d+) ?h a (\d+) ?h et de (\d+) ?h a (\d+) ?h/.exec(t);
  if (!cheap || !off) throw new Error('horaires introuvables');
  return [
    { row: 'year', tier: 'super', hours: [[h(cheap[1]), h(cheap[2])]] },
    { row: 'year', tier: 'off', hours: [[h(off[1]), h(off[2])], [h(off[3]), h(off[4])]] },
    { row: 'year', tier: 'full' },
  ];
}

const OCTO_NIGHT = ['21:00', '07:00'];
const TOTAL = 'https://www.totalenergies.fr/fileadmin/Digital/Groupe/PDF/Documents_contractuels/Particuliers/Tarifs_TotalEnergies/fr/';

/**
 * read(lignes, { page, trv }) → { from, ttc | ht, big?, slots? }, prix en € par kWh.
 * « ht » quand la grille donne les prix hors taxes ; sinon ils sont déduits des prix TTC.
 */
export const OFFERS = [
  {
    id: 'vert-auto',
    supplier: 'EDF',
    name: 'Vert Électrique Auto',
    kind: 'free',
    pdf: `${EDF}grille-prix-vert-electrique-auto.pdf`,
    slots: own,
    read(lines) {
      const text = plain(lines.join(' '));
      must(text, /vert electrique auto/, /pleines creuses 6 /);
      const [full, off] = edfRow(lines, /^6 \| /, 2);
      return { from: edfDate(lines), ttc: { 'year.off': off, 'year.full': full } };
    },
  },
  {
    id: 'zen-estival',
    supplier: 'EDF',
    name: 'Zen Estival',
    kind: 'free',
    pdf: `${EDF}grille-prix-zen-estival.pdf`,
    page: `${EDF_PAGE}zen-estival.html`,
    read(lines, { page }) {
      const text = plain(lines.join(' '));
      must(text, /zen estival/, /creuses ete creuses ete pleines ete creuses hiver creuses hiver pleines hiver/, /heures super heures heures heures super heures heures/);
      const [a, b, c, d, e, f] = edfRow(lines, /^6 \| /, 6);
      return {
        from: edfDate(lines),
        ttc: { 'summer.super': a, 'summer.off': b, 'summer.full': c, 'winter.super': d, 'winter.off': e, 'winter.full': f },
        slots: estivalSlots(page),
      };
    },
  },
  {
    id: 'zen-we',
    supplier: 'EDF',
    name: 'Zen Week-End',
    kind: 'free',
    pdf: `${EDF}grille-prix-zen-week-end.pdf`,
    slots: [REST, WEEK],
    read(lines) {
      must(plain(lines.join(' ')), /zen week-end/, /option week-end \(ttc\) option heures creuses \+ we/);
      const [week, rest] = edfRow(lines, /^6 \| 15|^6 \| \d+,\d+ \| \d+,\d+ \| \d+,\d+ \| 9/, 2);
      return { from: edfDate(lines), ttc: { 'week.full': week, 'rest.off': rest } };
    },
  },
  {
    id: 'zen-we-hc',
    supplier: 'EDF',
    name: 'Zen Week-End + HC',
    kind: 'free',
    pdf: `${EDF}grille-prix-zen-week-end.pdf`,
    slots: [REST, WEEK_OFF, WEEK],
    read(lines) {
      must(plain(lines.join(' ')), /option week-end \(ttc\) option heures creuses \+ we/);
      // « 3 | 12,13 | 22,85 | 17,10 | 6 | 15,86 | pleines semaine | creuses semaine | pleines WE | creuses WE »
      const [full, off, restFull, restOff] = edfRow(lines, /^3 \| .* \| 6 \| /, 4);
      return { from: edfDate(lines), ttc: { 'week.off': off, 'week.full': full, 'rest.off': same(restFull, restOff) } };
    },
  },
  {
    id: 'zen-we-plus',
    supplier: 'EDF',
    name: 'Zen Week-End Plus',
    kind: 'free',
    pdf: `${EDF}grille-prix-zen-week-end-plus.pdf`,
    pick: [1, 3, 5],
    slots: [REST, CHOSEN, WEEK],
    read(lines) {
      must(plain(lines.join(' ')), /zen week-end plus/, /option we \+ jour choisi\* \(ttc\) option heures creuses/, /entre le lundi, mercredi ou vendredi/);
      const [week, rest, chosen] = edfRow(lines, /^6 \| \d+,\d+ \| \d+,\d+ \| \d+,\d+ \| \d+,\d+$/, 3);
      return { from: edfDate(lines), ttc: { 'week.full': week, 'rest.off': rest, 'chosen.off': chosen } };
    },
  },
  {
    id: 'zen-we-plus-hc',
    supplier: 'EDF',
    name: 'Zen Week-End Plus + HC',
    kind: 'free',
    pdf: `${EDF}grille-prix-zen-week-end-plus.pdf`,
    pick: [1, 3, 5],
    slots: [REST, CHOSEN, WEEK_OFF, WEEK],
    read(lines) {
      must(plain(lines.join(' ')), /option we \+ jour choisi\* \(ttc\) option heures creuses/, /entre le lundi, mercredi ou vendredi/);
      const [full, off, ...others] = edfRow(lines, /^6 \| \d+,\d+( \| \d+,\d+){6}$/, 6);
      const rest = same(...others);
      return { from: edfDate(lines), ttc: { 'week.off': off, 'week.full': full, 'rest.off': rest, 'chosen.off': rest } };
    },
  },
  {
    id: 'octo',
    supplier: 'Octopus Energy',
    name: 'OctoSaisons',
    kind: 'fixed',
    // Octopus change d'adresse à chaque grille : la plus récente est retrouvée par son nom.
    find: /\/grille-tarifaire-octosaisons[^/]*\.pdf$/i,
    slots: [
      { row: 'summer', tier: 'off', months: SUMMER, hours: [OCTO_NIGHT, ['11:00', '17:00']] },
      { row: 'summer', tier: 'full', months: SUMMER },
      { row: 'winter', tier: 'off', months: WINTER, hours: [OCTO_NIGHT] }, // même prix un jour rouge
      { row: 'red', tier: 'full', months: WINTER, colors: ['RED'] },
      { row: 'winter', tier: 'full', months: WINTER, colors: ['BLUE', 'WHITE'] },
    ],
    read(lines) {
      const text = plain(lines.join(' '));
      must(text, /octosaisons/, /hiver \(nov-mars\) ete \(avril-oct\) jours rouges/);
      const start = lines.findIndex((l) => /^prix htt/i.test(l));
      const [a, b, c, d, e, f] = octoRow(lines.slice(start), 6);
      return {
        from: dateIn(line(lines, /applicable au/i)),
        ht: { 'summer.off': d, 'summer.full': c, 'winter.off': b, 'winter.full': a, 'red.off': same(f, b), 'red.full': e },
      };
    },
  },
  {
    id: 'octo-eco',
    supplier: 'Octopus Energy',
    name: 'Éco Fixe 2 saisons',
    kind: 'fixed',
    find: /\/grille-tarifaire-eco-?fixe[^/]*base[^/]*\.pdf$/i,
    slots: [
      { row: 'summer', tier: 'full', months: SUMMER },
      { row: 'winter', tier: 'full', months: WINTER },
    ],
    read(lines) {
      const { from, small, big } = ecoFixe(lines);
      const flat = ([a, b, c, d]) => ({ 'summer.full': same(c, d), 'winter.full': same(a, b) });
      return { from, ht: flat(small), big: flat(big) };
    },
  },
  {
    id: 'octo-eco-hc',
    supplier: 'Octopus Energy',
    name: 'Éco Fixe 2 saisons HC',
    kind: 'fixed',
    find: /\/grille-tarifaire-eco-?fixe[^/]*hphc[^/]*\.pdf$/i,
    slots: [
      { row: 'summer', tier: 'off', months: SUMMER, hours: 'own' },
      { row: 'summer', tier: 'full', months: SUMMER },
      { row: 'winter', tier: 'off', months: WINTER, hours: 'own' },
      { row: 'winter', tier: 'full', months: WINTER },
    ],
    read(lines) {
      const { from, small, big } = ecoFixe(lines);
      const pairs = ([a, b, c, d]) => ({ 'summer.off': d, 'summer.full': c, 'winter.off': b, 'winter.full': a });
      return { from, ht: pairs(small), big: pairs(big) };
    },
  },
  {
    id: 'charge-heures',
    supplier: 'TotalEnergies',
    name: 'Charge’Heures',
    kind: 'free',
    pdf: `${TOTAL}grille-tarifaire-charge-heures-particuliers.pdf`,
    page: 'https://www.totalenergies.fr/particuliers/electricite/offres-d-electricite/offre-charge-heures',
    read(lines, { page }) {
      must(plain(lines.join(' ')), /offre charge'heures/, /heures pleines heures creuses heures super creuses/);
      const v = numbers(line(lines, /^6 kVA \| /).replace(/^6 kVA/, ''));
      return {
        from: dateIn(line(lines, /offre charge.heures - /i)),
        ht: { 'year.super': v[6], 'year.off': v[4], 'year.full': v[2] },
        ttcSeen: { 'year.super': v[7], 'year.off': v[5], 'year.full': v[3] },
        slots: chargeHeuresSlots(page),
      };
    },
  },
  {
    id: 'access-hc',
    supplier: 'TotalEnergies',
    name: 'Access HC',
    kind: 'indexed',
    pdf: `${TOTAL}grille-tarifaire-access-particuliers.pdf`,
    slots: own,
    read(lines) {
      must(plain(lines.join(' ')), /indexee sur le trve pour l'electricite/, /remise de 10% sur le prix ht du kwh/);
      const v = numbers(/ 6 kVA (.*)$/.exec(line(lines, /^3 kVA .* 6 kVA /).replace(/\s*\|\s*/g, ' '))[1]);
      return {
        from: dateIn(line(lines, /^offre .*\d{4}$/i)),
        ht: { 'year.off': v[8], 'year.full': v[4] },
        ttcSeen: { 'year.off': v[9], 'year.full': v[5] },
      };
    },
  },
  {
    id: 'elec-car',
    supplier: 'ENGIE',
    name: 'Elec’Car 1 an',
    kind: 'indexed',
    pdf: 'https://particuliers.engie.fr/content/dam/pdf/fiches-descriptives/fiche-descriptive-elec-car.pdf',
    slots: own,
    read(lines) {
      must(plain(lines.join(' ')), /l'offre elec'car/, /heures pleines heures creuses \(kva\) htt ttc\* htt ttc\* htt ttc\*/, /indexes pendant la duree du contrat sur le tarif/);
      const v = numbers(line(lines, /^6 \| (?:[\d,]+ \| ){5}[\d,]+$/));
      return {
        from: dateIn(line(lines, /^grille tarifaire - /i)),
        ht: { 'year.off': v[5], 'year.full': v[3] },
        ttcSeen: { 'year.off': v[6], 'year.full': v[4] },
      };
    },
  },
  {
    id: 'primeo-hc',
    supplier: 'Primeo Énergie',
    name: 'Essentielle Verte HC',
    kind: 'indexed',
    pdf: 'https://particuliers.primeo-energie.fr/wp-content/uploads/GT-FD-Offre-Essentielle-Verte.pdf',
    slots: own,
    // Sa grille est une image ; mais le prix est, par contrat, celui du tarif réglementé moins 5 %.
    read(lines, { trv }) {
      const cut = /prix du kwh ht est (\d+) ?% inferieur au trv en vigueur/.exec(plain(lines.join(' ')));
      if (!cut) throw new Error('remise introuvable');
      const k = 1 - +cut[1] / 100;
      return { from: trv.from, ht: { 'year.off': trv.ht[0] * k, 'year.full': trv.ht[1] * k } };
    },
  },
];

/** Prix d'une grille Octopus : la première ligne faite de `count` prix. */
function octoRow(lines, count) {
  const v = numbers(line(lines, new RegExp(`^0,\\d+(?: \\| 0,\\d+){${count - 1}}$`)));
  if (v.length !== count) throw new Error('colonnes manquantes');
  return v;
}

function ecoFixe(lines) {
  must(plain(lines.join(' ')), /hiver \(nov-mars\) ete \(avril-oct\)/, /heures pleines heures creuses heures pleines heures creuses/, /bloques pendant 2 an/);
  const start = lines.findIndex((l) => /^prix htt/i.test(l));
  const htt = lines.slice(start < 0 ? 0 : start);
  // 3 et 6 kVA ont chacun leur ligne ; à partir de 9 kVA, une seule pour toutes.
  const small = numbers(line(htt, /^6 \| [\d,]+(?: \| 0,\d+){4}$/)).slice(2);
  return { from: dateIn(line(lines, /applicable au/i)), small, big: octoRow(htt, 4) };
}
