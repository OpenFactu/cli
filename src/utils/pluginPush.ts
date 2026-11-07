import fs from 'fs';
import http from 'http';
import https from 'https';
import path from 'path';

export interface PushFile {
  path: string; // con '/'
  content: string; // base64
}

/** La regla de qué se sube (D39): nada de node_modules ni de lo oculto, a ningún nivel. `rel` es relativa a la carpeta. */
export function isPushable(rel: string): boolean {
  return !rel.split(/[\\/]/).some((s) => s === 'node_modules' || s.startsWith('.'));
}

/** ¿Es un enlace (simbólico o junction) algún tramo de `rel` desde `dir`, el último incluido? */
function throughLink(dir: string, rel: string): boolean {
  let current = dir;
  for (const segment of rel.split(path.sep)) {
    current = path.join(current, segment);
    if (fs.lstatSync(current).isSymbolicLink()) return true;
  }
  return false;
}

/**
 * Un fichero que `push` y `watch` suben: dentro de `dir`, `isPushable` y un fichero normal al que
 * se llega sin pasar por ningún enlace (`lstat`, que no los sigue). Un `config.json -> ../.env` o
 * una carpeta enlazada subirían lo que hay al otro lado, también lo oculto.
 */
export function isPushableFile(dir: string, full: string): boolean {
  const rel = path.relative(dir, full);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return false;
  if (!isPushable(rel)) return false;
  try {
    return !throughLink(dir, rel) && fs.lstatSync(full).isFile();
  } catch {
    return false; // ya no existe
  }
}

/** Ordenados; sin node_modules, nada oculto ni nada enlazado. */
export function collectPushFiles(dir: string): PushFile[] {
  const out: PushFile[] = [];
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      // Una carpeta enlazada no es `isDirectory()` aquí (el `Dirent` no sigue el enlace).
      if (entry.isDirectory()) {
        if (isPushable(path.relative(dir, full))) walk(full);
      } else if (isPushableFile(dir, full)) {
        out.push({
          path: path.relative(dir, full).split(path.sep).join('/'),
          content: fs.readFileSync(full).toString('base64'),
        });
      }
    }
  };
  walk(dir);
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function pushAuthHeaders(o: {
  token?: string;
  clientId?: string;
  clientSecret?: string;
}): Record<string, string> | null {
  if (o.token) return { Authorization: `Bearer ${o.token}` };
  if (o.clientId && o.clientSecret) {
    return { 'X-Client-Id': o.clientId, 'X-Client-Secret': o.clientSecret };
  }
  return null;
}

export function postPush(
  server: string,
  name: string,
  files: PushFile[],
  headers: Record<string, string>,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify({ files });
    const url = new URL(server);
    const basePath = url.pathname.replace(/\/+$/, '');
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: `${basePath}/api/plugins/${encodeURIComponent(name)}/push`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
          ...headers,
        },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode ?? 0, body: JSON.parse(body) });
          } catch {
            resolve({ status: res.statusCode ?? 0, body });
          }
        });
      },
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function migrationLines(body: any): string[] {
  const errors = Array.isArray(body?.migrationErrors) ? body.migrationErrors : [];
  return errors.map((e: any) => `La empresa ${e.tenantId} no se pudo poner al día: ${e.error}`);
}

export function describePushResponse(
  status: number,
  body: any,
  name: string,
): { ok: boolean; lines: string[] } {
  if (status === 404 && body?.code === 'PLUGIN_DEV_TOOLS_DISABLED') {
    return {
      ok: false,
      lines: [
        'El servidor no tiene abiertas las herramientas de desarrollo: solo funcionan con NODE_ENV=development',
      ],
    };
  }
  if (status === 409 && body?.code === 'PLUGIN_FOLDER_NOT_DEV') {
    return {
      ok: false,
      lines: [`En el servidor, plugins/${name} no es una copia de desarrollo`],
    };
  }
  if (status === 401 || status === 403) {
    const reason = typeof body?.error === 'string' ? body.error : body?.message;
    return {
      ok: false,
      lines: [
        'No autorizado: revisa el token o la clave de desarrollo',
        ...(typeof reason === 'string' && reason ? [reason] : []),
      ],
    };
  }
  if (status === 200 && body?.success) {
    const extra = migrationLines(body);
    if (body.reloaded) {
      return {
        ok: extra.length === 0,
        lines: [`Subido y recargado (paquete ${body.pluginId})`, ...extra],
      };
    }
    // El texto del servidor ya dice qué pasó con la recarga.
    return {
      ok: false,
      lines: [
        'Subido.',
        ...(body.reloadError ? [String(body.reloadError)] : ['El servidor no recargó el plugin']),
        ...extra,
      ],
    };
  }
  const detail = typeof body === 'string' ? body : (body?.error ?? '');
  return { ok: false, lines: [`Error del servidor (${status}): ${detail}`] };
}
