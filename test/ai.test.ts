import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  aiProfileFor,
  aiServiceFor,
  aiModeFromEnv,
  applyAiEnv,
  ensureOllamaStorage,
  OLLAMA_DEFAULT_PORT,
} from '../src/utils/ai';

describe('aiProfileFor / aiServiceFor', () => {
  it('CPU → perfil ai / servicio ollama', () => {
    expect(aiProfileFor('cpu')).toBe('ai');
    expect(aiServiceFor('cpu')).toBe('ollama');
  });

  it('GPU → perfil ai-gpu / servicio ollama-gpu', () => {
    expect(aiProfileFor('gpu')).toBe('ai-gpu');
    expect(aiServiceFor('gpu')).toBe('ollama-gpu');
  });
});

describe('aiModeFromEnv', () => {
  it('detecta CPU desde COMPOSE_PROFILES=ai', () => {
    expect(aiModeFromEnv({ COMPOSE_PROFILES: 'ai' })).toBe('cpu');
  });

  it('detecta GPU desde COMPOSE_PROFILES=ai-gpu', () => {
    expect(aiModeFromEnv({ COMPOSE_PROFILES: 'ai-gpu' })).toBe('gpu');
  });

  it('GPU tiene prioridad si aparecen ambos', () => {
    expect(aiModeFromEnv({ COMPOSE_PROFILES: 'ai,ai-gpu' })).toBe('gpu');
  });

  it('null si no hay perfil de IA', () => {
    expect(aiModeFromEnv({})).toBeNull();
    expect(aiModeFromEnv({ COMPOSE_PROFILES: '' })).toBeNull();
    expect(aiModeFromEnv({ COMPOSE_PROFILES: 'monitoring' })).toBeNull();
  });
});

describe('applyAiEnv', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofk-ai-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function writeEnv(content: string) {
    fs.writeFileSync(path.join(dir, '.env'), content);
  }
  function readEnv() {
    return fs.readFileSync(path.join(dir, '.env'), 'utf-8');
  }

  it('escribe COMPOSE_PROFILES y OLLAMA_PORT para modo GPU', () => {
    writeEnv('AI_API_KEY=\nOLLAMA_PORT=11434\n');
    applyAiEnv(dir, { mode: 'gpu' });
    const env = readEnv();
    expect(env).toContain('COMPOSE_PROFILES=ai-gpu');
    expect(env).toContain(`OLLAMA_PORT=${OLLAMA_DEFAULT_PORT}`);
    // No duplica OLLAMA_PORT existente
    expect(env.match(/^OLLAMA_PORT=/gm)).toHaveLength(1);
  });

  it('null desactiva la IA local (COMPOSE_PROFILES vacío)', () => {
    writeEnv('COMPOSE_PROFILES=ai\n');
    applyAiEnv(dir, { mode: null });
    expect(readEnv()).toContain('COMPOSE_PROFILES=');
    expect(readEnv()).not.toContain('COMPOSE_PROFILES=ai');
  });

  it('mode undefined no toca COMPOSE_PROFILES pero sí AI_API_KEY', () => {
    writeEnv('COMPOSE_PROFILES=ai\nAI_API_KEY=\n');
    applyAiEnv(dir, { apiKey: 'sk-test' });
    const env = readEnv();
    expect(env).toContain('COMPOSE_PROFILES=ai');
    expect(env).toContain('AI_API_KEY=sk-test');
    expect(env.match(/^AI_API_KEY=/gm)).toHaveLength(1);
  });

  it('respeta un puerto personalizado', () => {
    writeEnv('');
    applyAiEnv(dir, { mode: 'cpu', ollamaPort: '11435' });
    expect(readEnv()).toContain('OLLAMA_PORT=11435');
    expect(readEnv()).toContain('COMPOSE_PROFILES=ai');
  });

  it('crea el .env si no existe', () => {
    applyAiEnv(dir, { mode: 'cpu' });
    expect(fs.existsSync(path.join(dir, '.env'))).toBe(true);
    expect(readEnv()).toContain('COMPOSE_PROFILES=ai');
  });
});

describe('ensureOllamaStorage', () => {
  it('crea storage/ollama de forma recursiva', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofk-ai-'));
    try {
      ensureOllamaStorage(dir);
      expect(fs.existsSync(path.join(dir, 'storage', 'ollama'))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
