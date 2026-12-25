# Base des bornes d'Alvolt

Lieux de recharge pour voitures électriques en France et dans dix pays voisins, réunis dans deux petits
fichiers que lit l'appli Android Alvolt. Un robot les refait chaque lundi et chaque jeudi.

*Electric vehicle charging places in France and ten nearby countries, merged from open data and rebuilt
twice a week for the Alvolt Android app. Free to reuse under the ODbL.*

| Fichier | Contenu |
|---|---|
| [`bornes.json`](bornes.json) | date, nombre de lieux et commit où prendre les fichiers |
| [`france.bin`](../../raw/base/france.bin) | France, Monaco et Andorre |
| [`europe.bin`](../../raw/base/europe.bin) | Belgique, Luxembourg, Suisse, Italie, Espagne, Portugal, Allemagne, Pays-Bas, Autriche, Royaume-Uni |

Les fichiers `.bin` sont dans la branche `base`, toujours réduite à la dernière version.

## Sources et licence

- France : [base nationale des points de recharge](https://transport.data.gouv.fr/datasets/base-nationale-des-points-de-recharge-pour-vehicules-electriques-en-france-irve), Licence Ouverte 2.0
- Allemagne : [Ladesäulenregister](https://www.bundesnetzagentur.de/DE/Fachthemen/ElektrizitaetundGas/E-Mobilitaet/start.html), Bundesnetzagentur, CC BY 4.0
- Pays-Bas : [NDW](https://opendata.ndw.nu/), données ouvertes
- Autres pays et compléments : © les contributeurs d'[OpenStreetMap](https://www.openstreetmap.org/copyright), ODbL
- Noms de villes : [geo.api.gouv.fr](https://geo.api.gouv.fr) et [GeoNames](https://www.geonames.org), CC BY 4.0

La base obtenue est sous [licence ODbL](LICENSE) : réutilisation libre, en citant ces sources et en
gardant la même licence. Elle est fournie telle quelle, sans garantie : vérifie une borne avant d'y aller.

## Refaire les fichiers

    node --max-old-space-size=4096 bornes.mjs sources base

Node 22 ou plus récent, sans rien installer. Environ 350 Mo sont téléchargés dans `sources`.

## Format

1. Quatre caractères `BRN2`, puis la taille de l'en-tête sur quatre octets (petit-boutiste).
2. En-tête JSON : `n` lieux, `date`, `live` points suivis, tables `powers` (kW), `brands`, `towns`, et
   `many` (nombres de prises des lieux qui en ont plus de 255).
3. Colonnes de `n` octets, dans cet ordre :
   - 0 à 3 : écart avec le rang du lieu précédent, le rang étant la position dans une courbe en « Z » de
     2^16 cases de côté ;
   - 4 et 5 : place dans la case, en 256es (longitude, latitude, projection Mercator) ;
   - 6 à 8 : points de charge de moins de 50 kW, de 50 à 149 kW, de 150 kW et plus ;
   - 9 : puissance maximale, numéro dans `powers` ;
   - 10 : 1 = connu d'OpenStreetMap seulement, 2 = accès réservé ;
   - 11 et 12 : enseigne ; 13 et 14 : ville (numéros dans les tables, octet faible puis fort) ;
   - 15 et 16, si `live` n'est pas nul : nombre de points suivis en direct.
4. Si `live` n'est pas nul : pour chaque point suivi, lieu après lieu, l'empreinte FNV-1a sur 32 bits de son
   identifiant (`id_pdc_itinerance`), à chercher dans le fichier d'état de la base nationale.
