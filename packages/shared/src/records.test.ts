import { describe, expect, it } from 'vitest';
import { formatMoney, parseMoney, providerInput, warrantyStatus, whatsappLink } from './index';

describe('dinheiro', () => {
  it.each([
    ['180', 18000],
    ['180,50', 18050],
    ['1.234,56', 123456],
    ['R$ 1.500', 150000],
    ['1500.75', 150075],
    ['0,5', 50],
    ['', null],
    ['  ', null],
  ])('"%s" vira %s centavos', (input, cents) => {
    expect(parseMoney(input)).toBe(cents);
  });

  it.each(['abc', '1,2,3', '-5', '1.2.3,4.5'])('rejeita "%s"', (input) => {
    expect(parseMoney(input)).toBeNaN();
  });

  it('formata em reais', () => {
    expect(formatMoney(123456).replace(/\s/g, ' ')).toBe('R$ 1.234,56');
  });
});

describe('garantia', () => {
  it('classifica pelo prazo restante', () => {
    expect(warrantyStatus(null, '2026-12-15')).toBe('none');
    expect(warrantyStatus('2026-12-14', '2026-12-15')).toBe('expired');
    expect(warrantyStatus('2026-12-15', '2026-12-15')).toBe('expiring');
    expect(warrantyStatus('2027-02-13', '2026-12-15')).toBe('expiring');
    expect(warrantyStatus('2027-02-14', '2026-12-15')).toBe('active');
  });
});

describe('prestador', () => {
  it('gera link do WhatsApp com DDI do Brasil', () => {
    expect(whatsappLink('(11) 98888-7777')).toBe('https://wa.me/5511988887777');
    expect(whatsappLink('+351 912 345 678')).toBe('https://wa.me/351912345678');
    expect(whatsappLink('123')).toBeNull();
  });

  it('aceita campos opcionais vazios', () => {
    const parsed = providerInput.parse({ name: 'Ana', phone: '', email: '', notes: '' });
    expect(parsed).toMatchObject({ name: 'Ana', phone: null, email: null, notes: null });
  });
});
