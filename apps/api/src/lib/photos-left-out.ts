/**
 * Fotos que não entraram num PDF, e por quê. O PDF só desenha JPEG e PNG; o resto (WebP,
 * por exemplo, quando o navegador não converteu) fica fora, assim como o que passa do limite
 * de fotos do documento ou não pôde ser lido. Quem recebe o PDF precisa saber disso: uma
 * vistoria ou um dossiê sem aviso daria a entender que não havia foto.
 */
export interface PhotosLeftOut {
  /** Formato que o PDF não mostra. */
  format: number;
  /** Além do limite de fotos do documento. */
  limit: number;
  /** Não deu para ler o arquivo, ou o PDF não conseguiu desenhar a imagem. */
  unreadable: number;
}

export const noPhotosLeftOut = (): PhotosLeftOut => ({ format: 0, limit: 0, unreadable: 0 });

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "3 fotos não entraram neste PDF: 2 em formato que o PDF não mostra e 1 além do limite de 12." */
export function photosLeftOutNote(l: PhotosLeftOut, limit: number, where: string): string | null {
  const total = l.format + l.limit + l.unreadable;
  if (!total) return null;
  const parts = [
    l.format && `${l.format} em formato que o PDF não mostra (como WebP)`,
    l.limit && `${l.limit} além do limite de ${limit} fotos`,
    l.unreadable && `${l.unreadable} que não ${l.unreadable === 1 ? 'pôde' : 'puderam'} ser ${l.unreadable === 1 ? 'aberta' : 'abertas'}`,
  ].filter(Boolean) as string[];
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} e ${parts.at(-1)}` : parts[0];
  return `${count(total, 'foto não entrou', 'fotos não entraram')} neste PDF: ${list}. ${total === 1 ? 'Ela continua' : 'Elas continuam'} no Zelo, ${where}.`;
}
