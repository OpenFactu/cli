import { Command } from 'commander';
import chalk from 'chalk';
import ora, { Ora } from 'ora';
import inquirer from 'inquirer';
import crypto from 'crypto';
import { getPublicDb, testConnection, disconnect, schema as getSchema, sql, eq } from '../utils/db';
import { log } from '../utils/logger';

interface SetupOptions {
  nonInteractive?: boolean;
  adminPassword?: string;
  adminEmail?: string;
  company?: string;
  json?: boolean;
}

/** Lo que devuelve `--json`, pensado para que lo consuma un instalador. */
interface SetupResult {
  ok: boolean;
  adminCreated: boolean;
  adminUsername: string;
  adminEmail: string;
  tenantCreated: boolean;
  tenantName?: string;
  schemaName?: string;
  error?: string;
}

const DEFAULT_ADMIN_EMAIL = 'admin@openfactu.com';

function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, 'openfactu-salt', 64, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey.toString('hex'));
    });
  });
}

/** Nombre del schema de PostgreSQL para una empresa. Exportado para poder
 *  comprobar en las pruebas que nombres con acentos o símbolos no generan
 *  identificadores inválidos. */
export function schemaNameFor(tenantName: string): string {
  return (
    'tenant_' +
    tenantName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
  );
}

