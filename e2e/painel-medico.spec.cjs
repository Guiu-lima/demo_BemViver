'use strict'

/**
 * Tela 4 — Painel do profissional (paginas/painel-medico.html + scripts/painel-medico.js).
 *
 * Conta usada na maioria dos testes: Dra. Ana Clínica (prof-e-001), com
 *   5 horários futuros livres, 2 consultas confirmadas (uma presencial, uma teleconsulta) e 1 cancelada.
 */
const { test, expect } = require('./fixtures.cjs')
const { dataEmDias } = require('./ajudantes/servidor-e2e.cjs')

const mensagem = (page) => page.locator('#mensagem-painel')
const cartaoConsulta = (page, paciente) => page.locator('.cartao-agendamento', { hasText: paciente })
const horariosLivres = (page) => page.locator('.item-horario')

test.beforeEach(async ({ entrarComo }) => { await entrarComo('medico1') })

test.describe('proteção de acesso', () => {
  test('sem sessão, volta para a tela de acesso', async ({ page, ir, context }) => {
    await context.clearCookies()
    await ir('painel-medico.html')
    await expect(page).toHaveURL(/\/acesso\.html$/)
  })

  test('administrador é redirecionado ao painel administrativo', async ({ page, ir, context, entrarComo }) => {
    await context.clearCookies()
    await entrarComo('admin')
    await ir('painel-medico.html')
    await expect(page).toHaveURL(/\/painel-admin\.html$/)
  })

  test('conta sem perfil profissional vinculado mostra erro e agenda indisponível', async ({ page, ir, context, entrarComo }) => {
    await context.clearCookies()
    await entrarComo('orfao')
    await ir('painel-medico.html')

    await expect(mensagem(page)).toHaveText('Perfil profissional associado à conta não encontrado.')
    await expect(mensagem(page)).toHaveClass(/erro/)
    await expect(page.locator('#lista-agendamentos')).toContainText('Não foi possível abrir a agenda.')
  })

  test('cada profissional enxerga só a própria agenda (interface e API)', async ({ page, ir, context, entrarComo, servidor }) => {
    await context.clearCookies()
    await entrarComo('medico2')
    await ir('painel-medico.html')

    await expect(page.getByRole('heading', { level: 1 })).toContainText('Olá, Dr. Bruno Dermato.')
    await expect(page.locator('.cartao-agendamento')).toHaveCount(1)
    await expect(page.locator('#lista-agendamentos')).toContainText('Paciente Dermato')
    await expect(page.locator('body')).not.toContainText('Paciente Presencial')

    const intruso = await context.request.get(`${servidor.url}/api/medico/profissionais/prof-e-001/agenda`)
    expect(intruso.status()).toBe(403)
  })
})

