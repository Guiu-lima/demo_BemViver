/**
 * API do painel do profissional (/api/medico/*) no servidor REAL:
 * autorização por papel e por propriedade (IDOR), agenda, abrir/remover horários e
 * cancelamento de consultas.
 *
 * (Substitui testes/painel-medico.test.js anterior, que verificava uma função
 * `verificarConsultaDisponivel` definida dentro do próprio arquivo.)
 */
const { TOKENS, dataEmDias, iniciarServidor } = require('./ajudantes/servidor-de-teste')

const reserva = (dia, hora, extra = {}) => ({
  profissionalId: 'prof-t-001',
  data: dataEmDias(dia),
  hora,
  modalidade: 'Presencial',
  nome: 'Paciente de Teste',
  email: 'paciente@exemplo.com',
  telefone: '11987654321',
  ...extra,
})

describe('Painel do profissional — autorização', () => {
  let servidor
  beforeAll(async () => { servidor = await iniciarServidor() })
  afterAll(() => servidor.parar())

  const rotas = [
    ['get', '/api/medico/perfil'],
    ['get', '/api/medico/profissionais/prof-t-001/agenda'],
    ['post', '/api/medico/profissionais/prof-t-001/horarios'],
    ['delete', '/api/medico/profissionais/prof-t-001/horarios'],
    ['delete', '/api/medico/agendamentos/qualquer-id'],
  ]
  const chamar = (metodo, caminho, opcoes) =>
    (metodo === 'get' ? servidor.api.get(caminho, opcoes) : servidor.api[metodo](caminho, {}, opcoes))

  test.each(rotas)('%s %s sem sessão → 401', async (metodo, caminho) => {
    const resposta = await chamar(metodo, caminho)
    expect(resposta.status).toBe(401)
    expect(resposta.body.erro).toMatch(/Entre com sua conta/)
  })

  test.each(rotas)('%s %s com sessão de administrador → 403 (papel errado)', async (metodo, caminho) => {
    const resposta = await chamar(metodo, caminho, { token: TOKENS.admin })
    expect(resposta.status).toBe(403)
    expect(resposta.body.erro).toMatch(/não tem permissão/)
  })

  test('profissional não acessa nem altera a agenda de OUTRO profissional (403)', async () => {
    const opcoes = { token: TOKENS.medico1 }
    const horario = { data: dataEmDias(10), hora: '08:30', modalidade: 'Presencial' }

    expect((await servidor.api.get('/api/medico/profissionais/prof-t-002/agenda', opcoes)).status).toBe(403)
    expect((await servidor.api.post('/api/medico/profissionais/prof-t-002/horarios', horario, opcoes)).status).toBe(403)
    expect((await servidor.api.delete('/api/medico/profissionais/prof-t-002/horarios', horario, opcoes)).status).toBe(403)

    const banco = await servidor.lerBanco()
    const segundo = banco.profissionais.find((item) => item.id === 'prof-t-002')
    expect(segundo.horarios).toHaveLength(2) // intacto
  })

  test('mutação sem Origin permitida é barrada mesmo com sessão válida', async () => {
    const resposta = await servidor.api.post(
      '/api/medico/profissionais/prof-t-001/horarios',
      { data: dataEmDias(10), hora: '08:30', modalidade: 'Presencial' },
      { token: TOKENS.medico1, origem: 'https://evil.example' },
    )
    expect(resposta.status).toBe(403)
    expect(resposta.body.erro).toMatch(/páginas locais/) // recusada já pela política de CORS
    const banco = await servidor.lerBanco()
    expect(banco.profissionais.find((item) => item.id === 'prof-t-001').horarios
      .some((h) => h.data === dataEmDias(10) && h.hora === '08:30')).toBe(false)
  })
})

