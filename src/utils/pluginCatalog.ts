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

export interface PluginWorkRow {
  tenant: string;
  channel: string;
  nextRunAt: string | null;
  lastStatus: string | null;
  failures: number;
  pending: number;
  held: number;
  rejected: number;
}

/**
 * Por empresa, `_PluginChannel` y los recuentos de `_PluginQueueItem` de ese plugin (solo SELECT).
 * Una empresa sin las tablas (anterior a la migración 104) no aporta filas. Los canales sin fila
 * en `_PluginChannel` pero con cola salen también, con sus recuentos.
 */
export async function readPluginWork(
  db: Queryable,
  tenants: CatalogSnapshot['tenants'],
  shortId: string,
): Promise<PluginWorkRow[]> {
  if (!SHORT_ID.test(shortId)) {
    throw new Error(
      `La clave ${shortId} no es una shortId (una letra y siete letras o cifras, en minúsculas)`,
    );
  }
  for (const t of tenants) {
    if (!SCHEMA.test(t.schemaName)) throw new Error(`Nombre de esquema no válido: ${t.schemaName}`);
  }
  const out: PluginWorkRow[] = [];
  for (const t of [...tenants].sort((a, b) => byText(a.name, b.name))) {
    const channelTable = `"${t.schemaName}"."_PluginChannel"`;
    const queueTable = `"${t.schemaName}"."_PluginQueueItem"`;
    const reg = await db.query('SELECT to_regclass($1) AS c, to_regclass($2) AS q', [
      channelTable,
      queueTable,
    ]);
    if (!reg.rows[0]?.c || !reg.rows[0]?.q) continue;
    const res = await db.query(
      `SELECT COALESCE(c."channel", q."channel") AS channel,
              c."nextRunAt", c."lastStatus", COALESCE(c."failures", 0) AS failures,
              COALESCE(q.pending, 0) AS pending, COALESCE(q.held, 0) AS held,
              COALESCE(q.rejected, 0) AS rejected
         FROM (SELECT * FROM ${channelTable} WHERE "pluginId" = $1) c
         FULL JOIN (
           SELECT "channel",
                  COUNT(*) FILTER (WHERE "status" IN ('pending', 'sending')) AS pending,
                  COUNT(*) FILTER (WHERE "status" = 'held') AS held,
                  COUNT(*) FILTER (WHERE "status" = 'rejected') AS rejected
             FROM ${queueTable} WHERE "pluginId" = $1 GROUP BY "channel"
         ) q ON q."channel" = c."channel"
        ORDER BY 1`,
      [shortId],
    );
    for (const r of res.rows) {
      out.push({
        tenant: t.name,
        channel: r.channel,
        nextRunAt: r.nextRunAt ? new Date(r.nextRunAt).toISOString() : null,
        lastStatus: r.lastStatus ?? null,
        failures: Number(r.failures),
        pending: Number(r.pending),
        held: Number(r.held),
        rejected: Number(r.rejected),
      });
    }
  }
  return out;
}

/** [empresa, canal, siguiente, último estado, fallos, cola] */
export function workRows(rows: PluginWorkRow[]): string[][] {
  return rows.map((r) => [
    r.tenant,
    r.channel,
    r.nextRunAt ?? '—',
    r.lastStatus ?? '—',
    String(r.failures),
    r.pending + r.held + r.rejected === 0
      ? '—'
      : `${r.pending} pendientes · ${r.held} retenidos · ${r.rejected} rechazados`,
  ]);
}
