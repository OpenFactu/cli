import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import {
  serverScriptInvocation,
  runServerScript,
  packArgs,
  installTargetProblem,
  parseRepoTarget,
  devServerInvocation,
} from '../src/utils/serverScripts';
import {
  readManifestId,
  pluginFolderKind,
  linkPluginFolder,
  unlinkPluginFolder,
  removalProblem,
} from '../src/utils/pluginFolders';
import {
  readCatalog,
  catalogRows,
  devPinsOf,
  readPluginMigrations,
  readPluginWork,
  migrationRows,
  workRows,
  CatalogSnapshot,
  AppliedRow,
} from '../src/utils/pluginCatalog';
import {
  collectPushFiles,
  isPushable,
  isPushableFile,
  pushAuthHeaders,
  postPush,
  describePushResponse,
} from '../src/utils/pluginPush';

const made: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-plugin-'));
  made.push(d);
  return d;
};
/** Borra un árbol sin seguir enlaces: los enlaces (también los junctions) se quitan con unlink. */
const removeTree = (p: string) => {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(p);
  } catch {
    return;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) return fs.unlinkSync(p);
  for (const child of fs.readdirSync(p)) removeTree(path.join(p, child));
  fs.rmdirSync(p);
};
afterAll(() => {
  for (const d of made) removeTree(d);
});
const write = (dir: string, files: Record<string, string>) => {
  for (const [rel, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), data);
  }
  return dir;
};
const MANIFEST = (id: string, over = {}) =>
  JSON.stringify({
    manifestVersion: 2,
    id,
    version: '1.0.0',
    engine: '>=1.0.0 <2.0.0',
    ...over,
  });

