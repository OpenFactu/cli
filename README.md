# @openfactu/cli

CLI oficial para instalar, gestionar y desplegar [OpenFactu](https://github.com/OpenFactu/platform) — ERP de facturacion open source.

## Instalacion

```bash
npm i -g @openfactu/cli
```

## Inicio rapido

```bash
openfactu install              # Wizard interactivo completo
openfactu install:quick        # Instalacion rapida (non-interactive)
openfactu deploy               # Configura acceso externo
openfactu setup                # Configuracion inicial de BD
openfactu doctor               # Diagnostico del entorno
```

## Comandos

### Instalacion

| Comando | Descripcion |
|---------|-------------|
| `openfactu install [dir]` | Wizard completo: version, modo, Docker, contraseña BD, monitoreo (selección de servicios), IA (Ollama CPU/GPU), servicio |
| `openfactu install:quick` | Instalacion rapida non-interactive |
| `openfactu install:script` | Generar script shell standalone para instalar sin CLI |
| `openfactu update` | Actualiza sin perder datos |
| `openfactu update:check` | Comprueba si hay versiones nuevas |
| `openfactu uninstall` | Desinstalacion limpia con backup opcional |

#### Opciones de `install`

```bash
openfactu install --tag v1.0.0           # Version especifica
openfactu install --branch develop       # Desde branch
openfactu install --mode full            # Modo: full, docker, minimal, download
openfactu install --generate-env         # No preguntar: genera credenciales aleatorias
openfactu install --monitoring           # Monitoreo: set basico (pgAdmin, Grafana, Prometheus, Portainer)
openfactu install --with-analytics       # Monitoreo: set completo (+ Loki, Promtail, cAdvisor, Node Exporter)
openfactu install --ai                   # IA local (Ollama) en CPU
openfactu install --ai-gpu               # IA local (Ollama) en GPU NVIDIA
openfactu install --ai-key <key>         # Key de nube (fallback global AI_API_KEY)
openfactu install --service              # Instalar como servicio systemd
openfactu install -y                     # Non-interactive, acepta defaults
openfactu install --no-preflight         # Saltar chequeos previos
```

> **Credenciales:** en modo interactivo, `install` pide la **contraseña de PostgreSQL**
> (pulsa Enter para generar una segura) y escribe un `.env` completo **antes** del primer
> arranque, de modo que Postgres se inicializa con ella. `deploy` reutiliza esa contraseña;
> cambiarla luego no afecta a un volumen ya creado.
>
> **Monitoreo:** si activas monitoreo en modo interactivo, eliges con un **checkbox** qué
> servicios instalar (pgAdmin, Grafana, Prometheus, Loki, Promtail, cAdvisor, Node Exporter,
> Portainer, Alertmanager). Con `--monitoring`/`--with-analytics` se usan sets predefinidos.

#### Modos de instalacion

- **full** — Build + up + setup de BD + health checks
- **docker** — Build + up (sin setup de BD)
- **minimal** — Solo up, sin build
- **download** — Solo descarga el codigo

### Servicio systemd

| Comando | Descripcion |
|---------|-------------|
| `openfactu service install` | Instalar como servicio systemd con auto-start |
| `openfactu service start` | Iniciar servicio |
| `openfactu service stop` | Detener servicio |
| `openfactu service restart` | Reiniciar servicio |
| `openfactu service status` | Ver estado |
| `openfactu service logs` | Ver logs del servicio |
| `openfactu service uninstall` | Remover servicio |

```bash
openfactu service install --restart always --healthcheck --with-monitoring
```

### Despliegue

| Comando | Descripcion |
|---------|-------------|
| `openfactu deploy` | Wizard para configurar acceso externo (LAN/internet) |
| `openfactu deploy:status` | Estado de los contenedores Docker |
| `openfactu rebuild` | Reconstruye y reinicia contenedores |
| `openfactu logs` | Muestra logs de los servicios |
| `openfactu stop` | Para todos los servicios |
| `openfactu restart` | Reinicia sin rebuild |

### Monitoreo y Analitica

| Comando | Descripcion |
|---------|-------------|
| `openfactu monitoring` | Wizard para configurar stack de monitoreo |
| `openfactu monitoring:generate` | Generar compose sin interaccion |
| `openfactu monitoring:up` | Levantar servicios de monitoreo |
| `openfactu monitoring:down` | Parar servicios de monitoreo |
| `openfactu monitoring:status` | Estado de los servicios |
| `openfactu monitoring:config` | Cambiar configuracion |

#### Servicios disponibles

- **pgAdmin** — Gestion de base de datos (puerto 5050)
- **Grafana** — Dashboards y visualizacion (puerto 3001)
- **Prometheus** — Metricas y alertas (puerto 9090)
- **Loki** — Agregacion de logs (puerto 3100)
- **Promtail** — Envio de logs a Loki
- **cAdvisor** — Metricas de contenedores Docker (puerto 8081)
- **Node Exporter** — Metricas del host (puerto 9100)
- **Portainer** — Gestion de Docker (puerto 9000)
- **Alertmanager** — Gestion de alertas (puerto 9093)

```bash
openfactu monitoring --with-analytics        # Stack completo de analitica
openfactu monitoring:generate --analytics    # Generar compose con todo
```

### IA / Asistente Keiro

OpenFactu incluye el asistente de IA **Keiro**. Hay dos vías, no excluyentes:

- **Nube** (Anthropic, OpenAI, Google…): se configura **por empresa** desde la UI en
  `Ajustes → Empresa → IA`. El CLI solo puede fijar una `AI_API_KEY` como **fallback global** opcional.
- **Local (Ollama)**: servicio Docker que corre los modelos en tu propio servidor. El CLI lo activa
  eligiendo **CPU** o **GPU NVIDIA**; los modelos se descargan luego desde la misma UI y persisten en
  `./storage/ollama`.

| Comando | Descripcion |
|---------|-------------|
| `openfactu ai` | Wizard: activar IA local (CPU/GPU) y/o key de nube |
| `openfactu ai:up` | Levantar el servicio Ollama |
| `openfactu ai:down` | Parar el servicio Ollama |
| `openfactu ai:status` | Estado de la IA local |

```bash
openfactu ai              # Wizard interactivo (elige CPU o GPU)
openfactu install --ai-gpu   # Activar IA local (GPU) durante la instalacion
```

> **CPU vs GPU:** la GPU (NVIDIA + drivers + WSL2/Docker Desktop) acelera mucho la inferencia; la CPU
> funciona en cualquier maquina. El CLI **detecta** la GPU para sugerirte el modo, pero siempre eliges tu.
> Internamente activa el perfil de Docker Compose `ai` (CPU) o `ai-gpu` (GPU) escribiendo
> `COMPOSE_PROFILES` en el `.env`, de modo que Ollama arranca tambien con `deploy`, `service` y `rebuild`.
>
> **Modelos:** la instalacion **no** descarga ningun modelo; bajalo desde `Ajustes → Empresa → IA`.

### Backup y Restore

| Comando | Descripcion |
|---------|-------------|
| `openfactu backup create` | Crear backup completo |
| `openfactu backup list` | Listar backups disponibles |
| `openfactu backup restore` | Restaurar desde backup |
| `openfactu backup delete` | Eliminar backup |

```bash
openfactu backup create --name produccion-2024
openfactu backup create --db-only              # Solo base de datos
openfactu backup restore --name produccion-2024
openfactu uninstall --keep-backup              # Backup antes de desinstalar
```

### Diagnostico

| Comando | Descripcion |
|---------|-------------|
| `openfactu doctor` | Diagnostico completo del entorno |

```bash
openfactu doctor          # Verificacion visual
openfactu doctor --json   # Salida en JSON para scripts
```

### Base de datos

| Comando | Descripcion |
|---------|-------------|
| `openfactu setup` | Configuracion inicial: BD, admin, primer tenant |
| `openfactu migrate` | Ejecuta migraciones pendientes |
| `openfactu migrate:status` | Estado de migraciones por tenant |

### Tenants (empresas)

| Comando | Descripcion |
|---------|-------------|
| `openfactu tenant list` | Lista empresas |
| `openfactu tenant create` | Crea una empresa nueva |
| `openfactu tenant sync` | Sincroniza migraciones |

### Plugins

| Comando | Descripcion |
|---------|-------------|
| `openfactu plugin list` | Paquetes del catalogo, sus versiones y que empresas las tienen (activa, inactiva, bloqueada) |
| `openfactu plugin pack <carpeta> [salida]` | Empaqueta un plugin en un zip determinista (lanza `plugin:pack` del servidor) |
| `openfactu plugin install <zip \| owner/repo[@tag]>` | Instala un zip o la release de un repositorio de GitHub como una version (lanza `plugin:install`); no activa nada |
| `openfactu plugin releases <owner/repo \| shortId>` | Lista las releases con fichero de plugin, marca las instaladas y la mas nueva (lanza `plugin:releases`) |
| `openfactu plugin update <shortId>` | Dice si hay una version mas nueva en GitHub y como instalarla; nunca activa nada |
| `openfactu plugin uninstall <shortId> <clave>` | Quita una version del servidor (carpeta, zip y fila); no si una empresa la tiene fijada y no toca datos (lanza `plugin:uninstall`) |
| `openfactu plugin trust <shortId> <clave>` | El dueño de un servidor dedicado da por verificada una version sin verificar; exige `PLUGINS_OWNER_TRUST=true` (lanza `plugin:trust`) |
| `openfactu plugin catalog` | Pide el catalogo firmado del operador (`PLUGINS_CATALOG_URL`), lo aplica y enseña su estado (lanza `plugin:catalog`) |
| `openfactu plugin migrations <shortId>` | Migraciones aplicadas por empresa, version fijada y suelo (`minSchema`) |
| `openfactu plugin tasks <shortId>` | Tareas periódicas y colas de envío por empresa: siguiente vuelta, último estado, fallos y cola (pendientes, retenidos, rechazados). Solo lectura; una tarea que aún no ha corrido no sale hasta su primera vuelta |
| `openfactu plugin remove <nombre>` | Borra una copia de desarrollo de `plugins/` (no un enlace) |
| `openfactu plugin link [carpeta]` | Enlaza un plugin externo en `plugins/` (junction en Windows), con el `id` del manifiesto como nombre |
| `openfactu plugin unlink <nombre>` | Quita el enlace sin tocar el repositorio enlazado |
| `openfactu plugin push [carpeta]` | Sube un plugin a un servidor con `NODE_ENV=development` |
| `openfactu plugin watch [carpeta]` | Sube cada fichero al guardarlo (desarrollo remoto) |
| `openfactu plugin dev [nombre]` | Servidor en modo desarrollo con recarga en caliente |

**Instalar un plugin** (produccion):

```bash
openfactu plugin pack ./mi-plugin            # deja plugin-<id>-<version>.zip en el directorio actual
openfactu plugin install ./plugin-mi-plugin-1.0.0.zip
# despues, cada empresa lo activa en /apps
```

En Docker, el zip se instala dentro del contenedor: `docker compose exec server node dist/scripts/plugin-install.js <zip>`.

`pack` e `install` rechazan un manifiesto que pide en `permissions` algo que un plugin no puede tener: una ruta que no esta en el catalogo de permisos, una de las que quedan siempre fuera de su alcance (usuarios, tokens, plugins, webhooks...) o un permiso de plugin (`/p/...`). Los permisos propios del plugin van en `ownPermissions` (ver *Permisos e identidad* en el README de `@openfactu/plugin-sdk`).

**Instalar desde GitHub**:

```bash
openfactu plugin releases acme/etiquetas         # que releases tienen fichero de plugin
openfactu plugin install acme/etiquetas          # la mas nueva que no es prerelease
openfactu plugin install acme/etiquetas@v1.3.0   # una tag concreta
openfactu plugin update abcd1234                 # hay algo mas nuevo que lo instalado? (no instala ni activa)
openfactu plugin uninstall abcd1234 1.0.0-1a2b3c4d
```

`install` baja el `plugin-<id>-<version>.zip` de la release, comprueba su hash, su manifiesto y la atestacion de procedencia de ese repositorio y ese commit, y enseña el aviso (repositorio, commit, permisos, red, nivel). Desde la consola no se pide aceptarlo: eres el operador. Instalar no activa nada: cada empresa lo activa en Aplicaciones, y si una version nueva pide mas permisos, cada empresa vuelve a aceptarlos.

Lo que el catalogo del operador no verifica (`openfactu plugin catalog`) se instala pero queda **aislado**: hasta que el servidor tenga plugins aislados, no corre en ninguna empresa. El dueño de un servidor dedicado puede hacerlo suyo con `openfactu plugin trust <shortId> <clave>`, que exige `PLUGINS_OWNER_TRUST=true` y no es para servidores compartidos. Una version retirada por el catalogo se bloquea en todas las empresas sin tocar sus datos. El prefijo `openfactu-` esta reservado a versiones verificadas.

**Desarrollar un plugin**:

```bash
openfactu plugin link ./mi-plugin            # plugins/<id> -> tu carpeta
openfactu plugin dev mi-plugin               # servidor con NODE_ENV=development
# o, contra un servidor remoto de desarrollo:
openfactu plugin push ./mi-plugin --server http://host:3000 --client-id ofk_... --client-secret ofs_...
openfactu plugin watch ./mi-plugin --server http://host:3000 --client-id ofk_... --client-secret ofs_...
```

La carpeta enlazada o subida se nombra por el `id` de su `manifest.json` (v2), no por el nombre de la carpeta. `push` y `watch` no suben `node_modules` ni ficheros ocultos, ni siguen enlaces (simbólicos o junctions) a ficheros o carpetas.

### Otros

| Comando | Descripcion |
|---------|-------------|
| `openfactu version` | Versiones del sistema |

## Flujos de trabajo

### Instalacion para produccion

```bash
# 1. Instalacion completa con todo
openfactu install --mode full --monitoring --with-analytics --service --generate-env

# 2. Verificar que todo esta bien
openfactu doctor

# 3. Configurar acceso externo
openfactu deploy

# 4. Configurar base de datos
openfactu setup
```

### Instalacion rapida para desarrollo

```bash
openfactu install:quick --generate-env
```

### Instalar en servidor remoto sin CLI

```bash
# Generar script en tu maquina
openfactu install:script --output deploy.sh --monitoring --service

# Subir y ejecutar en el servidor
scp deploy.sh usuario@servidor:~/
ssh usuario@servidor "chmod +x ~/deploy.sh && ~/deploy.sh"
```

### Backup antes de actualizar

```bash
openfactu backup create --name pre-update
openfactu update
# Si algo sale mal:
openfactu backup restore --name pre-update
```

### Instalar como servicio con auto-start

```bash
openfactu service install --restart always --healthcheck --healthcheck-interval 5min
```

## Desarrollo remoto de plugins

```bash
# Desde otro ordenador, sube tu plugin automaticamente al guardar
openfactu plugin watch ./mi-plugin \
  --server http://mi-servidor:3000 \
  --client-id ofk_... \
  --client-secret ofs_...
```

Las dev keys se generan desde la UI del ERP: Plugins > Desarrollo > Generar API Key.

## Uso desde cualquier directorio

```bash
openfactu --path /ruta/a/openfactu migrate

# o con variable de entorno
export OPENFACTU_HOME=/ruta/a/openfactu
openfactu migrate
```

## Requisitos

- Node.js >= 18
- Docker Desktop (para instalar y desplegar)
- Git

## Links

- [GitHub](https://github.com/OpenFactu/platform)
- [Documentacion](https://openfactuerp.org)
- [Marketplace](https://openfactuerp.org/marketplace/)
- [Reportar problema](https://github.com/OpenFactu/platform/issues)