test.describe('visão geral da agenda', () => {
  test('mostra o nome, os indicadores e a lista de consultas em ordem de data', async ({ page, ir }) => {
    await ir('painel-medico.html')

    await expect(page).toHaveTitle('Agenda profissional — BemViver')
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Olá, Dra. Ana Clínica.')
    await expect(page.locator('#total-consultas')).toHaveText('2') // a cancelada não conta
    await expect(page.locator('#total-horarios')).toHaveText('5') // o horário vencido não conta
    await expect(page.locator('#total-modalidades')).toHaveText('2')
    await expect(page.locator('#contador-horarios')).toHaveText('5')

    await expect(page.locator('.cartao-agendamento')).toHaveCount(3)
    await expect(page.locator('.dados-paciente strong')).toHaveText(['Paciente Presencial', 'Paciente Cancelado', 'Paciente Tele'])
    await expect(page.locator('.selo-status')).toHaveText(['Confirmado', 'Cancelado', 'Confirmado'])
  })

  test('"Ver contato" revela e-mail e telefone do paciente', async ({ page, ir }) => {
    await ir('painel-medico.html')
    const cartao = cartaoConsulta(page, 'Paciente Presencial')

    await expect(cartao.locator('.detalhes-paciente')).toBeHidden()
    await cartao.getByText('Ver contato').click()
    await expect(cartao.locator('.detalhes-paciente')).toContainText('E-mail: paciente.presencial@exemplo.com')
    await expect(cartao.locator('.detalhes-paciente')).toContainText('Telefone: 11999990001')
  })

  test('consulta cancelada não oferece ações; teleconsulta oferece o teste de equipamentos', async ({ page, ir }) => {
    await ir('painel-medico.html')

    await expect(cartaoConsulta(page, 'Paciente Cancelado').getByRole('button')).toHaveCount(0)
    await expect(cartaoConsulta(page, 'Paciente Presencial').getByRole('button', { name: 'Cancelar agendamento' })).toBeVisible()
    await expect(cartaoConsulta(page, 'Paciente Presencial').getByRole('button', { name: 'Testar câmera e microfone' })).toHaveCount(0)
    await expect(cartaoConsulta(page, 'Paciente Tele').getByRole('button', { name: 'Testar câmera e microfone' })).toBeVisible()
  })

  test('filtrar por dia mostra só as consultas daquela data; limpar volta a lista completa', async ({ page, ir }) => {
    await ir('painel-medico.html')
    await expect(page.locator('.cartao-agendamento')).toHaveCount(3)

    await page.locator('#filtro-data').fill(dataEmDias(3))
    await expect(page.locator('.cartao-agendamento')).toHaveCount(1)
    await expect(page.locator('.cartao-agendamento')).toContainText('Paciente Presencial')

    await page.locator('#filtro-data').fill(dataEmDias(20))
    await expect(page.locator('.cartao-agendamento')).toHaveCount(0)
    await expect(page.locator('.estado-vazio')).toContainText('Não há agendamentos nesta data. Escolha outro dia ou remova o filtro.')

    await page.locator('#filtro-data').fill('')
    await expect(page.locator('.cartao-agendamento')).toHaveCount(3)
  })

  test('agenda sem consultas mostra o estado vazio', async ({ page, ir, servidor }) => {
    await servidor.alterarBanco((banco) => { banco.agendamentos = [] })
    await ir('painel-medico.html')

    await expect(page.locator('#total-consultas')).toHaveText('0')
    await expect(page.locator('#lista-agendamentos .estado-vazio')).toContainText('Sua agenda está tranquila.')
  })

  test('falha da API ao carregar a agenda mostra a mensagem do servidor', async ({ page, ir }) => {
    await page.route('**/api/medico/profissionais/*/agenda', (rota) => rota.fulfill({
      status: 500, contentType: 'application/json', body: JSON.stringify({ erro: 'Falha simulada na agenda.' }),
    }))
    await ir('painel-medico.html')

    await expect(mensagem(page)).toHaveText('Falha simulada na agenda.')
    await expect(mensagem(page)).toHaveClass(/erro/)
  })
})