describe('Painel do profissional — perfil e agenda', () => {
  let servidor
  const opcoes = { token: TOKENS.medico1 }
  beforeAll(async () => { servidor = await iniciarServidor() })
  afterAll(() => servidor.parar())

  test('GET /api/medico/perfil devolve só o perfil vinculado, sem horários', async () => {
    const resposta = await servidor.api.get('/api/medico/perfil', opcoes)
    expect(resposta.status).toBe(200)
    expect(resposta.body.profissional).toEqual({
      id: 'prof-t-001',
      nome: 'Dra. Teste Um',
      especialidade: 'Clínica geral',
      cidade: 'São Paulo',
      modalidades: ['Presencial', 'Teleconsulta'],
    })
  })

  test('conta aprovada cujo perfil foi removido recebe 404 (e não erro 500)', async () => {
    const perfil = await servidor.api.get('/api/medico/perfil', { token: TOKENS.medicoOrfao })
    expect(perfil.status).toBe(404)
    const agenda = await servidor.api.get('/api/medico/profissionais/prof-inexistente/agenda', { token: TOKENS.medicoOrfao })
    expect(agenda.status).toBe(404)
  })

  test('abrir/remover horário em perfil que não existe mais → 404', async () => {
    const opcoesOrfao = { token: TOKENS.medicoOrfao }
    const horario = { data: dataEmDias(10), hora: '08:30', modalidade: 'Presencial' }
    const abrir = await servidor.api.post('/api/medico/profissionais/prof-inexistente/horarios', horario, opcoesOrfao)
    const remover = await servidor.api.delete('/api/medico/profissionais/prof-inexistente/horarios', horario, opcoesOrfao)
    expect([abrir.status, remover.status]).toEqual([404, 404])
  })

  test('agenda lista apenas horários futuros, em ordem cronológica, e só as consultas do próprio profissional', async () => {
    await servidor.api.post('/api/agendamentos', reserva(3, '09:00'))
    await servidor.api.post('/api/agendamentos', {
      ...reserva(3, '14:00'), profissionalId: 'prof-t-002', modalidade: 'Teleconsulta', nome: 'Paciente do Outro',
    })
    // Consulta antiga sem o campo `status` (formato de versões anteriores do banco).
    await servidor.alterarBanco((banco) => {
      banco.agendamentos.push({
        id: 'ag-legado', profissionalId: 'prof-t-001', profissional: 'Dra. Teste Um', especialidade: 'Clínica geral',
        modalidade: 'Presencial', data: dataEmDias(-30), hora: '10:00', paciente: { nome: 'Legado' },
      })
    })

    const resposta = await servidor.api.get('/api/medico/profissionais/prof-t-001/agenda', opcoes)
    expect(resposta.status).toBe(200)

    const { horarios, agendamentos, profissional } = resposta.body
    expect(profissional.id).toBe('prof-t-001')
    const agora = Date.now()
    expect(horarios.length).toBeGreaterThan(0)
    expect(horarios.every((h) => new Date(`${h.data}T${h.hora}:00`).getTime() > agora)).toBe(true)
    const chaves = horarios.map((h) => `${h.data} ${h.hora}`)
    expect(chaves).toEqual([...chaves].sort())
    expect(horarios.some((h) => h.data === dataEmDias(3) && h.hora === '09:00')).toBe(false) // já reservado

    expect(agendamentos.every((item) => item.profissionalId === 'prof-t-001')).toBe(true)
    expect(agendamentos.map((item) => item.paciente.nome)).toEqual(['Legado', 'Paciente de Teste'])
    expect(agendamentos.find((item) => item.paciente.nome === 'Legado').status).toBe('confirmado')
    expect(JSON.stringify(resposta.body)).not.toContain('Paciente do Outro')
  })
})

