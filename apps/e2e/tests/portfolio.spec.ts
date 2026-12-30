import { expect, test } from '@playwright/test';
import { api, register, uniqueEmail } from './helpers';

test('a administradora cadastra a carteira; o síndico liga o edifício pelo código e pode encerrar', async ({ page, browser }) => {
  await register(page, 'Paula', uniqueEmail('adm'));
  await page.goto('/app/configuracoes');
  await page.getByRole('link', { name: 'Cadastrar', exact: true }).click();
  await page.getByLabel('Nome da administradora').fill('Administra Bem');
  await page.getByRole('button', { name: 'Cadastrar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Nenhum edifício na carteira ainda' })).toBeVisible();
  const code = (await page.locator('code').first().innerText()).trim();
  expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  // A carteira entra no menu.
  await expect(page.getByRole('link', { name: 'Carteira' }).first()).toBeVisible();

  // O síndico, em outra sessão, liga o edifício com o código e escolhe o nível.
  const other = await browser.newContext();
  const sindico = await other.newPage();
  await register(sindico, 'Roberto', uniqueEmail('sindico'));
  const { property } = await api(sindico.request, 'POST', '/properties', { name: 'Edifício Aroeira', kind: 'building', features: ['elevator'] });
  await sindico.goto(`/app/imoveis/${property.id}?aba=administradora`);
  await sindico.getByLabel('Código da administradora').fill(code.toLowerCase());
  await sindico.getByRole('button', { name: 'Conferir' }).click();
  await expect(sindico.getByText('Administra Bem', { exact: true })).toBeVisible();
  await sindico.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(sindico.getByText('Quem da administradora tem acesso')).toBeVisible();
  await expect(sindico.getByText('Paula · Administrador · gestão')).toBeVisible();

  // A administradora vê o edifício na carteira e gera o relatório do mês.
  await page.reload();
  await expect(page.getByRole('link', { name: 'Edifício Aroeira' }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Relatório do mês' }).first().click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Saúde do edifício' })).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('link', { name: 'Baixar PDF' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Fechar' }).first().click();

  // O síndico encerra: o edifício sai da carteira e o vínculo vai para o histórico.
  await sindico.getByRole('button', { name: 'Encerrar a administradora' }).click();
  await sindico.getByRole('dialog').getByRole('button', { name: 'Encerrar', exact: true }).click();
  await expect(sindico.getByText('Administradoras anteriores')).toBeVisible();
  await expect(sindico.getByText('Encerrado pelo síndico', { exact: false })).toBeVisible();
  await other.close();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Nenhum edifício na carteira ainda' })).toBeVisible();
});
