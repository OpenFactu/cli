import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { applyEnvOverrides } from './env';

/**
 * Utilidades para preparar la IA local (Ollama) en una instalación de OpenFactu.
 *
 * La IA "Keiro" del platform tiene dos vías:
 *  - Nube (Anthropic/OpenAI/Google): se configura por tenant desde la UI. Aquí
 *    solo escribimos `AI_API_KEY` como fallback global opcional.
 *  - Local (Ollama): servicio Docker opcional detrás de los perfiles de compose
 *    `ai` (CPU) / `ai-gpu` (GPU NVIDIA). Se activa fijando `COMPOSE_PROFILES` en
 *    el `.env`, que Docker Compose honra en cada `up` (install/deploy/service).
 */

export type AiMode = 'cpu' | 'gpu';

export const OLLAMA_DEFAULT_PORT = '11434';

/** Perfil de docker-compose correspondiente a cada modo de ejecución. */
export function aiProfileFor(mode: AiMode): 'ai' | 'ai-gpu' {
  return mode === 'gpu' ? 'ai-gpu' : 'ai';
}

/** Nombre del servicio en docker-compose.yml para cada modo. */
export function aiServiceFor(mode: AiMode): 'ollama' | 'ollama-gpu' {
  return mode === 'gpu' ? 'ollama-gpu' : 'ollama';
}

/**
 * Detecta una GPU NVIDIA disponible (para *sugerir* el default; la elección
 * final siempre la hace el usuario). No falla si `nvidia-smi` no existe.
 */
export function detectGpu(): boolean {
  try {
    execSync('nvidia-smi -L', { stdio: 'pipe', timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

/** Crea el directorio donde Ollama persiste los modelos descargados. */
export function ensureOllamaStorage(root: string): void {
  fs.mkdirSync(path.join(root, 'storage', 'ollama'), { recursive: true });
}

/** Deriva el modo de ejecución activo a partir de `COMPOSE_PROFILES` del .env. */
export function aiModeFromEnv(env: Record<string, string>): AiMode | null {
  const profiles = (env.COMPOSE_PROFILES || '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (profiles.includes('ai-gpu')) return 'gpu';
  if (profiles.includes('ai')) return 'cpu';
  return null;
}

export interface AiEnvOptions {
  /** Modo de IA local; si se omite no se toca `COMPOSE_PROFILES`. */
  mode?: AiMode | null;
  /** Fallback global opcional de key de nube (`AI_API_KEY`). */
  apiKey?: string;
  /** Puerto de Ollama (default 11434). */
  ollamaPort?: string;
}

/**
 * Aplica la configuración de IA sobre el `.env` del directorio dado,
 * preservando comentarios y sin duplicar claves (ver applyEnvOverrides).
 *
 *  - `mode` === 'cpu' | 'gpu'  → COMPOSE_PROFILES=ai | ai-gpu (solo uno, nunca los dos)
 *  - `mode` === null           → COMPOSE_PROFILES= (desactiva la IA local)
 *  - `mode` === undefined      → no toca COMPOSE_PROFILES
 */
export function applyAiEnv(root: string, opts: AiEnvOptions): void {
  const envPath = path.join(root, '.env');
  const base = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf-8') : '';

  const overrides: Record<string, string> = {};
  if (opts.mode !== undefined) {
    overrides.COMPOSE_PROFILES = opts.mode === null ? '' : aiProfileFor(opts.mode);
  }
  if (opts.apiKey !== undefined) {
    overrides.AI_API_KEY = opts.apiKey;
  }
  if (opts.mode) {
    overrides.OLLAMA_PORT = opts.ollamaPort || OLLAMA_DEFAULT_PORT;
  }

  fs.writeFileSync(envPath, applyEnvOverrides(base, overrides));
}
