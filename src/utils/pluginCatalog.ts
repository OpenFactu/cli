export interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
}
export interface CatalogSnapshot {
  packages: Array<{ id: string; name: string; source: string }>;
  versions: Array<{
    pluginId: string;
    key: string;
    status: string;
    trust: string;
  }>;
  pins: Array<{
    tenantId: string;
    pluginId: string;
    version: string | null;
    isActive: boolean;
    status: string;
  }>;
  tenants: Array<{ id: string; name: string; schemaName: string }>;
}
export interface AppliedRow {
  number: number;
  name: string;
  hash: string;
  minSchema: number;
  version: string;
  appliedAt: Date;
}

const SHORT_ID = /^[a-z][a-z0-9]{7}$/;
const SCHEMA = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NO_VERSION = '(sin versión)';

/** Solo SELECT sobre `public`. */
export async function readCatalog(db: Queryable): Promise<CatalogSnapshot> {
  const packages = await db.query('SELECT id, name, source FROM public."PluginPackage"');
  const versions = await db.query(
    'SELECT "pluginId", "key", status, trust FROM public."PluginVersion"',
  );
  const pins = await db.query(
    'SELECT "tenantId", "pluginId", "version", "isActive", status FROM public."TenantPlugin"',
  );
  const tenants = await db.query('SELECT id, name, "schemaName" FROM public."Tenant"');
  return {
    packages: packages.rows,
    versions: versions.rows,
    pins: pins.rows,
    tenants: tenants.rows,
  };
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function tenantName(c: CatalogSnapshot, id: string): string {
  return c.tenants.find((t) => t.id === id)?.name ?? id;
}

function pinState(p: CatalogSnapshot['pins'][number]): string {
  if (!p.isActive) return 'inactiva';
  return p.status === 'blocked' ? 'bloqueada' : 'activa';
}

function tenantsLabel(c: CatalogSnapshot, pins: CatalogSnapshot['pins']): string {
  if (pins.length === 0) return '-';
  return pins
    .map((p) => ({ name: tenantName(c, p.tenantId), state: pinState(p) }))
    .sort((a, b) => byText(a.name, b.name))
    .map((p) => `${p.name} (${p.state})`)
    .join(', ');
}

/** [paquete, clave, estado, empresas] */
export function catalogRows(c: CatalogSnapshot): string[][] {
  const rows: string[][] = [];
  const known = new Set(c.packages.map((p) => p.id));
  for (const pkg of [...c.packages].sort((a, b) => byText(a.name, b.name))) {
    const label = `${pkg.name} (${pkg.id})`;
    const versions = c.versions.filter((v) => v.pluginId === pkg.id);
    const pins = c.pins.filter((p) => p.pluginId === pkg.id);
    const keys = new Set<string>([
      ...versions.map((v) => v.key),
      ...pins.map((p) => p.version ?? NO_VERSION),
    ]);
    if (keys.size === 0) {
      rows.push([label, NO_VERSION, '-', '-']);
      continue;
    }
    for (const key of [...keys].sort(byText)) {
      const v = versions.find((x) => x.key === key);
      const status = v
        ? v.status === 'available'
          ? 'disponible'
          : 'retirada'
        : key === NO_VERSION
          ? '-'
          : 'no está en el catálogo';
      const holders = pins.filter((p) => (p.version ?? NO_VERSION) === key);
      rows.push([label, key, status, tenantsLabel(c, holders)]);
    }
  }
  const orphans = [...new Set(c.pins.filter((p) => !known.has(p.pluginId)).map((p) => p.pluginId))];
  for (const id of orphans.sort(byText)) {
    const pins = c.pins.filter((p) => p.pluginId === id);
    for (const key of [...new Set(pins.map((p) => p.version ?? NO_VERSION))].sort(byText)) {
      const holders = pins.filter((p) => (p.version ?? NO_VERSION) === key);
      rows.push([id, key, 'sin paquete', tenantsLabel(c, holders)]);
    }
  }
  return rows;
}

/** Empresas con la `dev` de ese paquete fijada y activa (también bloqueada). `name` es el nombre o la shortId. */
export function devPinsOf(c: CatalogSnapshot, name: string): string[] {
  const ids = new Set(c.packages.filter((p) => p.name === name || p.id === name).map((p) => p.id));
  return c.pins
    .filter((p) => ids.has(p.pluginId) && p.version === 'dev' && p.isActive)
    .map((p) => tenantName(c, p.tenantId))
    .sort(byText);
}

/** Solo SELECT. La shortId va como parámetro y el esquema, validado, entre comillas. */
export async function readPluginMigrations(
  db: Queryable,
  tenants: CatalogSnapshot['tenants'],
  shortId: string,
): Promise<Map<string, AppliedRow[]>> {
  if (!SHORT_ID.test(shortId)) {
    throw new Error(
      `La clave ${shortId} no es una shortId (una letra y siete letras o cifras, en minúsculas)`,
    );
  }
  for (const t of tenants) {
    if (!SCHEMA.test(t.schemaName)) throw new Error(`Nombre de esquema no válido: ${t.schemaName}`);
  }
  const out = new Map<string, AppliedRow[]>();
  for (const t of tenants) {
    const table = `"${t.schemaName}"."_PluginMigration"`;
    const reg = await db.query('SELECT to_regclass($1) AS t', [table]);
    if (!reg.rows[0]?.t) {
      out.set(t.id, []);
      continue;
    }
    const res = await db.query(
      `SELECT number, name, hash, "minSchema", version, "appliedAt" FROM ${table} WHERE "pluginId" = $1 ORDER BY number`,
      [shortId],
    );
    out.set(t.id, res.rows);
  }
  return out;
}

/** [empresa, versión fijada, estado, migraciones, suelo] */
export function migrationRows(
  c: CatalogSnapshot,
  shortId: string,
  applied: Map<string, AppliedRow[]>,
): string[][] {
  return [...c.tenants]
    .sort((a, b) => byText(a.name, b.name))
    .map((t) => {
      const pin = c.pins.find((p) => p.tenantId === t.id && p.pluginId === shortId);
      const rows = applied.get(t.id) ?? [];
      return [
        t.name,
        pin?.version ?? '-',
        pin ? pinState(pin) : '-',
        rows.length
          ? rows
              .map((r) => `${String(r.number).padStart(3, '0')} ${r.name} (${r.version})`)
              .join(', ')
          : '-',
        rows.length ? String(Math.max(...rows.map((r) => r.minSchema))) : '-',
      ];
    });
}
