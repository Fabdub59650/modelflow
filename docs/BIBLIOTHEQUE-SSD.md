# Bibliothèque de modèles sur SSD (Pi + Samba + sauvegarde NAS)

Objectif : les fichiers des modèles (STL, 3MF…) vivent sur le SSD USB3 du Pi, sont partagés au Mac par Samba, et ModelFlow les **lit** (jamais d'écriture) pour afficher « Fichiers du dossier » dans chaque fiche. Sauvegarde de nuit vers le NAS avec 60 jours d'historique.

Hypothèses à adapter : SSD vu comme `/dev/sda`, utilisateur du service ModelFlow = `pi`, point de montage `/mnt/bibliotheque`.

## 1. Préparer le SSD (une seule fois, efface le disque)

```bash
lsblk -f                      # repérer le SSD : vérifier que c'est le bon disque !
sudo parted /dev/sda --script mklabel gpt mkpart bibliotheque ext4 0% 100%
sudo mkfs.ext4 -L bibliotheque -m 0 /dev/sda1
sudo blkid /dev/sda1          # noter l'UUID
sudo mkdir -p /mnt/bibliotheque
echo 'UUID=<uuid>  /mnt/bibliotheque  ext4  defaults,noatime,nofail,x-systemd.device-timeout=10  0  2' | sudo tee -a /etc/fstab
sudo systemctl daemon-reload && sudo mount -a
sudo chown pi:pi /mnt/bibliotheque
```

`nofail` : si le SSD est débranché, le Pi démarre quand même (ModelFlow affiche alors « bibliothèque indisponible »).
Si le SSD s'endort ou se déconnecte : alimenter le disque correctement (boîtier auto-alimenté ou hub alimenté) et éviter `usb-storage` quirks ; `dmesg | grep -i sda` aide au diagnostic.

## 2. Partage Samba `Bibliotheque3D`

```bash
sudo apt install -y samba
sudo useradd -M -s /usr/sbin/nologin biblio3d      # compte dédié, sans shell
sudo smbpasswd -a biblio3d                          # choisir un mot de passe propre au partage
```

Ajouter à la fin de `/etc/samba/smb.conf` :

```ini
[Bibliotheque3D]
   path = /mnt/bibliotheque
   valid users = biblio3d
   force user = pi
   force group = pi
   read only = no
   create mask = 0664
   directory mask = 0775
   vfs objects = catia fruit streams_xattr
   fruit:metadata = stream
   fruit:model = MacSamba
   fruit:nfs_aces = no
   fruit:zero_file_id = yes
```

```bash
testparm -s && sudo systemctl restart smbd
```

`force user = pi` : tout ce qui est déposé appartient à `pi`, donc ModelFlow peut le lire sans réglage de droits.

Sur le Mac : Finder › Aller › Se connecter au serveur › `smb://filaflow.local/Bibliotheque3D` (utilisateur `biblio3d`), puis ajouter les identifiants au trousseau. Le volume apparaît dans `/Volumes/Bibliotheque3D`.

## 3. Migrer la bibliothèque existante

Depuis le Mac, copier le contenu du dossier actuel (`/Volumes/Datas/Impressions 3D/B - Bibliothèque`) dans `/Volumes/Bibliotheque3D`, en conservant les sous-dossiers `M0001 - Nom`. Vérifier, puis seulement ensuite retirer l'ancien emplacement.

## 4. Régler ModelFlow

Paramètres › Général :

- **Racine de stockage** (chemin côté Mac, existant) : `/Volumes/Bibliotheque3D`
- **Dossier de la bibliothèque sur le Pi** : `/mnt/bibliotheque`

Le bouton « Contrôler la bibliothèque » liste les modèles dont le dossier est introuvable et les dossiers du disque qui ne correspondent à aucun modèle. Ces contrôles ne modifient rien.

## 5. Sauvegarde vers le NAS (historique 60 jours)

Principe : copie de nuit (rsync) vers le NAS. Un fichier modifié ou supprimé n'est pas perdu : son ancienne version est rangée dans `historique/AAAA-MM-JJ/` pendant 60 jours, puis purgée. Ce n'est pas un miroir strict.

Prévoir au moins 1,5 To libres sur le NAS. Le script réutilise les réglages NAS déjà saisis dans FilaFlow (IP, partage, compte, mot de passe) : rien à ressaisir, aucun mot de passe recopié. Il monte le NAS le temps de la copie puis le démonte, et range tout dans un dossier `Bibliotheque3D` à la racine du partage (à côté du dossier de sauvegarde de FilaFlow, sans y toucher). Prérequis : la sauvegarde NAS de FilaFlow fonctionne (bouton de test dans ses Paramètres).

La première copie est longue : la lancer dans `tmux`.

```bash
sudo apt install -y rsync cifs-utils tmux
cd ~/modelflow
sudo install -m 755 scripts/backup-bibliotheque.sh /usr/local/sbin/backup-bibliotheque.sh
echo '30 2 * * * root /usr/local/sbin/backup-bibliotheque.sh' | sudo tee /etc/cron.d/backup-bibliotheque
tmux
sudo /usr/local/sbin/backup-bibliotheque.sh      # premier passage
```

Le journal est dans `/var/log/backup-bibliotheque.log`. Le script refuse de tourner si le SSD n'est pas monté ou est vide, ou si le NAS ne se monte pas (il ne peut donc pas vider la sauvegarde si le disque a disparu).

Restaurer un fichier : sur le NAS, le dernier état est dans `Bibliotheque3D/courant/` et les anciennes versions dans `Bibliotheque3D/historique/<date>/`.

## 6. Hors périmètre de cette version

Pas de téléversement ni de téléchargement depuis le navigateur, pas de miniatures, pas de lecture du contenu des 3MF. Démarrer le Pi depuis le SSD est un chantier séparé.
