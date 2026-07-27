import { describe, it, expect } from 'vitest';
import { Command } from 'commander';
import { registerSetupCommand, schemaNameFor } from '../src/commands/setup';

describe('schemaNameFor', () => {
  it('convierte el nombre de la empresa en un identificador válido', () => {
    expect(schemaNameFor('Mi Empresa')).toBe('tenant_mi_empresa');
    expect(schemaNameFor('Talleres López, S.L.')).toBe('tenant_talleres_l_pez_s_l');
  });

  it('no deja guiones bajos sueltos en los extremos', () => {
    expect(schemaNameFor('  ¡Hola!  ')).toBe('tenant_hola');
    expect(schemaNameFor('2026')).toBe('tenant_2026');
  });
});

describe('setup --non-interactive', () => {
  const setupCommand = () => {
    const program = new Command();
    registerSetupCommand(program);
    return program.commands.find((c) => c.name() === 'setup')!;
  };

  it('expone las opciones que necesita un instalador', () => {
    // El instalador nativo de Windows llama a este comando sin terminal
    // interactiva: sin estas opciones se quedaría esperando un prompt.
    const flags = setupCommand()
      .options.map((o) => o.long)
      .filter(Boolean);

    expect(flags).toEqual(
      expect.arrayContaining(['--non-interactive', '--admin-password', '--company', '--json']),
    );
  });

  it('sigue siendo un comando interactivo por defecto', () => {
    const opciones = setupCommand().opts();
    expect(opciones.nonInteractive).toBeUndefined();
    expect(opciones.json).toBeUndefined();
  });
});
