import { test, expect } from '@playwright/test';

test.describe('Autenticação - BemViver', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/acesso.html');
  });

  test('deve exibir os campos de acesso', async ({ page }) => {
    await expect(page.locator('#email')).toBeVisible();
    await expect(page.locator('#senha')).toBeVisible();
    await expect(page.locator('#botao-entrar')).toBeVisible();
  });

  test('deve exigir e-mail e senha', async ({ page }) => {
    const email = page.locator('#email');
    const senha = page.locator('#senha');

    await expect(email).toHaveAttribute('required', '');
    await expect(senha).toHaveAttribute('required', '');

    await expect(email).toHaveAttribute('type', 'email');
    await expect(senha).toHaveAttribute('type', 'password');
  });

  test('deve rejeitar credenciais incorretas', async ({ page }) => {
    await page.locator('#email').fill('teste.invalido@example.com');
    await page.locator('#senha').fill('SenhaIncorreta123!');

    const resposta = page.waitForResponse(response =>
      response.url().includes('/api/auth/entrar') &&
      response.request().method() === 'POST'
    );

    await page.locator('#botao-entrar').click();

    const response = await resposta;

    expect(response.status()).toBe(401);
  });
});
