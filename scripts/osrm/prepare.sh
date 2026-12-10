#!/bin/bash
# Prépare les données OSRM (profil voiture) pour le Québec. À lancer sur une
# machine avec Docker et au moins 4 Go de RAM libres (pas sur le VPS de prod).
# Résultat : $OUT/quebec-roads.osrm.* (environ 0,9 Go), à copier sur le serveur.
# Usage : scripts/osrm/prepare.sh [dossier de sortie]
set -euo pipefail
OUT=${1:-$PWD/osrm-data}
IMG=ghcr.io/project-osrm/osrm-backend:latest
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$OUT/profiles"
cd "$OUT"
if [ ! -f quebec-latest.osm.pbf ]; then
  curl -fL -o quebec-latest.osm.pbf https://download.geofabrik.de/north-america/canada/quebec-latest.osm.pbf
fi
# Routes seulement : l'extraction passe de plus de 6 Go de RAM à environ 3 Go.
osmium tags-filter quebec-latest.osm.pbf w/highway w/route=ferry r/type=restriction \
  -o quebec-roads.osm.pbf --overwrite
# Profil voiture d'OSRM avec speed_reduction = 1,0 (voir docs/osrm.md).
rm -rf profiles && mkdir -p profiles
docker run --rm --entrypoint cp -v "$OUT/profiles:/out" "$IMG" -r /opt/lib /out/lib
cp "$HERE/car-guertech.lua" profiles/car.lua
docker run --rm -v "$OUT:/data" "$IMG" osrm-extract -p /data/profiles/car.lua /data/quebec-roads.osm.pbf
docker run --rm -v "$OUT:/data" "$IMG" osrm-contract /data/quebec-roads.osrm
echo "Prêt : $OUT/quebec-roads.osrm"
