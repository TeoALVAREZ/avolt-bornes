// Publie les fichiers fabriqués par bornes.mjs, depuis une copie du dépôt public :
//
//   node publier.mjs <dossier des fichiers> <adresse du dépôt>
//
// - branche « base » : france.bin et europe.bin, toujours en un seul commit, pour que le
//   dépôt ne grossisse pas avec le temps ;
// - branche « main » : bornes.json, le résumé que l'appli lit en premier. Il dit dans quel
//   commit prendre les fichiers : elle ne peut donc pas mélanger deux versions.
//
// Ce commit sur « main » compte aussi comme de l'activité : sans elle, GitHub arrête les
// robots des dépôts publics au bout de 60 jours.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [from, remote] = process.argv.slice(2);
if (!remote) throw new Error('usage : node publier.mjs <dossier des fichiers> <adresse du dépôt>');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const robot = ['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com'];

const summary = JSON.parse(fs.readFileSync(path.join(from, 'bornes.json'), 'utf8'));
const title = `Bornes du ${summary.date}`;

fs.rmSync(path.join(from, '.git'), { recursive: true, force: true });
fs.copyFileSync('LICENSE', path.join(from, 'LICENSE'));
fs.writeFileSync(path.join(from, '.gitattributes'), '*.bin binary\n');
git(from, 'init', '-q', '-b', 'base');
git(from, 'add', '.gitattributes', 'LICENSE', 'france.bin', 'europe.bin');
git(from, ...robot, 'commit', '-q', '-m', title);
git(from, 'push', '-q', '-f', remote, 'base');

fs.writeFileSync('bornes.json', `${JSON.stringify({ ...summary, commit: git(from, 'rev-parse', 'HEAD') }, null, 2)}\n`);
git('.', 'add', 'bornes.json');
git('.', ...robot, 'commit', '-q', '-m', title);
git('.', 'push', '-q', remote, 'HEAD:main');
console.log(`${title} : publiées`);
