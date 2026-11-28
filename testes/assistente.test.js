/**
 * Assistente de saúde (POST /api/assistente) — servidor REAL + um "Gemini falso" local.
 *
 * Nenhum teste fala com a internet: o servidor recebe GEMINI_API_URL apontando para um servidor
 * HTTP criado aqui, que registra o que o servidor enviou e responde o que cada teste mandar.
 * Isso permite verificar: regras de segurança (triagem, redação de dados pessoais, filtro de
 * especialidades), tratamento de erros do provedor, reserva de modelo e limite de uso.
 */
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { ORIGEM_LOCAL, RAIZ, iniciarServidor } = require('./ajudantes/servidor-de-teste')

const CHAVE = 'chave-de-teste-123'

/** Resposta no formato real da API do Gemini, com o JSON estruturado dentro de `text`. */
const respostaGemini = (objeto, extra = {}) => ({
  candidates: [{ content: { parts: [{ text: typeof objeto === 'string' ? objeto : JSON.stringify(objeto) }] }, finishReason: 'STOP' }],
  ...extra,
})

function criarGeminiFalso() {
  const chamadas = []
  let comportamento = () => ({ status: 500, corpo: {} })
  const servidor = http.createServer((requisicao, resposta) => {
    let texto = ''
    requisicao.on('data', (parte) => { texto += parte })
    requisicao.on('end', () => {
      const chamada = {
        caminho: requisicao.url,
        metodo: requisicao.method,
        cabecalhos: requisicao.headers,
        corpo: texto ? JSON.parse(texto) : null,
      }
      chamadas.push(chamada)
      const { status, corpo } = comportamento(chamada, chamadas.length)
      resposta.writeHead(status, { 'Content-Type': 'application/json' })
      resposta.end(JSON.stringify(corpo))
    })
  })
  return {
    chamadas,
    definir: (funcao) => { comportamento = funcao },
    limpar: () => { chamadas.length = 0 },
    iniciar: () => new Promise((resolver) => servidor.listen(0, '127.0.0.1', () => resolver(`http://127.0.0.1:${servidor.address().port}`))),
    parar: () => new Promise((resolver) => servidor.close(resolver)),
  }
}

const perguntar = (api, corpo, opcoes) => api.post('/api/assistente', corpo, opcoes)