export function registerSetupCommand(program: Command) {
  program
    .command('setup')
    .description('Configuración inicial de OpenFactu')
    .option(
      '--non-interactive',
      'No preguntar nada: usa las opciones de la línea de comandos (para instaladores)',
    )
    .option('--admin-password <password>', 'Contraseña del administrador')
    .option('--admin-email <email>', `Correo del administrador (por defecto ${DEFAULT_ADMIN_EMAIL})`)
    .option('--company <name>', 'Crear la primera empresa con este nombre')
    .option('--json', 'Emitir el resultado en JSON y silenciar el resto de la salida')
    .action(async (opts: SetupOptions) => {
      // En modo JSON no se escribe nada más que el objeto final: quien lo llama
      // es un programa, no una persona.
      const quiet = Boolean(opts.json);
      const interactive = !opts.nonInteractive && !opts.json;

      const result: SetupResult = {
        ok: false,
        adminCreated: false,
        adminUsername: 'admin',
        adminEmail: opts.adminEmail?.trim() || DEFAULT_ADMIN_EMAIL,
        tenantCreated: false,
      };

      const spinner = (text: string): Ora | null => (quiet ? null : ora(text).start());
      const finish = (message: string) => {
        if (quiet) console.log(JSON.stringify(result));
        else if (message) log.blank();
      };

      if (!quiet) {
        console.log();
        console.log(chalk.bold.white('  OpenFactu — Setup Inicial'));
        console.log(chalk.dim('  ────────────────────────────────────'));
        console.log();
      }

      try {
        // 1. Verificar conexión
        const connSpinner = spinner('Verificando conexión a la base de datos...');
        const connected = await testConnection();

        if (!connected) {
          connSpinner?.fail('No se pudo conectar a la base de datos');
          result.error =
            'no se pudo conectar a la base de datos; revisa DATABASE_URL en el .env';
          if (!quiet) {
            log.blank();
            log.warn('Verifica que DATABASE_URL esté configurado en .env');
            log.warn(
              'Ejemplo: DATABASE_URL=postgresql://openfactu:openfactu_pass@localhost:5432/openfactudb',
            );
          }
          process.exitCode = 1;
          finish('');
          return;
        }
        connSpinner?.succeed('Conexión a la base de datos establecida');

        const publicDb = getPublicDb();

        // 2. Comprobar el schema público
        const schemaSpinner = spinner('Verificando schema público...');
        try {
          await publicDb.execute(sql.raw('SELECT 1 FROM "Tenant" LIMIT 1'));
          schemaSpinner?.succeed('Schema público OK');
        } catch {
          // Sin schema no hay nada que configurar. Para un instalador esto es
          // un fallo (él es quien debía haberlo aplicado), así que se sale con
          // código de error en vez de terminar como si todo hubiera ido bien.
          schemaSpinner?.warn(
            'Schema público necesita inicialización. Ejecuta: npm run db:push:public',
          );
          result.error = 'el schema público no está creado';
          process.exitCode = 1;
          finish('');
          return;
        }

        // 3. Verificar/crear admin
        const adminSpinner = spinner('Verificando usuario administrador...');
        const [existingAdmin] = await publicDb
          .select()
          .from(getSchema().globalUsers)
          .where(eq(getSchema().globalUsers.username, 'admin'));

        if (existingAdmin) {
          adminSpinner?.succeed('Usuario admin ya existe');
          result.adminEmail = existingAdmin.email ?? result.adminEmail;
        } else {
          let adminPassword = opts.adminPassword?.trim();

          if (!adminPassword && interactive) {
            adminSpinner?.stop();
            ({ adminPassword } = await inquirer.prompt([
              {
                type: 'password',
                name: 'adminPassword',
                message: 'Password para el usuario admin:',
                default: 'admin123',
                mask: '*',
              },
            ]));
            adminSpinner?.start();
          }

          if (!adminPassword) {
            adminSpinner?.fail('Falta la contraseña del administrador');
            result.error = 'en modo no interactivo hace falta --admin-password';
            if (!quiet) log.warn('Usa --admin-password <contraseña>');
            process.exitCode = 1;
            finish('');
            return;
          }

          adminSpinner && (adminSpinner.text = 'Creando usuario administrador...');
          await publicDb.insert(getSchema().globalUsers).values({
            id: crypto.randomUUID(),
            email: result.adminEmail,
            username: 'admin',
            password: await hashPassword(adminPassword),
            role: 'SUPERUSER',
          });

          result.adminCreated = true;
          adminSpinner?.succeed(`Usuario admin creado (${result.adminEmail})`);
        }

        // 4. Verificar/crear primer tenant
        const tenants = await publicDb.select().from(getSchema().tenants);

        if (tenants.length > 0) {
          if (!quiet) log.success(`${tenants.length} tenant(s) ya existen`);
        } else {
          let tenantName = opts.company?.trim();

          if (!tenantName && interactive) {
            log.blank();
            const { createTenant } = await inquirer.prompt([
              {
                type: 'confirm',
                name: 'createTenant',
                message: 'No hay empresas. ¿Crear la primera?',
                default: true,
              },
            ]);

            if (createTenant) {
              ({ tenantName } = await inquirer.prompt([
                {
                  type: 'input',
                  name: 'tenantName',
                  message: 'Nombre de la empresa:',
                  default: 'Mi Empresa',
                },
              ]));
            }
          }

          if (tenantName) {
            const schemaName = schemaNameFor(tenantName);
            const tenantSpinner = spinner(`Creando empresa "${tenantName}"...`);

            const tenantId = crypto.randomUUID();
            await publicDb.insert(getSchema().tenants).values({
              id: tenantId,
              name: tenantName,
              schemaName,
              config: JSON.stringify({ createdAt: new Date(), createdBy: 'CLI Setup' }),
              updatedAt: new Date(),
            });

            await publicDb.execute(sql.raw(`CREATE SCHEMA IF NOT EXISTS "${schemaName}"`));
            tenantSpinner?.succeed(`Empresa "${tenantName}" creada (${schemaName})`);

            result.tenantCreated = true;
            result.tenantName = tenantName;
            result.schemaName = schemaName;

            // Asignar admin al tenant
            const [admin] = await publicDb
              .select()
              .from(getSchema().globalUsers)
              .where(eq(getSchema().globalUsers.username, 'admin'));

            if (admin) {
              await publicDb.insert(getSchema().userTenantMemberships).values({
                id: crypto.randomUUID(),
                userId: admin.id,
                tenantId,
                role: 'ADMIN',
              });
              if (!quiet) log.success('Admin asignado a la empresa');
            }

            if (!quiet) {
              log.info('Ejecuta "openfactu migrate" para aplicar migraciones al nuevo tenant');
            }
          }
        }

        result.ok = true;

        if (!quiet) {
          log.blank();
          log.success(chalk.bold('Setup completado'));
          log.blank();
          log.dim('  Próximos pasos:');
          log.dim('    openfactu migrate        — Aplicar migraciones');
          log.dim('    openfactu tenant list     — Ver empresas');
          log.dim('    openfactu version         — Ver versiones');
          log.blank();
        }
        finish('');
      } catch (err: any) {
        result.error = err.message;
        if (!quiet) log.error(err.message);
        process.exitCode = 1;
        finish('');
      } finally {
        await disconnect();
      }
    });
}
