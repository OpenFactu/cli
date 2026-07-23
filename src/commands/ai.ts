import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import inquirer from 'inquirer';
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { log } from '../utils/logger';
import { getProjectRoot } from '../utils/paths';
import { getDockerComposeCommand } from '../utils/helpers';
import {
  AiMode,
  OLLAMA_DEFAULT_PORT,
  aiProfileFor,
  aiServiceFor,
  aiModeFromEnv,
  applyAiEnv,
  detectGpu,
  ensureOllamaStorage,
} from '../utils/ai';

function readEnv(envPath: string): Record<string, string> {
  const env: Record<string, string> = {};
  if (!fs.existsSync(envPath)) return env;
  const lines = fs.readFileSync(envPath, 'utf-8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx > 0) {
      env[trimmed.substring(0, eqIdx).trim()] = trimmed.substring(eqIdx + 1).trim();
    }
  }
  return env;
}

/** Levanta el servicio Ollama del modo indicado usando su perfil de compose. */
function ollamaUp(root: string, dockerCmd: string, mode: AiMode) {
  const profile = aiProfileFor(mode);
  const service = aiServiceFor(mode);
  execSync(`${dockerCmd} --profile ${profile} up -d ${service}`, {
    cwd: root,
    stdio: 'pipe',
    timeout: 300000,
  });
}

export function registerAiCommand(program: Command) {
  // ── openfactu ai ──
  program
    .command('ai')
    .description('Configura el asistente IA (Ollama local y/o key de nube)')
    .action(async () => {
      console.log();
      console.log(chalk.bold.white('  OpenFactu — Asistente IA (Keiro)'));
      console.log(chalk.dim('  ────────────────────────────────────'));
      console.log();

      try {
        const root = getProjectRoot();
        const envPath = path.join(root, '.env');
        const env = readEnv(envPath);
        const currentMode = aiModeFromEnv(env);

        const { enableLocal } = await inquirer.prompt([
          {
            type: 'confirm',
            name: 'enableLocal',
            message: 'Activar IA local (Ollama)?',
            default: currentMode !== null,
          },
        ]);

        let mode: AiMode | null = null;
        if (enableLocal) {
          const gpu = detectGpu();
          const { selectedMode } = await inquirer.prompt([
            {
              type: 'list',
              name: 'selectedMode',
              message: 'Ejecución de los modelos:',
              default: currentMode || (gpu ? 'gpu' : 'cpu'),
              choices: [
                { name: `CPU ${chalk.dim('— compatible en cualquier máquina')}`, value: 'cpu' },
                {
                  name: `GPU NVIDIA ${chalk.dim(gpu ? '(GPU detectada)' : '(requiere drivers NVIDIA + WSL2)')}`,
                  value: 'gpu',
                },
              ],
            },
          ]);
          mode = selectedMode as AiMode;
        }

        const { setKey } = await inquirer.prompt([
          {
            type: 'confirm',
            name: 'setKey',
            message: 'Configurar una API key de nube como fallback global (AI_API_KEY)?',
            default: false,
          },
        ]);

        let apiKey: string | undefined;
        if (setKey) {
          log.dim('  Lo normal es configurar la key por empresa en Ajustes → Empresa → IA.');
          const { key } = await inquirer.prompt([
            { type: 'password', name: 'key', message: 'AI_API_KEY:', mask: '*' },
          ]);
          apiKey = (key as string).trim();
        }

        const spinner = ora('Guardando configuración de IA...').start();
        if (mode) ensureOllamaStorage(root);
        applyAiEnv(root, { mode, apiKey });
        spinner.succeed('Configuración de IA guardada en .env');

        if (mode) {
          const { start } = await inquirer.prompt([
            {
              type: 'confirm',
              name: 'start',
              message: `Levantar Ollama (${aiServiceFor(mode)}) ahora?`,
              default: true,
            },
          ]);
          if (start) {
            const upSpinner = ora('Descargando imagen y levantando Ollama...').start();
            try {
              ollamaUp(root, getDockerComposeCommand(), mode);
              upSpinner.succeed('Ollama levantado');
            } catch (err: any) {
              upSpinner.fail('Error: ' + err.message);
            }
          }
        }

        log.blank();
        console.log(chalk.bold.green('  IA configurada'));
        console.log(chalk.dim('  ────────────────────────────────────'));
        if (mode) {
          const port = env.OLLAMA_PORT || OLLAMA_DEFAULT_PORT;
          log.info(`Modo local:  ${chalk.cyan(mode === 'gpu' ? 'GPU NVIDIA' : 'CPU')}`);
          log.info(`Ollama:      ${chalk.cyan(`http://localhost:${port}`)}`);
          log.dim('  Descarga el modelo desde Ajustes → Empresa → IA');
        } else {
          log.info('IA local: desactivada');
        }
        if (apiKey) log.info('Fallback de nube: AI_API_KEY configurada');
        log.blank();
      } catch (err: any) {
        log.error(err.message);
        process.exitCode = 1;
      }
    });

  // ── openfactu ai:up ──
  program
    .command('ai:up')
    .description('Levanta el servicio Ollama (según el modo del .env)')
    .action(async () => {
      try {
        const root = getProjectRoot();
        const env = readEnv(path.join(root, '.env'));
        const mode = aiModeFromEnv(env);
        if (!mode) {
          log.error('IA local no activada. Ejecuta primero: openfactu ai');
          return;
        }
        const spinner = ora('Levantando Ollama...').start();
        ollamaUp(root, getDockerComposeCommand(), mode);
        spinner.succeed(`Ollama levantado (${aiServiceFor(mode)})`);
        log.info(`Ollama: http://localhost:${env.OLLAMA_PORT || OLLAMA_DEFAULT_PORT}`);
      } catch (err: any) {
        log.error(err.message);
      }
    });

  // ── openfactu ai:down ──
  program
    .command('ai:down')
    .description('Para el servicio Ollama')
    .action(async () => {
      try {
        const root = getProjectRoot();
        const dockerCmd = getDockerComposeCommand();
        const spinner = ora('Parando Ollama...').start();
        // Ambos servicios comparten puerto/volumen; paramos los dos por si acaso.
        execSync(`${dockerCmd} stop ollama ollama-gpu`, { cwd: root, stdio: 'pipe' });
        spinner.succeed('Ollama parado');
      } catch (err: any) {
        log.error(err.message);
      }
    });

  // ── openfactu ai:status ──
  program
    .command('ai:status')
    .description('Estado del servicio Ollama')
    .action(async () => {
      try {
        const root = getProjectRoot();
        const dockerCmd = getDockerComposeCommand();
        const env = readEnv(path.join(root, '.env'));
        const mode = aiModeFromEnv(env);

        log.blank();
        log.info(`IA local: ${mode ? chalk.green(mode === 'gpu' ? 'GPU NVIDIA' : 'CPU') : chalk.dim('desactivada')}`);
        if (mode) {
          log.info(`Ollama:   http://localhost:${env.OLLAMA_PORT || OLLAMA_DEFAULT_PORT}`);
          try {
            const output = execSync(`${dockerCmd} ps ollama ollama-gpu`, { cwd: root }).toString();
            console.log(output);
          } catch {
            log.dim('  Contenedor no disponible. Ejecuta: openfactu ai:up');
          }
          log.dim('  Los modelos se gestionan desde Ajustes → Empresa → IA');
        } else {
          log.dim('  Actívala con: openfactu ai');
        }
        log.blank();
      } catch (err: any) {
        log.error(err.message);
      }
    });
}
