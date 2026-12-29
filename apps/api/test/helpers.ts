import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach } from 'vitest';
import { CSRF_HEADER, CSRF_HEADER_VALUE } from '@zelo/shared';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db/client';
import { MemoryMailer } from '../src/lib/mailer';
import { LocalStorage } from '../src/lib/storage';
import { TEST_DATABASE_URL } from './global-setup';

/**
 * Sobe uma instância da API ligada ao banco de teste, limpo antes de cada teste.
 * As requisições são simuladas em memória (sem abrir porta de rede).
 */
export function setupTestApp() {
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: TEST_DATABASE_URL, APP_URL: 'http://localhost:5173' });
  const { db, sql } = createDb(TEST_DATABASE_URL);
  const mailer = new MemoryMailer();
  const storageDir = mkdtempSync(path.join(tmpdir(), 'zelo-test-'));
  const storage = new LocalStorage(storageDir);
  const appPromise = buildApp({ config, db, mailer, storage, rateLimit: false });

  beforeEach(async () => {
    await sql`TRUNCATE users, sessions, auth_tokens, audit_events, properties CASCADE`;
    mailer.outbox.length = 0;
  });

  afterAll(async () => {
    await (await appPromise).close();
    await sql.end();
    rmSync(storageDir, { recursive: true, force: true });
  });

  /** Cliente com "pote de cookies", como um navegador. */
  async function client() {
    const app = await appPromise;
    let cookie = '';

    async function request(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown, headers = {}) {
      const res = await app.inject({
        method,
        url,
        payload: body as never,
        headers: {
          ...(cookie && { cookie }),
          ...(method !== 'GET' && { [CSRF_HEADER]: CSRF_HEADER_VALUE }),
          ...headers,
        },
      });
      const setCookie = res.cookies.find((c) => c.name === 'zelo_session');
      if (setCookie) cookie = setCookie.value ? `zelo_session=${setCookie.value}` : '';
      return res;
    }

    return {
      get: (url: string, headers?: object) => request('GET', url, undefined, headers),
      post: (url: string, body?: unknown, headers?: object) => request('POST', url, body ?? {}, headers),
      patch: (url: string, body?: unknown) => request('PATCH', url, body ?? {}),
      put: (url: string, body?: unknown) => request('PUT', url, body ?? {}),
      delete: (url: string) => request('DELETE', url),
      /** Envia um arquivo como formulário multipart, igual ao navegador. */
      upload: (url: string, bytes: Uint8Array, filename: string, type = 'application/octet-stream') => {
        const form = new FormData();
        form.append('file', new Blob([bytes], { type }), filename);
        return request('POST', url, form);
      },
      get cookie() {
        return cookie;
      },
    };
  }

  return { appPromise, db, sql, mailer, storage, storageDir, client };
}

export const validUser = {
  name: 'Maria Souza',
  email: 'maria@exemplo.com',
  password: 'casa-azul-2026!',
  acceptTerms: true,
};

/** Extrai o token do link enviado por e-mail. */
export function tokenFromEmail(text: string) {
  const match = text.match(/token=([A-Za-z0-9_-]+)/);
  if (!match) throw new Error('Token não encontrado no e-mail');
  return decodeURIComponent(match[1]!);
}
