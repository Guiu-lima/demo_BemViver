/**
 * API administrativa (/api/admin/*) no servidor REAL: painel, indicadores, privacidade
 * dos dados exibidos e análise (aprovar/rejeitar) de solicitações profissionais.
 *
 * (Substitui testes/painel-admin.test.js anterior, que testava uma função
 * `filtrarUsuariosPorPerfil` definida dentro do próprio arquivo.)
 */
const { SENHA_PADRAO, TOKENS, dataEmDias, iniciarServidor } = require('./ajudantes/servidor-de-teste')

const admin = { token: TOKENS.admin }
const reserva = (profissionalId, dia, hora, modalidade, extra = {}) => ({
  profissionalId,
  data: dataEmDias(dia),
  hora,
  modalidade,
  nome: 'Paciente Sigilo',
  email: 'sigilo@exemplo.com',
  telefone: '11999998888',
  ...extra,
})

describe('API administrativa — autorização', () => {
  let servidor
  beforeAll(async () => { servidor = await iniciarServidor() })
  afterAll(() => servidor.parar())

  test('sem sessão → 401 no painel e na análise de solicitações', async () => {
    expect((await servidor.api.get('/api/admin/painel')).status).toBe(401)
    expect((await servidor.api.patch('/api/admin/solicitacoes-profissionais/sol-a', { decisao: 'aprovado' })).status).toBe(401)
  })

  test('sessão de profissional → 403 e nenhuma solicitação é alterada', async () => {
    const opcoes = { token: TOKENS.medico1 }
    expect((await servidor.api.get('/api/admin/painel', opcoes)).status).toBe(403)
    const decisao = await servidor.api.patch('/api/admin/solicitacoes-profissionais/sol-a', { decisao: 'aprovado' }, opcoes)
    expect(decisao.status).toBe(403)

    const banco = await servidor.lerBanco()
    expect(banco.solicitacoesProfissionais.find((item) => item.id === 'sol-a').status).toBe('pendente')
  })
})

describe('API administrativa — painel e indicadores', () => {
  let servidor
  beforeAll(async () => {
    servidor = await iniciarServidor()
    await servidor.alterarBanco((banco) => {
      // prazos distintos para verificar a ordenação da fila (mais urgente primeiro)
      const prazo = (dias) => new Date(Date.now() + dias * 86400000).toISOString()
      const por = Object.fromEntries(banco.solicitacoesProfissionais.map((item) => [item.id, item]))
      por['sol-a'].prazoAnaliseEm = prazo(3)
      por['sol-b'].prazoAnaliseEm = prazo(1)
      por['sol-c'].prazoAnaliseEm = prazo(2)
      por['sol-d'].prazoAnaliseEm = prazo(4)
      por['sol-e'].prazoAnaliseEm = prazo(5)
      por['sol-rejeitada'].prazoAnaliseEm = prazo(6)
    })
  })
  afterAll(() => servidor.parar())

  test('estrutura da resposta e contagens coerentes com o banco', async () => {
    const primeira = await servidor.api.post('/api/agendamentos', reserva('prof-t-001', 3, '09:00', 'Presencial'))
    const segunda = await servidor.api.post('/api/agendamentos', reserva('prof-t-002', 6, '09:00', 'Teleconsulta'))
    expect([primeira.status, segunda.status]).toEqual([201, 201])
    // cancela a primeira pelo painel do profissional
    const cancelamento = await servidor.api.delete(`/api/medico/agendamentos/${primeira.body.agendamento.id}`, {}, { token: TOKENS.medico1 })
    expect(cancelamento.status).toBe(200)

    const resposta = await servidor.api.get('/api/admin/painel', admin)
    expect(resposta.status).toBe(200)
    expect(Object.keys(resposta.body).sort()).toEqual(['agendamentos', 'profissionais', 'resumo', 'solicitacoesProfissionais'])

    const banco = await servidor.lerBanco()
    const agora = Date.now()
    const futuros = (profissional) => profissional.horarios.filter((h) => new Date(`${h.data}T${h.hora}:00`).getTime() > agora).length
    const esperado = Object.fromEntries(banco.profissionais.map((profissional) => [profissional.id, futuros(profissional)]))
    for (const profissional of resposta.body.profissionais) {
      expect(profissional.horariosDisponiveis).toBe(esperado[profissional.id])
    }

    expect(resposta.body.resumo).toEqual({
      profissionais: 3,
      horariosDisponiveis: Object.values(esperado).reduce((total, quantidade) => total + quantidade, 0),
      consultasConfirmadas: 1,
      consultasCanceladas: 1,
    })
  })

  test('agendamentos vêm do mais recente para o mais antigo', async () => {
    const { body } = await servidor.api.get('/api/admin/painel', admin)
    const chaves = body.agendamentos.map((item) => `${item.data} ${item.hora}`)
    expect(chaves).toEqual([...chaves].sort().reverse())
    expect(body.agendamentos.map((item) => item.status).sort()).toEqual(['cancelado', 'confirmado'])
  })

  test('privacidade: o painel mostra só o nome do paciente (sem e-mail/telefone) e nenhum segredo', async () => {
    const { body, text } = await servidor.api.get('/api/admin/painel', admin)
    for (const agendamento of body.agendamentos) expect(Object.keys(agendamento.paciente)).toEqual(['nome'])
    expect(text).not.toContain('sigilo@exemplo.com')
    expect(text).not.toContain('11999998888')
    expect(text).not.toMatch(/senhaHash|tokenHash|\$2[aby]\$/)
  })

  test('a fila de solicitações vem ordenada pelo prazo (mais urgente primeiro) e sem dados de acesso', async () => {
    const { body } = await servidor.api.get('/api/admin/painel', admin)
    expect(body.solicitacoesProfissionais.map((item) => item.id)).toEqual(
      ['sol-b', 'sol-c', 'sol-a', 'sol-d', 'sol-e', 'sol-rejeitada'],
    )
    expect(Object.keys(body.solicitacoesProfissionais[0]).sort()).toEqual([
      'cidade', 'crm', 'decididaEm', 'email', 'enviadaEm', 'especialidade', 'id',
      'modalidades', 'nome', 'observacaoAdmin', 'prazoAnaliseEm', 'status', 'uf',
    ])
  })
})

