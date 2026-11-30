'use strict'

/**
 * Tela 1 — Início / busca e agendamento do paciente (paginas/index.html + scripts/app.js).
 */
const { test, expect } = require('./fixtures.cjs')
const { criarBanco, dataEmDias } = require('./ajudantes/servidor-e2e.cjs')

const cartao = (page, nome) => page.locator('.cartao-profissional', { hasText: nome })
const horariosDe = (page, nome) => cartao(page, nome).locator('.botao-horario').allTextContents()

test.describe('página inicial', () => {
  test('exibe a apresentação, a navegação e os 14 atalhos de especialidade', async ({ page, ir }) => {
    await ir('index.html')

    await expect(page).toHaveTitle('BemViver — consultas sem complicação')
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Encontre um profissional e agende sua consulta on-line.')
    await expect(page.getByRole('navigation', { name: 'Navegação principal' }).getByRole('link')).toHaveText([
      'Início', 'Encontre um profissional', 'Como funciona', 'Assistente de saúde',
    ])
    await expect(page.locator('.atalho-especialidade')).toHaveCount(14)
    await expect(page.getByRole('heading', { name: 'Sua consulta em três passos' })).toBeVisible()
    await expect(page.locator('.cartao-etapa')).toHaveCount(3)
    await expect(page.locator('.aviso-ambiente')).toContainText('não chegam a eles')
  })

  test('links levam às áreas da equipe e administrativa', async ({ page, ir }) => {
    await ir('index.html')
    await page.getByRole('link', { name: 'Acesso da equipe' }).click()
    await expect(page).toHaveURL(/\/acesso\.html$/)

    await ir('index.html')
    await page.getByRole('link', { name: 'Entrar na área administrativa' }).click()
    await expect(page).toHaveURL(/\/acesso\.html\?perfil=administrador$/)
  })

  test('carrega filtros do banco e lista só profissionais com horário futuro', async ({ page, ir }) => {
    await ir('index.html')

    await expect(page.locator('#resumo-resultados')).toHaveText('3 profissionais encontrados.')
    // "Dra. Carla Sem Agenda" existe, mas não tem horários: não aparece na busca.
    await expect(page.locator('.nome-profissional')).toHaveText(['Dr. Bruno Dermato', 'Dra. Ana Clínica', 'Dr. Diego Cardio'])
    await expect(page.locator('#especialidade option')).toHaveText([
      'Todas as especialidades', 'Cardiologia', 'Clínica geral', 'Dermatologia', 'Pediatria',
    ])
  })

  test('cartão mostra iniciais, especialidade, cidade, modalidades e no máximo 3 horários', async ({ page, ir }) => {
    await ir('index.html')
    const ana = cartao(page, 'Dra. Ana Clínica')

    await expect(ana.locator('.avatar')).toHaveText('AC')
    await expect(ana.locator('.especialidade-profissional')).toHaveText('Clínica geral')
    await expect(ana.locator('.local-profissional')).toContainText('São Paulo')
    await expect(ana.locator('.local-profissional')).toContainText('Presencial · Teleconsulta')
    // A agenda tem 5 horários futuros (+1 vencido, que nunca aparece): só os 3 primeiros são exibidos.
    await expect(cartao(page, 'Dra. Ana Clínica').locator('.botao-horario')).toHaveText(['09:00', '10:00', '14:00'])
  })
})

