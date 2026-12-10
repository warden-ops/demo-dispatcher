# Temps de route avec OSRM (sans Google)

Le plan calcule les temps et les distances de route avec OSRM (OpenStreetMap).
Google reste possible si la facturation revient. L'estimation à vol d'oiseau
ne sert qu'en dernier recours, avec un avertissement rouge à l'écran.

Ordre des sources : OSRM (si `OSRM_URL` est défini), puis Google (si une clé
répond), puis estimation.

## Réglages (fichier .env du serveur)

| Variable | Rôle |
|---|---|
| `OSRM_URL` | Adresse d'OSRM. `http://127.0.0.1:5000` pour le serveur local, `https://router.project-osrm.org` pour la démo publique (temporaire). Vide : comportement d'avant. |
| `OSRM_MAX_COORDS` | Coordonnées par requête (200 en local, 100 sur la démo publique). |
| `OSRM_MAX_SNAP_M` | Un point à plus de 5 000 m d'une route de l'extrait (ex. un appel en Ontario) n'est pas routé par OSRM et garde l'estimation. |
| `GEOCODE_NOMINATIM_URL` | Géocodage OpenStreetMap pour les rares adresses sans coordonnées NetSuite. |

## Comportement

- OSRM local : matrice exacte entre tous les points distincts, en lots de 100
  (environ 0,13 s pour 200 x 200 points).
- Serveur public : secteurs d'environ 3 km, une requête par seconde, résultats
  gardés 7 jours dans `.cache/route-matrix.json`. Premier plan à froid : environ
  17 s de plus. Ensuite : 0,15 s.
- Deux appels au même endroit : 0 minute. Chaque trajet compte 1,5 min de
  stationnement, comme l'estimation.
- Trajets sans route trouvée : estimation pour ceux-là, avertissement
  « N trajet(s) sans réponse d'OSRM ».
- OSRM en panne : un seul essai par minute, puis Google s'il répond, puis
  estimation avec « Temps estimés, OSRM indisponible » en rouge.

## OSRM auto-hébergé sur le VPS : plan d'installation (rien n'est installé)

Mesures faites sur une autre machine avec le Québec (Geofabrik, 1,17 Go) :

| Étape | Durée | RAM max | Disque |
|---|---|---|---|
| Téléchargement de l'extrait Québec | environ 5 min | | 1,17 Go (temporaire) |
| Filtre routes (osmium) | 11 s | faible | 91 Mo |
| osrm-extract | 47 s | 3,0 Go | |
| osrm-contract (CH) | 204 s | 1,0 Go | |
| Fichiers prêts pour le serveur | | | 0,92 Go |
| osrm-routed en marche | | 0,6 Go | |

Sans le filtre routes, l'extraction du Québec complet dépasse 6 Go de RAM
(tuée par manque de mémoire). Préparer les données hors du VPS.

État du VPS (10 déc.) : 7,7 Go de RAM (environ 5,9 Go disponibles), disque à
92 % (6,5 Go libres, dont des copies de sauvegarde `demo-dispatcher.bak-*` de
0,7 Go chacune), 4 coeurs, Docker présent.

Étapes proposées (à faire seulement avec l'OK d'Alexandre) :

1. Sur une machine avec Docker : `scripts/osrm/prepare.sh /chemin/osrm-data` (environ 5 à 6 min).
2. Copier `quebec-roads.osrm.*` vers `/opt/osrm/` sur le VPS (0,92 Go, rsync).
3. Lancer : `docker run -d --name osrm --restart unless-stopped -p 127.0.0.1:5000:5000 -v /opt/osrm:/data ghcr.io/project-osrm/osrm-backend osrm-routed --algorithm ch --max-table-size 1000 --threads 2 /data/quebec-roads.osrm`
4. Ajouter `OSRM_URL=http://127.0.0.1:5000` au .env, puis `systemctl restart demo-dispatcher`.
5. Vérifier : un POST /api/dispatch-v2/plan renvoie `travelSource: "osrm"`.
6. Retour arrière : retirer `OSRM_URL` du .env et redémarrer.
7. Mise à jour des cartes : refaire l'étape 1 et 2 une fois par mois, puis `docker restart osrm`.

Pour libérer du disque avant : supprimer les anciennes sauvegardes
`/var/www/demo-dispatcher.bak-*` (à confirmer).

## Profil voiture

Le profil d'OSRM réduit toutes les limites de vitesse à 80 % (`speed_reduction
= 0.8`). Sur les appels du 10 déc. cela rend les trajets de plus de 100 km de 44 à
48 % plus longs que l'estimation calibrée (qui colle à Google sur les longs
trajets). `scripts/osrm/car-guertech.lua` est
le profil officiel avec `speed_reduction = 1.0` (seule différence). Avec lui,
OSRM colle à l'estimation calibrée jusqu'à 100 km (écart de 8 % à 2 %) et reste
17 à 22 % plus lent au-delà. Le serveur public OSRM utilise le profil par défaut
(0.8) : ses temps sont plus pessimistes.

## Limite connue

L'extrait couvre le Québec. Un appel hors Québec (Ontario, Maritimes) est trop
loin d'une route de l'extrait : il garde l'estimation à vol d'oiseau et le plan
affiche l'avertissement « sans réponse d'OSRM ». Pour les couvrir, ajouter les
extraits Geofabrik de l'Ontario (1,0 Go) et des Maritimes dans `prepare.sh`.
