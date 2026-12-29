import type { Writable } from 'node:stream';
import { once } from 'node:events';
import { deflateRawSync } from 'node:zlib';

/**
 * Escritor de ZIP mínimo, sem dependência: entradas uma a uma, direto num fluxo de saída
 * (a resposta HTTP), com nomes em UTF-8. Texto vai comprimido; imagem e PDF, que já vêm
 * comprimidos, vão guardados como estão. Sem ZIP64: até 4 GB (a cota de um imóvel é 1 GB).
 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array) {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d: Date) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

const ALREADY_COMPRESSED = /\.(jpe?g|png|webp|gif|pdf|zip|heic|mp4)$/i;
const UTF8_FLAG = 0x0800;
const LIMIT = 0xffffffff;

export class ZipWriter {
  private offset = 0;
  private central: Buffer[] = [];
  private count = 0;

  constructor(private out: Writable) {}

  private async write(buf: Buffer) {
    this.offset += buf.length;
    if (this.offset > LIMIT) throw new Error('Arquivo grande demais para um ZIP sem ZIP64.');
    if (!this.out.write(buf)) await once(this.out, 'drain');
  }

  async add(name: string, data: Buffer | string, modified = new Date()) {
    const raw = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    const deflated = ALREADY_COMPRESSED.test(name) ? null : deflateRawSync(raw);
    const useDeflate = !!deflated && deflated.length < raw.length;
    const body = useDeflate ? deflated! : raw;
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(raw);
    const { time, date } = dosDateTime(modified);
    const method = useDeflate ? 8 : 0;
    const start = this.offset;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(UTF8_FLAG, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    await this.write(Buffer.concat([local, nameBuf]));
    await this.write(body);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(UTF8_FLAG, 8);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt16LE(time, 12);
    entry.writeUInt16LE(date, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(body.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(nameBuf.length, 28);
    entry.writeUInt32LE(start, 42);
    this.central.push(Buffer.concat([entry, nameBuf]));
    this.count++;
  }

  async finish() {
    const cd = Buffer.concat(this.central);
    const cdStart = this.offset;
    await this.write(cd);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.count, 8);
    end.writeUInt16LE(this.count, 10);
    end.writeUInt32LE(cd.length, 12);
    end.writeUInt32LE(cdStart, 16);
    await this.write(end);
    this.out.end();
  }
}