describe('Painel do profissional — abrir e remover horários', () => {
  let servidor
  const opcoes = { token: TOKENS.medico1 }
  const caminho = '/api/medico/profissionais/prof-t-001/horarios'
  const novo = (extra = {}) => ({ data: dataEmDias(12), hora: '08:30', modalidade: 'Presencial', ...extra })
  beforeAll(async () => { servidor = await iniciarServidor() })
  afterAll(() => servidor.parar())

  test('abrir um horário futuro o grava ordenado e o disponibiliza na busca pública', async () => {
    const resposta = await servidor.api.post(caminho, novo(), opcoes)
    expect(resposta.status).toBe(201)
    expect(resposta.body.horario).toEqual(novo())

    const banco = await servidor.lerBanco()
    const horarios = banco.profissionais.find((item) => item.id === 'prof-t-001').horarios
    const chaves = horarios.map((h) => `${h.data} ${h.hora}`)
    expect(chaves).toEqual([...chaves].sort())
    expect(chaves).toContain(`${dataEmDias(12)} 08:30`)

    const busca = await servidor.api.get('/api/profissionais').query({ especialidade: 'Clínica geral' })
    const publicos = busca.body.profissionais[0].horarios
    expect(publicos.some((h) => h.data === dataEmDias(12) && h.hora === '08:30')).toBe(true)
  })

  test('horário já aberto (mesmo com outra modalidade) → 409', async () => {
    expect((await servidor.api.post(caminho, novo(), opcoes)).status).toBe(409)
    expect((await servidor.api.post(caminho, novo({ modalidade: 'Teleconsulta' }), opcoes)).status).toBe(409)
  })

  test('horário ocupado por consulta confirmada não pode ser reaberto → 409', async () => {
    const agendada = await servidor.api.post('/api/agendamentos', reserva(3, '10:00'))
    expect(agendada.status).toBe(201)
    const resposta = await servidor.api.post(caminho, { data: dataEmDias(3), hora: '10:00', modalidade: 'Presencial' }, opcoes)
    expect(resposta.status).toBe(409)
  })

  test.each([
    ['data inexistente no calendário (30/fev)', { data: '2027-02-30' }],
    ['data em formato brasileiro', { data: '20/12/2026' }],
    ['hora 24:00', { hora: '24:00' }],
    ['hora sem zero à esquerda', { hora: '9:00' }],
    ['minuto inválido', { hora: '10:60' }],
    ['modalidade desconhecida', { modalidade: 'Online' }],
    ['modalidade ausente', { modalidade: undefined }],
    ['data com tipo errado', { data: 20261220 }],
  ])('rejeita com 400: %s', async (_descricao, alteracao) => {
    const resposta = await servidor.api.post(caminho, novo(alteracao), opcoes)
    expect(resposta.status).toBe(400)
    expect(resposta.body.erro).toMatch(/data válida/)
  })

  test('horário no passado (ontem e alguns minutos atrás) → 400 "futuros"', async () => {
    const ontem = await servidor.api.post(caminho, novo({ data: dataEmDias(-1) }), opcoes)
    expect(ontem.status).toBe(400)
    expect(ontem.body.erro).toMatch(/futuros/)

    const agora = new Date()
    const data = dataEmDias(0)
    const horaPassada = `${String(agora.getHours()).padStart(2, '0')}:00`
    const hoje = await servidor.api.post(caminho, novo({ data, hora: horaPassada }), opcoes)
    expect(hoje.status).toBe(400)
  })

  test('remover um horário aberto o tira da agenda; repetir a remoção → 404', async () => {
    const remocao = await servidor.api.delete(caminho, novo(), opcoes)
    expect(remocao.status).toBe(200)
    expect(remocao.body).toEqual({ removido: true })

    const banco = await servidor.lerBanco()
    expect(banco.profissionais.find((item) => item.id === 'prof-t-001').horarios
      .some((h) => h.data === dataEmDias(12) && h.hora === '08:30')).toBe(false)

    expect((await servidor.api.delete(caminho, novo(), opcoes)).status).toBe(404)
  })

  test('remoção exige data, hora e modalidade exatas', async () => {
    expect((await servidor.api.delete(caminho, { data: 'ontem', hora: '09:00', modalidade: 'Presencial' }, opcoes)).status).toBe(400)
    expect((await servidor.api.delete(caminho, { data: dataEmDias(4), hora: '9h', modalidade: 'Presencial' }, opcoes)).status).toBe(400)
    expect((await servidor.api.delete(caminho, { data: dataEmDias(4), hora: '09:00', modalidade: 'Nenhuma' }, opcoes)).status).toBe(400)

    // Existe um horário 16:00 de Teleconsulta; pedir remoção como Presencial não o encontra.
    const modalidadeErrada = await servidor.api.delete(caminho, { data: dataEmDias(4), hora: '16:00', modalidade: 'Presencial' }, opcoes)
    expect(modalidadeErrada.status).toBe(404)
  })

  test('horário já reservado por um paciente não aparece como removível (404)', async () => {
    const remocao = await servidor.api.delete(caminho, { data: dataEmDias(3), hora: '10:00', modalidade: 'Presencial' }, opcoes)
    expect(remocao.status).toBe(404)
  })
})

