import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
  constants,
  type DecipherGCM,
  type KeyObject,
} from 'node:crypto';
import { Transform } from 'node:stream';

/**
 * Cifra dos backups: cada arquivo ganha uma chave AES-256-GCM aleatória, que vai junto,
 * cifrada com a chave PÚBLICA RSA. O servidor só tem a pública: consegue fechar o cofre,
 * mas não abrir. A chave privada fica fora do servidor (gerenciador de senhas, cofre).
 *
 * Formato: "ZELOBAK1" | tamanho da chave cifrada (uint16) | chave cifrada | IV (12) | dados | tag (16)
 */
const MAGIC = Buffer.from('ZELOBAK1');
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Aceita o PEM direto ou o PEM em base64 (mais fácil de pôr numa variável de ambiente). */
export function parsePublicKey(value: string): KeyObject {
  const pem = value.includes('-----BEGIN') ? value : Buffer.from(value, 'base64').toString('utf8');
  const key = createPublicKey(pem.replace(/\\n/g, '\n'));
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 3072) {
    throw new Error('BACKUP_PUBLIC_KEY precisa ser uma chave pública RSA de pelo menos 3072 bits.');
  }
  return key;
}

export function parsePrivateKey(pem: string, passphrase?: string): KeyObject {
  return createPrivateKey({ key: pem, passphrase });
}

export function encryptStream(publicKey: KeyObject): Transform {
  const dataKey = randomBytes(32);
  const iv = randomBytes(IV_BYTES);
  const wrapped = publicEncrypt({ key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, dataKey);
  const cipher = createCipheriv('aes-256-gcm', dataKey, iv);
  const len = Buffer.alloc(2);
  len.writeUInt16BE(wrapped.length);
  let headerSent = false;
  const sendHeader = (t: Transform) => {
    if (!headerSent) t.push(Buffer.concat([MAGIC, len, wrapped, iv]));
    headerSent = true;
  };
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      sendHeader(this);
      cb(null, cipher.update(chunk));
    },
    flush(cb) {
      sendHeader(this);
      this.push(cipher.final());
      this.push(cipher.getAuthTag());
      cb();
    },
  });
}

export class BackupFormatError extends Error {}

/** Decifra; falha (sem entregar o final) se o arquivo tiver sido alterado ou a chave for outra. */
export function decryptStream(privateKey: KeyObject): Transform {
  let header = Buffer.alloc(0);
  let decipher: DecipherGCM | null = null;
  let tail = Buffer.alloc(0);

  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      try {
        if (!decipher) {
          header = Buffer.concat([header, chunk]);
          if (header.length < MAGIC.length + 2) return cb();
          if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw new BackupFormatError('Não é um backup do Zelo.');
          const wrappedLen = header.readUInt16BE(MAGIC.length);
          const start = MAGIC.length + 2;
          if (header.length < start + wrappedLen + IV_BYTES) return cb();
          const wrapped = header.subarray(start, start + wrappedLen);
          const iv = header.subarray(start + wrappedLen, start + wrappedLen + IV_BYTES);
          const dataKey = privateDecrypt(
            { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
            wrapped,
          );
          decipher = createDecipheriv('aes-256-gcm', dataKey, iv);
          chunk = header.subarray(start + wrappedLen + IV_BYTES);
        }
        // Os últimos 16 bytes são a tag: nunca decifrá-los como dados.
        const data = Buffer.concat([tail, chunk]);
        tail = data.subarray(Math.max(0, data.length - TAG_BYTES));
        cb(null, decipher.update(data.subarray(0, data.length - tail.length)));
      } catch (err) {
        cb(err as Error);
      }
    },
    flush(cb) {
      try {
        if (!decipher || tail.length !== TAG_BYTES) throw new BackupFormatError('Backup incompleto.');
        decipher.setAuthTag(tail);
        this.push(decipher.final());
        cb();
      } catch (err) {
        cb(err instanceof BackupFormatError ? err : new BackupFormatError('Backup alterado ou chave errada.'));
      }
    },
  });
}
