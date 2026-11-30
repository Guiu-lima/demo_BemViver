'use strict'

/**
 * Tela 5 — Painel administrativo (paginas/painel-admin.html + scripts/painel-admin.js).
 *
 * Banco de teste: 4 profissionais, 8 horários futuros, 3 consultas confirmadas, 1 cancelada,
 * 2 solicitações pendentes (Dr. Pedro Pendente / Dra. Paula Pendente) e 1 rejeitada.
 */
const { test, expect } = require('./fixtures.cjs')
const { EMAILS, SENHA, TOKENS, dataEmDias } = require('./ajudantes/servidor-e2e.cjs')

const mensagem = (page) => page.locator('#mensagem-admin')
const solicitacao = (page, nome) => page.locator('.cartao-solicitacao', { hasText: nome })
const consultas = (page) => page.locator('.cartao-agendamento-admin')
const quantidade = (page) => page.locator('#quantidade-agendamentos')

test.beforeEach(async ({ entrarComo }) => { await entrarComo('admin') })

test.describe('proteção de acesso', () => {
  test('sem sessão, volta para a tela de acesso', async ({ page, ir, context }) => {
    await context.clearCookies()
    await ir('painel-admin.html')
    await expect(page).toHaveURL(/\/acesso\.html$/)
  })

  test('profissional é redirecionado ao próprio painel', async ({ page, ir, context, entrarComo }) => {
    await context.clearCookies()
    await entrarComo('medico1')
    await ir('painel-admin.html')
    await expect(page).toHaveURL(/\/painel-medico\.html$/)
  })

  test('a API administrativa recusa profissional e visitante', async ({ context, servidor, entrarComo }) => {
    await context.clearCookies()
    expect((await context.request.get(`${servidor.url}/api/admin/painel`)).status()).toBe(401)
    await entrarComo('medico1')
    expect((await context.request.get(`${servidor.url}/api/admin/painel`)).status()).toBe(403)
  })
})

test.describe('visão geral', () => {
  test('mostra título, indicadores e blocos da plataforma', async ({ page, ir }) => {
    await ir('painel-admin.html')

    await expect(page).toHaveTitle('Área administrativa — BemViver')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Visão geral da plataforma')
    await expect(page.locator('#total-profissionais')).toHaveText('4')
    await expect(page.locator('#total-horarios')).toHaveText('8') // 5 + 2 + 0 + 1 (o horário vencido não conta)
    await expect(page.locator('#total-confirmados')).toHaveText('3')
    await expect(page.locator('#total-cancelados')).toHaveText('1')
    await expect(page.locator('#total-pendentes')).toHaveText('2')
    await expect(mensagem(page)).toHaveText('')
  })

  test('lista de profissionais com contagem de horários livres (singular, plural e zero)', async ({ page, ir }) => {
    await ir('painel-admin.html')
    const cartoes = page.locator('.cartao-profissional-admin')

    await expect(cartoes).toHaveCount(4)
    await expect(cartoes.filter({ hasText: 'Dra. Ana Clínica' })).toContainText('5 horários livres')
    await expect(cartoes.filter({ hasText: 'Dra. Ana Clínica' })).toContainText('Presencial · Teleconsulta')
    await expect(cartoes.filter({ hasText: 'Dr. Diego Cardio' })).toContainText('1 horário livre')
    await expect(cartoes.filter({ hasText: 'Dra. Carla Sem Agenda' })).toContainText('0 horários livres')
    await expect(cartoes.filter({ hasText: 'Dr. Bruno Dermato' })).toContainText('Dermatologia · Rio de Janeiro')
  })

  test('falha da API ao carregar mostra a mensagem e mantém os indicadores vazios', async ({ page, ir }) => {
    await page.route('**/api/admin/painel', (rota) => rota.fulfill({
      status: 500, contentType: 'application/json', body: JSON.stringify({ erro: 'Falha simulada no painel.' }),
    }))
    await ir('painel-admin.html')

    await expect(mensagem(page)).toHaveText('Falha simulada no painel.')
    await expect(mensagem(page)).toHaveClass(/erro/)
    await expect(page.locator('#total-profissionais')).toHaveText('—')
  })

  test('sair da conta encerra a sessão e bloqueia o painel', async ({ page, ir, context }) => {
    await ir('painel-admin.html')
    await page.getByRole('button', { name: 'Sair da conta' }).click()

    await expect(page).toHaveURL(/\/acesso\.html$/)
    expect((await context.cookies()).find((item) => item.name === 'bv_sessao')).toBeUndefined()
    await ir('painel-admin.html')
    await expect(page).toHaveURL(/\/acesso\.html$/)
  })

  test('o link "Buscar consultas" leva à busca dos pacientes', async ({ page, ir }) => {
    await ir('painel-admin.html')
    await page.getByRole('link', { name: 'Buscar consultas' }).click()
    await expect(page).toHaveURL(/\/index\.html$/)
  })
})