describe('scripts del servidor', () => {
  it('con el código fuente, el .ts con ts-node', () => {
    const server = write(tmp(), { 'src/scripts/plugin-pack.ts': '' });
    expect(serverScriptInvocation('plugin-pack', ['/x'], server)).toEqual({
      command: process.execPath,
      cwd: server,
      args: [
        '--require',
        'ts-node/register/transpile-only',
        path.join(server, 'src', 'scripts', 'plugin-pack.ts'),
        '/x',
      ],
    });
  });
  it('sin él, el compilado; sin ninguno, lo dice', () => {
    const server = write(tmp(), { 'dist/scripts/plugin-install.js': '' });
    expect(serverScriptInvocation('plugin-install', ['a.zip'], server).args).toEqual([
      path.join(server, 'dist', 'scripts', 'plugin-install.js'),
      'a.zip',
    ]);
    expect(() => serverScriptInvocation('plugin-install', [], tmp())).toThrow(
      /^No se encuentra el script plugin-install del servidor en /,
    );
  });
  it('lanza el script con sus argumentos y su entorno, y devuelve su código', async () => {
    const out = path.join(tmp(), 'out.json');
    const server = write(tmp(), {
      'dist/scripts/plugin-install.js': `require('fs').writeFileSync(process.env.OUT, JSON.stringify({ argv: process.argv.slice(2), db: process.env.DATABASE_URL })); process.exit(3);`,
    });
    expect(
      await runServerScript('plugin-install', ['a.zip'], {
        serverDir: server,
        env: { OUT: out, DATABASE_URL: 'postgres://h/db' },
      }),
    ).toBe(3);
    expect(JSON.parse(fs.readFileSync(out, 'utf8'))).toEqual({
      argv: ['a.zip'],
      db: 'postgres://h/db',
    });
  });
  it('rutas absolutas: el script corre en apps/server', () => {
    expect(packArgs('mi-plugin', undefined, '/w')).toEqual([
      path.resolve('/w', 'mi-plugin'),
      path.resolve('/w'),
    ]);
    expect(packArgs('mi-plugin', 'out/p.zip', '/w')).toEqual([
      path.resolve('/w', 'mi-plugin'),
      path.resolve('/w', 'out/p.zip'),
    ]);
  });
  it('install acepta un zip que existe', () => {
    const zip = path.join(write(tmp(), { 'p.zip': 'x' }), 'p.zip');
    expect(installTargetProblem(zip)).toBeNull();
    expect(installTargetProblem(path.join(tmp(), 'no.zip'))).toMatch(/^No existe el fichero /);
  });
  it('install admite un zip o un repositorio de GitHub', () => {
    expect(installTargetProblem('acme/etiquetas')).toBeNull();
    expect(installTargetProblem('acme/etiquetas@v1.3.0')).toBeNull();
    expect(parseRepoTarget('Acme/Etiquetas@v1.3.0')).toEqual({
      repo: 'acme/etiquetas',
      tag: 'v1.3.0',
    });
    expect(parseRepoTarget('acme/etiquetas')).toEqual({ repo: 'acme/etiquetas', tag: null });
    for (const bad of ['acme', 'acme/..', 'a/b/c', 'https://github.com/acme/x', 'acme/x@']) {
      expect(parseRepoTarget(bad)).toBeNull();
    }
    expect(installTargetProblem('acme')).toBe(
      'Indica un zip hecho con openfactu plugin pack o un repositorio owner/repo[@tag]',
    );
    expect(installTargetProblem('no-existe.zip')).toMatch(/^No existe el fichero /);
  });
  it('cada subcomando lanza su script con sus argumentos', () => {
    const dir = write(
      tmp(),
      Object.fromEntries(
        ['install', 'releases', 'uninstall', 'trust', 'catalog'].map((n) => [
          `src/scripts/plugin-${n}.ts`,
          '',
        ]),
      ),
    );
    const tail = (s: any, a: string[], n: number) => serverScriptInvocation(s, a, dir).args.slice(-n);
    expect(tail('plugin-uninstall', ['abcd1234', '1.0.0-aaaaaaaa'], 2)).toEqual(['abcd1234', '1.0.0-aaaaaaaa']);
    expect(tail('plugin-trust', ['abcd1234', '1.0.0-aaaaaaaa'], 2)).toEqual(['abcd1234', '1.0.0-aaaaaaaa']);
    expect(tail('plugin-releases', ['acme/etiquetas'], 1)).toEqual(['acme/etiquetas']);
    expect(tail('plugin-install', ['acme/etiquetas@v1.3.0'], 1)).toEqual(['acme/etiquetas@v1.3.0']);
    for (const s of ['plugin-releases', 'plugin-uninstall', 'plugin-trust', 'plugin-catalog'] as const) {
      expect(
        serverScriptInvocation(s, [], dir).args.some((a) => a.endsWith(`${s}.ts`) || a.endsWith(`${s}.js`)),
      ).toBe(true);
    }
  });
  it('npm en Windows va por la consola', () => {
    expect(devServerInvocation('win32')).toEqual({
      command: 'npm run dev:server',
      args: [],
      shell: true,
    });
    expect(devServerInvocation('linux')).toEqual({
      command: 'npm',
      args: ['run', 'dev:server'],
      shell: false,
    });
  });
});

