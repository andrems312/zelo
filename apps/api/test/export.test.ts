import { describe, expect, it } from 'vitest';
import { inflateRawSync } from 'node:zlib';
import { defaultFeatures, todayIn } from '@zelo/shared';
import { crc32 } from '../src/lib/zip';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const PDF = Buffer.from('%PDF-1.4\n%nota do eletricista\n');

/** Leitor de ZIP para o teste: diretório central, descompressão e conferência do CRC. */
function unzip(buf: Buffer) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const localNameLen = buf.readUInt16LE(offset + 26);
    const start = offset + 30 + localNameLen + buf.readUInt16LE(offset + 28);
    const body = buf.subarray(start, start + csize);
    const data = method === 8 ? inflateRawSync(body) : Buffer.from(body);
    expect(crc32(data), name).toBe(crc);
    files.set(name, data);
    p += 46 + nameLen;
  }
  return files;
}

async function account(email: string, name: string) {
  const c = await t.client();
  expect((await c.post('/api/auth/register', { ...validUser, name, email })).statusCode).toBe(201);
  return c;
}

describe('exportação do imóvel', () => {
  it('o dono baixa um ZIP com os dados e os arquivos; o editor não', async () => {
    const ana = await account('ana@exemplo.com', 'Ana');
    const propertyId = (
      await ana.post('/api/properties', { name: 'Casa da Árvore', kind: 'house', features: defaultFeatures('house') })
    ).json().property.id as string;
    const p = `/api/properties/${propertyId}`;
    const record = (await ana.post(`${p}/records`, { title: 'Troca do disjuntor', category: 'electrical', performedOn: today }))
      .json().record;
    expect((await ana.upload(`${p}/attachments?recordId=${record.id}`, PNG, 'quadro de luz.png')).statusCode).toBe(201);
    const expense = (
      await ana.post(`${p}/expenses`, { title: 'Taxa do lixo', category: 'tax', amountCents: 25000, dueOn: today, paidOn: today })
    ).json().expense;
    expect((await ana.upload(`${p}/attachments?expenseId=${expense.id}`, PDF, 'recibo.pdf')).statusCode).toBe(201);

    const res = await ana.get(`${p}/export`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toBe(`attachment; filename="zelo-casa-da-arvore-${today}.zip"`);
    const files = unzip(res.rawPayload);

    const names = [...files.keys()];
    expect(names).toContain('LEIAME.txt');
    for (const section of ['imovel', 'plano', 'historico', 'historico-detalhes', 'gastos-lancamentos', 'documentos']) {
      expect(names, section).toContain(`dados/${section}.json`);
    }
    const historico = JSON.parse(files.get('dados/historico.json')!.toString('utf8'));
    expect(JSON.stringify(historico)).toContain('Troca do disjuntor');
    expect(files.get('dados/gastos-lancamentos.json')!.toString('utf8')).toContain('Taxa do lixo');

    const photo = names.find((n) => n.endsWith('-quadro de luz.png'))!;
    expect(photo).toMatch(/^arquivos\/[0-9a-f]{8}-quadro de luz\.png$/);
    expect(files.get(photo)!.equals(PNG)).toBe(true);
    const receipt = names.find((n) => n.endsWith('-recibo.pdf'))!;
    expect(files.get(receipt)!.equals(PDF)).toBe(true);
    const index = JSON.parse(files.get('dados/arquivos.json')!.toString('utf8')) as { arquivo: string }[];
    expect(index.map((i) => i.arquivo).sort()).toEqual([photo, receipt].sort());

    // O editor vê o imóvel, mas não leva tudo embora.
    t.mailer.outbox.length = 0;
    await ana.post(`${p}/invites`, { email: 'bia@exemplo.com', role: 'editor' });
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const bia = await account('bia@exemplo.com', 'Bia');
    expect((await bia.post('/api/invites/accept', { token })).statusCode).toBe(200);
    const denied = await bia.get(`${p}/export`);
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.message).toBe('Só o proprietário pode fazer isso.');
  });
});