describe('Painel do profissional — cancelamento de consulta', () => {
  let servidor
  const medico1 = { token: TOKENS.medico1 }
  const horarioNaBusca = async (data, hora) => {
    const { body } = await servidor.api.get('/api/profissionais').query({ especialidade: 'Clínica geral' })
    return body.profissionais[0].horarios.find((h) => h.data === data && h.hora === hora)
  }
  beforeAll(async () => { servidor = await iniciarServidor() })
  afterAll(() => servidor.parar())

  test('cancelar marca a consulta como cancelada e devolve o horário futuro à busca', async () => {
    const criada = await servidor.api.post('/api/agendamentos', reserva(4, '09:00', { modalidade: 'Presencial' }))
    expect(criada.status).toBe(201)
    const { id } = criada.body.agendamento
    expect(await horarioNaBusca(dataEmDias(4), '09:00')).toBeUndefined()

    const resposta = await servidor.api.delete(`/api/medico/agendamentos/${id}`, {}, medico1)
    expect(resposta.status).toBe(200)
    expect(resposta.body.agendamento).toEqual({
      id, profissionalId: 'prof-t-001', data: dataEmDias(4), hora: '09:00', status: 'cancelado',
    })

    expect(await horarioNaBusca(dataEmDias(4), '09:00')).toEqual({ data: dataEmDias(4), hora: '09:00', modalidade: 'Presencial' })
    const banco = await servidor.lerBanco()
    expect(banco.agendamentos.find((item) => item.id === id).status).toBe('cancelado') // registro preservado
  })

  test('cancelar de novo → 409 e o horário não é duplicado', async () => {
    const { agendamentos } = await servidor.lerBanco()
    const cancelada = agendamentos.find((item) => item.status === 'cancelado')
    const resposta = await servidor.api.delete(`/api/medico/agendamentos/${cancelada.id}`, {}, medico1)
    expect(resposta.status).toBe(409)
    expect(resposta.body.erro).toMatch(/já foi cancelado/)

    const banco = await servidor.lerBanco()
    const repetidos = banco.profissionais.find((item) => item.id === 'prof-t-001').horarios
      .filter((h) => h.data === cancelada.data && h.hora === cancelada.hora)
    expect(repetidos).toHaveLength(1)
  })

  test('o horário liberado pelo cancelamento pode ser reservado de novo', async () => {
    const nova = await servidor.api.post('/api/agendamentos', reserva(4, '09:00', { email: 'nova@exemplo.com' }))
    expect(nova.status).toBe(201)
  })

  test('profissional não cancela consulta de outro profissional (403) e ela continua confirmada', async () => {
    const criada = await servidor.api.post('/api/agendamentos', reserva(5, '09:00'))
    const { id } = criada.body.agendamento

    const resposta = await servidor.api.delete(`/api/medico/agendamentos/${id}`, {}, { token: TOKENS.medico2 })
    expect(resposta.status).toBe(403)
    expect(resposta.body.erro).toMatch(/própria agenda/)
    const banco = await servidor.lerBanco()
    expect(banco.agendamentos.find((item) => item.id === id).status).toBe('confirmado')
  })

  test('consulta inexistente → 404', async () => {
    const resposta = await servidor.api.delete('/api/medico/agendamentos/id-que-nao-existe', {}, medico1)
    expect(resposta.status).toBe(404)
  })

  test('cancelar uma consulta que já passou não recoloca o horário vencido na busca', async () => {
    await servidor.alterarBanco((banco) => {
      banco.agendamentos.push({
        id: 'ag-passado', profissionalId: 'prof-t-001', profissional: 'Dra. Teste Um', especialidade: 'Clínica geral',
        modalidade: 'Presencial', data: dataEmDias(-1), hora: '10:00', status: 'confirmado', paciente: { nome: 'Passado' },
      })
    })
    const antes = (await servidor.lerBanco()).profissionais.find((item) => item.id === 'prof-t-001').horarios.length

    const resposta = await servidor.api.delete('/api/medico/agendamentos/ag-passado', {}, medico1)
    expect(resposta.status).toBe(200)
    expect(resposta.body.agendamento.status).toBe('cancelado')

    const depois = (await servidor.lerBanco()).profissionais.find((item) => item.id === 'prof-t-001').horarios.length
    expect(depois).toBe(antes)
  })
})

describe('Painel do profissional — fuso horário do servidor', () => {
  const horario = () => ({ data: dataEmDias(15), hora: '09:15', modalidade: 'Presencial' })

  test('em America/Sao_Paulo (público-alvo) abrir horário futuro funciona', async () => {
    const servidor = await iniciarServidor({ env: { TZ: 'America/Sao_Paulo' } })
    try {
      const resposta = await servidor.api.post('/api/medico/profissionais/prof-t-001/horarios', horario(), { token: TOKENS.medico1 })
      expect(resposta.status).toBe(201)
    } finally {
      await servidor.parar()
    }
  })

  // DEFEITO CONHECIDO (RELATORIO-TESTES.md, D-4): a validação da data compara
  // `new Date('AAAA-MM-DDT00:00:00').toISOString().slice(0, 10)` com a data enviada. Em servidores
  // com fuso à frente de UTC (ex.: Asia/Tokyo) a meia-noite local cai no dia anterior em UTC e
  // TODA data válida é rejeitada. No Render (UTC) e no Brasil (UTC-3) não ocorre.
  test.failing('DEFEITO CONHECIDO: em fuso UTC+9 (Asia/Tokyo) uma data válida deveria ser aceita', async () => {
    const servidor = await iniciarServidor({ env: { TZ: 'Asia/Tokyo' } })
    try {
      const resposta = await servidor.api.post('/api/medico/profissionais/prof-t-001/horarios', horario(), { token: TOKENS.medico1 })
      expect(resposta.status).toBe(201)
    } finally {
      await servidor.parar()
    }
  })
})