test.describe('abrir horário', () => {
  test('o formulário começa em hoje, 09:00, e só aceita as modalidades do perfil', async ({ page, ir }) => {
    await ir('painel-medico.html')

    await expect(page.locator('#dia-horario')).toHaveValue(dataEmDias(0))
    await expect(page.locator('#dia-horario')).toHaveAttribute('min', dataEmDias(0))
    await expect(page.locator('input[name="hora"]')).toHaveValue('09:00')
    await expect(page.locator('#modalidade-horario option')).toHaveText(['Presencial', 'Teleconsulta'])
  })

  test('perfil só de teleconsulta não oferece "Presencial"', async ({ page, ir, context, entrarComo }) => {
    await context.clearCookies()
    await entrarComo('medico2')
    await ir('painel-medico.html')
    await expect(page.locator('#modalidade-horario option')).toHaveText(['Teleconsulta'])
  })

  test('adicionar horário atualiza a lista, o contador e já aparece na busca dos pacientes', async ({ page, ir, api }) => {
    await ir('painel-medico.html')
    await page.locator('#dia-horario').fill(dataEmDias(10))
    await page.locator('input[name="hora"]').fill('13:30')
    await page.locator('#modalidade-horario').selectOption('Teleconsulta')
    await page.getByRole('button', { name: 'Adicionar à agenda' }).click()

    await expect(page.locator('#contador-horarios')).toHaveText('6')
    await expect(page.locator('#total-horarios')).toHaveText('6')
    await expect(horariosLivres(page)).toHaveCount(6)
    await expect(horariosLivres(page).last()).toContainText('13:30')
    await expect(horariosLivres(page).last()).toContainText('Teleconsulta')
    // formulário volta ao estado inicial
    await expect(page.locator('#dia-horario')).toHaveValue(dataEmDias(0))
    await expect(page.locator('input[name="hora"]')).toHaveValue('09:00')

    const busca = await api.get('/api/profissionais?especialidade=Cl%C3%ADnica%20geral&modalidade=Teleconsulta')
    const { profissionais } = await busca.json()
    expect(profissionais[0].horarios).toContainEqual({ data: dataEmDias(10), hora: '13:30', modalidade: 'Teleconsulta' })
  })

  test('horário que já existe é recusado com mensagem clara', async ({ page, ir }) => {
    await ir('painel-medico.html')
    await page.locator('#dia-horario').fill(dataEmDias(2))
    await page.locator('input[name="hora"]').fill('09:00')
    await page.getByRole('button', { name: 'Adicionar à agenda' }).click()

    await expect(mensagem(page)).toHaveText('Esse horário já está disponível ou ocupado na agenda.')
    await expect(mensagem(page)).toHaveClass(/erro/)
    await expect(horariosLivres(page)).toHaveCount(5)
  })

  test('horário de uma consulta já marcada também é recusado', async ({ page, ir }) => {
    await ir('painel-medico.html')
    await page.locator('#dia-horario').fill(dataEmDias(3))
    await page.locator('input[name="hora"]').fill('16:00')
    await page.getByRole('button', { name: 'Adicionar à agenda' }).click()

    await expect(mensagem(page)).toHaveText('Esse horário já está disponível ou ocupado na agenda.')
  })

  test('dia anterior a hoje é barrado pelo navegador', async ({ page, ir }) => {
    let envios = 0
    page.on('request', (requisicao) => { if (requisicao.method() === 'POST' && requisicao.url().endsWith('/horarios')) envios += 1 })
    await ir('painel-medico.html')
    await page.locator('#dia-horario').fill(dataEmDias(-1))
    await page.getByRole('button', { name: 'Adicionar à agenda' }).click()

    await expect(page.locator('#dia-horario')).toHaveJSProperty('validity.rangeUnderflow', true)
    expect(envios).toBe(0)
  })

  test('hoje em horário que já passou é recusado pela API', async ({ page, ir }) => {
    test.skip(new Date().getHours() === 0 && new Date().getMinutes() === 0, 'meia-noite em ponto: 00:00 ainda é futuro')
    await ir('painel-medico.html')
    await page.locator('#dia-horario').fill(dataEmDias(0))
    await page.locator('input[name="hora"]').fill('00:00')
    await page.getByRole('button', { name: 'Adicionar à agenda' }).click()

    await expect(mensagem(page)).toHaveText('Escolha uma data e um horário futuros.')
  })

  test('a lista mostra no máximo 8 horários e informa o total', async ({ page, ir, servidor }) => {
    await servidor.alterarBanco((banco) => {
      const ana = banco.profissionais.find((item) => item.id === 'prof-e-001')
      for (const hora of ['09:00', '10:00', '11:00', '12:00']) {
        ana.horarios.push({ data: dataEmDias(8), hora, modalidade: 'Presencial' })
      }
    })
    await ir('painel-medico.html')

    await expect(page.locator('#contador-horarios')).toHaveText('9')
    await expect(horariosLivres(page)).toHaveCount(8)
    await expect(page.locator('#lista-horarios')).toContainText('Mostrando os próximos 8 de 9 horários.')
  })

  test('sem horários livres mostra o estado vazio', async ({ page, ir, servidor }) => {
    await servidor.alterarBanco((banco) => { banco.profissionais.find((item) => item.id === 'prof-e-001').horarios = [] })
    await ir('painel-medico.html')

    await expect(page.locator('#contador-horarios')).toHaveText('0')
    await expect(page.locator('#lista-horarios .estado-vazio')).toContainText('Nenhum horário livre por enquanto.')
  })
})