describe('carpetas de plugins', () => {
  let plugins: string;
  let repo: string;
  beforeEach(() => {
    plugins = tmp();
    repo = write(tmp(), {
      'manifest.json': MANIFEST('acme-notas'),
      'index.js': '',
    }); // la carpeta no se llama como el id
  });
  it('el id del manifiesto, solo si es v2 y vale como carpeta', () => {
    expect(readManifestId(repo)).toBe('acme-notas');
    expect(readManifestId(tmp())).toBeNull();
    expect(
      readManifestId(
        write(tmp(), {
          'manifest.json': MANIFEST('x', { manifestVersion: 1 }),
        }),
      ),
    ).toBeNull();
    expect(readManifestId(write(tmp(), { 'manifest.json': MANIFEST('../x') }))).toBeNull();
  });
  it('enlazar usa el id y no pisa nada', () => {
    const { name, linkPath } = linkPluginFolder(repo, plugins);
    expect([name, linkPath]).toEqual(['acme-notas', path.join(plugins, 'acme-notas')]);
    expect(fs.lstatSync(linkPath).isSymbolicLink()).toBe(true); // también un junction en Windows
    expect(pluginFolderKind(plugins, 'acme-notas')).toBe('dev-link');
    expect(() => linkPluginFolder(repo, plugins)).toThrow(/ya existe/);
    expect(() => linkPluginFolder(tmp(), plugins)).toThrow(/manifest\.json/);
  });
  it('qué es cada carpeta', () => {
    write(plugins, {
      'acme-otra/manifest.json': MANIFEST('acme-otra'),
      'mal-nombre/manifest.json': MANIFEST('otro'),
      'abcd1234/1.0.0-aaaaaaaa/manifest.json': MANIFEST('x'),
    });
    expect(
      ['acme-otra', 'mal-nombre', 'abcd1234', 'nada'].map((n) => pluginFolderKind(plugins, n)),
    ).toEqual(['dev-copy', 'other', 'store', 'missing']);
  });
  it('qué se puede borrar o desenlazar', () => {
    expect(removalProblem('dev-copy', 'remove', [])).toBeNull();
    expect(removalProblem('dev-link', 'unlink', [])).toBeNull();
    expect(removalProblem('dev-copy', 'remove', ['Empresa A', 'Empresa B'])).toBe(
      'Lo tienen activo como versión dev: Empresa A, Empresa B. Desactívalo antes en /apps',
    );
    expect(removalProblem('dev-link', 'unlink', ['Empresa A'])).toBe(
      'Lo tienen activo como versión dev: Empresa A. Desactívalo antes en /apps',
    );
    expect(removalProblem('dev-link', 'remove', [])).toBe(
      'Es un enlace: quítalo con openfactu plugin unlink',
    );
    expect(removalProblem('dev-copy', 'unlink', [])).toBe(
      'No es un enlace: bórralo con openfactu plugin remove',
    );
    expect(removalProblem('store', 'remove', [])).toBe(
      'Las versiones instaladas no se borran a mano: usa openfactu plugin uninstall <shortId> <clave>',
    );
    expect(removalProblem('other', 'remove', [])).toBe('No es una copia de desarrollo de plugins/');
    expect(removalProblem('missing', 'remove', [])).toBe('No existe en plugins/');
  });
  it('un enlace roto o con otro id también se quita, y lo que no es un enlace no', () => {
    const dest = tmp();
    const broken = path.join(plugins, 'roto');
    fs.symlinkSync(dest, broken, process.platform === 'win32' ? 'junction' : 'dir');
    fs.rmdirSync(dest); // el destino ya no existe
    expect(pluginFolderKind(plugins, 'roto')).toBe('dev-link');
    expect(removalProblem('dev-link', 'unlink', [])).toBeNull();
    unlinkPluginFolder(broken);
    expect(() => fs.lstatSync(broken)).toThrow();

    const mismatch = linkPluginFolder(repo, plugins);
    const other = path.join(plugins, 'otro-nombre');
    fs.renameSync(mismatch.linkPath, other);
    expect(pluginFolderKind(plugins, 'otro-nombre')).toBe('dev-link');
    unlinkPluginFolder(other);
    expect(fs.existsSync(path.join(repo, 'manifest.json'))).toBe(true);

    write(plugins, { 'real/manifest.json': MANIFEST('real') });
    expect(() => unlinkPluginFolder(path.join(plugins, 'real'))).toThrow(/no es un enlace/);
    expect(pluginFolderKind(plugins, '../fuera')).toBe('other');
  });
  it('desenlazar no toca el repositorio enlazado', () => {
    const { linkPath } = linkPluginFolder(repo, plugins);
    unlinkPluginFolder(linkPath);
    expect(fs.existsSync(linkPath)).toBe(false);
    expect(fs.existsSync(path.join(repo, 'manifest.json'))).toBe(true);
  });
});