test.describe('agendamentos e filtros', () => {
  test('lista todas as consultas, da mais distante para a mais próxima, só com o nome do paciente', async ({ page, ir, context, servidor }) => {
    await ir('painel-admin.html')

    await expect(quantidade(page)).toHaveText('4 agendamentos encontrados')
    await expect(page.locator('.paciente-agendamento-admin')).toHaveText([
      'Paciente Tele', 'Paciente Cancelado', 'Paciente Presencial', 'Paciente Dermato',
    ])
    await expect(page.locator('.status-agendamento-admin')).toHaveText(['Confirmada', 'Cancelada', 'Confirmada', 'Confirmada'])
    await expect(consultas(page).first()).toContainText('Dra. Ana Clínica · Clínica geral · Teleconsulta')

    // Privacidade: nem a tela nem a API entregam e-mail ou telefone de pacientes ao painel.
    await expect(page.locator('body')).not.toContainText('paciente.presencial@exemplo.com')
    await expect(page.locator('body')).not.toContainText('11999990001')
    const { agendamentos } = await (await context.request.get(`${servidor.url}/api/admin/painel`)).json()
    for (const agendamento of agendamentos) expect(Object.keys(agendamento.paciente)).toEqual(['nome'])
  })

  test('filtrar por profissional', async ({ page, ir }) => {
    await ir('painel-admin.html')
    await page.locator('#filtro-profissional').selectOption({ label: 'Dr. Bruno Dermato · Dermatologia' })

    await expect(quantidade(page)).toHaveText('1 agendamento encontrado')
    await expect(consultas(page)).toContainText('Paciente Dermato')
  })

  test('filtrar por situação', async ({ page, ir }) => {
    await ir('painel-admin.html')
    await page.locator('#filtro-status').selectOption('cancelado')
    await expect(quantidade(page)).toHaveText('1 agendamento encontrado')
    await expect(consultas(page)).toContainText('Paciente Cancelado')

    await page.locator('#filtro-status').selectOption('confirmado')
    await expect(quantidade(page)).toHaveText('3 agendamentos encontrados')
  })

  test('filtrar por data', async ({ page, ir }) => {
    await ir('painel-admin.html')
    await page.locator('#filtro-data').fill(dataEmDias(5))

    await expect(quantidade(page)).toHaveText('1 agendamento encontrado')
    await expect(consultas(page)).toContainText('Paciente Tele')
  })

  test('filtros sem correspondência mostram o estado vazio; "Limpar filtros" restaura a lista', async ({ page, ir }) => {
    await ir('painel-admin.html')
    await page.locator('#filtro-profissional').selectOption({ label: 'Dr. Bruno Dermato · Dermatologia' })
    await page.locator('#filtro-status').selectOption('cancelado')

    await expect(quantidade(page)).toHaveText('0 agendamentos encontrados')
    await expect(page.locator('#lista-agendamentos-admin .estado-vazio-admin')).toContainText('Nenhum agendamento neste filtro.')

    await page.getByRole('button', { name: 'Limpar filtros' }).click()
    await expect(quantidade(page)).toHaveText('4 agendamentos encontrados')
    await expect(page.locator('#filtro-profissional')).toHaveValue('')
    await expect(page.locator('#filtro-status')).toHaveValue('')
  })

  test('"Atualizar dados" traz agendamentos feitos depois que a tela foi aberta', async ({ page, ir, api }) => {
    await ir('painel-admin.html')
    await expect(page.locator('#total-confirmados')).toHaveText('3')

    const novo = await api.post('/api/agendamentos', {
      data: {
        profissionalId: 'prof-e-004', data: dataEmDias(2), hora: '15:00', modalidade: 'Presencial',
        nome: 'Paciente Recente', email: 'recente@exemplo.com', telefone: '71999990005',
      },
    })
    expect(novo.status()).toBe(201)

    await page.getByRole('button', { name: /Atualizar dados/ }).click()
    await expect(page.locator('#total-confirmados')).toHaveText('4')
    await expect(page.locator('#total-horarios')).toHaveText('7')
    await expect(quantidade(page)).toHaveText('5 agendamentos encontrados')
    await expect(page.locator('body')).toContainText('Paciente Recente')
  })

  test('os filtros escolhidos são mantidos depois de "Atualizar dados"', async ({ page, ir }) => {
    await ir('painel-admin.html')
    await page.locator('#filtro-status').selectOption('cancelado')
    await page.getByRole('button', { name: /Atualizar dados/ }).click()

    await expect(page.locator('#mensagem-admin')).toHaveText('')
    await expect(quantidade(page)).toHaveText('1 agendamento encontrado')
  })
})