test.describe('remover horário', () => {
  test('confirmar remove o horário da agenda e da busca', async ({ page, ir, dialogos, servidor }) => {
    await ir('painel-medico.html')
    await horariosLivres(page).first().getByRole('button').click()

    await expect(horariosLivres(page)).toHaveCount(4)
    expect(dialogos.registro[0].tipo).toBe('confirm')
    expect(dialogos.registro[0].mensagem).toContain('Remover o horário de')
    expect(dialogos.registro[0].mensagem).toContain('09:00')

    const ana = (await servidor.lerBanco()).profissionais.find((item) => item.id === 'prof-e-001')
    expect(ana.horarios).not.toContainEqual({ data: dataEmDias(2), hora: '09:00', modalidade: 'Presencial' })
  })

  test('recusar a confirmação não altera nada', async ({ page, ir, dialogos }) => {
    dialogos.confirmar = false
    await ir('painel-medico.html')
    await horariosLivres(page).first().getByRole('button').click()

    await expect(horariosLivres(page)).toHaveCount(5)
    await expect(mensagem(page)).toHaveText('')
  })
})

test.describe('cancelar agendamento', () => {
  test('confirmar cancela, devolve o horário futuro à disponibilidade e atualiza os indicadores', async ({ page, ir, dialogos, api }) => {
    await ir('painel-medico.html')
    const cartao = cartaoConsulta(page, 'Paciente Presencial')
    await cartao.getByRole('button', { name: 'Cancelar agendamento' }).click()

    await expect(cartao.locator('.selo-status')).toHaveText('Cancelado')
    await expect(cartao.getByRole('button')).toHaveCount(0)
    await expect(page.locator('#total-consultas')).toHaveText('1')
    await expect(page.locator('#total-horarios')).toHaveText('6') // o horário voltou
    expect(dialogos.registro[0].mensagem).toContain('Cancelar o agendamento de Paciente Presencial')

    const busca = await api.get('/api/profissionais?especialidade=Cl%C3%ADnica%20geral')
    const { profissionais } = await busca.json()
    expect(profissionais[0].horarios).toContainEqual({ data: dataEmDias(3), hora: '16:00', modalidade: 'Presencial' })
  })

  test('recusar a confirmação mantém a consulta', async ({ page, ir, dialogos }) => {
    dialogos.confirmar = false
    await ir('painel-medico.html')
    await cartaoConsulta(page, 'Paciente Presencial').getByRole('button', { name: 'Cancelar agendamento' }).click()

    await expect(cartaoConsulta(page, 'Paciente Presencial').locator('.selo-status')).toHaveText('Confirmado')
    await expect(page.locator('#total-consultas')).toHaveText('2')
  })

  test('consulta já cancelada em outra aba gera aviso de conflito', async ({ page, ir, servidor }) => {
    await ir('painel-medico.html')
    await expect(page.locator('.cartao-agendamento')).toHaveCount(3)
    // Outro dispositivo cancela a consulta enquanto esta tela continua aberta.
    await servidor.alterarBanco((banco) => {
      banco.agendamentos.find((item) => item.id === 'ag-presencial').status = 'cancelado'
    })
    await cartaoConsulta(page, 'Paciente Presencial').getByRole('button', { name: 'Cancelar agendamento' }).click()

    await expect(mensagem(page)).toHaveText('Este agendamento já foi cancelado.')
    await expect(mensagem(page)).toHaveClass(/erro/)
  })
})