describe('catálogo y migraciones', () => {
  const SNAP: CatalogSnapshot = {
    packages: [{ id: 'abcd1234', name: 'prueba', source: 'local' }],
    versions: [
      {
        pluginId: 'abcd1234',
        key: '1.0.0-aaaaaaaa',
        status: 'available',
        trust: 'verified',
      },
      {
        pluginId: 'abcd1234',
        key: '2.0.0-bbbbbbbb',
        status: 'revoked',
        trust: 'verified',
      },
      {
        pluginId: 'abcd1234',
        key: 'dev',
        status: 'available',
        trust: 'verified',
      },
    ],
    pins: [
      {
        tenantId: 'tA',
        pluginId: 'abcd1234',
        version: '1.0.0-aaaaaaaa',
        isActive: true,
        status: 'active',
      },
      {
        tenantId: 'tB',
        pluginId: 'abcd1234',
        version: '2.0.0-bbbbbbbb',
        isActive: true,
        status: 'blocked',
      },
      {
        tenantId: 'tC',
        pluginId: 'abcd1234',
        version: '1.0.0-aaaaaaaa',
        isActive: false,
        status: 'inactive',
      },
      {
        tenantId: 'tC',
        pluginId: 'viejo-plugin',
        version: null,
        isActive: true,
        status: 'active',
      },
    ],
    tenants: [
      { id: 'tA', name: 'Empresa A', schemaName: 'tenant_a' },
      { id: 'tB', name: 'Empresa B', schemaName: 'tenant_b' },
      { id: 'tC', name: 'Empresa C', schemaName: 'tenant_c' },
    ],
  };
  const APPLIED: AppliedRow[] = [
    {
      number: 1,
      name: 'notas',
      hash: 'h1',
      minSchema: 0,
      version: '1.0.0-aaaaaaaa',
      appliedAt: new Date('2026-11-06T10:00:00Z'),
    },
    {
      number: 2,
      name: 'color',
      hash: 'h2',
      minSchema: 2,
      version: '2.0.0-bbbbbbbb',
      appliedAt: new Date('2026-11-06T11:00:00Z'),
    },
  ];
  /** Una base falsa: apunta cada consulta y responde por la tabla que nombra. */
  const fakeDb = (answer: (text: string, params?: unknown[]) => any[]) => {
    const seen: Array<{ text: string; params?: unknown[] }> = [];
    return {
      seen,
      query: async (text: string, params?: unknown[]) => {
        seen.push({ text, params });
        return { rows: answer(text, params) };
      },
    };
  };

  it('una fila por versión, con las empresas que la tienen fijada', () => {
    expect(catalogRows(SNAP)).toEqual([
      [
        'prueba (abcd1234)',
        '1.0.0-aaaaaaaa',
        'disponible',
        'Empresa A (activa), Empresa C (inactiva)',
      ],
      ['prueba (abcd1234)', '2.0.0-bbbbbbbb', 'retirada', 'Empresa B (bloqueada)'],
      ['prueba (abcd1234)', 'dev', 'disponible', '-'],
      ['viejo-plugin', '(sin versión)', 'sin paquete', 'Empresa C (activa)'],
    ]);
  });
  it('una empresa fijada a una clave que no está en el catálogo', () => {
    const c = {
      ...SNAP,
      pins: [
        {
          tenantId: 'tA',
          pluginId: 'abcd1234',
          version: '9.9.9-deadbeef',
          isActive: true,
          status: 'blocked',
        },
      ],
    };
    expect(catalogRows(c)).toContainEqual([
      'prueba (abcd1234)',
      '9.9.9-deadbeef',
      'no está en el catálogo',
      'Empresa A (bloqueada)',
    ]);
  });
  it('las empresas con la dev de un paquete, también bloqueadas', () => {
    const c = {
      ...SNAP,
      pins: [
        {
          tenantId: 'tB',
          pluginId: 'abcd1234',
          version: 'dev',
          isActive: true,
          status: 'blocked',
        },
        {
          tenantId: 'tA',
          pluginId: 'abcd1234',
          version: 'dev',
          isActive: false,
          status: 'inactive',
        },
      ],
    };
    expect(devPinsOf(c, 'prueba')).toEqual(['Empresa B']);
    expect(devPinsOf(c, 'otro')).toEqual([]);
  });
  it('leer el catálogo solo consulta', async () => {
    const db = fakeDb((text) =>
      text.includes('"PluginPackage"')
        ? [{ id: 'abcd1234', name: 'prueba', source: 'local' }]
        : text.includes('"PluginVersion"')
          ? [
              {
                pluginId: 'abcd1234',
                key: 'dev',
                status: 'available',
                trust: 'verified',
              },
            ]
          : text.includes('"TenantPlugin"')
            ? []
            : text.includes('"Tenant"')
              ? SNAP.tenants
              : [],
    );
    const c = await readCatalog(db);
    expect([c.packages, c.versions.map((v) => v.key), c.tenants.length]).toEqual([
      [SNAP.packages[0]],
      ['dev'],
      3,
    ]);
    expect(db.seen.length).toBe(4);
    expect(db.seen.every((q) => /^\s*SELECT\b/i.test(q.text))).toBe(true);
  });
  it('migraciones: solo consultas, esquema entre comillas y shortId como parámetro', async () => {
    const db = fakeDb((text, params) =>
      text.includes('to_regclass')
        ? [{ t: params?.[0] === '"tenant_a"."_PluginMigration"' ? 'x' : null }]
        : APPLIED,
    );
    const got = await readPluginMigrations(db, SNAP.tenants, 'abcd1234');
    expect([got.get('tA'), got.get('tB'), got.get('tC')]).toEqual([APPLIED, [], []]);
    expect(db.seen.every((q) => /^\s*SELECT\b/i.test(q.text))).toBe(true);
    expect(
      db.seen.some(
        (q) =>
          q.text.includes('FROM "tenant_a"."_PluginMigration"') && q.params?.[0] === 'abcd1234',
      ),
    ).toBe(true);
    expect(db.seen.some((q) => q.text.includes('abcd1234'))).toBe(false);
  });
  it('tasks: solo consultas, sin las tablas se omite la empresa y la shortId va como parámetro', async () => {
    const db = fakeDb((text, params) =>
      text.includes('to_regclass')
        ? [
            params?.[0] === '"tenant_a"."_PluginChannel"'
              ? { c: 'x', q: 'y' }
              : { c: null, q: null },
          ]
        : [
            {
              channel: 'fiscal:admin',
              nextRunAt: '2026-11-09T10:00:00.000Z',
              lastStatus: 'failed',
              failures: '3',
              pending: '2',
              held: '0',
              rejected: '1',
            },
            {
              channel: 'job:sync',
              nextRunAt: null,
              lastStatus: null,
              failures: 0,
              pending: 0,
              held: 0,
              rejected: 0,
            },
          ],
    );
    const got = await readPluginWork(db, SNAP.tenants, 'abcd1234');
    expect(got).toEqual([
      {
        tenant: 'Empresa A',
        channel: 'fiscal:admin',
        nextRunAt: '2026-11-09T10:00:00.000Z',
        lastStatus: 'failed',
        failures: 3,
        pending: 2,
        held: 0,
        rejected: 1,
      },
      {
        tenant: 'Empresa A',
        channel: 'job:sync',
        nextRunAt: null,
        lastStatus: null,
        failures: 0,
        pending: 0,
        held: 0,
        rejected: 0,
      },
    ]);
    expect(db.seen.every((q) => /^\s*SELECT\b/i.test(q.text))).toBe(true);
    const data = db.seen.filter((q) => !q.text.includes('to_regclass'));
    expect(data).toHaveLength(1);
    expect(data[0].text).toContain('"tenant_a"."_PluginChannel"');
    expect(data[0].text).toContain('"tenant_a"."_PluginQueueItem"');
    expect(data[0].params).toEqual(['abcd1234']);
    expect(db.seen.some((q) => q.text.includes('abcd1234'))).toBe(false);
  });
  it('tasks: una shortId o un esquema que no valen no llegan a consultarse', async () => {
    const db = fakeDb(() => []);
    await expect(readPluginWork(db, SNAP.tenants, 'ABCD; DROP')).rejects.toThrow(
      'no es una shortId',
    );
    await expect(
      readPluginWork(db, [{ id: 'x', name: 'X', schemaName: 'x"; DROP' }], 'abcd1234'),
    ).rejects.toThrow('Nombre de esquema no válido');
    expect(db.seen).toEqual([]);
  });
  it('lo que no vale no llega a consultarse', async () => {
    const db = fakeDb(() => []);
    await expect(readPluginMigrations(db, SNAP.tenants, 'ABCD; DROP')).rejects.toThrow(
      'La clave ABCD; DROP no es una shortId (una letra y siete letras o cifras, en minúsculas)',
    );
    await expect(
      readPluginMigrations(db, [{ id: 'x', name: 'X', schemaName: 'x"; DROP' }], 'abcd1234'),
    ).rejects.toThrow('Nombre de esquema no válido: x"; DROP');
    expect(db.seen).toEqual([]);
  });
  it('una fila por empresa con lo que tiene aplicado', () => {
    expect(
      migrationRows(
        SNAP,
        'abcd1234',
        new Map([
          ['tA', APPLIED],
          ['tB', []],
          ['tC', []],
        ]),
      ),
    ).toEqual([
      [
        'Empresa A',
        '1.0.0-aaaaaaaa',
        'activa',
        '001 notas (1.0.0-aaaaaaaa), 002 color (2.0.0-bbbbbbbb)',
        '2',
      ],
      ['Empresa B', '2.0.0-bbbbbbbb', 'bloqueada', '-', '-'],
      ['Empresa C', '1.0.0-aaaaaaaa', 'inactiva', '-', '-'],
    ]);
  });
});

