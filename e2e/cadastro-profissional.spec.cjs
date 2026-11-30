'use strict'

/**
 * Tela 3 — Solicitação de acesso profissional (paginas/cadastro-profissional.html + scripts/acesso.js).
 */
const { test, expect } = require('./fixtures.cjs')
const { EMAILS, SENHA } = require('./ajudantes/servidor-e2e.cjs')

const padrao = {
  nome: 'Dra. Marina Duarte',
  email: 'marina.duarte@exemplo.com',
  senha: 'UmaSenhaBemLonga#1',
  especialidade: 'Cardiologia',
  cidade: 'São Paulo',
  crm: '123456',
  uf: 'SP',
  modalidades: ['Presencial', 'Teleconsulta'],
  declaracao: true,
}

const enviar = (page) => page.getByRole('button', { name: 'Enviar para análise' })
const mensagem = (page) => page.locator('#mensagem-acesso')

async function preencher(page, extras = {}) {
  const dados = { ...padrao, ...extras }
  await page.getByLabel('Nome profissional').fill(dados.nome)
  await page.getByLabel('E-mail profissional').fill(dados.email)
  await page.getByLabel('Crie uma senha').fill(dados.senha)
  await page.getByLabel('Especialidade').fill(dados.especialidade)
  await page.getByLabel('Cidade de atendimento').fill(dados.cidade)
  await page.getByLabel('CRM', { exact: true }).fill(dados.crm)
  if (dados.uf) await page.getByLabel('Estado do CRM').selectOption(dados.uf)
  for (const modalidade of ['Presencial', 'Teleconsulta']) {
    await page.getByLabel(modalidade, { exact: true }).setChecked(dados.modalidades.includes(modalidade))
  }
  await page.locator('input[name="declaracao"]').setChecked(dados.declaracao)
}

test.describe('aparência', () => {
  test('mostra o formulário completo, o prazo de análise e o link para quem já tem acesso', async ({ page, ir }) => {
    await ir('cadastro-profissional.html')

    await expect(page).toHaveTitle('Solicitar acesso profissional — BemViver')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Solicite acesso à plataforma')
    await expect(page.locator('.introducao-acesso')).toContainText('três dias úteis')
    await expect(page.locator('#uf option')).toHaveCount(28) // "Selecione" + 27 UFs
    await expect(page.locator('input[name="modalidades"]')).toHaveCount(2)
    await expect(page.locator('#sucesso-cadastro')).toBeHidden()
    await expect(page.locator('.nota-acesso')).toContainText('conferência do CRM é manual')

    await page.getByRole('link', { name: 'Já tenho acesso' }).click()
    await expect(page).toHaveURL(/\/acesso\.html$/)
  })
})

test.describe('envio da solicitação', () => {
  test('solicitação válida mostra a confirmação com o prazo e grava tudo como pendente', async ({ page, ir, servidor }) => {
    await ir('cadastro-profissional.html')
    await preencher(page)
    await enviar(page).click()

    const sucesso = page.locator('#sucesso-cadastro')
    await expect(sucesso).toBeVisible()
    await expect(sucesso).toContainText('Solicitação recebida!')
    await expect(sucesso).toContainText('Prazo estimado:')
    await expect(page.locator('#form-cadastro')).toBeHidden()

    const banco = await servidor.lerBanco()
    const solicitacao = banco.solicitacoesProfissionais.find((item) => item.email === padrao.email)
    expect(solicitacao).toMatchObject({
      nome: 'Dra. Marina Duarte', especialidade: 'Cardiologia', cidade: 'São Paulo',
      crm: '123456', uf: 'SP', status: 'pendente', modalidades: ['Presencial', 'Teleconsulta'],
    })
    const dias = (new Date(solicitacao.prazoAnaliseEm) - new Date(solicitacao.enviadaEm)) / 86_400_000
    expect(dias).toBeGreaterThanOrEqual(3)
    expect(dias).toBeLessThanOrEqual(6) // 3 dias úteis podem atravessar um fim de semana

    const conta = banco.usuarios.find((item) => item.email === padrao.email)
    expect(conta).toMatchObject({ papel: 'profissional', status: 'pendente' })
    expect(conta.senhaHash).toMatch(/^\$2[aby]\$/) // bcrypt
    expect(JSON.stringify(banco)).not.toContain(padrao.senha) // a senha nunca é gravada em texto puro
  })

  test('depois de solicitar, a conta ainda não consegue entrar (aguarda aprovação)', async ({ page, ir }) => {
    await ir('cadastro-profissional.html')
    await preencher(page)
    await enviar(page).click()
    await expect(page.locator('#sucesso-cadastro')).toBeVisible()

    await ir('acesso.html')
    await page.getByLabel('E-mail').fill(padrao.email)
    await page.getByLabel('Senha').fill(padrao.senha)
    await page.locator('#botao-entrar').click()
    await expect(mensagem(page)).toHaveText('Sua solicitação profissional ainda está em análise.')
  })

  test('CRM de uma solicitação rejeitada pode ser usado novamente', async ({ page, ir }) => {
    await ir('cadastro-profissional.html')
    await preencher(page, { crm: '333333', uf: 'SP' }) // pertence à solicitação rejeitada do banco de teste
    await enviar(page).click()
    await expect(page.locator('#sucesso-cadastro')).toBeVisible()
  })

  test('durante o envio o botão fica bloqueado e depois volta ao normal', async ({ page, ir }) => {
    await page.route('**/api/auth/solicitacoes-profissionais', async (rota) => {
      await new Promise((resolver) => { setTimeout(resolver, 600) })
      await rota.fallback()
    })
    await ir('cadastro-profissional.html')
    await preencher(page, { email: EMAILS.medico1 }) // vai falhar (e-mail já existe)
    await enviar(page).click()

    const botao = page.locator('#botao-cadastrar')
    await expect(botao).toHaveText('Enviando solicitação…')
    await expect(botao).toBeDisabled()
    await expect(mensagem(page)).toHaveText('Já existe uma solicitação ou conta com este e-mail.')
    await expect(botao).toHaveText('Enviar para análise')
    await expect(botao).toBeEnabled()
  })
})

