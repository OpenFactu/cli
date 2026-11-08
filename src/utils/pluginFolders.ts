import fs from 'fs';
import path from 'path';

export type PluginFolderKind = 'dev-copy' | 'dev-link' | 'store' | 'other' | 'missing';

// Misma expresión que el `id` del manifiesto v2 del servidor (plugins/manifest.ts).
const MANIFEST_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// La de isValidShortId del servidor.
const SHORT_ID = /^[a-z][a-z0-9]{7}$/;

/** El `id` de un manifest.json v2 que vale como nombre de carpeta; si no, null. */
export function readManifestId(dir: string): string | null {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf-8'));
    if (m?.manifestVersion !== 2) return null;
    const id = m.id;
    return typeof id === 'string' && id.length <= 64 && MANIFEST_ID.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** dev-copy: carpeta real con manifest.json y nombre = id; dev-link: lo mismo por un enlace; store: shortId sin manifest.json. */
export function pluginFolderKind(pluginsDir: string, name: string): PluginFolderKind {
  // Un nombre que no vale como carpeta de plugins no sale de plugins/.
  if (!MANIFEST_ID.test(name) || name.length > 64) return 'other';
  const p = path.join(pluginsDir, name);
  let st: fs.Stats;
  try {
    st = fs.lstatSync(p);
  } catch {
    return 'missing';
  }
  if (st.isSymbolicLink()) {
    // Cualquier enlace (también roto, o con otro id) es 'dev-link': quitarlo nunca borra lo enlazado.
    return 'dev-link';
  }
  if (!st.isDirectory()) return 'other';
  if (readManifestId(p) === name) return 'dev-copy';
  if (SHORT_ID.test(name) && !fs.existsSync(path.join(p, 'manifest.json'))) return 'store';
  return 'other';
}

export function linkPluginFolder(
  source: string,
  pluginsDir: string,
): { name: string; linkPath: string } {
  const src = path.resolve(source);
  const name = readManifestId(src);
  if (!name) throw new Error(`${src} no tiene un manifest.json v2 con su id`);
  const linkPath = path.join(pluginsDir, name);
  let exists = true;
  try {
    fs.lstatSync(linkPath);
  } catch {
    exists = false;
  }
  if (exists) throw new Error(`plugins/${name} ya existe`);
  fs.mkdirSync(pluginsDir, { recursive: true });
  // Un junction en Windows no pide administrador.
  fs.symlinkSync(src, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  return { name, linkPath };
}

/** Quita el enlace; nunca lo enlazado. */
export function unlinkPluginFolder(linkPath: string): void {
  if (!fs.lstatSync(linkPath).isSymbolicLink()) throw new Error(`${linkPath} no es un enlace`);
  fs.unlinkSync(linkPath);
}

export function removalProblem(
  kind: PluginFolderKind,
  op: 'remove' | 'unlink',
  activeDevPins: string[],
): string | null {
  if (kind === 'missing') return 'No existe en plugins/';
  if (kind === 'store') {
    return 'Las versiones instaladas no se borran a mano: usa openfactu plugin uninstall <shortId> <clave>';
  }
  if (kind === 'other') return 'No es una copia de desarrollo de plugins/';
  if (kind === 'dev-link' && op === 'remove')
    return 'Es un enlace: quítalo con openfactu plugin unlink';
  if (kind === 'dev-copy' && op === 'unlink') {
    return 'No es un enlace: bórralo con openfactu plugin remove';
  }
  if (activeDevPins.length > 0) {
    return `Lo tienen activo como versión dev: ${activeDevPins.join(', ')}. Desactívalo antes en /apps`;
  }
  return null;
}