test.describe('solicitações profissionais', () => {
  test('lista as pendentes com CRM, e-mail, modalidades e prazo de análise', async ({ page, ir }) => {
    await ir('painel-admin.html')

    await expect(page.locator('.cartao-solicitacao')).toHaveCount(2)
    const pedro = solicitacao(page, 'Dr. Pedro Pendente')
    await expect(pedro).toContainText('Neurologia · Salvador')
    await expect(pedro).toContainText('CRM 111111/BA')
    await expect(pedro).toContainText(EMAILS.pendente)
    await expect(pedro).toContainText('Modalidades: Presencial')
    await expect(pedro).toContainText(/Recebida em/)
    await expect(pedro).toContainText(/Prazo até/)
    await expect(pedro.locator('.prazo-solicitacao')).toHaveText(/dias? út(eis|il) restantes?|Prazo hoje/)
    await expect(solicitacao(page, 'Dra. Paula Pendente')).toContainText('Modalidades: Presencial · Teleconsulta')
    // A solicitação já rejeitada não aparece na fila.
    await expect(page.locator('body')).not.toContainText('Dr. Rui Rejeitado')
  })

  test('prazo vencido é destacado como "Prazo excedido"', async ({ page, ir, servidor }) => {
    await servidor.alterarBanco((banco) => {
      banco.solicitacoesProfissionais.find((item) => item.id === 'sol-1').prazoAnaliseEm = new Date(Date.now() - 5 * 86_400_000).toISOString()
    })
    await ir('painel-admin.html')
    await expect(solicitacao(page, 'Dr. Pedro Pendente').locator('.prazo-solicitacao')).toHaveText('Prazo excedido')
  })

  test('sem pendências mostra o estado vazio', async ({ page, ir, servidor }) => {
    await servidor.alterarBanco((banco) => { banco.solicitacoesProfissionais = [] })
    await ir('painel-admin.html')

    await expect(page.locator('#total-pendentes')).toHaveText('0')
    await expect(page.locator('#lista-solicitacoes .estado-vazio-admin')).toContainText('Nenhuma solicitação aguardando análise.')
  })

  test.describe('aprovar', () => {
    test('confirma o CRM, cria o perfil e a pessoa passa a conseguir entrar', async ({ page, ir, dialogos, servidor, novoContexto }) => {
      await ir('painel-admin.html')
      await solicitacao(page, 'Dr. Pedro Pendente').getByRole('button', { name: 'Aprovar após conferir CRM' }).click()

      await expect(page.locator('#total-pendentes')).toHaveText('1')
      await expect(page.locator('#total-profissionais')).toHaveText('5')
      await expect(page.locator('.cartao-solicitacao')).toHaveCount(1)
      expect(dialogos.registro[0].tipo).toBe('confirm')
      expect(dialogos.registro[0].mensagem).toContain('CRM 111111/BA')
      expect(dialogos.registro[0].mensagem).toContain('Dr. Pedro Pendente')

      const banco = await servidor.lerBanco()
      const decidida = banco.solicitacoesProfissionais.find((item) => item.id === 'sol-1')
      expect(decidida.status).toBe('aprovado')
      const perfil = banco.profissionais.find((item) => item.id === decidida.profissionalId)
      expect(perfil).toMatchObject({ nome: 'Dr. Pedro Pendente', especialidade: 'Neurologia', cidade: 'Salvador', horarios: [] })
      expect(banco.usuarios.find((item) => item.email === EMAILS.pendente)).toMatchObject({ status: 'aprovado', profissionalId: perfil.id })

      // Do outro lado: a pessoa aprovada entra e vê a própria agenda (vazia).
      const profissional = await novoContexto()
      await profissional.goto(`${servidor.url}/acesso.html`)
      await profissional.getByLabel('E-mail').fill(EMAILS.pendente)
      await profissional.getByLabel('Senha').fill(SENHA)
      await profissional.locator('#botao-entrar').click()
      await expect(profissional).toHaveURL(/\/painel-medico\.html$/)
      await expect(profissional.getByRole('heading', { level: 1 })).toContainText('Olá, Dr. Pedro Pendente.')
      await expect(profissional.locator('#lista-horarios .estado-vazio')).toContainText('Nenhum horário livre por enquanto.')
    })

    test('recusar a confirmação não altera nada', async ({ page, ir, dialogos, servidor }) => {
      dialogos.confirmar = false
      await ir('painel-admin.html')
      await solicitacao(page, 'Dr. Pedro Pendente').getByRole('button', { name: 'Aprovar após conferir CRM' }).click()

      await expect(page.locator('.cartao-solicitacao')).toHaveCount(2)
      await expect(page.locator('#total-profissionais')).toHaveText('4')
      expect((await servidor.lerBanco()).solicitacoesProfissionais.find((item) => item.id === 'sol-1').status).toBe('pendente')
    })

    test('solicitação já analisada por outra pessoa gera aviso de conflito', async ({ page, ir, api }) => {
      await ir('painel-admin.html')
      await expect(page.locator('.cartao-solicitacao')).toHaveCount(2)
      // Outra pessoa da administração rejeita a mesma solicitação enquanto esta tela continua aberta.
      const concorrente = await api.patch('/api/admin/solicitacoes-profissionais/sol-1', {
        data: { decisao: 'rejeitado', observacao: 'Rejeitada em outra aba' },
        headers: { Cookie: `bv_sessao=${TOKENS.admin}` },
      })
      expect(concorrente.status()).toBe(200)

      await solicitacao(page, 'Dr. Pedro Pendente').getByRole('button', { name: 'Aprovar após conferir CRM' }).click()
      await expect(mensagem(page)).toHaveText('Esta solicitação já foi analisada.')
      await expect(mensagem(page)).toHaveClass(/erro/)
    })
  })

  test.describe('rejeitar', () => {
    test('exige motivo, registra a observação e a conta fica sem acesso', async ({ page, ir, dialogos, servidor, novoContexto }) => {
      dialogos.textoDoPrompt = 'CRM não confere no conselho regional'
      await ir('painel-admin.html')
      await solicitacao(page, 'Dra. Paula Pendente').getByRole('button', { name: 'Rejeitar' }).click()

      await expect(page.locator('#total-pendentes')).toHaveText('1')
      await expect(page.locator('.cartao-solicitacao')).toHaveCount(1)
      await expect(page.locator('#total-profissionais')).toHaveText('4') // rejeitar não cria perfil
      expect(dialogos.registro[0].tipo).toBe('prompt')
      expect(dialogos.registro[0].mensagem).toContain('Dra. Paula Pendente')

      const banco = await servidor.lerBanco()
      expect(banco.solicitacoesProfissionais.find((item) => item.id === 'sol-2')).toMatchObject({
        status: 'rejeitado', observacaoAdmin: 'CRM não confere no conselho regional',
      })
      expect(banco.usuarios.find((item) => item.email === EMAILS.pendente2).status).toBe('rejeitado')

      const profissional = await novoContexto()
      await profissional.goto(`${servidor.url}/acesso.html`)
      await profissional.getByLabel('E-mail').fill(EMAILS.pendente2)
      await profissional.getByLabel('Senha').fill(SENHA)
      await profissional.locator('#botao-entrar').click()
      await expect(profissional.locator('#mensagem-acesso')).toHaveText(
        'Esta conta não está autorizada a entrar. Entre em contato com a administração.',
      )
    })

    test('sem informar o motivo, a rejeição não é registrada', async ({ page, ir, dialogos, servidor }) => {
      dialogos.textoDoPrompt = '   '
      await ir('painel-admin.html')
      await solicitacao(page, 'Dra. Paula Pendente').getByRole('button', { name: 'Rejeitar' }).click()

      await expect(mensagem(page)).toHaveText('Informe um motivo para registrar a rejeição.')
      await expect(mensagem(page)).toHaveClass(/erro/)
      await expect(page.locator('.cartao-solicitacao')).toHaveCount(2)
      expect((await servidor.lerBanco()).solicitacoesProfissionais.find((item) => item.id === 'sol-2').status).toBe('pendente')
    })
  })
})