test.describe('busca e filtros', () => {
  test('ordenação padrão é pelo próximo horário; "Nome" ordena alfabeticamente', async ({ page, ir }) => {
    await ir('index.html')
    await expect(page.locator('.cartao-profissional')).toHaveCount(3)
    await expect(page.locator('.nome-profissional')).toHaveText(['Dr. Bruno Dermato', 'Dra. Ana Clínica', 'Dr. Diego Cardio'])

    await page.getByLabel('Ordenar profissionais').selectOption('nome')
    const esperados = ['Dr. Bruno Dermato', 'Dra. Ana Clínica', 'Dr. Diego Cardio']
      .sort((a, b) => a.localeCompare(b, 'pt-BR'))
    await expect(page.locator('.nome-profissional')).toHaveText(esperados)

    await page.getByLabel('Ordenar profissionais').selectOption('proximo')
    await expect(page.locator('.nome-profissional')).toHaveText(['Dr. Bruno Dermato', 'Dra. Ana Clínica', 'Dr. Diego Cardio'])
  })

  test('filtrar por especialidade no seletor', async ({ page, ir }) => {
    await ir('index.html')
    await page.getByLabel('Escolha uma especialidade').selectOption('Cardiologia')

    await expect(page.locator('#resumo-resultados')).toHaveText('1 profissional encontrado.')
    await expect(page.locator('.nome-profissional')).toHaveText(['Dr. Diego Cardio'])
    // O atalho correspondente fica marcado como pressionado.
    await expect(page.getByRole('button', { name: 'Cardiologia', pressed: true })).toBeVisible()
  })

  test('atalho de especialidade preenche o filtro e busca', async ({ page, ir }) => {
    await ir('index.html')
    await page.getByRole('button', { name: 'Dermatologia' }).click()

    await expect(page.getByLabel('Escolha uma especialidade')).toHaveValue('Dermatologia')
    await expect(page.getByRole('button', { name: 'Dermatologia', pressed: true })).toBeVisible()
    await expect(page.locator('#resumo-resultados')).toHaveText('1 profissional encontrado.')
    await expect(page.locator('.nome-profissional')).toHaveText(['Dr. Bruno Dermato'])
  })

  test('especialidade sem horários mostra o estado vazio', async ({ page, ir }) => {
    await ir('index.html')
    await page.getByLabel('Escolha uma especialidade').selectOption('Pediatria')

    await expect(page.locator('#resumo-resultados')).toHaveText('0 profissionais encontrados.')
    await expect(page.locator('.estado-vazio')).toContainText('Não encontramos horários com esses filtros.')
    await expect(page.locator('.cartao-profissional')).toHaveCount(0)
  })

  test('filtrar por tipo de atendimento mostra só horários daquela modalidade', async ({ page, ir }) => {
    await ir('index.html')
    await page.getByLabel('Escolha o tipo de atendimento').selectOption('Teleconsulta')

    await expect(page.locator('#resumo-resultados')).toHaveText('2 profissionais encontrados.')
    await expect(page.locator('.nome-profissional')).toHaveText(['Dr. Bruno Dermato', 'Dra. Ana Clínica'])
    await expect(cartao(page, 'Dra. Ana Clínica').locator('.botao-horario')).toHaveText(['10:00'])
    await expect(cartao(page, 'Dr. Bruno Dermato').locator('.botao-horario')).toHaveText(['14:00', '09:00'])

    await page.getByLabel('Escolha o tipo de atendimento').selectOption('Presencial')
    await expect(page.locator('.nome-profissional')).toHaveText(['Dra. Ana Clínica', 'Dr. Diego Cardio'])
  })

  test('combinar filtros sem correspondência mostra o estado vazio', async ({ page, ir }) => {
    await ir('index.html')
    await page.getByLabel('Escolha uma especialidade').selectOption('Cardiologia')
    await page.getByLabel('Escolha o tipo de atendimento').selectOption('Teleconsulta')

    await expect(page.locator('.estado-vazio')).toBeVisible()
    await page.getByLabel('Escolha o tipo de atendimento').selectOption('')
    await expect(page.locator('.cartao-profissional')).toHaveCount(1)
  })

  test('botão Buscar aplica os filtros escolhidos', async ({ page, ir }) => {
    await ir('index.html')
    await expect(page.locator('.cartao-profissional')).toHaveCount(3)
    await page.getByLabel('Escolha uma especialidade').selectOption('Clínica geral')
    await page.getByRole('button', { name: /Buscar/ }).click()

    await expect(page.locator('#resumo-resultados')).toHaveText('1 profissional encontrado.')
    await expect(page.getByRole('button', { name: /Buscar/ })).toBeEnabled()
  })
})

