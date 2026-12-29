import { expect, test } from '@playwright/test';
import { api, register, uniqueEmail } from './helpers';

test('síndico cadastra o edifício e as unidades; o morador liga a unidade e vê o painel', async ({ page, browser }) => {
  await register(page, 'Sônia', uniqueEmail('sindica'));
  // O cadastro pela tela: tipo Edifício e o que o prédio tem nas áreas comuns.
  await page.goto('/app/imoveis/novo');
  await page.getByRole('radio', { name: /Edifício/ }).click();
  await page.getByLabel('Nome do edifício').fill('Edifício Ipê');
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(page.getByRole('heading', { name: 'O que o edifício tem nas áreas comuns?' })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /Elevador/ })).toHaveAttribute('aria-checked', 'true');

  // O resto do cadastro já tem teste próprio: o edifício das unidades vem da API.
  const { property } = await api(page.request, 'POST', '/properties', { name: 'Edifício Ipê', kind: 'building', features: ['elevator'] });
  await page.goto(`/app/imoveis/${property.id}?aba=unidades`);
  await page.getByRole('button', { name: 'Cadastrar unidades' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Até o andar').fill('2');
  await dialog.getByLabel('Por andar').fill('2');
  await dialog.getByRole('button', { name: 'Cadastrar 4 unidades' }).click();
  await expect(page.getByText('0 de 4 unidades ligadas', { exact: false })).toBeVisible();
  await page.getByRole('listitem').filter({ hasText: 'Apto 22' }).getByRole('button', { name: 'Gerar código' }).click();
  const code = (await page.getByRole('dialog').locator('p.font-mono').innerText()).trim();
  expect(code).toMatch(/^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
  await page.getByRole('button', { name: 'Pronto' }).click();

  // O morador, em outra sessão, liga o próprio apartamento com o código.
  const other = await browser.newContext();
  const resident = await other.newPage();
  await register(resident, 'Rui', uniqueEmail('morador'));
  const unit = (await api(resident.request, 'POST', '/properties', { name: 'Meu apê', kind: 'apartment', features: [] })).property.id;
  await resident.goto(`/app/imoveis/${unit}?aba=edificio`);
  await resident.getByLabel('Código da unidade').fill(code.toLowerCase());
  await resident.getByRole('button', { name: 'Ligar unidade' }).click();
  await expect(resident.getByRole('heading', { name: 'Edifício Ipê' })).toBeVisible();
  await expect(resident.getByText('Apto 22 · síndico: Sônia')).toBeVisible();
  await other.close();

  await page.reload();
  await expect(page.getByText('1 de 4 unidades ligadas', { exact: false })).toBeVisible();

  // O edifício abre na Saúde, que já conta a unidade ligada.
  await page.goto(`/app/imoveis/${property.id}`);
  await expect(page.getByRole('heading', { name: 'Manutenção' })).toBeVisible();
  await expect(page.getByText('1 de 4 unidades ligadas', { exact: false })).toBeVisible();
});
