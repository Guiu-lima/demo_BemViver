'use strict'

/**
 * Tela 2 — Acesso da equipe e acesso administrativo (paginas/acesso.html + scripts/acesso.js).
 */
const { test, expect } = require('./fixtures.cjs')
const { EMAILS, SENHA } = require('./ajudantes/servidor-e2e.cjs')

const email = (page) => page.getByLabel('E-mail')
const senha = (page) => page.getByLabel('Senha')
const mensagem = (page) => page.locator('#mensagem-acesso')
const botaoEntrar = (page) => page.locator('#botao-entrar')

async function entrar(page, conta, palavraPasse = SENHA) {
  await email(page).fill(conta)
  await senha(page).fill(palavraPasse)
  await botaoEntrar(page).click()
}

test.describe('aparência', () => {
  test('acesso da equipe: textos, campos e link para o cadastro profissional', async ({ page, ir }) => {
    await ir('acesso.html')

    await expect(page).toHaveTitle('Entrar — BemViver')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Acesse sua conta')
    await expect(page.locator('#sobretitulo-acesso')).toHaveText('BEMVIVER · ÁREA PROFISSIONAL')
    await expect(botaoEntrar(page)).toHaveText('Entrar')
    await expect(senha(page)).toHaveAttribute('type', 'password')
    await expect(page.getByRole('link', { name: 'Solicitar análise profissional' })).toBeVisible()
    await expect(page.locator('#link-acesso-equipe')).toBeHidden()
    await expect(page.locator('#aviso-api')).toBeHidden()
    await expect(page.locator('.beneficios-acesso li')).toHaveCount(3)
  })

  test('?perfil=administrador troca textos e esconde o cadastro profissional', async ({ page, ir }) => {
    await ir('acesso.html?perfil=administrador')

    await expect(page).toHaveTitle('Acesso administrativo — BemViver')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Entrar como administrador')
    await expect(page.locator('#sobretitulo-acesso')).toHaveText('BEMVIVER · ÁREA ADMINISTRATIVA')
    await expect(botaoEntrar(page)).toHaveText('Entrar no painel administrativo')
    await expect(page.locator('#link-cadastro')).toBeHidden()
    await expect(page.locator('#separador-cadastro')).toBeHidden()
    await expect(page.locator('#link-acesso-equipe')).toBeVisible()
    await expect(page.locator('#nota-acesso')).toContainText('exclusiva para a administração')
  })

  test('links de navegação', async ({ page, ir }) => {
    await ir('acesso.html')
    await page.getByRole('link', { name: 'Solicitar análise profissional' }).click()
    await expect(page).toHaveURL(/\/cadastro-profissional\.html$/)

    await ir('acesso.html')
    await page.getByRole('link', { name: 'Voltar à busca' }).click()
    await expect(page).toHaveURL(/\/index\.html$/)

    await ir('acesso.html?perfil=administrador')
    await page.getByRole('link', { name: 'Ir para acesso da equipe' }).click()
    await expect(page).toHaveURL(/\/acesso\.html$/)
  })
})

test.describe('entrar com sucesso', () => {
  test('profissional vai para a própria agenda e recebe cookie de sessão HttpOnly', async ({ page, ir, context }) => {
    await ir('acesso.html')
    await entrar(page, EMAILS.medico1)

    await expect(page).toHaveURL(/\/painel-medico\.html$/)
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Olá, Dra. Ana Clínica.')

    const cookie = (await context.cookies()).find((item) => item.name === 'bv_sessao')
    expect(cookie).toBeDefined()
    expect(cookie.httpOnly).toBe(true) // o JavaScript da página não consegue ler o token
    expect(cookie.sameSite).toBe('Lax')
    expect(cookie.value).toMatch(/^[0-9a-f]{64}$/)
  })

  test('e-mail é aceito sem diferenciar maiúsculas e com espaços nas pontas', async ({ page, ir }) => {
    await ir('acesso.html')
    await entrar(page, '  MEDICO1@E2E.LOCAL ')
    await expect(page).toHaveURL(/\/painel-medico\.html$/)
  })

  test('administrador entra pelo acesso administrativo e vai ao painel administrativo', async ({ page, ir }) => {
    await ir('acesso.html?perfil=administrador')
    await entrar(page, EMAILS.admin)

    await expect(page).toHaveURL(/\/painel-admin\.html$/)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Visão geral da plataforma')
  })

  test('administrador que entra pela tela da equipe também é levado ao painel administrativo', async ({ page, ir }) => {
    await ir('acesso.html')
    await entrar(page, EMAILS.admin)
    await expect(page).toHaveURL(/\/painel-admin\.html$/)
  })

  test('a senha nunca vai para a URL nem fica gravada no navegador', async ({ page, ir }) => {
    await ir('acesso.html')
    await entrar(page, EMAILS.medico1)
    await expect(page).toHaveURL(/\/painel-medico\.html$/)

    expect(page.url()).not.toContain(SENHA)
    const armazenamento = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))
    expect(armazenamento).not.toContain(SENHA)
  })
})