/**
 * BUG CONHECIDO (documentado em e2e/RELATORIO-E2E.md, achado E-1 — mesmo padrão do painel médico).
 * Depois de aprovar/rejeitar, `decidirSolicitacao()` exibe a confirmação e chama `carregarPainel()`,
 * que termina com `mostrarMensagem('')`: a confirmação some na hora. Descrevem o comportamento
 * ESPERADO com `test.fail`; ao corrigir o bug, troque `test.fail` por `test`.
 */
test.describe('confirmação de sucesso deve continuar visível (E-1)', () => {
  const registrar = () => test.info().annotations.push({
    type: 'bug',
    description: 'E-1: carregarPainel() apaga a mensagem de sucesso logo depois de exibi-la (scripts/painel-admin.js).',
  })

  test.fail('ao aprovar uma solicitação', async ({ page, ir }) => {
    registrar()
    await ir('painel-admin.html')
    await solicitacao(page, 'Dr. Pedro Pendente').getByRole('button', { name: 'Aprovar após conferir CRM' }).click()
    await expect(page.locator('#total-pendentes')).toHaveText('1')
    await expect(mensagem(page)).toHaveText('Profissional aprovado. A conta já pode entrar e acessar o perfil vinculado.')
  })

  test.fail('ao rejeitar uma solicitação', async ({ page, ir, dialogos }) => {
    registrar()
    dialogos.textoDoPrompt = 'Documentação incompleta'
    await ir('painel-admin.html')
    await solicitacao(page, 'Dra. Paula Pendente').getByRole('button', { name: 'Rejeitar' }).click()
    await expect(page.locator('#total-pendentes')).toHaveText('1')
    await expect(mensagem(page)).toHaveText('Solicitação rejeitada. O motivo ficou registrado para a equipe.')
  })
})
