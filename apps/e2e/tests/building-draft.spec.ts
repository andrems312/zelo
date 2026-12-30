import { expect, test } from '@playwright/test';
import { api, lastEmailTo, linkFrom, register, uniqueEmail } from './helpers';

test('a administradora pré-cadastra o edifício e a síndica confere e assume pelo convite', async ({ page, browser }) => {
  await register(page, 'Paula', uniqueEmail('adm'));
  const { organization } = await api(page.request, 'POST', '/organizations', { name: 'Administra Bem' });
  await page.goto(`/app/carteira?org=${organization.id}&aba=edificios`);
  await page.getByRole('button', { name: 'Pré-cadastrar edifício' }).click();
  await page.getByLabel('Nome do edifício').fill('Edifício Aroeira');
  await page.getByLabel('Cidade').fill('Santos');
  await page.getByLabel('Do andar').fill('1');
  await page.getByLabel('Até o andar').fill('4');
  await page.getByLabel('Por andar').fill('2');
  const email = uniqueEmail('sindica');
  await page.getByLabel('Nome do síndico').fill('Sônia');
  await page.getByLabel('E-mail do síndico').fill(email);
  await page.getByRole('button', { name: 'Enviar convite ao síndico' }).click();
  await expect(page.getByText('Aguardando o síndico', { exact: true })).toBeVisible();

  // A síndica, em outra sessão, abre o link do e-mail, confere os dados e aceita.
  const link = linkFrom((await lastEmailTo(email, /Confirme o edifício/)).text);
  const other = await browser.newContext();
  const sindica = await other.newPage();
  await register(sindica, 'Sônia', email);
  await sindica.goto(link);
  await expect(sindica.getByText('Dados informados pela administradora, ainda não conferidos:')).toBeVisible();
  await sindica.getByLabel('Nome do edifício').fill('Condomínio Edifício Aroeira');
  await sindica.getByRole('checkbox', { name: /Declaro que sou o síndico/ }).check();
  await sindica.getByRole('button', { name: 'Aceitar e assumir o edifício' }).click();
  await sindica.waitForURL('**/app/imoveis/**');
  await expect(sindica.getByRole('heading', { name: 'Condomínio Edifício Aroeira' })).toBeVisible();
  await expect(sindica.getByText(/Veio de um pré-cadastro feito pela administradora/)).toBeVisible();
  await other.close();

  // O edifício entra na carteira; o pré-cadastro sai da fila.
  await page.reload();
  await expect(page.getByText('Nenhum pré-cadastro em aberto.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Condomínio Edifício Aroeira' })).toBeVisible();
});
