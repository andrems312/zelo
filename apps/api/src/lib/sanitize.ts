import { z } from 'zod';

/**
 * Remove o caractere nulo (U+0000) de todos os textos de um valor JSON. O PostgreSQL não
 * aceita esse caractere em `text` nem em `jsonb`: sem esta limpeza, um único "\u0000" num
 * campo virava erro 500. Ele não tem uso legítimo em nenhum campo do Zelo.
 */
export function stripNul<T>(value: T): T {
  if (typeof value === 'string') return (value.includes('\0') ? value.replaceAll('\0', '') : value) as T;
  if (Array.isArray(value)) return value.map(stripNul) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = stripNul(v);
    return out as T;
  }
  return value;
}

/**
 * Booleano vindo da URL. `z.coerce.boolean()` não serve: qualquer texto não vazio,
 * inclusive "false" e "0", vira `true`.
 */
export const queryBoolean = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1')
  .optional();