test.describe('entrar com falha', () => {
  test('senha errada e e-mail inexistente recebem a MESMA mensagem (sem revelar quais contas existem)', async ({ page, ir }) => {
    await ir('acesso.html')

    await entrar(page, EMAILS.medico1, 'senha-errada')
    await expect(mensagem(page)).toHaveText('E-mail ou senha incorretos.')
    await expect(page).toHaveURL(/\/acesso\.html$/)

    await entrar(page, 'ninguem@e2e.local', SENHA)
    await expect(mensagem(page)).toHaveText('E-mail ou senha incorretos.')
    await expect(botaoEntrar(page)).toHaveText('Entrar')
    await expect(botaoEntrar(page)).toBeEnabled()
  })

  test('conta em análise é informada com mensagem específica', async ({ page, ir }) => {
    await ir('acesso.html')
    await entrar(page, EMAILS.pendente)
    await expect(mensagem(page)).toHaveText('Sua solicitação profissional ainda está em análise.')
    await expect(page).toHaveURL(/\/acesso\.html$/)
  })

  for (const [rotulo, conta] of [['rejeitada', EMAILS.rejeitado], ['inativa', EMAILS.inativo]]) {
    test(`conta ${rotulo} não entra e é orientada a falar com a administração`, async ({ page, ir }) => {
      await ir('acesso.html')
      await entrar(page, conta)
      await expect(mensagem(page)).toHaveText('Esta conta não está autorizada a entrar. Entre em contato com a administração.')
    })
  }

  test('no acesso administrativo, conta profissional é recusada e a sessão é encerrada', async ({ page, ir, context, servidor }) => {
    await ir('acesso.html?perfil=administrador')
    await entrar(page, EMAILS.medico1)

    await expect(mensagem(page)).toHaveText('Esta conta não é administrativa. Use o acesso da equipe.')
    await expect(page).toHaveURL(/perfil=administrador/)
    const resposta = await context.request.get(`${servidor.url}/api/auth/sessao`)
    expect((await resposta.json()).usuario).toBeNull()
  })

  test('campos vazios e e-mail inválido são barrados antes de enviar', async ({ page, ir }) => {
    await ir('acesso.html')
    let envios = 0
    page.on('request', (requisicao) => { if (requisicao.url().endsWith('/api/auth/entrar')) envios += 1 })

    await botaoEntrar(page).click()
    await expect(email(page)).toHaveJSProperty('validity.valueMissing', true)

    await email(page).fill('sem-arroba')
    await senha(page).fill(SENHA)
    await botaoEntrar(page).click()
    await expect(email(page)).toHaveJSProperty('validity.typeMismatch', true)

    expect(envios).toBe(0)
  })

  test('durante a verificação o botão fica bloqueado e volta ao normal depois', async ({ page, ir }) => {
    await page.route('**/api/auth/entrar', async (rota) => {
      await new Promise((resolver) => { setTimeout(resolver, 600) })
      await rota.fallback()
    })
    await ir('acesso.html')
    await entrar(page, EMAILS.medico1, 'senha-errada')

    await expect(botaoEntrar(page)).toHaveText('Verificando acesso…')
    await expect(botaoEntrar(page)).toBeDisabled()
    await expect(mensagem(page)).toHaveText('E-mail ou senha incorretos.')
    await expect(botaoEntrar(page)).toHaveText('Entrar')
    await expect(botaoEntrar(page)).toBeEnabled()
  })

  test('depois de 10 tentativas a tela informa o bloqueio temporário', async ({ page, ir, api }) => {
    for (let tentativa = 0; tentativa < 10; tentativa += 1) {
      const resposta = await api.post('/api/auth/entrar', { data: { email: EMAILS.medico1, senha: 'errada' } })
      expect(resposta.status()).toBe(401)
    }
    await ir('acesso.html')
    await entrar(page, EMAILS.medico1, 'errada')

    await expect(mensagem(page)).toHaveText('Muitas tentativas. Aguarde 15 minutos e tente novamente.')
  })

  test('sem conexão com a API: aviso na página e mensagem ao tentar entrar', async ({ page, ir }) => {
    await page.route('**/api/**', (rota) => rota.abort())
    await ir('acesso.html')

    await expect(page.locator('#aviso-api')).toBeVisible()
    await expect(page.locator('#aviso-api')).toContainText('Não foi possível conectar à API local')

    await entrar(page, EMAILS.medico1)
    await expect(mensagem(page)).toContainText('Não foi possível conectar à API local')
  })
})

test.describe('sessão já existente', () => {
  test('profissional já logado é levado direto ao painel médico', async ({ page, ir, entrarComo }) => {
    await entrarComo('medico1')
    await ir('acesso.html')
    await expect(page).toHaveURL(/\/painel-medico\.html$/)
  })

  test('administrador já logado é levado direto ao painel administrativo', async ({ page, ir, entrarComo }) => {
    await entrarComo('admin')
    await ir('acesso.html')
    await expect(page).toHaveURL(/\/painel-admin\.html$/)

    await ir('acesso.html?perfil=administrador')
    await expect(page).toHaveURL(/\/painel-admin\.html$/)
  })

  test('profissional logado que abre o acesso administrativo é avisado e permanece na tela', async ({ page, ir, entrarComo }) => {
    await entrarComo('medico1')
    await ir('acesso.html?perfil=administrador')

    await expect(mensagem(page)).toHaveText(
      'Há uma sessão profissional ativa. Entre com as credenciais administrativas para abrir este painel.',
    )
    await expect(page).toHaveURL(/perfil=administrador/)
  })

  test('sessão expirada ou inválida é ignorada: o formulário continua disponível', async ({ page, ir, context, servidor }) => {
    await context.addCookies([{ name: 'bv_sessao', value: 'f'.repeat(64), url: servidor.url }])
    await ir('acesso.html')

    await expect(botaoEntrar(page)).toBeVisible()
    await expect(page).toHaveURL(/\/acesso\.html$/)
  })
})
