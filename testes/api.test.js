/**
 * API pública e comportamento transversal do servidor REAL (servidor/server.js):
 * saúde, catálogo/filtros, política de origem (CORS), limites de entrada,
 * arquivos estáticos e uma verificação de carga leve.
 */
const fs = require('node:fs')
const path = require('node:path')
const { ORIGEM_LOCAL, RAIZ, iniciarServidor, dataEmDias } = require('./ajudantes/servidor-de-teste')

describe('API pública e comportamento transversal', () => {
  let servidor
  let api

  beforeAll(async () => {
    servidor = await iniciarServidor()
    api = servidor.api
  })
  afterAll(() => servidor.parar())

  describe('GET /api/saude', () => {
    test('informa que a API está disponível em modo demonstração', async () => {
      const resposta = await api.get('/api/saude')
      expect(resposta.status).toBe(200)
      expect(resposta.body).toEqual({ estado: 'disponivel', modo: 'demonstracao' })
    })

    test('nunca permite cache das respostas da API', async () => {
      const resposta = await api.get('/api/saude')
      expect(resposta.headers['cache-control']).toBe('no-store')
    })

    test('a rota usada como healthCheck no render.yaml existe e responde 200', async () => {
      const yaml = fs.readFileSync(path.join(RAIZ, 'render.yaml'), 'utf8')
      const caminho = yaml.match(/healthCheckPath:\s*(\S+)/)?.[1]
      expect(caminho).toBe('/api/saude')
      expect((await api.get(caminho)).status).toBe(200)
    })
  })

  describe('GET /api/opcoes', () => {
    test('lista especialidades únicas e ordenadas, e todos os municípios do IBGE', async () => {
      const { status, body } = await api.get('/api/opcoes')
      expect(status).toBe(200)
      expect(body.especialidades).toEqual(['Clínica geral', 'Dermatologia', 'Pediatria'])
      expect(body.cidades).toHaveLength(5571)
      expect(body.cidades).toContain('São Paulo - SP')
      expect(body.cidades.every((cidade) => /^.+ - [A-Z]{2}$/.test(cidade))).toBe(true)
    })
  })

  describe('GET /api/profissionais', () => {
    const ids = (corpo) => corpo.profissionais.map((profissional) => profissional.id).sort()

    test('sem filtros devolve apenas profissionais com horários futuros', async () => {
      const { status, body } = await api.get('/api/profissionais')
      expect(status).toBe(200)
      expect(ids(body)).toEqual(['prof-t-001', 'prof-t-002']) // prof-t-003 não tem horários
      const hoje = dataEmDias(0)
      for (const profissional of body.profissionais) {
        for (const horario of profissional.horarios) expect(horario.data > hoje).toBe(true)
      }
    })

    test('não expõe o horário vencido que ainda está gravado no banco', async () => {
      const { body } = await api.get('/api/profissionais')
      const primeiro = body.profissionais.find((p) => p.id === 'prof-t-001')
      expect(primeiro.horarios.some((h) => h.data === dataEmDias(-2))).toBe(false)
    })

    test('filtra por especialidade', async () => {
      const { body } = await api.get('/api/profissionais').query({ especialidade: 'Dermatologia' })
      expect(ids(body)).toEqual(['prof-t-002'])
    })

    test('especialidade inexistente devolve lista vazia (200), não erro', async () => {
      const resposta = await api.get('/api/profissionais').query({ especialidade: 'Astrologia' })
      expect(resposta.status).toBe(200)
      expect(resposta.body.profissionais).toEqual([])
    })

    test('filtra por modalidade e remove horários de outras modalidades', async () => {
      const presencial = await api.get('/api/profissionais').query({ modalidade: 'Presencial' })
      expect(ids(presencial.body)).toEqual(['prof-t-001'])
      expect(presencial.body.profissionais[0].horarios.every((h) => h.modalidade === 'Presencial')).toBe(true)

      const tele = await api.get('/api/profissionais').query({ modalidade: 'Teleconsulta' })
      expect(ids(tele.body)).toEqual(['prof-t-001', 'prof-t-002'])
      for (const profissional of tele.body.profissionais) {
        expect(profissional.horarios.every((h) => h.modalidade === 'Teleconsulta')).toBe(true)
      }
    })

    test('filtra por cidade da lista oficial (nome e UF)', async () => {
      const { body } = await api.get('/api/profissionais').query({ cidade: 'Rio de Janeiro - RJ' })
      expect(ids(body)).toEqual(['prof-t-002'])
    })

    test('cidade fora da lista oficial é rejeitada com 400', async () => {
      for (const cidade of ['Atlântida - XX', 'São Paulo', 'rio de janeiro - rj']) {
        const resposta = await api.get('/api/profissionais').query({ cidade })
        expect(resposta.status).toBe(400)
        expect(resposta.body.erro).toMatch(/lista oficial/)
      }
    })

    test('cidade válida sem profissionais devolve lista vazia', async () => {
      const resposta = await api.get('/api/profissionais').query({ cidade: 'Manaus - AM' })
      expect(resposta.status).toBe(200)
      expect(resposta.body.profissionais).toEqual([])
    })

    test('combina filtros (E lógico)', async () => {
      const incompativel = await api.get('/api/profissionais')
        .query({ especialidade: 'Dermatologia', cidade: 'São Paulo - SP' })
      expect(incompativel.body.profissionais).toEqual([])

      const compativel = await api.get('/api/profissionais')
        .query({ especialidade: 'Clínica geral', cidade: 'São Paulo - SP', modalidade: 'Teleconsulta' })
      expect(ids(compativel.body)).toEqual(['prof-t-001'])
    })

    test('entradas maliciosas nos filtros não quebram a API', async () => {
      for (const especialidade of ["' OR 1=1 --", '<script>alert(1)</script>', '__proto__', 'a'.repeat(5000)]) {
        const resposta = await api.get('/api/profissionais').query({ especialidade })
        expect(resposta.status).toBe(200)
        expect(resposta.body.profissionais).toEqual([])
      }
    })
  })

  describe('política de origem (CORS)', () => {
    test.each([
      'http://localhost:5500',
      'http://127.0.0.1:5500',
    ])('aceita a origem local %s e permite credenciais', async (origem) => {
      const resposta = await api.get('/api/saude', { origem })
      expect(resposta.status).toBe(200)
      expect(resposta.headers['access-control-allow-origin']).toBe(origem)
      expect(resposta.headers['access-control-allow-credentials']).toBe('true')
    })

    // DEFEITO CONHECIDO (ver RELATORIO-TESTES.md, item D-1): `new URL('http://[::1]').hostname`
    // devolve '[::1]' (com colchetes) e o servidor compara com '::1', então a origem IPv6 de
    // loopback é recusada. `test.failing` passa enquanto o defeito existir e FALHA quando for
    // corrigido — nesse momento, troque por um `test` normal.
    test.failing('DEFEITO CONHECIDO: aceita a origem local IPv6 http://[::1]:5500', async () => {
      const resposta = await api.get('/api/saude', { origem: 'http://[::1]:5500' })
      expect(resposta.status).toBe(200)
    })

    test.each([
      'https://evil.example',
      'http://localhost.evil.example',
      'http://127.0.0.1.evil.example',
      'null',
    ])('recusa a origem externa %s com 403', async (origem) => {
      const resposta = await api.get('/api/saude', { origem })
      expect(resposta.status).toBe(403)
      expect(resposta.body.erro).toMatch(/páginas locais/)
      expect(resposta.headers['access-control-allow-origin']).toBeUndefined()
    })

    test('requisição sem Origin (curl, navegação direta) é aceita para leitura', async () => {
      expect((await api.get('/api/saude', { origem: null })).status).toBe(200)
    })

    test.each([
      ['POST', '/api/agendamentos'],
      ['POST', '/api/auth/sair'],
      ['PATCH', '/api/admin/solicitacoes-profissionais/qualquer'],
      ['DELETE', '/api/medico/agendamentos/qualquer'],
    ])('%s %s exige uma origem permitida (proteção contra CSRF)', async (metodo, caminho) => {
      const chamar = (opcoes) => api[metodo.toLowerCase()](caminho, {}, opcoes)

      const semOrigem = await chamar({ origem: null })
      expect(semOrigem.status).toBe(403)
      expect(semOrigem.body.erro).toBe('Origem não permitida para esta operação.')

      const externa = await chamar({ origem: 'https://evil.example' })
      expect(externa.status).toBe(403)
    })
  })

  describe('robustez de entrada', () => {
    test('corpo maior que 10 kB é recusado com 413', async () => {
      const corpo = { nome: 'x'.repeat(20 * 1024) }
      const resposta = await api.post('/api/agendamentos', corpo)
      expect(resposta.status).toBe(413)
    })

    test('JSON malformado devolve 400 e não derruba o servidor', async () => {
      const resposta = await api.post('/api/agendamentos', '{"profissionalId": ').type('json')
      expect(resposta.status).toBe(400)
      expect((await api.get('/api/saude')).status).toBe(200)
    })

    test('rota inexistente devolve 404', async () => {
      expect((await api.get('/api/rota-que-nao-existe')).status).toBe(404)
    })
  })

  describe('arquivos estáticos', () => {
    test('serve a página inicial, estilos e scripts', async () => {
      const pagina = await api.get('/')
      expect(pagina.status).toBe(200)
      expect(pagina.headers['content-type']).toMatch(/text\/html/)
      expect(pagina.text).toMatch(/BemViver/)

      expect((await api.get('/estilos/styles.css')).headers['content-type']).toMatch(/text\/css/)
      expect((await api.get('/scripts/app.js')).headers['content-type']).toMatch(/javascript/)
      expect((await api.get('/paginas/acesso.html')).status).toBe(200)
    })

    test.each([
      '/dados/db.json',
      '/dados/municipios.json',
      '/servidor/server.js',
      '/package.json',
      '/.env',
      '/scripts/%2e%2e/dados/db.json',
      '/estilos/..%2fdados%2fdb.json',
      '/%2e%2e/servidor/server.js',
    ])('não expõe arquivos internos (%s)', async (caminho) => {
      const resposta = await api.get(caminho)
      expect([400, 403, 404]).toContain(resposta.status)
      expect(resposta.text).not.toMatch(/senhaHash|tokenHash/)
    })
  })

  describe('carga leve (concorrência de leitura)', () => {
    test('200 leituras simultâneas de profissionais retornam 200 e o mesmo conteúdo', async () => {
      const referencia = (await api.get('/api/profissionais')).body
      const lote = Array.from({ length: 200 }, () => api.get('/api/profissionais'))
      const respostas = await Promise.all(lote)

      expect(respostas.every((resposta) => resposta.status === 200)).toBe(true)
      expect(respostas.every((resposta) => JSON.stringify(resposta.body) === JSON.stringify(referencia))).toBe(true)
      expect((await api.get('/api/saude')).status).toBe(200) // continua saudável depois do pico
    })
  })

  test('a origem pública configurada no Render só vale quando RENDER_EXTERNAL_URL está definida', async () => {
    const publica = 'https://bemviver-prova.onrender.com'
    expect((await api.get('/api/saude', { origem: publica })).status).toBe(403)

    const emProducao = await iniciarServidor({ env: { RENDER_EXTERNAL_URL: publica } })
    try {
      expect((await emProducao.api.get('/api/saude', { origem: publica })).status).toBe(200)
      expect((await emProducao.api.get('/api/saude', { origem: 'https://outro.onrender.com' })).status).toBe(403)
    } finally {
      await emProducao.parar()
    }
    expect(ORIGEM_LOCAL).toBeDefined()
  })
})
