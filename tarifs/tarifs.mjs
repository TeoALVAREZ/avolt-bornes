// Prix de l'électricité en France, relus chez ceux qui les fixent :
//
//   node tarifs.mjs <tarifs.json précédent> <tarifs.json à écrire>
//
// - tarif réglementé (Base, Heures creuses, Tempo) et taxes : fichiers de la CRE ;
// - autres offres : grilles officielles des fournisseurs, en PDF (voir offres.mjs).
//
// Une grille illisible, un prix invraisemblable ou un site en panne : l'offre garde ce qu'elle
// avait, les autres avancent, et la sortie vaut 2 pour que le passage soit signalé.
// Les anciennes grilles restent : une charge d'hier se paie au prix d'hier, et un client à prix
// bloqué garde la grille de sa signature.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { OFFERS } from './offres.mjs';

export const FORMAT = 1;
const VAT = 1.2;
const AGENT = { 'User-Agent': 'Mozilla/5.0 (compatible; releve de tarifs publics)' };
const round = (v) => Math.round(v * 1e5) / 1e5;

async function get(url) {
  const r = await fetch(url, { headers: AGENT, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r;
}

// --- Lecture d'un PDF : texte ligne par ligne, colonnes séparées par « | » ---

export async function pdfLines(data) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise;
  const out = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const { items } = await (await doc.getPage(p)).getTextContent();
    const rows = [];
    for (const { str, transform, width } of items) {
      if (!str?.trim()) continue;
      const [x, y] = [transform[4], transform[5]];
      let row = rows.find((r) => Math.abs(r.y - y) < 3);
      if (!row) rows.push((row = { y, items: [] }));
      row.items.push({ x, width, str });
    }
    for (const row of rows.sort((a, b) => b.y - a.y)) {
      let text = '';
      let end = null;
      for (const i of row.items.sort((a, b) => a.x - b.x)) {
        text += (end == null ? '' : i.x - end > 6 ? ' | ' : i.x - end > 1 ? ' ' : '') + i.str;
        end = i.x + i.width;
      }
      out.push(text.replace(/\s+/g, ' ').trim());
    }
  }
  return out;
}