test.describe('campo de cidade com sugestões', () => {
  test('digitar mostra sugestões; clicar numa cidade filtra a busca', async ({ page, ir }) => {
    await ir('index.html')
    const campo = page.getByLabel('Digite ou escolha uma cidade do Brasil')

    await campo.fill('Salvador')
    await expect(campo).toHaveAttribute('aria-expanded', 'true')
    await page.getByRole('option', { name: 'Salvador - BA', exact: true }).click()

    await expect(campo).toHaveValue('Salvador - BA')
    await expect(campo).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator('#resumo-resultados')).toHaveText('1 profissional encontrado.')
    await expect(page.locator('.nome-profissional')).toHaveText(['Dr. Diego Cardio'])
  })

  test('a busca ignora acentos e maiúsculas e limita a 8 sugestões', async ({ page, ir }) => {
    await ir('index.html')
    const campo = page.getByLabel('Digite ou escolha uma cidade do Brasil')
    const sugestoes = page.locator('#lista-cidades [role="option"]')

    await campo.fill('sao')
    await expect(sugestoes.first()).toBeVisible()
    expect(await sugestoes.count()).toBeLessThanOrEqual(8)

    await campo.fill('BRASILIA - DF')
    await expect(sugestoes).toHaveText(['Brasília - DF'])
  })

  test('teclado: setas navegam, Enter escolhe e Escape fecha a lista', async ({ page, ir }) => {
    await ir('index.html')
    const campo = page.getByLabel('Digite ou escolha uma cidade do Brasil')
    const sugestoes = page.locator('#lista-cidades [role="option"]')

    await campo.fill('Rio de Janeiro')
    await expect(sugestoes.first()).toBeVisible()
    await campo.press('ArrowDown')
    await expect(sugestoes.first()).toHaveAttribute('aria-selected', 'true')
    await expect(campo).toHaveAttribute('aria-activedescendant', 'sugestao-cidade-0')
    await campo.press('ArrowUp') // volta para a última opção
    await expect(sugestoes.last()).toHaveAttribute('aria-selected', 'true')
    await campo.press('ArrowDown') // e de novo para a primeira
    await expect(sugestoes.first()).toHaveAttribute('aria-selected', 'true')
    await campo.press('Enter')
    await expect(campo).toHaveValue(/^Rio de Janeiro - /)
    await expect(page.locator('#lista-cidades')).toBeHidden()

    await campo.fill('Salv')
    await expect(page.locator('#lista-cidades')).toBeVisible()
    await campo.press('Escape')
    await expect(page.locator('#lista-cidades')).toBeHidden()
  })

  test('texto fora da lista oficial é rejeitado pela API com mensagem e "Tentar novamente"', async ({ page, ir }) => {
    await ir('index.html')
    await page.getByLabel('Digite ou escolha uma cidade do Brasil').fill('Cidade Inventada')
    await page.getByRole('button', { name: /Buscar/ }).click()

    await expect(page.locator('#mensagem')).toHaveText('Escolha uma cidade da lista oficial de municípios brasileiros.')
    await expect(page.locator('#resumo-resultados')).toHaveText('Não foi possível carregar as opções.')
    await expect(page.getByRole('button', { name: 'Tentar novamente' })).toBeVisible()

    await page.getByLabel('Digite ou escolha uma cidade do Brasil').fill('')
    await page.getByRole('button', { name: 'Tentar novamente' }).click()
    await expect(page.locator('.cartao-profissional')).toHaveCount(3)
  })
})

