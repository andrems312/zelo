import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { OUTBOX_DIR } from '../playwright.config';

export const PASSWORD = 'casa-azul-2026!';
let counter = 0;

/** E-mail único por teste, para os testes não dependerem uns dos outros. */
export function uniqueEmail(prefix: string) {
  return `${prefix}-${Date.now()}-${++counter}@exemplo.com`;
}

/** Último e-mail recebido por um endereço (o servidor grava cada e-mail como arquivo). */
export async function lastEmailTo(to: string, subject?: RegExp): Promise<{ subject: string; text: string }> {
  let found: { subject: string; text: string; to: string } | undefined;
  await expect
    .poll(() => {
      if (!existsSync(OUTBOX_DIR)) return false;
      const files = readdirSync(OUTBOX_DIR, { withFileTypes: true }).filter((f) => f.isFile()).map((f) => f.name).sort();
      found = files
        .map((f) => JSON.parse(readFileSync(`${OUTBOX_DIR}/${f}`, 'utf8')))
        .reverse()
        .find((m) => m.to === to && (!subject || subject.test(m.subject)));
      return Boolean(found);
    })
    .toBe(true);
  return found!;
}

export function linkFrom(text: string) {
  const match = text.match(/https?:\/\/\S+/);
  if (!match) throw new Error('Link não encontrado no e-mail');
  return new URL(match[0]).pathname + new URL(match[0]).search;
}

export async function register(page: Page, name: string, email: string) {
  await page.goto('/criar-conta');
  await page.getByLabel('Seu nome').fill(name);
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha', { exact: true }).fill(PASSWORD);
  await page.getByRole('checkbox', { name: /Li e aceito/ }).check();
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await page.waitForURL('**/app');
}

/** Chamada direta à API com a sessão do navegador, para montar cenários rapidamente. */
export async function api<T = any>(request: APIRequestContext, method: 'GET' | 'POST' | 'PATCH', url: string, data?: object) {
  const res = await request.fetch(`/api${url}`, {
    method,
    headers: { 'x-requested-with': 'zelo', origin: 'http://localhost:3399' },
    ...(data && { data }),
  });
  expect(res.ok(), `${method} ${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (res.status() === 204 ? undefined : await res.json()) as T;
}

export async function createProperty(page: Page, name = 'Casa da Serra') {
  const { property } = await api(page.request, 'POST', '/properties', {
    name,
    kind: 'house',
    city: 'Petrópolis',
    state: 'RJ',
    features: ['water_tank', 'roof', 'gas', 'air_conditioning'],
  });
  return property.id as string;
}
