import { inflateSync } from 'node:zlib';

/**
 * Texto de um PDF gerado pelo pdfkit, para os testes conferirem o conteúdo sem depender de
 * uma biblioteca de leitura de PDF. Abre os fluxos comprimidos e junta as strings dos
 * operadores de texto (TJ), que o pdfkit escreve em hexadecimal com a codificação WinAnsi.
 */
export function pdfPlainText(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  const out: string[] = [];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    let content: string;
    try {
      content = inflateSync(Buffer.from(raw.slice(start, end), 'latin1')).toString('latin1');
    } catch {
      continue;
    }
    for (const tj of content.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
      const line = [...tj[1]!.matchAll(/<([0-9a-fA-F]*)>/g)]
        .map((h) => Buffer.from(h[1]!, 'hex').toString('latin1'))
        .join('');
      out.push(line);
    }
  }
  return out.join('\n');
}
