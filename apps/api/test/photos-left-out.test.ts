import { describe, expect, it } from 'vitest';
import { photosLeftOutNote } from '../src/lib/photos-left-out';

describe('aviso de fotos fora do PDF', () => {
  it('sem nada de fora, sem aviso; com vários motivos, junta numa frase', () => {
    expect(photosLeftOutNote({ format: 0, limit: 0, unreadable: 0 }, 12, 'nos serviços')).toBeNull();
    expect(photosLeftOutNote({ format: 2, limit: 3, unreadable: 1 }, 12, 'no item da vistoria')).toBe(
      '6 fotos não entraram neste PDF: 2 em formato que o PDF não mostra (como WebP), 3 além do limite de 12 fotos e 1 que não pôde ser aberta. Elas continuam no Zelo, no item da vistoria.',
    );
    expect(photosLeftOutNote({ format: 0, limit: 0, unreadable: 2 }, 12, 'nos serviços')).toBe(
      '2 fotos não entraram neste PDF: 2 que não puderam ser abertas. Elas continuam no Zelo, nos serviços.',
    );
  });
});
