import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  createInviteInput,
  createTransferInput,
  formatDossierCode,
  normalizeDossierCode,
  summarizeManifest,
  type DossierManifest,
} from './sharing';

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

describe('manifesto do dossiê', () => {
  it('gera o mesmo texto qualquer que seja a ordem das chaves', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: null, c: 'x' }] })).toBe('{"a":[2,{"c":"x","d":null}],"b":1}');
    expect(canonicalJson({ a: [2, { c: 'x', d: null }], b: 1 })).toBe(canonicalJson({ b: 1, a: [2, { d: null, c: 'x' }] }));
  });
  it('preserva a ordem das listas, ignora undefined e escapa texto', () => {
    expect(canonicalJson([3, 1])).not.toBe(canonicalJson([1, 3]));
    expect(canonicalJson({ a: undefined, b: 'çã"\n' })).toBe('{"b":"çã\\"\\n"}');
    expect(() => canonicalJson({ n: Number.NaN })).toThrow();
  });
  it('resume os itens e os arquivos', () => {
    const file = { id: 'f', name: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 1, sha256: 'x' };
    const manifest: DossierManifest = {
      version: 1,
      issuedAt: '2026-01-01T00:00:00.000Z',
      records: { count: 0, headHash: null },
      documents: [{ id: 'd', type: 'deed', title: 'Escritura', issuedOn: null, expiresOn: null, files: [file, file] }],
      equipment: [],
      photos: [{ ...file, recordId: 'r' }],
      ownership: [
        { kind: 'registered', at: '2025-01-01T00:00:00.000Z' },
        { kind: 'transferred', at: '2025-06-01T00:00:00.000Z' },
      ],
    };
    expect(summarizeManifest(manifest, 'h')).toEqual({ hash: 'h', documents: 1, equipment: 0, files: 3, transfers: 1 });
  });
});
