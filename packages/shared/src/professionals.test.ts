import { describe, expect, it } from 'vitest';
import { connectCodeSchema, formatConnectCode, professionalProfileInput, registryLabel } from './professionals';
import { needsRisk } from './inspections';

describe('perfil profissional', () => {
  it('monta o registro como vai nos serviços', () => {
    expect(registryLabel({ council: 'crea', registryNumber: '5061234567', registryState: 'SP' })).toBe('CREA-SP 5061234567');
    expect(registryLabel({ council: 'cau', registryNumber: 'A12345-6', registryState: null })).toBe('CAU A12345-6');
    expect(registryLabel({ council: 'none', registryNumber: '123', registryState: 'SP' })).toBeNull();
  });

  it('pede o número quando há conselho', () => {
    expect(professionalProfileInput.safeParse({ profession: 'engineer', council: 'crea' }).success).toBe(false);
    expect(professionalProfileInput.safeParse({ profession: 'engineer', council: 'crea', registryNumber: '123' }).success).toBe(true);
    expect(professionalProfileInput.safeParse({ profession: 'technician' }).success).toBe(true);
  });

  it('aceita o código ditado, com hífen, espaço ou minúsculas', () => {
    expect(connectCodeSchema.parse(' abcde-fghjk ')).toBe('ABCDEFGHJK');
    expect(formatConnectCode('ABCDEFGHJK')).toBe('ABCDE-FGHJK');
    expect(connectCodeSchema.safeParse('ABCDE-FGHJ0').success).toBe(false);
    expect(connectCodeSchema.safeParse('ABC').success).toBe(false);
  });
});

describe('laudo', () => {
  it('pede risco só aos problemas da inspeção técnica', () => {
    expect(needsRisk('technical', 'damaged')).toBe(true);
    expect(needsRisk('technical', 'fair')).toBe(true);
    expect(needsRisk('technical', 'good')).toBe(false);
    expect(needsRisk('technical', null)).toBe(false);
    expect(needsRisk('move_in', 'damaged')).toBe(false);
  });
});