test.describe('validação no navegador (nada é enviado)', () => {
  const casos = [
    ['senha com menos de 12 caracteres', { senha: 'curta123456' }, 'Crie uma senha', 'tooShort'],
    ['CRM com letras', { crm: '12ab56' }, 'CRM', 'patternMismatch'],
    ['CRM com menos de 4 dígitos', { crm: '123' }, 'CRM', 'patternMismatch'],
    ['CRM com pontuação', { crm: '12.345' }, 'CRM', 'patternMismatch'],
    ['e-mail inválido', { email: 'sem-arroba' }, 'E-mail profissional', 'typeMismatch'],
    ['nome muito curto', { nome: 'Al' }, 'Nome profissional', 'tooShort'],
    ['estado do CRM não escolhido', { uf: '' }, 'Estado do CRM', 'valueMissing'],
    ['declaração não marcada', { declaracao: false }, null, 'valueMissing'],
  ]

  for (const [descricao, extras, rotulo, regra] of casos) {
    test(descricao, async ({ page, ir }) => {
      let envios = 0
      page.on('request', (requisicao) => { if (requisicao.url().includes('/api/auth/solicitacoes-profissionais')) envios += 1 })
      await ir('cadastro-profissional.html')
      await preencher(page, extras)
      await enviar(page).click()

      const campo = rotulo
        ? page.getByLabel(rotulo, { exact: true })
        : page.locator('input[name="declaracao"]')
      await expect(campo).toHaveJSProperty(`validity.${regra}`, true)
      expect(envios).toBe(0)
      await expect(page.locator('#form-cadastro')).toBeVisible()
    })
  }

  test('formulário vazio não é enviado', async ({ page, ir }) => {
    let envios = 0
    page.on('request', (requisicao) => { if (requisicao.url().includes('/api/auth/solicitacoes-profissionais')) envios += 1 })
    await ir('cadastro-profissional.html')
    await enviar(page).click()

    await expect(page.getByLabel('Nome profissional')).toHaveJSProperty('validity.valueMissing', true)
    expect(envios).toBe(0)
  })
})

test.describe('recusas do servidor exibidas na tela', () => {
  test('sem nenhuma modalidade marcada (o HTML não exige, a API sim)', async ({ page, ir }) => {
    await ir('cadastro-profissional.html')
    await preencher(page, { modalidades: [] })
    await enviar(page).click()

    await expect(mensagem(page)).toHaveText('Confira seus dados, CRM/UF, modalidade e senha (mínimo de 12 caracteres).')
    await expect(page.locator('#form-cadastro')).toBeVisible()
    await expect(page.getByLabel('Nome profissional')).toHaveValue(padrao.nome) // dados preservados para corrigir
  })

  test('e-mail já cadastrado — inclusive com maiúsculas', async ({ page, ir }) => {
    await ir('cadastro-profissional.html')
    await preencher(page, { email: EMAILS.medico1.toUpperCase() })
    await enviar(page).click()
    await expect(mensagem(page)).toHaveText('Já existe uma solicitação ou conta com este e-mail.')
  })

  test('CRM/UF já em análise', async ({ page, ir }) => {
    await ir('cadastro-profissional.html')
    await preencher(page, { crm: '111111', uf: 'BA' }) // mesma combinação da solicitação pendente do banco de teste
    await enviar(page).click()
    await expect(mensagem(page)).toHaveText('Já existe uma solicitação ativa para este CRM e estado.')
  })

  test('a mesma pessoa não consegue enviar duas vezes seguidas', async ({ page, ir }) => {
    await ir('cadastro-profissional.html')
    await preencher(page)
    await enviar(page).click()
    await expect(page.locator('#sucesso-cadastro')).toBeVisible()

    await ir('cadastro-profissional.html')
    await preencher(page, { crm: '654321' })
    await enviar(page).click()
    await expect(mensagem(page)).toHaveText('Já existe uma solicitação ou conta com este e-mail.')
  })

  test('limite de 5 solicitações por hora por endereço', async ({ page, ir, api }) => {
    for (let n = 1; n <= 5; n += 1) {
      const resposta = await api.post('/api/auth/solicitacoes-profissionais', {
        data: { ...padrao, email: `lote${n}@exemplo.com`, crm: `90000${n}`, senha: SENHA + 'x' },
      })
      expect(resposta.status()).toBe(202)
    }
    await ir('cadastro-profissional.html')
    await preencher(page, { email: 'sexta@exemplo.com', crm: '900006' })
    await enviar(page).click()

    await expect(mensagem(page)).toHaveText('Muitas solicitações deste endereço. Tente novamente mais tarde.')
  })

  test('sem conexão com a API: mensagem clara e os dados digitados são mantidos', async ({ page, ir }) => {
    await ir('cadastro-profissional.html')
    await preencher(page)
    await page.route('**/api/auth/solicitacoes-profissionais', (rota) => rota.abort())
    await enviar(page).click()

    await expect(mensagem(page)).toContainText('Não foi possível conectar à API local')
    await expect(page.getByLabel('Nome profissional')).toHaveValue(padrao.nome)
    await expect(page.locator('#sucesso-cadastro')).toBeHidden()
  })
})
