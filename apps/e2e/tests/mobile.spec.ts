import { expect, test } from '@playwright/test';
import { createProperty, register, uniqueEmail } from './helpers';

async function expectNoHorizontalScroll(page: import('@playwright/test').Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test('no celular, as telas principais cabem na largura e a navegação funciona', async ({ page }) => {
  await register(page, 'Ana', uniqueEmail('celular'));
  const propertyId = await createProperty(page);
  await expectNoHorizontalScroll(page);

  for (const aba of ['plano', 'historico', 'documentos', 'gastos', 'ambientes', 'equipamentos', 'prestadores', 'sobre']) {
    await page.goto(`/app/imoveis/${propertyId}?aba=${aba}`);
    await expect(page.getByRole('heading', { name: 'Casa da Serra' })).toBeVisible();
    await expectNoHorizontalScroll(page);
  }

  await page.getByRole('navigation').getByRole('link', { name: 'Agenda' }).click();
  await expect(page).toHaveURL(/\/app\/agenda/);
  await expectNoHorizontalScroll(page);

  await page.goto('/verificar');
  await expectNoHorizontalScroll(page);
});
