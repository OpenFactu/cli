import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import Table from 'cli-table3';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { getPublicPool, disconnect } from '../utils/db';
import { loadConfig } from '../utils/config';
import { log } from '../utils/logger';
import { getPluginsDir, getProjectRoot } from '../utils/paths';
import {
  runServerScript,
  packArgs,
  installTargetProblem,
  parseRepoTarget,
  devServerInvocation,
} from '../utils/serverScripts';
import {
  readManifestId,
  pluginFolderKind,
  linkPluginFolder,
  unlinkPluginFolder,
  removalProblem,
} from '../utils/pluginFolders';
import {
  readCatalog,
  catalogRows,
  devPinsOf,
  readPluginMigrations,
  migrationRows,
  readPluginWork,
  workRows,
} from '../utils/pluginCatalog';
import {
  collectPushFiles,
  isPushable,
  isPushableFile,
  pushAuthHeaders,
  postPush,
  describePushResponse,
} from '../utils/pluginPush';

const NO_MANIFEST = 'Falta un manifest.json v2 con su id: el servidor nombra la copia por él';

function printResponse(r: { ok: boolean; lines: string[] }) {
  for (const line of r.lines) (r.ok ? log.success : log.error)(line);
}

export function registerPluginCommand(program: Command) {
  const plugin = program.command('plugin').description('Gestion de plugins');

  // ── openfactu plugin list ──
  plugin
    .command('list')
    .description('Lista los paquetes del catálogo, sus versiones y que empresas las tienen')
    .action(async () => {
      const spinner = ora('Leyendo el catálogo...').start();
      try {
        const catalog = await readCatalog(getPublicPool());
        if (catalog.packages.length === 0 && catalog.pins.length === 0) {
          spinner.warn(
            'No hay plugins en el catálogo: arranca el servidor de desarrollo o instala uno con openfactu plugin install <zip | owner/repo>',
          );
          return;
        }
        spinner.stop();
        const table = new Table({
          head: ['Paquete', 'Versión', 'Estado', 'Empresas'].map((h) => chalk.white(h)),
          style: { head: [], border: ['dim'] },
        });
        for (const row of catalogRows(catalog)) table.push(row);
        console.log(table.toString());
      } catch (err: any) {
        spinner.fail(err.message);
        process.exitCode = 1;
      } finally {
        await disconnect();
      }
    });

  // ── openfactu plugin pack ──
  plugin
    .command('pack <carpeta> [salida]')
    .description('Empaqueta un plugin en un zip determinista (lanza plugin:pack del servidor)')
    .action(async (carpeta: string, salida?: string) => {
      try {
        const code = await runServerScript('plugin-pack', packArgs(carpeta, salida, process.cwd()));
        if (code !== 0) process.exitCode = code;
      } catch (err: any) {
        log.error(err.message);
        process.exitCode = 1;
      }
    });

  // ── openfactu plugin install ──
  plugin
    .command('install <destino>')
    .description(
      'Instala un zip hecho con plugin pack o la release de un repositorio de GitHub (owner/repo[@tag]); no activa nada',
    )
    .action(async (destino: string) => {
      const problem = installTargetProblem(destino);
      if (problem) {
        log.error(problem);
        process.exitCode = 1;
        return;
      }
      const fromRepo = parseRepoTarget(destino);
      try {
        const code = await runServerScript(
          'plugin-install',
          [fromRepo ? destino : path.resolve(destino)],
          { env: { DATABASE_URL: loadConfig().databaseUrl } },
        );
        if (code === 0) {
          log.success('Cada empresa lo activa en Aplicaciones');
          if (fromRepo) {
            log.dim(
              '  Lo que el catálogo del operador no verifica queda aislado: no corre en ninguna empresa.',
            );
          }
        } else process.exitCode = code;
      } catch (err: any) {
        log.error(err.message);
        process.exitCode = 1;
      }
    });

  // ── openfactu plugin releases / update ──
  const releasesOf = async (objetivo: string) => {
    try {
      const code = await runServerScript('plugin-releases', [objetivo], {
        env: { DATABASE_URL: loadConfig().databaseUrl },
      });
      if (code !== 0) process.exitCode = code;
      return code;
    } catch (err: any) {
      log.error(err.message);
      process.exitCode = 1;
      return 1;
    }
  };

  plugin
    .command('releases <repo-o-shortId>')
    .description('Lista las releases con plugin de un repositorio (owner/repo) o de un paquete')
    .action(async (objetivo: string) => {
      await releasesOf(objetivo);
    });

  plugin
    .command('update <shortId>')
    .description('Dice si hay una versión más nueva en GitHub y cómo instalarla; no activa nada')
    .action(async (shortId: string) => {
      const code = await releasesOf(shortId);
      if (code === 0) {
        log.dim('  Para instalarla: openfactu plugin install owner/repo@tag');
        log.dim(
          '  Cada empresa la activa en Aplicaciones (si pide más permisos, los vuelve a aceptar).',
        );
      }
    });

  // ── openfactu plugin uninstall ──
  plugin
    .command('uninstall <shortId> <clave>')
    .description(
      'Quita una versión del servidor (carpeta, zip y fila). No si una empresa la tiene fijada; no toca datos',
    )
    .action(async (shortId: string, clave: string) => {
      try {
        const code = await runServerScript('plugin-uninstall', [shortId, clave], {
          env: { DATABASE_URL: loadConfig().databaseUrl },
        });
        if (code !== 0) process.exitCode = code;
      } catch (err: any) {
        log.error(err.message);
        process.exitCode = 1;
      }
    });

  // ── openfactu plugin trust ──
  plugin
    .command('trust <shortId> <clave>')
    .description(
      'El dueño de un servidor dedicado da por verificada una versión sin verificar (exige PLUGINS_OWNER_TRUST=true)',
    )
    .action(async (shortId: string, clave: string) => {
      log.warn(
        'Solo para servidores dedicados: exige PLUGINS_OWNER_TRUST=true en el servidor y la versión pasa a correr en todas sus empresas.',
      );
      try {
        const code = await runServerScript('plugin-trust', [shortId, clave], {
          env: { DATABASE_URL: loadConfig().databaseUrl },
        });
        if (code !== 0) process.exitCode = code;
      } catch (err: any) {
        log.error(err.message);
        process.exitCode = 1;
      }
    });

  // ── openfactu plugin catalog ──
  plugin
    .command('catalog')
    .description(
      'Pide el catálogo firmado del operador (PLUGINS_CATALOG_URL), lo aplica y enseña su estado',
    )
    .action(async () => {
      try {
        const code = await runServerScript('plugin-catalog', [], {
          env: { DATABASE_URL: loadConfig().databaseUrl },
        });
        if (code !== 0) process.exitCode = code;
      } catch (err: any) {
        log.error(err.message);
        process.exitCode = 1;
      }
    });

  // ── openfactu plugin migrations ──
  plugin
    .command('migrations <shortId>')
    .description('Muestra, por empresa, las migraciones de un plugin ya aplicadas')
    .action(async (shortId: string) => {
      try {
        const db = getPublicPool();
        const catalog = await readCatalog(db);
        const applied = await readPluginMigrations(db, catalog.tenants, shortId);
        const table = new Table({
          head: ['Empresa', 'Versión fijada', 'Estado', 'Migraciones', 'Suelo'].map((h) =>
            chalk.white(h),
          ),
          style: { head: [], border: ['dim'] },
        });
        for (const row of migrationRows(catalog, shortId, applied)) table.push(row);
        console.log(table.toString());
      } catch (err: any) {
        log.error(err.message);
        process.exitCode = 1;
      } finally {
        await disconnect();
      }
    });

  // ── openfactu plugin tasks ──
  plugin
    .command('tasks <shortId>')
    .description(
      'Muestra, por empresa, las tareas periódicas y las colas de envío de un plugin (solo lectura)',
    )
    .action(async (shortId: string) => {
      try {
        const db = getPublicPool();
        const catalog = await readCatalog(db);
        const rows = await readPluginWork(db, catalog.tenants, shortId);
        if (rows.length === 0) {
          // Una tarea declarada que aún no ha corrido no tiene fila: no sale hasta su primera vuelta.
          console.log(
            'Sin tareas ni colas (una tarea que aún no ha corrido no aparece hasta su primera vuelta)',
          );
          return;
        }
        const table = new Table({
          head: ['Empresa', 'Canal', 'Siguiente', 'Último estado', 'Fallos', 'Cola'].map((h) =>
            chalk.white(h),
          ),
          style: { head: [], border: ['dim'] },
        });
        for (const row of workRows(rows)) table.push(row);
        console.log(table.toString());
      } catch (err: any) {
        log.error(err.message);
        process.exitCode = 1;
      } finally {
        await disconnect();
      }
    });

  // ── openfactu plugin remove / unlink ──
  const removeOrUnlink = (op: 'remove' | 'unlink') => async (name: string) => {
    try {
      const pluginsDir = getPluginsDir();
      const kind = pluginFolderKind(pluginsDir, name);
      let pins: string[] = [];
      if (kind === 'dev-copy' || kind === 'dev-link') {
        pins = devPinsOf(await readCatalog(getPublicPool()), name);
      }
      const problem = removalProblem(kind, op, pins);
      if (problem) {
        log.error(problem);
        process.exitCode = 1;
        return;
      }
      const target = path.join(pluginsDir, name);
      if (op === 'remove') {
        fs.rmSync(target, { recursive: true, force: true });
        log.success(`Copia de desarrollo "${name}" eliminada`);
      } else {
        unlinkPluginFolder(target);
        log.success(`Enlace "${name}" eliminado`);
        log.dim('  El directorio original no se ha tocado.');
      }
    } catch (err: any) {
      log.error(err.message);
      process.exitCode = 1;
    } finally {
      await disconnect();
    }
  };

  plugin
    .command('remove <nombre>')
    .description('Borra una copia de desarrollo de plugins/ (no un enlace)')
    .action(removeOrUnlink('remove'));

  plugin
    .command('unlink <nombre>')
    .description('Quita el enlace de una copia de desarrollo, sin tocar el repositorio enlazado')
    .action(removeOrUnlink('unlink'));

  // ── openfactu plugin link ──
  plugin
    .command('link [carpeta]')
    .description('Enlaza un plugin externo en plugins/, con el id de su manifiesto como nombre')
    .action(async (carpeta?: string) => {
      try {
        const { name, linkPath } = linkPluginFolder(
          path.resolve(carpeta || process.cwd()),
          getPluginsDir(),
        );
        log.success(`Plugin enlazado: ${chalk.bold(name)}`);
        log.dim(`  ${linkPath}`);
        log.warn(
          'Solo se carga con NODE_ENV=development. En producción: openfactu plugin pack y openfactu plugin install',
        );
        log.dim('  Para arrancar: openfactu plugin dev ' + name);
      } catch (err: any) {
        log.error(err.message);
        process.exitCode = 1;
      }
    });

  // ── openfactu plugin push ──
  plugin
    .command('push [carpeta]')
    .description('Sube un plugin a un servidor de desarrollo remoto')
    .requiredOption('-s, --server <url>', 'URL del servidor (ej: http://192.168.1.100:3000)')
    .option('-t, --token <token>', 'Token JWT de admin')
    .option('--client-id <id>', 'Client ID de la dev key (ej: ofk_...)')
    .option('--client-secret <secret>', 'Client Secret de la dev key (ej: ofs_...)')
    .action(async (carpeta: string | undefined, opts: any) => {
      const headers = pushAuthHeaders(opts);
      if (!headers) {
        log.error('Necesitas autenticarte con --token o --client-id + --client-secret');
        log.dim('  Genera una dev key desde la UI: Plugins → Desarrollo → Generar API Key');
        process.exitCode = 1;
        return;
      }
      const source = path.resolve(carpeta || process.cwd());
      if (!fs.existsSync(source)) {
        log.error(`Directorio no encontrado: ${source}`);
        process.exitCode = 1;
        return;
      }
      const name = readManifestId(source);
      if (!name) {
        log.error(NO_MANIFEST);
        process.exitCode = 1;
        return;
      }
      log.info(`Plugin: ${chalk.bold(name)}`);
      log.info(`Servidor: ${chalk.dim(opts.server)}`);
      const spinner = ora('Leyendo archivos...').start();
      try {
        const files = collectPushFiles(source);
        spinner.text = `Subiendo ${files.length} archivo(s)...`;
        const res = await postPush(opts.server, name, files, headers);
        const out = describePushResponse(res.status, res.body, name);
        spinner.stop();
        printResponse(out);
        if (!out.ok) process.exitCode = 1;
      } catch (err: any) {
        spinner.fail('Error: ' + err.message);
        process.exitCode = 1;
      }
    });

  // ── openfactu plugin watch ──
  plugin
    .command('watch [carpeta]')
    .description('Vigila cambios en un plugin y los sube automaticamente al servidor')
    .requiredOption('-s, --server <url>', 'URL del servidor')
    .option('-t, --token <token>', 'Token JWT de admin')
    .option('--client-id <id>', 'Client ID de la dev key')
    .option('--client-secret <secret>', 'Client Secret de la dev key')
    .action(async (carpeta: string | undefined, opts: any) => {
      const headers = pushAuthHeaders(opts);
      if (!headers) {
        log.error('Necesitas --token o --client-id + --client-secret');
        process.exitCode = 1;
        return;
      }
      const source = path.resolve(carpeta || process.cwd());
      if (!fs.existsSync(source)) {
        log.error(`Directorio no encontrado: ${source}`);
        process.exitCode = 1;
        return;
      }
      const name = readManifestId(source);
      if (!name) {
        log.error(NO_MANIFEST);
        process.exitCode = 1;
        return;
      }

      log.info(`Vigilando: ${chalk.bold(name)}`);
      log.info(`Servidor:  ${chalk.dim(opts.server)}`);
      log.blank();
      log.dim('  Guardando cualquier archivo se subira automaticamente al servidor.');
      log.dim('  Ctrl+C para parar.');
      log.blank();

      // La misma regla que collectPushFiles (isPushable); fuera de la carpeta no se mira.
      const isIgnored = (candidate: string) => {
        const rel = path.relative(source, candidate);
        if (!rel || rel === '..' || rel.startsWith('..' + path.sep)) return false;
        return !isPushable(rel);
      };

      const pushFile = async (filePath: string) => {
        // La regla de push: sin lo oculto ni node_modules, y sin seguir enlaces.
        if (!isPushableFile(source, filePath)) return;
        const rel = path.relative(source, filePath).split(path.sep).join('/');
        try {
          const res = await postPush(
            opts.server,
            name,
            [
              {
                path: rel,
                content: fs.readFileSync(filePath).toString('base64'),
              },
            ],
            headers,
          );
          const out = describePushResponse(res.status, res.body, name);
          for (const line of out.lines) (out.ok ? log.success : log.error)(`${rel} → ${line}`);
        } catch (err: any) {
          log.error(`${rel} → ${err.message}`);
        }
      };

      const chokidar = require('chokidar');
      const timers: Map<string, NodeJS.Timeout> = new Map();
      // chokidar >= 4 no admite globs en `ignored`: hace falta un predicado.
      const watcher = chokidar.watch(source, {
        ignored: isIgnored,
        ignoreInitial: true,
        persistent: true,
        // Un enlace no se vigila por dentro; `pushFile` tampoco lo sube (`isPushableFile`).
        followSymlinks: false,
      });
      const handleChange = (filePath: string) => {
        const existing = timers.get(filePath);
        if (existing) clearTimeout(existing);
        timers.set(
          filePath,
          setTimeout(() => {
            timers.delete(filePath);
            void pushFile(filePath);
          }, 300),
        );
      };
      watcher.on('change', handleChange);
      watcher.on('add', handleChange);

      process.on('SIGINT', () => {
        watcher.close();
        log.blank();
        log.info('Watch detenido');
        process.exit(0);
      });
    });

  // ── openfactu plugin dev ──
  plugin
    .command('dev [nombre]')
    .description('Arranca el servidor en modo desarrollo para plugins')
    .action(async (nombre?: string) => {
      const pluginsDir = getPluginsDir();
      if (nombre) {
        const kind = pluginFolderKind(pluginsDir, nombre);
        if (kind !== 'dev-copy' && kind !== 'dev-link') {
          log.error(`${nombre} no es una copia de desarrollo de plugins/`);
          process.exitCode = 1;
          return;
        }
        log.info(`Modo desarrollo para plugin: ${chalk.bold(nombre)}`);
      } else {
        log.info('Modo desarrollo para todos los plugins');
      }

      log.blank();
      log.dim('  El servidor recargara los plugins automaticamente al detectar cambios.');
      log.dim('  Los componentes UI se actualizan en el browser sin refrescar.');
      log.blank();

      const root = getProjectRoot();
      const inv = devServerInvocation(process.platform);
      try {
        const child = spawn(inv.command, inv.args, {
          cwd: root,
          env: { ...process.env, NODE_ENV: 'development' },
          stdio: ['inherit', 'pipe', 'pipe'],
          shell: inv.shell,
        });

        child.stdout.on('data', (data: Buffer) => {
          const line = data.toString().trim();
          if (!line) return;
          if (nombre && line.includes(nombre)) {
            console.log(chalk.cyan(line));
          } else if (
            line.includes('[Plugins]') ||
            line.includes('[PluginWatcher]') ||
            line.includes('[DevSocket]') ||
            line.includes('[HookManager]')
          ) {
            console.log(chalk.yellow(line));
          } else {
            console.log(chalk.dim(line));
          }
        });

        child.stderr.on('data', (data: Buffer) => {
          const line = data.toString().trim();
          if (line) console.log(chalk.red(line));
        });

        child.on('close', (code: number) => {
          log.blank();
          if (code === 0) {
            log.info('Servidor detenido');
          } else {
            log.error(`Servidor terminado con codigo ${code}`);
            process.exitCode = 1;
          }
        });

        process.on('SIGINT', () => {
          child.kill('SIGINT');
        });
      } catch (err: any) {
        log.error('Error al arrancar: ' + err.message);
        log.dim(`  Ejecuta manualmente: cd ${root} && npm run dev:server`);
        process.exitCode = 1;
      }
    });
}
