import { describe, expect, it } from 'vitest';
import { titleForPath } from './page-title';

describe('títulos de página', () => {
  it('cada tela tem o próprio título', () => {
    expect(titleForPath('/app')).toBe('Início · Zelo');
    expect(titleForPath('/app/agenda/')).toBe('Agenda · Zelo');
    expect(titleForPath('/app/imoveis/novo')).toBe('Cadastrar imóvel · Zelo');
    expect(titleForPath('/verificar/ABCD2345EFGH')).toBe('Verificar dossiê · Zelo');
  });

  it('a página do imóvel define o título com o nome dele', () => {
    expect(titleForPath('/app/imoveis/6f1c2c1e-0000-4000-8000-000000000000')).toBeUndefined();
  });

  it('endereço desconhecido', () => {
    expect(titleForPath('/qualquer-coisa')).toBe('Página não encontrada · Zelo');
  });
});
