import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { getServerDir } from './paths';

export type ServerScript =
  | 'plugin-pack'
  | 'plugin-install'
  | 'plugin-releases'
  | 'plugin-uninstall'
  | 'plugin-trust'
  | 'plugin-catalog';
export interface ScriptInvocation {
  command: string;
  args: string[];
  cwd: string;
}

/** El .ts con ts-node si hay código fuente; si no, el .js de dist; si no hay ninguno, lanza. */
export function serverScriptInvocation(
  script: ServerScript,
  args: string[],
  serverDir: string = getServerDir(),
): ScriptInvocation {
  const ts = path.join(serverDir, 'src', 'scripts', `${script}.ts`);
  if (fs.existsSync(ts)) {
    return {
      command: process.execPath,
      args: ['--require', 'ts-node/register/transpile-only', ts, ...args],
      cwd: serverDir,
    };
  }
  const js = path.join(serverDir, 'dist', 'scripts', `${script}.js`);
  if (fs.existsSync(js)) {
    return { command: process.execPath, args: [js, ...args], cwd: serverDir };
  }
  throw new Error(`No se encuentra el script ${script} del servidor en ${serverDir}`);
}

/** Lo lanza con la salida a la vista y devuelve su código de salida. `env` se suma a process.env. */
export function runServerScript(
  script: ServerScript,
  args: string[],
  opts: { serverDir?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<number> {
  const inv = serverScriptInvocation(script, args, opts.serverDir);
  return new Promise((resolve) => {
    const child = spawn(inv.command, inv.args, {
      cwd: inv.cwd,
      env: { ...process.env, ...opts.env },
      stdio: 'inherit',
    });
    child.on('error', (err) => {
      console.error(err.message);
      resolve(1);
    });
    child.on('close', (code) => resolve(code ?? 1));
  });
}

/** El script corre en apps/server, no donde está quien llama: rutas absolutas. */
export function packArgs(dir: string, out: string | undefined, cwd: string): string[] {
  return [path.resolve(cwd, dir), path.resolve(cwd, out ?? '.')];
}

const OWNER_RE = /^[a-z0-9](?:[a-z0-9-]{0,38})$/;
const REPO_RE = /^[a-z0-9._-]{1,100}$/;

/** `owner/repo` en minúsculas, o null: la misma regla que `parseRepo` del servidor. */
export function parseRepoName(input: string): string | null {
  const parts = input.trim().toLowerCase().split('/');
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!OWNER_RE.test(owner) || owner.endsWith('-')) return null;
  if (!REPO_RE.test(repo) || repo === '.' || repo === '..') return null;
  return `${owner}/${repo}`;
}

/** `owner/repo` u `owner/repo@tag` (la tag no se toca); null si no lo es. */
export function parseRepoTarget(target: string): { repo: string; tag: string | null } | null {
  if (/\.zip$/i.test(target)) return null;
  const at = target.indexOf('@');
  const repo = parseRepoName(at < 0 ? target : target.slice(0, at));
  if (!repo) return null;
  if (at < 0) return { repo, tag: null };
  const tag = target.slice(at + 1);
  return tag && !/[\s@]/.test(tag) ? { repo, tag } : null;
}

/** null si es un zip que existe o un repositorio de GitHub; si no, por qué no se instala. */
export function installTargetProblem(target: string): string | null {
  if (parseRepoTarget(target)) return null;
  const resolved = path.resolve(target);
  if (!resolved.toLowerCase().endsWith('.zip')) {
    return 'Indica un zip hecho con openfactu plugin pack o un repositorio owner/repo[@tag]';
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    return `No existe el fichero ${resolved}`;
  }
  return null;
}

/** npm en Windows es un .cmd: necesita la consola. */
export function devServerInvocation(platform: NodeJS.Platform): {
  command: string;
  args: string[];
  shell: boolean;
} {
  // En Windows, una sola cadena fija y sin args (DEP0190). Nada del usuario entra en ella.
  if (platform === 'win32') return { command: 'npm run dev:server', args: [], shell: true };
  return { command: 'npm', args: ['run', 'dev:server'], shell: false };
}
