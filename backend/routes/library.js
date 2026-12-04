/**
 * Bibliothèque de fichiers 3D (v1.6.0) : lecture seule du dossier du SSD / du partage, jamais d'écriture.
 *   GET /api/library/status             dossier configuré et joignable ?
 *   GET /api/library/models/:id/files   fichiers du dossier d'un modèle
 *   GET /api/library/check              contrôle : modèles sans dossier, dossiers sans modèle
 * Le dossier de la bibliothèque sur le Pi (réglage library_dir) est distinct de la racine de stockage
 * (storage_root), qui est le chemin vu depuis le Mac. Le sous-dossier d'une fiche (`folder`) est le même des deux côtés.
 */
const router = require('express').Router();
const fs = require('fs/promises');
const path = require('path');
const db = require('../db');
const { readSettings } = require('./settings');

const MAX_DEPTH = 4;        // sous-dossiers explorés dans un dossier de modèle
const MAX_FILES = 300;      // fichiers renvoyés au plus (le total est tout de même annoncé)
const SYSTEM_DIRS = new Set(['lost+found', '$RECYCLE.BIN', 'System Volume Information', '@eaDir', '#recycle']);
const HIDDEN = name => name.startsWith('.') || name === 'Thumbs.db' || name === 'desktop.ini' || SYSTEM_DIRS.has(name);
const nfc = s => String(s).normalize('NFC');   // un Mac écrit les accents en NFD, Linux en NFC

const sendError = (res, e) => res.status(e.status || 500).json({ error: e.message });

// État de la racine : 'unconfigured' | 'unavailable' (SSD débranché, partage absent…) | 'ok'
async function openRoot() {
  const { library_dir } = await readSettings();
  if (!library_dir) return { state: 'unconfigured' };
  try {
    const real = await fs.realpath(library_dir);
    const st = await fs.stat(real);
    if (!st.isDirectory()) return { state: 'unavailable', dir: library_dir };
    await fs.readdir(real);
    return { state: 'ok', dir: library_dir, real };
  } catch (_) { return { state: 'unavailable', dir: library_dir }; }
}

// Dossier d'un modèle à l'intérieur de la racine ; null si le chemin sort de la racine (.., lien symbolique)
async function modelDir(root, folder) {
  const rel = String(folder || '').trim().replace(/\\/g, '/');
  if (!rel || rel.startsWith('/') || rel.split('/').some(p => p === '..')) return { escapes: true };
  const wanted = path.join(root.real, rel);
  try {
    const real = await fs.realpath(wanted);
    if (real !== root.real && !real.startsWith(root.real + path.sep)) return { escapes: true };
    const st = await fs.stat(real);
    return st.isDirectory() ? { real } : { missing: true };
  } catch (_) { return { missing: true }; }
}

async function walk(dir, base, depth, out) {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch (_) { return; }
  entries.sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true }));
  for (const e of entries) {
    if (HIDDEN(e.name) || e.isSymbolicLink()) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth < MAX_DEPTH) await walk(full, base, depth + 1, out);
    } else if (e.isFile()) {
      out.count++;
      try {
        const st = await fs.stat(full);
        out.total += st.size;
        if (out.files.length < MAX_FILES) {
          out.files.push({ path: nfc(path.relative(base, full).split(path.sep).join('/')), size: st.size, mtime: st.mtime.toISOString() });
        }
      } catch (_) { /* fichier disparu entre-temps */ }
    }
  }
}

router.get('/status', async (req, res) => {
  try {
    const r = await openRoot();
    res.json({ state: r.state, dir: r.dir || '' });
  } catch (e) { sendError(res, e); }
});

router.get('/models/:id/files', async (req, res) => {
  try {
    const [[m]] = await db.query('SELECT id, folder FROM models WHERE id = ?', [req.params.id]);
    if (!m) return res.status(404).json({ error: 'Modèle introuvable' });
    const root = await openRoot();
    if (root.state !== 'ok') return res.json({ state: root.state });
    if (!m.folder) return res.json({ state: 'nofolder' });
    const dir = await modelDir(root, m.folder);
    if (dir.escapes) return res.json({ state: 'invalid' });
    if (dir.missing) return res.json({ state: 'missing' });
    const out = { files: [], count: 0, total: 0 };
    await walk(dir.real, dir.real, 0, out);
    res.json({ state: 'ok', files: out.files, count: out.count, total_size: out.total, truncated: out.count > out.files.length });
  } catch (e) { sendError(res, e); }
});

router.get('/check', async (req, res) => {
  try {
    const root = await openRoot();
    if (root.state !== 'ok') return res.json({ state: root.state });
    const [models] = await db.query("SELECT id, CONCAT('M', LPAD(id, 4, '0')) AS code, name, folder FROM models ORDER BY id");
    const entries = await fs.readdir(root.real, { withFileTypes: true });
    const dirs = entries.filter(e => e.isDirectory() && !HIDDEN(e.name)).map(e => nfc(e.name));
    const dirSet = new Set(dirs);

    // Modèles dont le dossier n'existe pas (sous-dossiers comprises) ou n'est pas renseigné
    const withoutFolder = [];
    const claimed = new Set();     // dossiers de premier niveau utilisés par une fiche
    for (const m of models) {
      if (!m.folder) { withoutFolder.push({ id: m.id, code: m.code, name: m.name, folder: '', reason: 'non renseigné' }); continue; }
      const first = nfc(m.folder.split('/')[0]);
      claimed.add(first);
      const d = await modelDir(root, m.folder);
      if (d.missing || d.escapes) withoutFolder.push({ id: m.id, code: m.code, name: m.name, folder: m.folder, reason: d.escapes ? 'chemin invalide' : 'introuvable' });
    }
    // Dossiers que plus aucune fiche ne désigne
    const codes = new Set(models.map(m => m.code));
    const withoutModel = dirs.filter(n => !claimed.has(n)).sort((a, b) => a.localeCompare(b, 'fr', { numeric: true }))
      .map(n => { const c = /^(M\d{4})(?!\d)/.exec(n); return { folder: n, code: c ? c[1] : null, code_known: c ? codes.has(c[1]) : false }; });
    res.json({ state: 'ok', models: models.length, folders: dirSet.size, models_without_folder: withoutFolder, folders_without_model: withoutModel });
  } catch (e) { sendError(res, e); }
});

module.exports = router;
