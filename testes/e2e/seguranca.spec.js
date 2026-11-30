
import { test, expect } from '@playwright/test';

test.describe('Segurança e autorização - BemViver', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/acesso.html');
  });

  test('deve retornar sessão vazia sem autenticação', async ({ page }) => {
    const resultado = await page.evaluate(async () => {
      const resposta = await fetch('/api/auth/sessao');
      return {
        status: resposta.status,
        dados: await resposta.json(),
      };
    });

    expect(resultado.status).toBe(200);
    expect(resultado.dados.usuario).toBeNull();
  });

  test('deve bloquear API administrativa sem login', async ({ page }) => {
    const resultado = await page.evaluate(async () => {
      const resposta = await fetch('/api/admin/painel');
      return {
        status: resposta.status,
        dados: await resposta.json(),
      };
    });

    expect(resultado.status).toBe(401);
    expect(resultado.dados.erro).toBeTruthy();
  });

  test('deve bloquear API médica sem login', async ({ page }) => {
    const resultado = await page.evaluate(async () => {
      const resposta = await fetch('/api/medico/perfil');
      return {
        status: resposta.status,
        dados: await resposta.json(),
      };
    });

    expect(resultado.status).toBe(401);
    expect(resultado.dados.erro).toBeTruthy();
  });
});
