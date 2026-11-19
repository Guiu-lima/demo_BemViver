/**
 * Agendamento de consulta por paciente visitante — POST /api/agendamentos (servidor REAL).
 * Cobre: sucesso, normalização, validações, conflitos, concorrência e persistência.
 *
 * (Substitui testes/testes/agendamento.test.js, que testava uma função copiada
 * dentro do próprio arquivo de teste e nunca executava o código do sistema.)
 */
const { dataEmDias, iniciarServidor } = require('./ajudantes/servidor-de-teste')

const corpo = (dia, hora, extra = {}) => ({
  profissionalId: 'prof-t-001',
  data: dataEmDias(dia),
  hora,
  modalidade: 'Presencial',
  nome: 'Maria da Silva',
  email: 'maria@exemplo.com',
  telefone: '(11) 98765-4321',
  ...extra,
})

describe('POST /api/agendamentos', () => {
  let servidor
  let api
  const listar = async (query = {}) => (await api.get('/api/profissionais').query(query)).body.profissionais
  const horariosDo = async (id) => (await listar()).find((profissional) => profissional.id === id)?.horarios || []
  const existeHorario = async (id, data, hora) =>
    (await horariosDo(id)).some((horario) => horario.data === data && horario.hora === hora)

  beforeAll(async () => {
    servidor = await iniciarServidor()
    api = servidor.api
  })
  afterAll(() => servidor.parar())

  describe('cenário de sucesso', () => {
    test('confirma, normaliza os dados do paciente e retira o horário da busca', async () => {
      expect(await existeHorario('prof-t-001', dataEmDias(3), '09:00')).toBe(true)

      const resposta = await api.post('/api/agendamentos', corpo(3, '09:00', {
        nome: '  Maria da Silva  ',
        email: '  Maria@Exemplo.COM ',
        telefone: '(11) 98765-4321',
      }))

      expect(resposta.status).toBe(201)
      expect(resposta.body.agendamento).toMatchObject({
        profissionalId: 'prof-t-001',
        profissional: 'Dra. Teste Um',
        especialidade: 'Clínica geral',
        cidade: 'São Paulo',
        modalidade: 'Presencial',
        data: dataEmDias(3),
        hora: '09:00',
        status: 'confirmado',
        ficticio: true,
        paciente: { nome: 'Maria da Silva', email: 'maria@exemplo.com', telefone: '11987654321' },
      })
      expect(resposta.body.agendamento.id).toMatch(/^[0-9a-f-]{36}$/)

      expect(await existeHorario('prof-t-001', dataEmDias(3), '09:00')).toBe(false)
      const banco = await servidor.lerBanco()
      expect(banco.agendamentos.filter((item) => item.id === resposta.body.agendamento.id)).toHaveLength(1)
    })

    test('o mesmo horário não pode ser reservado duas vezes (409) e a primeira reserva é preservada', async () => {
      const repetida = await api.post('/api/agendamentos', corpo(3, '09:00', { email: 'outra@exemplo.com' }))
      expect(repetida.status).toBe(409)
      expect(repetida.body.erro).toMatch(/não está mais disponível/)

      const banco = await servidor.lerBanco()
      const doHorario = banco.agendamentos.filter((item) => item.data === dataEmDias(3) && item.hora === '09:00')
      expect(doHorario).toHaveLength(1)
      expect(doHorario[0].paciente.email).toBe('maria@exemplo.com')
    })

    test('aceita telefone com 10 dígitos (fixo) e 13 dígitos (com DDI), nos limites permitidos', async () => {
      const fixo = await api.post('/api/agendamentos', corpo(3, '11:00', { telefone: '1133334444' }))
      expect(fixo.status).toBe(201)
      const comDdi = await api.post('/api/agendamentos', corpo(3, '14:00', { telefone: '+55 (11) 98765-4321' }))
      expect(comDdi.status).toBe(201)
      expect(comDdi.body.agendamento.paciente.telefone).toBe('5511987654321')
    })

    test('reserva teleconsulta e o horário pertence só ao profissional escolhido', async () => {
      const tele = await api.post('/api/agendamentos', corpo(4, '16:00', { modalidade: 'Teleconsulta' }))
      expect(tele.status).toBe(201)
      expect(tele.body.agendamento.modalidade).toBe('Teleconsulta')

      // Mesmo dia/hora em profissionais diferentes são horários independentes.
      const primeiro = await api.post('/api/agendamentos', corpo(6, '09:00'))
      const segundo = await api.post('/api/agendamentos', corpo(6, '09:00', {
        profissionalId: 'prof-t-002', modalidade: 'Teleconsulta', email: 'joao@exemplo.com',
      }))
      expect(primeiro.status).toBe(201)
      expect(segundo.status).toBe(201)
    })

    test('texto com HTML no nome é guardado como texto puro (a página deve escapá-lo ao exibir)', async () => {
      const resposta = await api.post('/api/agendamentos', corpo(5, '09:00', { nome: '<img src=x onerror=alert(1)> Fulano' }))
      expect(resposta.status).toBe(201)
      expect(resposta.body.agendamento.paciente.nome).toBe('<img src=x onerror=alert(1)> Fulano')
      expect(resposta.headers['content-type']).toMatch(/application\/json/)
    })
  })

  describe('entradas inválidas (400) — nada é gravado', () => {
    test.each([
      ['nome com 2 caracteres', { nome: 'Jo' }],
      ['nome só com espaços', { nome: '     ' }],
      ['nome com mais de 100 caracteres', { nome: 'a'.repeat(101) }],
      ['e-mail sem domínio', { email: 'maria@' }],
      ['e-mail com espaço', { email: 'ma ria@exemplo.com' }],
      ['e-mail com mais de 160 caracteres', { email: `${'a'.repeat(155)}@b.com` }],
      ['telefone com 9 dígitos', { telefone: '987654321' }],
      ['telefone com 14 dígitos', { telefone: '55119876543210' }],
      ['telefone ausente', { telefone: undefined }],
      ['modalidade desconhecida', { modalidade: 'Domiciliar' }],
      ['data em formato brasileiro', { data: '20/11/2026' }],
      ['hora sem zero à esquerda', { hora: '9:00' }],
      ['profissionalId numérico', { profissionalId: 1 }],
      ['profissionalId ausente', { profissionalId: undefined }],
    ])('%s', async (_descricao, alteracao) => {
      const antes = (await servidor.lerBanco()).agendamentos.length
      const resposta = await api.post('/api/agendamentos', corpo(7, '09:00', alteracao))
      expect(resposta.status).toBe(400)
      expect(resposta.body.erro).toBe('Confira nome, e-mail, telefone e horário selecionado.')
      expect((await servidor.lerBanco()).agendamentos).toHaveLength(antes)
    })

    test('corpo vazio e corpo que não é objeto', async () => {
      expect((await api.post('/api/agendamentos', {})).status).toBe(400)
      expect((await api.post('/api/agendamentos', '[]').type('json')).status).toBe(400)
      expect((await api.post('/api/agendamentos', '"texto"').type('json')).status).toBe(400)
    })
  })

  describe('conflitos e referências inexistentes', () => {
    test('profissional inexistente → 404', async () => {
      const resposta = await api.post('/api/agendamentos', corpo(7, '09:00', { profissionalId: 'prof-nao-existe' }))
      expect(resposta.status).toBe(404)
    })

    test('chaves especiais do JavaScript como profissionalId não causam erro 500', async () => {
      for (const profissionalId of ['__proto__', 'constructor', 'toString']) {
        const resposta = await api.post('/api/agendamentos', corpo(7, '09:00', { profissionalId }))
        expect(resposta.status).toBe(404)
      }
    })

    test('modalidade diferente da oferecida no horário → 409 e o horário continua livre', async () => {
      const resposta = await api.post('/api/agendamentos', corpo(7, '09:00', { modalidade: 'Teleconsulta' }))
      expect(resposta.status).toBe(409)
      expect(await existeHorario('prof-t-001', dataEmDias(7), '09:00')).toBe(true)
    })

    test('horário que o profissional nunca ofereceu → 409', async () => {
      const resposta = await api.post('/api/agendamentos', corpo(7, '03:33'))
      expect(resposta.status).toBe(409)
    })

    test('banco inconsistente (horário ainda listado mas já reservado) → 409, sem reserva duplicada', async () => {
      const dia = 7 // horário 14:00 deste dia não é usado por nenhum outro teste
      await servidor.alterarBanco((banco) => {
        banco.agendamentos.push({
          id: 'ag-fantasma', profissionalId: 'prof-t-001', profissional: 'Dra. Teste Um', especialidade: 'Clínica geral',
          modalidade: 'Presencial', data: dataEmDias(dia), hora: '14:00', status: 'confirmado', paciente: { nome: 'Fantasma' },
        })
      })
      const resposta = await api.post('/api/agendamentos', corpo(dia, '14:00'))
      expect(resposta.status).toBe(409)
      expect(resposta.body.erro).toMatch(/Outra pessoa acabou de escolher/)
      const banco = await servidor.lerBanco()
      expect(banco.agendamentos.filter((i) => i.data === dataEmDias(dia) && i.hora === '14:00' && i.status === 'confirmado')).toHaveLength(1)
      await servidor.alterarBanco((b) => { b.agendamentos = b.agendamentos.filter((i) => i.id !== 'ag-fantasma') }) // remove o dado artificial
    })

    // DEFEITO CONHECIDO (RELATORIO-TESTES.md, D-2): a API só confere se o horário existe na lista
    // do profissional, não se ele está no futuro. Horários vencidos continuam gravados no banco
    // (a busca os esconde), então uma chamada direta à API consegue agendar no passado.
    // `test.failing` passa enquanto o defeito existir e falha quando for corrigido.
    test.failing('DEFEITO CONHECIDO: não deve permitir agendar um horário que já passou', async () => {
      const resposta = await api.post('/api/agendamentos', corpo(-2, '08:00'))
      expect(resposta.status).toBeGreaterThanOrEqual(400)
      expect(resposta.status).toBeLessThan(500)
    })
  })

  describe('concorrência (a fila de gravação deve impedir condições de corrida)', () => {
    test('10 pessoas disputando o MESMO horário ao mesmo tempo: exatamente 1 vence', async () => {
      const disputas = Array.from({ length: 10 }, (_valor, indice) =>
        api.post('/api/agendamentos', corpo(8, '09:00', { email: `pessoa${indice}@exemplo.com`, nome: `Pessoa ${indice}` })))
      const respostas = await Promise.all(disputas)

      const status = respostas.map((resposta) => resposta.status).sort()
      expect(status.filter((codigo) => codigo === 201)).toHaveLength(1)
      expect(status.filter((codigo) => codigo === 409)).toHaveLength(9)

      const banco = await servidor.lerBanco()
      const confirmados = banco.agendamentos.filter((item) =>
        item.profissionalId === 'prof-t-001' && item.data === dataEmDias(8) && item.hora === '09:00' && item.status === 'confirmado')
      expect(confirmados).toHaveLength(1)
    })

    test('10 reservas simultâneas de horários DIFERENTES: todas são gravadas (nenhuma se perde)', async () => {
      const horas = ['10:00', '11:00', '14:00', '15:00']
      const alvos = [
        ...horas.map((hora) => [8, hora]),
        ...['09:00', ...horas].map((hora) => [9, hora]),
        [8, '16:00'], // teleconsulta
      ]
      const antes = (await servidor.lerBanco()).agendamentos.length
      const respostas = await Promise.all(alvos.map(([dia, hora], indice) => api.post('/api/agendamentos', corpo(dia, hora, {
        email: `lote${indice}@exemplo.com`,
        modalidade: hora === '16:00' ? 'Teleconsulta' : 'Presencial',
      }))))

      expect(respostas.map((resposta) => resposta.status)).toEqual(Array(alvos.length).fill(201))
      const banco = await servidor.lerBanco() // também prova que o arquivo continua JSON íntegro
      expect(banco.agendamentos).toHaveLength(antes + alvos.length)
      const ids = banco.agendamentos.map((item) => item.id)
      expect(new Set(ids).size).toBe(ids.length)
    })
  })

  describe('invariantes do banco depois de todas as operações', () => {
    test('não existem duas reservas confirmadas para o mesmo profissional/data/hora', async () => {
      const { agendamentos } = await servidor.lerBanco()
      const chaves = agendamentos
        .filter((item) => item.status === 'confirmado')
        .map((item) => `${item.profissionalId}|${item.data}|${item.hora}`)
      expect(new Set(chaves).size).toBe(chaves.length)
    })

    test('um horário reservado não aparece mais na lista de disponibilidade do profissional', async () => {
      const { agendamentos, profissionais } = await servidor.lerBanco()
      for (const reserva of agendamentos.filter((item) => item.status === 'confirmado')) {
        const profissional = profissionais.find((item) => item.id === reserva.profissionalId)
        expect(profissional.horarios.some((h) => h.data === reserva.data && h.hora === reserva.hora)).toBe(false)
      }
    })
  })
})

describe('persistência entre reinícios do servidor', () => {
  test('uma reserva continua valendo depois de reiniciar a API', async () => {
    const primeiro = await iniciarServidor()
    const reserva = await primeiro.api.post('/api/agendamentos', corpo(5, '10:00'))
    expect(reserva.status).toBe(201)
    await primeiro.parar({ limpar: false })

    const segundo = await iniciarServidor({ caminhoBanco: primeiro.caminhoBanco, diretorio: primeiro.diretorio })
    try {
      const busca = await segundo.api.get('/api/profissionais')
      const horarios = busca.body.profissionais.find((profissional) => profissional.id === 'prof-t-001').horarios
      expect(horarios.some((h) => h.data === dataEmDias(5) && h.hora === '10:00')).toBe(false)

      const repetida = await segundo.api.post('/api/agendamentos', corpo(5, '10:00', { email: 'outro@exemplo.com' }))
      expect(repetida.status).toBe(409)
    } finally {
      await segundo.parar()
    }
  })
})