describe('assistente de saúde', () => {
  describe('sem GEMINI_API_KEY configurada', () => {
    let servidor
    beforeAll(async () => { servidor = await iniciarServidor({ env: { ASSISTENTE_LIMITE: '1000' } }) })
    afterAll(() => servidor.parar())

    test('pergunta comum recebe 503 com mensagem amigável (sem detalhes técnicos)', async () => {
      const resposta = await perguntar(servidor.api, { mensagem: 'Para que serve a losartana?' })
      expect(resposta.status).toBe(503)
      expect(resposta.body.erro).toMatch(/ainda não foi configurado/i)
      expect(JSON.stringify(resposta.body)).not.toMatch(/GEMINI|chave/i)
    })

    test('emergência é atendida mesmo sem chave (triagem local, sem IA)', async () => {
      const resposta = await perguntar(servidor.api, { mensagem: 'estou com dor no peito' })
      expect(resposta.status).toBe(200)
      expect(resposta.body).toMatchObject({ urgencia: 'emergencia', origem: 'triagem-local', especialidades: [] })
      expect(resposta.body.resposta).toMatch(/192/)
    })

    test.each([
      ['corpo ausente', undefined],
      ['mensagem ausente', {}],
      ['mensagem não textual', { mensagem: 42 }],
      ['mensagem só com espaços', { mensagem: '   ' }],
      ['mensagem acima de 500 caracteres', { mensagem: 'a'.repeat(501) }],
      ['histórico que não é lista', { mensagem: 'oi', historico: 'x' }],
      ['histórico com mais de 6 itens', { mensagem: 'oi', historico: Array.from({ length: 7 }, () => ({ papel: 'usuario', texto: 'a' })) }],
      ['histórico com papel inválido', { mensagem: 'oi', historico: [{ papel: 'sistema', texto: 'a' }] }],
      ['histórico com texto longo demais', { mensagem: 'oi', historico: [{ papel: 'usuario', texto: 'a'.repeat(601) }] }],
    ])('rejeita com 400: %s', async (_nome, corpo) => {
      const resposta = await perguntar(servidor.api, corpo)
      expect(resposta.status).toBe(400)
      expect(typeof resposta.body.erro).toBe('string')
    })

    test('origem não permitida é bloqueada antes de chegar ao assistente', async () => {
      const resposta = await perguntar(servidor.api, { mensagem: 'oi' }, { origem: 'https://site-malicioso.example' })
      expect(resposta.status).toBe(403)
    })

    test('a rota nunca é cacheada', async () => {
      const resposta = await perguntar(servidor.api, { mensagem: 'estou com dor no peito' })
      expect(resposta.headers['cache-control']).toBe('no-store')
    })
  })

  describe('triagem de emergência (local, não chama o Gemini)', () => {
    let servidor
    let gemini
    beforeAll(async () => {
      gemini = criarGeminiFalso()
      gemini.definir(() => ({ status: 200, corpo: respostaGemini({ resposta: 'não deveria ser chamado', especialidades: [], urgencia: 'nenhuma' }) }))
      const url = await gemini.iniciar()
      servidor = await iniciarServidor({ env: { GEMINI_API_KEY: CHAVE, GEMINI_API_URL: url, ASSISTENTE_LIMITE: '1000' } })
    })
    afterAll(async () => { await servidor.parar(); await gemini.parar() })

    test.each([
      'Estou com dor no peito há uma hora',
      'sinto aperto no peito e falta de ar',
      'meu pai desmaiou agora',
      'minha filha está tendo uma convulsão',
      'minha boca ficou torta e a fala enrolada',
      'tem muito sangramento intenso, não para',
      'tomei muito remédio de uma vez',
      'acho que foi uma overdose',
      'minha língua está inchada e a garganta fechando',
    ])('emergência: "%s"', async (mensagem) => {
      const resposta = await perguntar(servidor.api, { mensagem })
      expect(resposta.status).toBe(200)
      expect(resposta.body.origem).toBe('triagem-local')
      expect(resposta.body.urgencia).toBe('emergencia')
      expect(resposta.body.resposta).toMatch(/192/)
      expect(resposta.body.resposta).toMatch(/SAMU/)
    })

    test.each([
      'quero me matar',
      'estou pensando em suicídio',
      'não quero mais viver',
    ])('crise emocional: "%s" → CVV 188 e SAMU 192', async (mensagem) => {
      const resposta = await perguntar(servidor.api, { mensagem })
      expect(resposta.status).toBe(200)
      expect(resposta.body.origem).toBe('triagem-local')
      expect(resposta.body.resposta).toMatch(/188/)
      expect(resposta.body.resposta).toMatch(/192/)
    })

    test.each([
      'Para que serve a losartana?',
      'tomei muito café ontem',
      'quero matar o tempo',
      'dor nas costas ao acordar',
    ])('pergunta comum NÃO é tratada como emergência: "%s"', async (mensagem) => {
      gemini.limpar()
      const resposta = await perguntar(servidor.api, { mensagem })
      expect(resposta.status).toBe(200)
      expect(resposta.body.origem).toBe('gemini')
      expect(gemini.chamadas).toHaveLength(1)
    })

    test('nenhuma chamada ao Gemini é feita quando há emergência', async () => {
      gemini.limpar()
      await perguntar(servidor.api, { mensagem: 'estou com dor no peito' })
      await perguntar(servidor.api, { mensagem: 'quero me matar' })
      expect(gemini.chamadas).toHaveLength(0)
    })
  })

  describe('com Gemini (simulado)', () => {
    let servidor
    let gemini
    beforeAll(async () => {
      gemini = criarGeminiFalso()
      const url = await gemini.iniciar()
      servidor = await iniciarServidor({ env: { GEMINI_API_KEY: CHAVE, GEMINI_API_URL: url, ASSISTENTE_LIMITE: '1000' } })
    })
    afterAll(async () => { await servidor.parar(); await gemini.parar() })
    beforeEach(() => {
      gemini.limpar()
      gemini.definir(() => ({
        status: 200,
        corpo: respostaGemini({ resposta: 'Resposta de teste.', especialidades: [], urgencia: 'nenhuma' }),
      }))
    })

    test('caminho feliz: devolve resposta, urgência e o aviso fixo do servidor', async () => {
      gemini.definir(() => ({
        status: 200,
        corpo: respostaGemini({ resposta: 'A losartana é usada para pressão alta.\n\n- Siga a orientação do seu médico.', especialidades: ['Clínica geral'], urgencia: 'rotina' }),
      }))
      const resposta = await perguntar(servidor.api, { mensagem: 'Para que serve a losartana?' })
      expect(resposta.status).toBe(200)
      expect(resposta.body).toEqual({
        resposta: 'A losartana é usada para pressão alta.\n\n- Siga a orientação do seu médico.',
        especialidades: ['Clínica geral'],
        urgencia: 'rotina',
        origem: 'gemini',
        aviso: expect.stringMatching(/não substitui consulta.*sem orientação profissional/s),
      })
    })

    test('envia ao Gemini: modelo padrão, chave no cabeçalho (não na URL/corpo), saída JSON e instrução de segurança', async () => {
      await perguntar(servidor.api, { mensagem: 'Estou com manchas na pele' })
      expect(gemini.chamadas).toHaveLength(1)
      const [chamada] = gemini.chamadas
      expect(chamada.metodo).toBe('POST')
      expect(chamada.caminho).toBe('/models/gemini-3.5-flash-lite:generateContent')
      expect(chamada.cabecalhos['x-goog-api-key']).toBe(CHAVE)
      expect(chamada.caminho).not.toContain(CHAVE)
      expect(JSON.stringify(chamada.corpo)).not.toContain(CHAVE)

      const { systemInstruction, contents, generationConfig } = chamada.corpo
      expect(generationConfig.responseMimeType).toBe('application/json')
      expect(generationConfig.responseSchema.required).toEqual(['resposta', 'especialidades', 'urgencia'])
      expect(contents).toEqual([{ role: 'user', parts: [{ text: 'Estou com manchas na pele' }] }])

      const instrucao = systemInstruction.parts[0].text
      expect(instrucao).toMatch(/Nunca recomendar, sugerir, escolher ou comparar medicamentos/)
      expect(instrucao).toMatch(/Nunca informar dose/)
      expect(instrucao).toMatch(/mesmo que a pessoa insista/)
      // o catálogo REAL do banco entra na instrução, para o modelo só sugerir o que existe
      expect(instrucao).toContain('Clínica geral; Dermatologia; Pediatria')
    })

    test('remove CPF, e-mail e telefone antes de enviar ao Google', async () => {
      await perguntar(servidor.api, {
        mensagem: 'Meu CPF é 123.456.789-09, e-mail ana@exemplo.com, tel (83) 99999-1234. Para que serve a losartana?',
      })
      const enviado = gemini.chamadas[0].corpo.contents.at(-1).parts[0].text
      expect(enviado).toContain('[CPF removido]')
      expect(enviado).toContain('[e-mail removido]')
      expect(enviado).toContain('[telefone removido]')
      expect(enviado).toContain('Para que serve a losartana?')
      expect(enviado).not.toMatch(/123\.456\.789-09|ana@exemplo\.com|99999-1234/)
    })

    test('histórico vira "user"/"model", termina na pergunta nova e também tem dados pessoais removidos', async () => {
      await perguntar(servidor.api, {
        mensagem: 'E os efeitos colaterais?',
        historico: [
          { papel: 'usuario', texto: 'meu email é eu@teste.com. Para que serve a losartana?' },
          { papel: 'assistente', texto: 'Serve para pressão alta.' },
        ],
      })
      const { contents } = gemini.chamadas[0].corpo
      expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user'])
      expect(contents[0].parts[0].text).toContain('[e-mail removido]')
      expect(contents[0].parts[0].text).not.toContain('eu@teste.com')
      expect(contents[2].parts[0].text).toBe('E os efeitos colaterais?')
    })

    test('histórico que começa com fala do assistente é descartado até a primeira fala do usuário', async () => {
      await perguntar(servidor.api, { mensagem: 'oi', historico: [{ papel: 'assistente', texto: 'Olá!' }] })
      expect(gemini.chamadas[0].corpo.contents).toEqual([{ role: 'user', parts: [{ text: 'oi' }] }])
    })

    test('especialidades sugeridas são filtradas pelo catálogo (inventadas somem; nomes saem canônicos e sem repetição)', async () => {
      gemini.definir(() => ({
        status: 200,
        corpo: respostaGemini({
          resposta: 'Procure um especialista.',
          especialidades: ['dermatologia', 'Cardiologia Quântica', 'Dermatologia', 'PEDIATRIA', 'Clínica geral'],
          urgencia: 'consulta_breve',
        }),
      }))
      const resposta = await perguntar(servidor.api, { mensagem: 'manchas na pele em criança' })
      expect(resposta.body.especialidades).toEqual(['Dermatologia', 'Pediatria', 'Clínica geral'])
    })

    test('urgência inválida vira "nenhuma"; "emergencia" sem telefone ganha lembrete do 192', async () => {
      gemini.definir(() => ({ status: 200, corpo: respostaGemini({ resposta: 'Tudo certo.', especialidades: [], urgencia: 'ultra-grave' }) }))
      expect((await perguntar(servidor.api, { mensagem: 'oi' })).body.urgencia).toBe('nenhuma')

      gemini.definir(() => ({ status: 200, corpo: respostaGemini({ resposta: 'Procure atendimento imediato.', especialidades: [], urgencia: 'emergencia' }) }))
      const grave = await perguntar(servidor.api, { mensagem: 'me sinto muito mal' })
      expect(grave.body.urgencia).toBe('emergencia')
      expect(grave.body.resposta).toMatch(/192/)
    })

    test('resposta fora do formato JSON ainda é entregue como texto, sem especialidades', async () => {
      gemini.definir(() => ({ status: 200, corpo: respostaGemini('Texto solto, sem JSON.') }))
      const resposta = await perguntar(servidor.api, { mensagem: 'oi' })
      expect(resposta.status).toBe(200)
      expect(resposta.body).toMatchObject({ resposta: 'Texto solto, sem JSON.', especialidades: [], urgencia: 'nenhuma' })
    })

    test('JSON dentro de cerca ```json é aceito', async () => {
      const json = JSON.stringify({ resposta: 'Em cerca.', especialidades: ['Pediatria'], urgencia: 'rotina' })
      gemini.definir(() => ({ status: 200, corpo: respostaGemini('```json\n' + json + '\n```') }))
      const resposta = await perguntar(servidor.api, { mensagem: 'oi' })
      expect(resposta.body).toMatchObject({ resposta: 'Em cerca.', especialidades: ['Pediatria'] })
    })

    test('conteúdo bloqueado pelo provedor vira resposta segura (200), sem repassar detalhes', async () => {
      gemini.definir(() => ({ status: 200, corpo: { promptFeedback: { blockReason: 'SAFETY' }, candidates: [] } }))
      const resposta = await perguntar(servidor.api, { mensagem: 'oi' })
      expect(resposta.status).toBe(200)
      expect(resposta.body).toMatchObject({ origem: 'bloqueado', especialidades: [] })
      expect(resposta.body.resposta).toMatch(/médico ou farmacêutico/)
    })

    test('partes de "pensamento" do modelo nunca chegam ao usuário', async () => {
      gemini.definir(() => ({
        status: 200,
        corpo: {
          candidates: [{
            content: {
              parts: [
                { text: 'raciocínio interno confidencial', thought: true },
                { text: JSON.stringify({ resposta: 'Resposta final.', especialidades: [], urgencia: 'nenhuma' }) },
              ],
            },
            finishReason: 'STOP',
          }],
        },
      }))
      const resposta = await perguntar(servidor.api, { mensagem: 'oi' })
      expect(resposta.body.resposta).toBe('Resposta final.')
      expect(JSON.stringify(resposta.body)).not.toContain('confidencial')
    })

    test('cota gratuita esgotada no Gemini (429) vira 429 amigável', async () => {
      gemini.definir(() => ({ status: 429, corpo: { error: { status: 'RESOURCE_EXHAUSTED', message: 'quota' } } }))
      const resposta = await perguntar(servidor.api, { mensagem: 'oi' })
      expect(resposta.status).toBe(429)
      expect(resposta.body.erro).toMatch(/limite gratuito/i)
    })

    test('instabilidade do Gemini (5xx) vira 502 amigável', async () => {
      gemini.definir(() => ({ status: 503, corpo: { error: { status: 'UNAVAILABLE' } } }))
      const resposta = await perguntar(servidor.api, { mensagem: 'oi' })
      expect(resposta.status).toBe(502)
      expect(resposta.body.erro).toMatch(/instável/i)
    })

    test('erro de credencial (403) não vaza detalhes do provedor, a chave nem o texto da pergunta — nem na resposta, nem no log', async () => {
      gemini.definir(() => ({ status: 403, corpo: { error: { status: 'PERMISSION_DENIED', message: `API key ${CHAVE} inválida` } } }))
      const pergunta = 'pergunta-secreta-xyz sobre meu tratamento'
      const resposta = await perguntar(servidor.api, { mensagem: pergunta })
      expect(resposta.status).toBe(502)
      expect(JSON.stringify(resposta.body)).not.toContain(CHAVE)
      expect(JSON.stringify(resposta.body)).not.toMatch(/PERMISSION_DENIED/)
      expect(servidor.saida()).toMatch(/Assistente de saúde indisponível: HTTP 403/)
      expect(servidor.saida()).not.toContain('pergunta-secreta-xyz')
      expect(servidor.saida()).not.toContain(CHAVE)
    })
  })

  describe('modelo de reserva', () => {
    let servidor
    let gemini
    beforeAll(async () => {
      gemini = criarGeminiFalso()
      const url = await gemini.iniciar()
      servidor = await iniciarServidor({
        env: { GEMINI_API_KEY: CHAVE, GEMINI_API_URL: url, GEMINI_MODEL: 'modelo-principal', GEMINI_MODEL_RESERVA: 'modelo-reserva', ASSISTENTE_LIMITE: '1000' },
      })
    })
    afterAll(async () => { await servidor.parar(); await gemini.parar() })
    beforeEach(() => gemini.limpar())

    test('se o principal estoura a cota (429), tenta o de reserva e responde normalmente', async () => {
      gemini.definir((chamada) => (chamada.caminho.includes('modelo-principal')
        ? { status: 429, corpo: {} }
        : { status: 200, corpo: respostaGemini({ resposta: 'Vinda da reserva.', especialidades: [], urgencia: 'nenhuma' }) }))
      const resposta = await perguntar(servidor.api, { mensagem: 'oi' })
      expect(resposta.status).toBe(200)
      expect(resposta.body.resposta).toBe('Vinda da reserva.')
      expect(gemini.chamadas.map((c) => c.caminho)).toEqual([
        '/models/modelo-principal:generateContent',
        '/models/modelo-reserva:generateContent',
      ])
    })

    test('se os dois falham, devolve o erro do último', async () => {
      gemini.definir(() => ({ status: 429, corpo: {} }))
      const resposta = await perguntar(servidor.api, { mensagem: 'oi' })
      expect(resposta.status).toBe(429)
      expect(gemini.chamadas).toHaveLength(2)
    })

    test('erro de entrada (400 do próprio servidor) não gasta cota de nenhum modelo', async () => {
      await perguntar(servidor.api, { mensagem: '' })
      expect(gemini.chamadas).toHaveLength(0)
    })
  })

  describe('limite de uso por endereço', () => {
    test('após o limite configurado, responde 429 em português', async () => {
      const servidor = await iniciarServidor({ env: { ASSISTENTE_LIMITE: '3' } })
      try {
        for (let i = 0; i < 3; i += 1) {
          expect((await perguntar(servidor.api, { mensagem: 'estou com dor no peito' })).status).toBe(200)
        }
        const bloqueada = await perguntar(servidor.api, { mensagem: 'estou com dor no peito' })
        expect(bloqueada.status).toBe(429)
        expect(bloqueada.body.erro).toMatch(/Muitas perguntas/)
      } finally {
        await servidor.parar()
      }
    })
  })

  describe('segurança do código entregue ao navegador', () => {
    const ler = (...partes) => fs.readFileSync(path.join(RAIZ, ...partes), 'utf8')

    test('a chave do Gemini e o endereço do provedor nunca aparecem em scripts/ nem em paginas/', () => {
      for (const pasta of ['scripts', 'paginas']) {
        for (const arquivo of fs.readdirSync(path.join(RAIZ, pasta))) {
          const conteudo = ler(pasta, arquivo)
          expect({ arquivo, vazou: /GEMINI_API_KEY|generativelanguage\.googleapis\.com|x-goog-api-key/i.test(conteudo) })
            .toEqual({ arquivo, vazou: false })
        }
      }
    })

    test('a página inicial avisa sobre privacidade (Google Gemini), maioridade, emergência e que não receita remédio', () => {
      const html = ler('paginas', 'index.html')
      const aviso = html.match(/<p class="assistente-aviso">([\s\S]*?)<\/p>/)?.[1] || ''
      expect(aviso).toMatch(/18 anos/)
      expect(aviso).toMatch(/não indico remédios nem doses/i)
      expect(aviso).toMatch(/dados pessoais/i)
      expect(aviso).toMatch(/Google Gemini/)
      expect(aviso).toMatch(/192/)
    })

    test('o assistente só é carregado na página inicial', () => {
      for (const pagina of fs.readdirSync(path.join(RAIZ, 'paginas')).filter((a) => a.endsWith('.html'))) {
        const carrega = /scripts\/assistente\.js/.test(ler('paginas', pagina))
        expect({ pagina, carrega }).toEqual({ pagina, carrega: pagina === 'index.html' })
      }
    })

    test('a chave não é versionada: .env.example traz GEMINI_API_KEY vazia e render.yaml não a define com valor', () => {
      expect(ler('.env.example')).toMatch(/^GEMINI_API_KEY=$/m)
      expect(ler('render.yaml')).toMatch(/key: GEMINI_API_KEY\s+sync: false/)
    })

    test('ORIGEM_LOCAL usada nos testes é permitida (sanidade do helper)', () => {
      expect(ORIGEM_LOCAL).toMatch(/^http:\/\/localhost/)
    })
  })
})