test.describe('teste de câmera e microfone', () => {
  const abrirPelaSecao = (page) => page.locator('.secao-teleconsulta').getByRole('button', { name: 'Testar câmera e microfone' }).click()

  test('estado inicial: tudo desligado e nada é solicitado ao navegador antes do clique', async ({ page, ir }) => {
    let pedidos = 0
    await page.exposeFunction('registrarPedidoDeMidia', () => { pedidos += 1 })
    await page.addInitScript(() => {
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = (...args) => { window.registrarPedidoDeMidia(); return original(...args) }
    })
    await ir('painel-medico.html')
    await abrirPelaSecao(page)

    const dialogo = page.locator('#dialogo-teste')
    await expect(dialogo).toBeVisible()
    await expect(dialogo.getByRole('heading', { name: 'Teste seus equipamentos' })).toBeVisible()
    await expect(page.locator('#estado-camera')).toHaveText('Desligada')
    await expect(page.locator('#estado-microfone')).toHaveText('Desligado')
    await expect(page.locator('#selo-previa')).toHaveText('Câmera desligada')
    await expect(page.locator('#placeholder-previa')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Desligar equipamentos' })).toBeDisabled()
    expect(pedidos).toBe(0)
  })

  test('iniciar liga câmera e microfone; desligar devolve tudo ao estado inicial', async ({ page, ir }) => {
    await ir('painel-medico.html')
    await abrirPelaSecao(page)
    await page.getByRole('button', { name: 'Iniciar teste' }).click()

    await expect(page.locator('#estado-camera')).toHaveText('Pronto')
    await expect(page.locator('#estado-microfone')).toHaveText('Pronto')
    await expect(page.locator('#selo-previa')).toHaveText('Prévia somente neste dispositivo')
    await expect(page.locator('#previa-camera')).toHaveClass(/ativa/)
    await expect(page.locator('#placeholder-previa')).toBeHidden()
    await expect(page.getByRole('button', { name: 'Equipamentos ativos' })).toBeDisabled()
    await expect(page.locator('#mensagem-teste')).toContainText('Câmera e microfone prontos')

    await page.getByRole('button', { name: 'Desligar equipamentos' }).click()
    await expect(page.locator('#estado-camera')).toHaveText('Desligada')
    await expect(page.locator('#estado-microfone')).toHaveText('Desligado')
    await expect(page.locator('#mensagem-teste')).toHaveText('Equipamentos desligados. Nenhuma imagem ou áudio foi enviado ou gravado.')
    await expect(page.getByRole('button', { name: 'Iniciar teste' })).toBeEnabled()
    await expect(page.locator('#previa-camera')).not.toHaveClass(/ativa/)
  })

  for (const [descricao, fechar] of [
    ['botão ×', (page) => page.getByRole('button', { name: 'Fechar teste' }).click()],
    ['tecla Escape', (page) => page.keyboard.press('Escape')],
  ]) {
    test(`fechar a janela (${descricao}) desliga os equipamentos`, async ({ page, ir }) => {
      await ir('painel-medico.html')
      await abrirPelaSecao(page)
      await page.getByRole('button', { name: 'Iniciar teste' }).click()
      await expect(page.locator('#estado-camera')).toHaveText('Pronto')

      await fechar(page)
      await expect(page.locator('#dialogo-teste')).toBeHidden()
      await expect(page.locator('#estado-camera')).toHaveText('Desligada')
      // As faixas de mídia foram realmente liberadas.
      expect(await page.evaluate(() => document.querySelector('#previa-camera').srcObject)).toBeNull()
    })
  }

  test('o botão do cartão de uma teleconsulta abre o mesmo teste', async ({ page, ir }) => {
    await ir('painel-medico.html')
    await cartaoConsulta(page, 'Paciente Tele').getByRole('button', { name: 'Testar câmera e microfone' }).click()
    await expect(page.locator('#dialogo-teste')).toBeVisible()
  })

  const falhas = [
    ['NotAllowedError', 'O acesso foi bloqueado. Permita câmera e microfone nas configurações de privacidade do navegador e tente novamente.'],
    ['NotFoundError', 'Não encontramos uma câmera ou um microfone neste dispositivo. Conecte os equipamentos e tente novamente.'],
    ['NotReadableError', 'Um equipamento está ocupado por outro aplicativo. Feche os outros aplicativos que usam câmera ou microfone e tente novamente.'],
  ]
  for (const [erro, texto] of falhas) {
    test(`erro ${erro} mostra orientação e permite tentar de novo`, async ({ page, ir }) => {
      await page.addInitScript((nome) => {
        navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('simulado'), { name: nome }))
      }, erro)
      await ir('painel-medico.html')
      await abrirPelaSecao(page)
      await page.getByRole('button', { name: 'Iniciar teste' }).click()

      await expect(page.locator('#mensagem-teste')).toHaveText(texto)
      await expect(page.locator('#mensagem-teste')).toHaveClass(/erro/)
      await expect(page.locator('#estado-camera')).toHaveText('Indisponível')
      await expect(page.locator('#estado-microfone')).toHaveText('Indisponível')
      // Depois da falha o botão volta a "Iniciar teste" (habilitado) para uma nova tentativa.
      await expect(page.getByRole('button', { name: 'Iniciar teste' })).toBeEnabled()
      await expect(page.getByRole('button', { name: 'Desligar equipamentos' })).toBeDisabled()
    })
  }
})

