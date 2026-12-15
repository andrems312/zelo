import { describe, expect, it } from 'vitest';
import { emailSchema, passwordSchema, registerInput } from './auth';

describe('emailSchema', () => {
  it('normaliza espaços e maiúsculas', () => {
    expect(emailSchema.parse('  Maria@Exemplo.COM ')).toBe('maria@exemplo.com');
  });

  it('recusa e-mail inválido', () => {
    expect(emailSchema.safeParse('maria@').success).toBe(false);
  });
});

describe('passwordSchema', () => {
  it('aceita senha forte', () => {
    expect(passwordSchema.safeParse('casa-azul-2026!').success).toBe(true);
  });

  it('recusa senha curta', () => {
    expect(passwordSchema.safeParse('curta1').success).toBe(false);
  });

  it('recusa senha comum', () => {
    expect(passwordSchema.safeParse('1234567890').success).toBe(false);
  });

  it('recusa senha repetitiva', () => {
    expect(passwordSchema.safeParse('abababababab').success).toBe(false);
  });
});

describe('registerInput', () => {
  it('exige aceite dos termos', () => {
    const result = registerInput.safeParse({
      name: 'Maria',
      email: 'maria@exemplo.com',
      password: 'casa-azul-2026!',
      acceptTerms: false,
    });
    expect(result.success).toBe(false);
  });
});
