#!/bin/bash
# Sauvegarde de nuit de la bibliothèque 3D vers le NAS, avec les réglages NAS déjà saisis dans FilaFlow
# (IP, partage, compte, mot de passe : Paramètres › Sauvegarde de FilaFlow). Rien n'est recopié ailleurs.
# - Bibliotheque3D/courant/    : dernier état de la bibliothèque
# - Bibliotheque3D/historique/ : versions modifiées ou supprimées, un dossier par date, purgé après RETENTION_DAYS
# Pas de miroir strict : une suppression sur le SSD ne supprime rien définitivement avant RETENTION_DAYS.
# Doit être lancé en root (cron.d). Le NAS est monté le temps de la copie, puis démonté.
set -u
SRC="${SRC:-/mnt/bibliotheque}"
FILAFLOW_DIR="${FILAFLOW_DIR:-/opt/filaflow/backend}"
NAS_MOUNT="${NAS_MOUNT:-/mnt/nas-bibliotheque}"
NAS_SUBDIR="${NAS_SUBDIR:-Bibliotheque3D}"
RETENTION_DAYS="${RETENTION_DAYS:-60}"
LOG="${LOG:-/var/log/backup-bibliotheque.log}"
LOCK=/run/backup-bibliotheque.lock
CRED=/run/backup-bibliotheque.cred

log() { echo "$(date '+%F %T') $*" >> "$LOG"; }
MOUNTED_BY_ME=0
cleanup() {
  rm -f "$CRED"
  if [ "$MOUNTED_BY_ME" = 1 ]; then umount "$NAS_MOUNT" 2>>"$LOG" || umount -l "$NAS_MOUNT" 2>>"$LOG"; fi
}
trap cleanup EXIT

exec 9>"$LOCK"
flock -n 9 || { log "Déjà en cours, abandon."; exit 0; }

mountpoint -q "$SRC" || { log "ERREUR : $SRC n'est pas monté (SSD absent) — rien copié."; exit 1; }
# Garde-fou : un SSD monté mais vide ne doit pas vider la sauvegarde
[ -n "$(ls -A "$SRC" 2>/dev/null | grep -v '^lost+found$')" ] || { log "ERREUR : $SRC est vide — abandon par sécurité."; exit 1; }

# Réglages NAS de FilaFlow (le mot de passe est déchiffré avec la clé de FilaFlow)
[ -f "$FILAFLOW_DIR/crypto.js" ] || { log "ERREUR : FilaFlow introuvable dans $FILAFLOW_DIR."; exit 1; }
umask 077
NAS=$(cd "$FILAFLOW_DIR" && CRED="$CRED" node -e '
require("dotenv").config();
const fs=require("fs"), db=require("./db"), {decrypt}=require("./crypto");
(async()=>{
  const [r]=await db.query("SELECT key_name, value FROM settings WHERE key_name IN (\"backup_nas_ip\",\"backup_nas_share\",\"backup_nas_user\",\"backup_nas_password\")");
  const s={}; r.forEach(x=>s[x.key_name]=x.value||"");
  if(!s.backup_nas_ip||!s.backup_nas_share){console.error("NAS non configuré dans FilaFlow");process.exit(2);}
  let pw=""; if(s.backup_nas_password){try{pw=decrypt(s.backup_nas_password);}catch(_){pw=s.backup_nas_password;}}
  fs.writeFileSync(process.env.CRED,"username="+s.backup_nas_user+"\npassword="+pw+"\n",{mode:0o600});
  console.log("//"+s.backup_nas_ip+"/"+s.backup_nas_share);
  process.exit(0);
})().catch(e=>{console.error(e.message);process.exit(1);});
' 2>>"$LOG")
[ -n "$NAS" ] && [ -s "$CRED" ] || { log "ERREUR : lecture des réglages NAS de FilaFlow impossible."; exit 1; }

mkdir -p "$NAS_MOUNT"
if ! mountpoint -q "$NAS_MOUNT"; then
  mount -t cifs "$NAS" "$NAS_MOUNT" -o "credentials=$CRED,iocharset=utf8,file_mode=0660,dir_mode=0770,vers=3.0" 2>>"$LOG" \
    || { log "ERREUR : montage du NAS ($NAS) impossible — rien copié."; exit 1; }
  MOUNTED_BY_ME=1
fi
rm -f "$CRED"

DEST="$NAS_MOUNT/$NAS_SUBDIR"
DAY=$(date +%F)
mkdir -p "$DEST/courant" "$DEST/historique/$DAY" || { log "ERREUR : création des dossiers sur le NAS impossible."; exit 1; }

log "Début (source $SRC → $NAS/$NAS_SUBDIR)."
# Pas de -o/-g/-p : le NAS (CIFS) ne les conserve pas ; --modify-window pour la précision des dates CIFS
rsync -rtD --delete --modify-window=2 --exclude 'lost+found/' --exclude '.Trashes/' --exclude '.fseventsd/' --exclude '.Spotlight-V100/' \
  --backup --backup-dir="$DEST/historique/$DAY" \
  "$SRC/" "$DEST/courant/" >> "$LOG" 2>&1
RC=$?
if [ $RC -ne 0 ] && [ $RC -ne 24 ]; then log "ERREUR rsync (code $RC)."; exit $RC; fi

rmdir "$DEST/historique/$DAY" 2>/dev/null
find "$DEST/historique" -mindepth 1 -maxdepth 1 -type d -mtime +"$RETENTION_DAYS" -exec rm -rf {} + >> "$LOG" 2>&1
log "Terminé."