test.describe('sair da conta', () => {
  test('encerra a sessão, apaga o cookie e bloqueia o painel até um novo login', async ({ page, ir, context }) => {
    await ir('painel-medico.html')
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Olá, Dra. Ana Clínica.')
    await page.getByRole('button', { name: 'Sair da conta' }).click()

    await expect(page).toHaveURL(/\/acesso\.html$/)
    expect((await context.cookies()).find((item) => item.name === 'bv_sessao')).toBeUndefined()
    await ir('painel-medico.html')
    await expect(page).toHaveURL(/\/acesso\.html$/)
  })

  test('o link "Buscar consultas" leva à busca dos pacientes', async ({ page, ir }) => {
    await ir('painel-medico.html')
    await page.getByRole('link', { name: 'Buscar consultas' }).click()
    await expect(page).toHaveURL(/\/index\.html$/)
  })
})

/**
 * BUG CONHECIDO (documentado em e2e/RELATORIO-E2E.md, achado E-1).
 * Depois de adicionar/remover um horário ou cancelar uma consulta, o script mostra a mensagem de
 * sucesso e em seguida chama `carregarAgenda()`, que começa com `mostrarMensagem('')` — a
 * confirmação some na hora e a pessoa nunca a lê. Estes testes descrevem o comportamento
 * ESPERADO e são marcados com `test.fail`: enquanto o bug existir eles "falham como esperado";
 * quando for corrigido o Playwright avisa (teste inesperadamente passou) e basta trocar
 * `test.fail` por `test`.
 */
test.describe('confirmação de sucesso deve continuar visível (E-1)', () => {
  const registrar = () => test.info().annotations.push({
    type: 'bug',
    description: 'E-1: carregarAgenda() apaga a mensagem de sucesso logo depois de exibi-la (scripts/painel-medico.js).',
  })

  test.fail('ao adicionar um horário', async ({ page, ir }) => {
    registrar()
    await ir('painel-medico.html')
    await page.locator('#dia-horario').fill(dataEmDias(10))
    await page.getByRole('button', { name: 'Adicionar à agenda' }).click()
    await expect(horariosLivres(page)).toHaveCount(6)
    await expect(mensagem(page)).toHaveText('Horário adicionado. Ele já está disponível na busca de consultas.')
  })

  test.fail('ao remover um horário', async ({ page, ir }) => {
    registrar()
    await ir('painel-medico.html')
    await horariosLivres(page).first().getByRole('button').click()
    await expect(horariosLivres(page)).toHaveCount(4)
    await expect(mensagem(page)).toHaveText('Horário removido da disponibilidade.')
  })

  test.fail('ao cancelar um agendamento', async ({ page, ir }) => {
    registrar()
    await ir('painel-medico.html')
    await cartaoConsulta(page, 'Paciente Presencial').getByRole('button', { name: 'Cancelar agendamento' }).click()
    await expect(page.locator('#total-consultas')).toHaveText('1')
    await expect(mensagem(page)).toHaveText('Agendamento cancelado. Se era futuro, o horário voltou para a disponibilidade.')
  })
})