const htmlText = (html) =>
  html
    .replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&eacute;/g, 'é')
    .replace(/&#39;|&rsquo;/g, "'")
    .replace(/\s+/g, ' ');

// --- Tarif réglementé, publié par la CRE sur data.gouv.fr ---

const CRE = 'https://www.data.gouv.fr/api/1/datasets/r/';
const CRE_FILES = ['c13d05e5-9e55-4d03-bf7e-042a2ade7e49', 'f7303b3a-93c7-4242-813d-84919034c416', '0c3d1d36-c412-4620-8566-e5cbb4fa2b5a'];
const OLDEST = '2025-02-01';

function csv(text) {
  const [head, ...lines] = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  const names = head.split(';').map((n) => n.trim());
  return lines.map((l) => Object.fromEntries(l.split(';').map((v, i) => [names[i], v.trim()])));
}
const num = (v) => Number((v ?? '').replace(',', '.'));
const isoDay = (v) => /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(v ?? '')?.slice(1).reverse().join('-');

/** Périodes { from, base, hphc, tempo, tax } en € TTC, comme l'appli les attend. */
export function creePeriods([base, hphc, tempo]) {
  const [b, h, t] = [base, hphc, tempo].map(csv);
  const starts = [...new Set(t.map((r) => isoDay(r.DATE_DEBUT)))].filter((d) => d >= OLDEST).sort();
  return starts.flatMap((from) => {
    const at = (list, kva) => list.filter((r) => r.P_SOUSCRITE === kva && isoDay(r.DATE_DEBUT) <= from).sort((x, y) => (isoDay(x.DATE_DEBUT) < isoDay(y.DATE_DEBUT) ? 1 : -1))[0];
    const [small, big, two, days] = [at(b, '6'), at(b, '9'), at(h, '6'), at(t, '6')];
    if (!small || !big || !two || !days) return [];
    const pair = (c) => [num(days[`PART_VARIABLE_HC${c}_TTC`]), num(days[`PART_VARIABLE_HP${c}_TTC`])];
    const taxes = ['HCBleu', 'HPBleu', 'HCBlanc', 'HPBlanc', 'HCRouge', 'HPRouge'].map((c) => num(days[`PART_VARIABLE_${c}_TTC`]) / VAT - num(days[`PART_VARIABLE_${c}_HT`]));
    const period = {
      from,
      base: [num(small.PART_VARIABLE_TTC), num(big.PART_VARIABLE_TTC)],
      hphc: [num(two.PART_VARIABLE_HC_TTC), num(two.PART_VARIABLE_HP_TTC)],
      tempo: { BLUE: pair('Bleu'), WHITE: pair('Blanc'), RED: pair('Rouge') },
      tax: round(taxes.reduce((x, y) => x + y, 0) / taxes.length),
    };
    const good = [...period.base, ...period.hphc, ...Object.values(period.tempo).flat()].every((v) => v > 0.02 && v < 3) && period.tax >= 0 && period.tax < 0.2;
    return good ? [{ period, ht: [num(two.PART_VARIABLE_HC_HT), num(two.PART_VARIABLE_HP_HT)] }] : [];
  });
}

/** Accise exacte annoncée au 1er août 2026 ; les autres sont déduites des prix, à 0,02 centime près. */
const KNOWN_TAX = { '2026-08-01': 0.03062, '2026-02-01': 0.03085, '2025-08-01': 0.02998, '2025-02-01': 0.0337 };

// --- Une grille lue est-elle crédible ? ---

const inForce = (list, day) => list.filter((p) => p.from <= day).at(-1);

/** Prix hors taxes de la grille, vérifiés ; une erreur si quelque chose cloche. */
export function checkGrid(read, slots, previous, periods, today) {
  const { from } = read;
  const limit = new Date(Date.parse(today) + 75 * 86_400_000).toISOString().slice(0, 10);
  if (!(from >= '2025-01-01' && from <= limit)) throw new Error(`date douteuse : ${from}`);
  const tax = inForce(periods, from)?.tax;
  if (tax == null) throw new Error('taxe inconnue');
  const clean = (ht) => {
    const wanted = [...new Set(slots.map((s) => `${s.row}.${s.tier}`))];
    for (const k of wanted) if (!(k in ht)) throw new Error(`prix manquant : ${k}`);
    for (const [k, v] of Object.entries(ht)) {
      if (!(v > 0.03 && v < 1.2)) throw new Error(`prix invraisemblable : ${k} ${v}`);
      const [row, tier] = k.split('.');
      const above = tier === 'super' ? (ht[`${row}.off`] ?? ht[`${row}.full`]) : tier === 'off' ? ht[`${row}.full`] : undefined;
      if (above != null && v > above) throw new Error(`heures creuses plus chères que les pleines : ${k}`);
    }
    return Object.fromEntries(Object.entries(ht).map(([k, v]) => [k, round(v)]));
  };
  for (const [k, v] of Object.entries(read.ttcSeen ?? {})) {
    if (Math.abs((read.ht[k] + tax) * VAT - v) > 0.0008) throw new Error(`hors taxes et TTC ne vont pas ensemble : ${k} ${read.ht[k]} ${v}`);
  }
  const ht = clean(read.ht ?? Object.fromEntries(Object.entries(read.ttc).map(([k, v]) => [k, v / VAT - tax])));
  const last = previous?.grids?.at(-1);
  // Un vrai changement de tarif ne double pas un prix : au-delà, c'est une colonne mal lue.
  for (const [k, v] of Object.entries(last?.ht ?? {})) if (ht[k] != null && Math.abs(ht[k] / v - 1) > 0.45) throw new Error(`écart trop grand : ${k} ${v} → ${ht[k]}`);
  return { from, ht, ...(read.big ? { big: clean(read.big) } : {}) };
}

const sameGrid = (a, b) => {
  const [x, y] = [a, b].map((g) => JSON.stringify([g.ht, g.big ?? null].map((o) => o && Object.entries(o).sort())));
  return x === y;
};

/** Ajoute la grille si ses prix ont changé. Une grille du même jour, corrigée par le fournisseur, remplace l'ancienne. */
export function addGrid(grids, grid) {
  const last = grids.at(-1);
  if (last && (sameGrid(last, grid) || grid.from < last.from)) return grids;
  return [...grids.filter((g) => g.from !== grid.from), grid];
}

// --- Adresses des grilles d'Octopus, qui changent à chaque édition ---

const INDEX = 'https://raw.githubusercontent.com/NicolasPopy/elec-moins-chere-prix/main/data/offres.json';
/** Relevé public tenu par un particulier : seules les adresses officielles y sont prises, jamais les prix. */
async function octopusLinks() {
  const text = await (await get(INDEX)).text();
  return [...new Set(text.match(/https:\/\/a\.storyblok\.com\/f\/151412\/[^"\\\s]+\.pdf/g) ?? [])];
}

// --- Le passage complet ---

export async function run(previous, today = new Date().toISOString().slice(0, 10)) {
  const problems = [];
  const attempt = async (name, work) => {
    try {
      return await work();
    } catch (e) {
      problems.push(`${name} : ${e.message}`);
      return null;
    }
  };

  const read = await attempt('CRE', async () => {
    const list = creePeriods(await Promise.all(CRE_FILES.map(async (id) => (await get(CRE + id)).text())));
    if (!list.length) throw new Error('aucune période lue');
    return list.map(({ period, ht }) => ({ period: { ...period, tax: KNOWN_TAX[period.from] ?? period.tax }, ht }));
  });
  const periods = [...new Map([...(previous.periods ?? []), ...(read ?? []).map((r) => r.period)].map((p) => [p.from, p])).values()].sort((a, b) => (a.from < b.from ? -1 : 1));
  const now = read?.filter((r) => r.period.from <= today).at(-1);

  const links = OFFERS.some((o) => o.find) ? await attempt('adresses Octopus', octopusLinks) : [];
  const files = new Map();
  const once = (url, how) => {
    if (!files.has(url)) files.set(url, get(url).then(how));
    return files.get(url);
  };
  const asLines = async (r) => pdfLines(new Uint8Array(await r.arrayBuffer()));

  const offers = await Promise.all(
    OFFERS.map(async (o) => {
      const before = previous.offers?.find((p) => p.id === o.id);
      const pdfs = o.pdf ? [o.pdf] : [...new Set([...(links ?? []).filter((u) => o.find.test(u)), before?.source].filter(Boolean))];
      const next = await attempt(o.id, async () => {
        if (!pdfs.length) throw new Error('adresse de la grille introuvable');
        const page = o.page ? await once(o.page, async (r) => htmlText(await r.text())) : '';
        const seen = [];
        for (const url of pdfs) seen.push({ url, read: o.read(await once(url, asLines), { page, trv: now && { from: now.period.from, ht: now.ht } }) });
        const { url, read: grid } = seen.sort((a, b) => (a.read.from < b.read.from ? -1 : 1)).at(-1);
        const slots = grid.slots ?? o.slots;
        return { slots, source: url, grids: addGrid(before?.grids ?? [], checkGrid(grid, slots, before, periods, today)), checked: today };
      });
      const kept = next ?? before;
      if (!kept) return null;
      return {
        id: o.id,
        supplier: o.supplier,
        name: o.name,
        kind: o.kind,
        ...(o.pick ? { pick: o.pick } : {}),
        slots: kept.slots,
        grids: kept.grids,
        source: kept.source,
        checked: kept.checked,
      };
    }),
  );
  return { file: { format: FORMAT, date: today, periods, offers: offers.filter(Boolean) }, problems };
}

/** Une ligne par grille et par créneau : les différences restent lisibles sur GitHub. */
export const write = (file) => `${JSON.stringify(file, null, 1).replace(/\n {4,}/g, ' ').replace(/\n {3}(?=[\]}])/g, ' ')}\n`;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [from, to] = process.argv.slice(2);
  if (!to) throw new Error('usage : node tarifs.mjs <tarifs.json précédent> <tarifs.json à écrire>');
  const previous = fs.existsSync(from) ? JSON.parse(fs.readFileSync(from, 'utf8')) : {};
  const { file, problems } = await run(previous);
  if (!file.periods.length) throw new Error('aucun tarif');
  fs.writeFileSync(to, write(file));
  const tax = file.periods.at(-1).tax;
  for (const o of file.offers) {
    const g = o.grids.at(-1);
    console.log(o.checked === file.date ? 'lu    ' : 'ANCIEN', o.id.padEnd(15), g.from, Object.entries(g.ht).map(([k, v]) => `${k} ${((v + tax) * VAT).toFixed(4)}`).join('  '));
  }
  for (const p of problems) console.log('PROBLÈME', p);
  process.exitCode = problems.length ? 2 : 0;
}
