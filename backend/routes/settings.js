// Réglages (clé/valeur dans la table settings)
const router = require('express').Router();
const db = require('../db');

const COLOR_MODES = ['', 'light', 'dark', 'auto-system', 'auto-time'];

// Clés modifiables et leur validation
const EDITABLE = {
  color_mode: v => (COLOR_MODES.includes(v) ? v : null),
  dark_from:  v => (/^\d{1,2}$/.test(String(v)) && +v >= 0 && +v <= 23 ? String(+v) : null),
  dark_to:    v => (/^\d{1,2}$/.test(String(v)) && +v >= 0 && +v <= 23 ? String(+v) : null),
  // Racine de stockage des fichiers 3D (chemin Mac « /Volumes/… » ou réseau « smb://… »), sans « / » final.
  // Vide = les fiches n'affichent que leur sous-dossier.
  storage_root: v => {
    const t = String(v ?? '').trim().replace(/\/+$/, '');
    if (t.length > 300 || /[\r\n\t]/.test(t)) return null;
    return t;
  },
  // Dossier de la bibliothèque sur le Pi (chemin absolu, ex. /mnt/bibliotheque) : lu par ModelFlow, en lecture seule.
  // Vide = pas de liste de fichiers dans les fiches.
  library_dir: v => {
    const t = String(v ?? '').trim().replace(/\/+$/, '');
    if (!t) return '';
    if (t.length > 300 || /[\r\n\t\0]/.test(t) || !t.startsWith('/') || t.split('/').includes('..')) return null;
    return t;
  },
};
const DEFAULTS = { color_mode: '', dark_from: '20', dark_to: '7', storage_root: '', library_dir: '' };

async function readSettings() {
  const [rows] = await db.query(
    'SELECT key_name, value FROM settings WHERE key_name IN (?)', [Object.keys(EDITABLE)]);
  const out = { ...DEFAULTS };
  rows.forEach(r => { out[r.key_name] = r.value ?? ''; });
  return out;
}

router.get('/', async (req, res) => {
  try { res.json(await readSettings()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/', async (req, res) => {
  try {
    const entries = [];
    for (const [k, v] of Object.entries(req.body || {})) {
      if (!EDITABLE[k]) continue;
      const clean = EDITABLE[k](v ?? '');
      if (clean === null) return res.status(400).json({ error: `Valeur invalide pour ${k}` });
      entries.push([k, clean]);
    }
    for (const [k, v] of entries) {
      await db.query(
        'INSERT INTO settings (key_name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value=VALUES(value)', [k, v]);
    }
    res.json(await readSettings());
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
module.exports.readSettings = readSettings;