describe('tasks', () => {
  it('tasks: una fila por empresa y canal', () => {
    expect(
      workRows([
        {
          tenant: 'acme',
          channel: 'fiscal:admin',
          nextRunAt: '2026-11-09T10:00:00.000Z',
          lastStatus: 'failed',
          failures: 3,
          pending: 2,
          held: 0,
          rejected: 1,
        },
      ]),
    ).toEqual([
      [
        'acme',
        'fiscal:admin',
        '2026-11-09T10:00:00.000Z',
        'failed',
        '3',
        '2 pendientes · 0 retenidos · 1 rechazados',
      ],
    ]);
    expect(
      workRows([
        {
          tenant: 'acme',
          channel: 'job:sync',
          nextRunAt: null,
          lastStatus: null,
          failures: 0,
          pending: 0,
          held: 0,
          rejected: 0,
        },
      ]),
    ).toEqual([['acme', 'job:sync', '—', '—', '0', '—']]);
  });
});
describe('push', () => {
  it('lo que se sube: sin node_modules ni ocultos, con dist', () => {
    const dir = write(tmp(), {
      'manifest.json': MANIFEST('acme-notas'),
      'index.ts': 'x',
      'dist/server.js': 'y',
      '.env': 'S=1',
      'sub/.secreto': 'z',
      '.git/config': '',
      'node_modules/m/index.js': '',
    });
    const files = collectPushFiles(dir);
    expect(files.map((f) => f.path)).toEqual(['dist/server.js', 'index.ts', 'manifest.json']);
    expect(Buffer.from(files[1].content, 'base64').toString()).toBe('x');
  });
  it('no sigue un junction (un enlace a una carpeta): ni push ni watch', () => {
    const outside = write(tmp(), { '.env': 'S=1', 'secreto.txt': 'S=2' });
    const dir = write(tmp(), { 'manifest.json': MANIFEST('acme-notas'), 'index.js': 'x' });
    fs.symlinkSync(
      outside,
      path.join(dir, 'config'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    expect(collectPushFiles(dir).map((f) => f.path)).toEqual(['index.js', 'manifest.json']);
    // Lo que mira watch con cada cambio que avisa chokidar.
    expect(isPushableFile(dir, path.join(dir, 'config', 'secreto.txt'))).toBe(false);
    expect(isPushableFile(dir, path.join(dir, 'config'))).toBe(false);
    expect(isPushableFile(dir, path.join(dir, 'index.js'))).toBe(true);
  });
  it('no sigue un enlace a un fichero: ni push ni watch', (ctx) => {
    const outside = write(tmp(), { '.env': 'S=1' });
    const dir = write(tmp(), { 'manifest.json': MANIFEST('acme-notas') });
    try {
      fs.symlinkSync(path.join(outside, '.env'), path.join(dir, 'config.json'), 'file');
    } catch (e: any) {
      // En Windows sin modo de desarrollador, crear un enlace a un fichero pide permisos.
      if (e?.code === 'EPERM') return ctx.skip();
      throw e;
    }
    expect(collectPushFiles(dir).map((f) => f.path)).toEqual(['manifest.json']);
    expect(isPushableFile(dir, path.join(dir, 'config.json'))).toBe(false);
  });
  it('watch: fuera de la carpeta, oculto o que no existe no se sube', () => {
    const dir = write(tmp(), { 'manifest.json': MANIFEST('acme-notas'), 'sub/.secreto': 'z' });
    expect(isPushableFile(dir, path.join(dir, '..', 'otro.js'))).toBe(false);
    expect(isPushableFile(dir, path.join(dir, 'sub', '.secreto'))).toBe(false);
    expect(isPushableFile(dir, path.join(dir, 'no-existe.js'))).toBe(false);
    expect(isPushableFile(dir, path.join(dir, 'sub'))).toBe(false);
    expect(isPushableFile(dir, path.join(dir, 'manifest.json'))).toBe(true);
  });
  it('la regla de qué se sube', () => {
    for (const rel of ['.env', '..env', '..cache/x', 'a/.git/x', 'a\\.git\\x', 'node_modules/x', 'a/node_modules/x']) {
      expect(isPushable(rel)).toBe(false);
    }
    for (const rel of ['dist/x.js', 'index.ts', 'a/b.json']) expect(isPushable(rel)).toBe(true);
  });
  it('va a /api/plugins/<id>/push con las cabeceras de la clave de desarrollo', async () => {
    let seen: any;
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen = {
          url: req.url,
          method: req.method,
          id: req.headers['x-client-id'],
          secret: req.headers['x-client-secret'],
          body: JSON.parse(body),
        };
        res.setHeader('content-type', 'application/json');
        res.end('{"success":true,"pluginId":"abcd1234","reloaded":true}');
      });
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const headers = pushAuthHeaders({
      clientId: 'ofk_1',
      clientSecret: 'ofs_1',
    })!;
    const r = await postPush(
      `http://127.0.0.1:${(server.address() as any).port}`,
      'acme-notas',
      [{ path: 'index.ts', content: 'eA==' }],
      headers,
    );
    await new Promise<void>((ok) => server.close(() => ok()));
    expect(seen).toEqual({
      url: '/api/plugins/acme-notas/push',
      method: 'POST',
      id: 'ofk_1',
      secret: 'ofs_1',
      body: { files: [{ path: 'index.ts', content: 'eA==' }] },
    });
    expect(r).toEqual({
      status: 200,
      body: { success: true, pluginId: 'abcd1234', reloaded: true },
    });
    expect(pushAuthHeaders({ token: 'jwt' })).toEqual({
      Authorization: 'Bearer jwt',
    });
    expect(pushAuthHeaders({ clientId: 'ofk_1' })).toBeNull();
  });
  it('cómo se cuenta la respuesta del servidor', () => {
    const d = (status: number, body: any) => describePushResponse(status, body, 'acme-notas');
    expect(d(200, { success: true, pluginId: 'abcd1234', reloaded: true })).toEqual({
      ok: true,
      lines: ['Subido y recargado (paquete abcd1234)'],
    });
    expect(
      d(200, {
        success: true,
        pluginId: 'abcd1234',
        reloaded: false,
        reloadError: 'init roto',
      }),
    ).toEqual({
      ok: false,
      lines: ['Subido.', 'init roto'],
    });
    const real =
      'La copia acme-notas se recargó, pero no se pudo leer qué empresas la tienen para ponerlas al día: vuelve a recargarla';
    expect(d(200, { success: true, pluginId: null, reloaded: false, reloadError: real })).toEqual({
      ok: false,
      lines: ['Subido.', real],
    });
    expect(
      d(200, {
        success: true,
        pluginId: 'abcd1234',
        reloaded: true,
        migrationErrors: [
          {
            tenantId: 't1',
            error: 'La migración 002_x.json de la versión dev falló: x',
          },
        ],
      }),
    ).toEqual({
      ok: false,
      lines: [
        'Subido y recargado (paquete abcd1234)',
        'La empresa t1 no se pudo poner al día: La migración 002_x.json de la versión dev falló: x',
      ],
    });
    expect(d(404, { code: 'PLUGIN_DEV_TOOLS_DISABLED', error: 'x' })).toEqual({
      ok: false,
      lines: [
        'El servidor no tiene abiertas las herramientas de desarrollo: solo funcionan con NODE_ENV=development',
      ],
    });
    expect(d(409, { code: 'PLUGIN_FOLDER_NOT_DEV', error: 'x' })).toEqual({
      ok: false,
      lines: ['En el servidor, plugins/acme-notas no es una copia de desarrollo'],
    });
    expect(d(403, { error: 'Permiso "plugin:push" no autorizado para esta key' })).toEqual({
      ok: false,
      lines: [
        'No autorizado: revisa el token o la clave de desarrollo',
        'Permiso "plugin:push" no autorizado para esta key',
      ],
    });
    for (const s of [401, 403])
      expect(d(s, {})).toEqual({
        ok: false,
        lines: ['No autorizado: revisa el token o la clave de desarrollo'],
      });
    expect(d(500, { error: 'roto' })).toEqual({
      ok: false,
      lines: ['Error del servidor (500): roto'],
    });
  });
});
