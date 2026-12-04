#!/bin/bash
# Sauvegarde de nuit de la bibliothèque 3D vers le NAS.
# - courant/    : dernier état de la bibliothèque
# - historique/ : versions modifiées ou supprimées, un dossier par date, purgé après RETENTION_DAYS
# Ne fait jamais de miroir strict : une suppression côté SSD ne supprime rien définitivement avant RETENTION_DAYS.
set -u
SRC="${SRC:-/mnt/bibliotheque}"
NAS_MOUNT="${NAS_MOUNT:-/mnt/nas-bibliotheque}"
DEST="${DEST:-$NAS_MOUNT/Bibliotheque3D}"
RETENTION_DAYS="${RETENTION_DAYS:-60}"
LOG="${LOG:-/var/log/backup-bibliotheque.log}"
LOCK=/run/backup-bibliotheque.lock

log() { echo "$(date '+%F %T') $*" >> "$LOG"; }

exec 9>"$LOCK"
flock -n 9 || { log "Déjà en cours, abandon."; exit 0; }

mountpoint -q "$SRC" || { log "ERREUR : $SRC n'est pas monté (SSD absent) — rien copié."; exit 1; }
mountpoint -q "$NAS_MOUNT" || { log "ERREUR : $NAS_MOUNT n'est pas monté (NAS absent) — rien copié."; exit 1; }
# Garde-fou : un SSD monté mais vide ne doit pas vider la sauvegarde
[ -n "$(ls -A "$SRC" 2>/dev/null | grep -v '^lost+found$')" ] || { log "ERREUR : $SRC est vide — abandon par sécurité."; exit 1; }

DAY=$(date +%F)
mkdir -p "$DEST/courant" "$DEST/historique/$DAY" || { log "ERREUR : création des dossiers impossible."; exit 1; }

log "Début (source $SRC)."
# Pas de -o/-g/-p : le NAS (CIFS) ne les conserve pas ; --modify-window pour la précision des dates CIFS
rsync -rtD --delete --modify-window=2 --exclude 'lost+found/' --exclude '.Trashes/' --exclude '.fseventsd/' --exclude '.Spotlight-V100/' \
  --backup --backup-dir="$DEST/historique/$DAY" \
  "$SRC/" "$DEST/courant/" >> "$LOG" 2>&1
RC=$?
if [ $RC -ne 0 ] && [ $RC -ne 24 ]; then log "ERREUR rsync (code $RC)."; exit $RC; fi

# Dossier du jour vide : on le retire
rmdir "$DEST/historique/$DAY" 2>/dev/null
# Purge des historiques plus vieux que RETENTION_DAYS
find "$DEST/historique" -mindepth 1 -maxdepth 1 -type d -mtime +"$RETENTION_DAYS" -exec rm -rf {} + >> "$LOG" 2>&1
log "Terminé."