describe('API administrativa — análise de solicitações', () => {
  let servidor
  const decidir = (id, corpo, opcoes = admin) =>
    servidor.api.patch(`/api/admin/solicitacoes-profissionais/${id}`, corpo, opcoes)
  const solicitacao = async (id) => (await servidor.lerBanco()).solicitacoesProfissionais.find((item) => item.id === id)
  beforeAll(async () => { servidor = await iniciarServidor() })
  afterAll(() => servidor.parar())

  test('aprovar cria o perfil, vincula a conta e libera o acesso do profissional', async () => {
    const antes = await servidor.lerBanco()
    const resposta = await decidir('sol-a', { decisao: 'aprovado', observacao: '  Documentação conferida  ' })

    expect(resposta.status).toBe(200)
    const { id, status, profissionalId } = resposta.body.solicitacao
    expect({ id, status }).toEqual({ id: 'sol-a', status: 'aprovado' })
    expect(profissionalId).toMatch(/^prof-[0-9a-f-]{36}$/)

    const banco = await servidor.lerBanco()
    expect(banco.profissionais).toHaveLength(antes.profissionais.length + 1)
    expect(banco.profissionais.find((item) => item.id === profissionalId)).toEqual({
      id: profissionalId,
      nome: 'Solicitante sol-a',
      especialidade: 'Cardiologia',
      cidade: 'Salvador',
      modalidades: ['Presencial'],
      horarios: [],
    })
    expect(banco.usuarios.find((item) => item.id === 'u-pend-a')).toMatchObject({ status: 'aprovado', profissionalId })
    expect(await solicitacao('sol-a')).toMatchObject({
      status: 'aprovado', profissionalId, observacaoAdmin: 'Documentação conferida',
    })
    expect(new Date((await solicitacao('sol-a')).decididaEm).toString()).not.toBe('Invalid Date')

    const entrada = await servidor.api.post('/api/auth/entrar', { email: 'sol-a@teste.local', senha: SENHA_PADRAO })
    expect(entrada.status).toBe(200)
    const token = entrada.headers['set-cookie'][0].match(/bv_sessao=([0-9a-f]{64})/)[1]
    const perfil = await servidor.api.get('/api/medico/perfil', { token })
    expect(perfil.body.profissional.id).toBe(profissionalId)
  })

  test('rejeitar registra o motivo, não cria perfil e mantém o acesso bloqueado', async () => {
    const antes = await servidor.lerBanco()
    const resposta = await decidir('sol-b', { decisao: 'rejeitado', observacao: 'CRM não localizado no conselho' })

    expect(resposta.status).toBe(200)
    expect(resposta.body.solicitacao).toEqual({ id: 'sol-b', status: 'rejeitado', profissionalId: null })
    const banco = await servidor.lerBanco()
    expect(banco.profissionais).toHaveLength(antes.profissionais.length)
    expect(banco.usuarios.find((item) => item.id === 'u-pend-b').status).toBe('rejeitado')
    expect(await solicitacao('sol-b')).toMatchObject({ status: 'rejeitado', observacaoAdmin: 'CRM não localizado no conselho' })

    const entrada = await servidor.api.post('/api/auth/entrar', { email: 'sol-b@teste.local', senha: SENHA_PADRAO })
    expect(entrada.status).toBe(403)
  })

  test('uma solicitação já analisada não pode ser analisada de novo (409) e o resultado é preservado', async () => {
    const resposta = await decidir('sol-b', { decisao: 'aprovado' })
    expect(resposta.status).toBe(409)
    expect(resposta.body.erro).toMatch(/já foi analisada/)
    expect((await solicitacao('sol-b')).status).toBe('rejeitado')
  })

  test('solicitação inexistente → 404', async () => {
    expect((await decidir('nao-existe', { decisao: 'aprovado' })).status).toBe(404)
  })

  test('solicitação cuja conta vinculada sumiu → 409 e nada é criado', async () => {
    const antes = (await servidor.lerBanco()).profissionais.length
    const resposta = await decidir('sol-d', { decisao: 'aprovado' })
    expect(resposta.status).toBe(409)
    expect(resposta.body.erro).toMatch(/conta vinculada/)
    expect((await servidor.lerBanco()).profissionais).toHaveLength(antes)
    expect((await solicitacao('sol-d')).status).toBe('pendente')
  })

  test.each([
    ['decisão ausente', {}],
    ['decisão "pendente"', { decisao: 'pendente' }],
    ['decisão em maiúsculas', { decisao: 'APROVADO' }],
    ['decisão com tipo errado', { decisao: 123 }],
    ['observação com mais de 500 caracteres', { decisao: 'rejeitado', observacao: 'x'.repeat(501) }],
    ['observação com tipo errado', { decisao: 'rejeitado', observacao: 42 }],
  ])('rejeita com 400: %s (a solicitação continua pendente)', async (_descricao, corpo) => {
    const resposta = await decidir('sol-c', corpo)
    expect(resposta.status).toBe(400)
    expect((await solicitacao('sol-c')).status).toBe('pendente')
  })

  test('observação com exatamente 500 caracteres é aceita (limite)', async () => {
    // usa a solicitação sol-c ao final de todas as validações acima
    const resposta = await decidir('sol-c', { decisao: 'rejeitado', observacao: 'x'.repeat(500) })
    expect(resposta.status).toBe(200)
    expect((await solicitacao('sol-c')).observacaoAdmin).toHaveLength(500)
  })

  // DEFEITO CONHECIDO (RELATORIO-TESTES.md, D-3): o README diz que "a rejeição exige um motivo",
  // mas essa regra só existe no navegador (painel-admin.js). O servidor aceita rejeitar sem motivo
  // via chamada direta à API. `test.failing` passa enquanto o defeito existir e falha quando for corrigido.
  test.failing('DEFEITO CONHECIDO: o servidor deveria exigir motivo ao rejeitar', async () => {
    const resposta = await decidir('sol-e', { decisao: 'rejeitado' })
    expect(resposta.status).toBe(400)
  })
})

describe('API administrativa — concorrência na análise', () => {
  test('5 aprovações simultâneas da mesma solicitação: 1 vence, 4 recebem 409 e só 1 perfil é criado', async () => {
    const servidor = await iniciarServidor()
    try {
      const antes = (await servidor.lerBanco()).profissionais.length
      const respostas = await Promise.all(Array.from({ length: 5 }, () =>
        servidor.api.patch('/api/admin/solicitacoes-profissionais/sol-a', { decisao: 'aprovado' }, admin)))

      const status = respostas.map((resposta) => resposta.status).sort()
      expect(status).toEqual([200, 409, 409, 409, 409])
      const banco = await servidor.lerBanco()
      expect(banco.profissionais).toHaveLength(antes + 1)
      expect(banco.profissionais.filter((item) => item.nome === 'Solicitante sol-a')).toHaveLength(1)
    } finally {
      await servidor.parar()
    }
  })
})
