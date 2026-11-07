import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { getServerDir } from './paths';

export type ServerScript = 'plugin-pack' | 'plugin-install';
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

/** null si es un zip que existe; si no, por qué no se instala. */
export function installTargetProblem(target: string): string | null {
  const resolved = path.resolve(target);
  if (!resolved.toLowerCase().endsWith('.zip')) {
    return 'Instalar desde GitHub llega en la fase 3: de momento, un zip hecho con openfactu plugin pack';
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