test.describe('agendamento', () => {
  const dadosDoPaciente = { nome: 'Maria Souza', email: 'maria.souza@exemplo.com', telefone: '(11) 98888-7777' }

  async function preencher(dialogo, dados = dadosDoPaciente) {
    await dialogo.locator('input[name="nome"]').fill(dados.nome)
    await dialogo.locator('input[name="email"]').fill(dados.email)
    await dialogo.locator('input[name="telefone"]').fill(dados.telefone)
  }

  test('escolher horário abre o resumo da consulta presencial', async ({ page, ir }) => {
    await ir('index.html')
    await cartao(page, 'Dra. Ana Clínica').getByRole('button', { name: /às 09:00/ }).click()

    const dialogo = page.locator('#dialogo-agendamento')
    await expect(dialogo).toBeVisible()
    await expect(dialogo.getByRole('heading', { name: 'Quase lá! Quem vai à consulta?' })).toBeVisible()
    const resumo = dialogo.locator('#resumo-escolha')
    await expect(resumo).toContainText('Dra. Ana Clínica')
    await expect(resumo).toContainText('Clínica geral')
    await expect(resumo).toContainText('09:00 · Presencial')
    await expect(resumo).toContainText('Atendimento presencial · São Paulo')
  })

  test('horário de teleconsulta é descrito como atendimento on-line', async ({ page, ir }) => {
    await ir('index.html')
    await cartao(page, 'Dr. Bruno Dermato').getByRole('button', { name: /às 14:00/ }).click()
    await expect(page.locator('#resumo-escolha')).toContainText('Atendimento on-line')
  })

  test('confirmar registra o agendamento, mostra o comprovante e retira o horário da busca', async ({ page, ir, dialogos, servidor }) => {
    await ir('index.html')
    await cartao(page, 'Dra. Ana Clínica').getByRole('button', { name: /às 09:00/ }).click()
    const dialogo = page.locator('#dialogo-agendamento')
    await preencher(dialogo)
    await dialogo.getByRole('button', { name: 'Confirmar agendamento' }).click()

    await expect(dialogo).toBeHidden()
    expect(dialogos.registro).toHaveLength(1)
    const [{ tipo, mensagem }] = dialogos.registro
    expect(tipo).toBe('alert')
    expect(mensagem).toContain('Agendamento registrado no ambiente de testes.')
    expect(mensagem).toContain('Paciente: Maria Souza')
    expect(mensagem).toContain('E-mail: maria.souza@exemplo.com')
    expect(mensagem).toContain('Profissional: Dra. Ana Clínica')
    expect(mensagem).toContain('Este registro é local')

    // O horário reservado some; o próximo da fila assume o lugar.
    await expect.poll(() => horariosDe(page, 'Dra. Ana Clínica')).toEqual(['10:00', '14:00', '09:00'])

    const banco = await servidor.lerBanco()
    const novo = banco.agendamentos.at(-1)
    expect(novo).toMatchObject({
      profissionalId: 'prof-e-001', data: dataEmDias(2), hora: '09:00', modalidade: 'Presencial', status: 'confirmado',
      paciente: { nome: 'Maria Souza', email: 'maria.souza@exemplo.com', telefone: '11988887777' },
    })
  })

  test('campos obrigatórios e tamanhos mínimos são validados antes de enviar', async ({ page, ir, servidor }) => {
    await ir('index.html')
    await cartao(page, 'Dra. Ana Clínica').getByRole('button', { name: /às 09:00/ }).click()
    const dialogo = page.locator('#dialogo-agendamento')
    let envios = 0
    page.on('request', (requisicao) => { if (requisicao.url().endsWith('/api/agendamentos') && requisicao.method() === 'POST') envios += 1 })

    await dialogo.getByRole('button', { name: 'Confirmar agendamento' }).click()
    await expect(dialogo.locator('input[name="nome"]')).toHaveJSProperty('validity.valueMissing', true)

    await preencher(dialogo, { nome: 'Al', email: 'maria@exemplo.com', telefone: '11988887777' })
    await dialogo.getByRole('button', { name: 'Confirmar agendamento' }).click()
    await expect(dialogo.locator('input[name="nome"]')).toHaveJSProperty('validity.tooShort', true)

    await preencher(dialogo, { nome: 'Maria Souza', email: 'sem-arroba', telefone: '11988887777' })
    await dialogo.getByRole('button', { name: 'Confirmar agendamento' }).click()
    await expect(dialogo.locator('input[name="email"]')).toHaveJSProperty('validity.typeMismatch', true)

    await preencher(dialogo, { nome: 'Maria Souza', email: 'maria@exemplo.com', telefone: '123' })
    await dialogo.getByRole('button', { name: 'Confirmar agendamento' }).click()
    await expect(dialogo.locator('input[name="telefone"]')).toHaveJSProperty('validity.tooShort', true)

    expect(envios).toBe(0)
    await expect(dialogo).toBeVisible()
    expect((await servidor.lerBanco()).agendamentos).toHaveLength(4)
  })

  test('telefone sem dígitos suficientes é recusado pela API e o erro aparece no formulário', async ({ page, ir }) => {
    await ir('index.html')
    await cartao(page, 'Dra. Ana Clínica').getByRole('button', { name: /às 09:00/ }).click()
    const dialogo = page.locator('#dialogo-agendamento')
    await preencher(dialogo, { nome: 'Maria Souza', email: 'maria@exemplo.com', telefone: 'abcdefghij' })
    await dialogo.getByRole('button', { name: 'Confirmar agendamento' }).click()

    await expect(dialogo.locator('#erro-agendamento')).toHaveText('Confira nome, e-mail, telefone e horário selecionado.')
    await expect(dialogo).toBeVisible()
    await expect(dialogo.getByRole('button', { name: 'Confirmar agendamento' })).toBeEnabled()
  })

  test('horário reservado por outra pessoa no meio do caminho gera aviso e mantém a janela aberta', async ({ page, ir, api, dialogos }) => {
    await ir('index.html')
    await cartao(page, 'Dra. Ana Clínica').getByRole('button', { name: /às 09:00/ }).click()
    const dialogo = page.locator('#dialogo-agendamento')
    await preencher(dialogo)

    // Outra pessoa reserva o mesmo horário enquanto a janela está aberta.
    const concorrente = await api.post('/api/agendamentos', {
      data: {
        profissionalId: 'prof-e-001', data: dataEmDias(2), hora: '09:00', modalidade: 'Presencial',
        nome: 'Outra Pessoa', email: 'outra@exemplo.com', telefone: '11977776666',
      },
    })
    expect(concorrente.status()).toBe(201)

    await dialogo.getByRole('button', { name: 'Confirmar agendamento' }).click()
    await expect(dialogo.locator('#erro-agendamento')).toHaveText(
      'Esse horário não está mais disponível. Escolha um dos horários exibidos na busca.',
    )
    await expect(dialogo).toBeVisible()
    expect(dialogos.registro).toHaveLength(0) // nenhum comprovante de sucesso
  })

  test('"Voltar", × e Escape fecham a janela sem agendar', async ({ page, ir, servidor }) => {
    await ir('index.html')
    const dialogo = page.locator('#dialogo-agendamento')
    const abrir = () => cartao(page, 'Dra. Ana Clínica').getByRole('button', { name: /às 09:00/ }).click()

    await abrir()
    await dialogo.getByRole('button', { name: 'Voltar e escolher outro horário' }).click()
    await expect(dialogo).toBeHidden()

    await abrir()
    await dialogo.getByRole('button', { name: 'Fechar janela' }).click()
    await expect(dialogo).toBeHidden()

    await abrir()
    await page.keyboard.press('Escape')
    await expect(dialogo).toBeHidden()

    expect((await servidor.lerBanco()).agendamentos).toHaveLength(4)
  })

  test('janela reaberta começa com o formulário limpo', async ({ page, ir }) => {
    await ir('index.html')
    const dialogo = page.locator('#dialogo-agendamento')
    await cartao(page, 'Dra. Ana Clínica').getByRole('button', { name: /às 09:00/ }).click()
    await dialogo.locator('input[name="nome"]').fill('Texto antigo')
    await dialogo.getByRole('button', { name: 'Fechar janela' }).click()

    await cartao(page, 'Dr. Diego Cardio').getByRole('button', { name: /às 15:00/ }).click()
    await expect(dialogo.locator('input[name="nome"]')).toHaveValue('')
    await expect(dialogo.locator('#erro-agendamento')).toHaveText('')
  })
})

