import { describe, expect, it } from 'vitest';
import { createInviteInput, createTransferInput, formatDossierCode, normalizeDossierCode } from './sharing';

describe('código do dossiê', () => {
  it('formata em grupos de 4', () => {
    expect(formatDossierCode('ABCD2345EFGH')).toBe('ABCD-2345-EFGH');
  });
  it('aceita hífens, espaços e minúsculas e recusa caracteres ambíguos', () => {
    expect(normalizeDossierCode('abcd-2345 efgh')).toBe('ABCD2345EFGH');
    expect(normalizeDossierCode('ABCD-2345-EFG')).toBeNull();
    expect(normalizeDossierCode('ABCD-2345-EFG0')).toBeNull(); // 0 e O não existem no alfabeto
    expect(normalizeDossierCode('ABCD-2345-EFGI')).toBeNull();
  });
});

describe('convites', () => {
  it('normaliza o e-mail e só aceita papéis de convidado', () => {
    expect(createInviteInput.parse({ email: ' Bia@Exemplo.com ', role: 'viewer' })).toEqual({ email: 'bia@exemplo.com', role: 'viewer' });
    expect(createInviteInput.safeParse({ email: 'bia@exemplo.com', role: 'owner' }).success).toBe(false);
  });
  it('transferência não mantém acesso por padrão', () => {
    expect(createTransferInput.parse({ email: 'c@exemplo.com' }).keepAccess).toBe(false);
  });
});