test.describe('falhas e segurança', () => {
  test('falha na busca mostra erro e permite tentar novamente', async ({ page, ir }) => {
    let falhar = true
    await page.route('**/api/profissionais*', (rota) => (falhar ? rota.abort() : rota.fallback()))
    await ir('index.html')

    await expect(page.locator('#resumo-resultados')).toHaveText('Não foi possível carregar as opções.')
    await expect(page.locator('#mensagem')).toContainText('Não foi possível conectar à API local')

    falhar = false
    await page.getByRole('button', { name: 'Tentar novamente' }).click()
    await expect(page.locator('.cartao-profissional')).toHaveCount(3)
    await expect(page.locator('#mensagem')).toHaveText('')
  })

  test('API fora do ar na abertura informa que o serviço não está disponível', async ({ page, ir }) => {
    await page.route('**/api/**', (rota) => rota.abort())
    await ir('index.html')

    await expect(page.locator('#resumo-resultados')).toHaveText('A API local ainda não está disponível.')
    await expect(page.locator('#mensagem')).toContainText('Inicie o servidor')
  })

  test.describe('conteúdo malicioso no banco', () => {
    const banco = criarBanco()
    banco.profissionais[0].nome = '<img src=x onerror="window.__xss=1"> Dra. Hacker'
    test.use({ opcoesServidor: { banco } })

    test('nome de profissional é exibido como texto, nunca interpretado como HTML', async ({ page, ir }) => {
      await ir('index.html')
      await expect(page.locator('.nome-profissional', { hasText: 'Dra. Hacker' })).toContainText('<img src=x')
      await expect(page.locator('.nome-profissional img')).toHaveCount(0)
      expect(await page.evaluate(() => window.__xss)).toBeUndefined()
    })
  })
})
