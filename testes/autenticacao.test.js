/**
 * Autenticação, sessões e solicitação de cadastro profissional (servidor REAL).
 *
 * Observação sobre a organização: o servidor limita /api/auth/entrar a 10 requisições
 * por 15 min e /api/auth/solicitacoes-profissionais a 5 por hora (por IP, em memória).
 * Cada grupo abaixo usa uma instância própria do servidor e respeita esses limites;
 * o próprio limitador é testado em instâncias dedicadas.
 */
const bcrypt = require('bcryptjs')
const { SENHA_PADRAO, TOKENS, criarBancoDeTeste, hashToken, iniciarServidor } = require('./ajudantes/servidor-de-teste')

const cookieDe = (resposta) => (resposta.headers['set-cookie'] || [])[0] || ''
const tokenDe = (resposta) => cookieDe(resposta).match(/^bv_sessao=([0-9a-f]{64});/)?.[1]

describe('Login e sessão — fluxos de sucesso', () => {
  let servidor
  beforeAll(async () => { servidor = await iniciarServidor() })
  afterAll(() => servidor.parar())

  test('login válido devolve o usuário público e um cookie de sessão seguro', async () => {
    const resposta = await servidor.api.post('/api/auth/entrar', { email: 'medico1@teste.local', senha: SENHA_PADRAO })

    expect(resposta.status).toBe(200)
    expect(resposta.body.usuario).toEqual({
      id: 'u-medico1',
      nome: 'Conta u-medico1',
      email: 'medico1@teste.local',
      papel: 'profissional',
      profissionalId: 'prof-t-001',
    })
    expect(JSON.stringify(resposta.body)).not.toMatch(/senhaHash|\$2[aby]\$/)

    const cookie = cookieDe(resposta)
    expect(tokenDe(resposta)).toBeDefined()
    expect(cookie).toMatch(/HttpOnly/)
    expect(cookie).toMatch(/SameSite=Lax/)
    expect(cookie).toMatch(/Path=\//)
    expect(cookie).toMatch(/Max-Age=28800/) // 8 horas
    expect(cookie).not.toMatch(/Secure/) // ambiente de teste (HTTP)
  })

  test('o token nunca é gravado em texto puro: o banco guarda apenas o hash SHA-256', async () => {
    const resposta = await servidor.api.post('/api/auth/entrar', { email: 'medico2@teste.local', senha: SENHA_PADRAO })
    const token = tokenDe(resposta)

    const texto = await servidor.textoDoBanco()
    expect(texto).not.toContain(token)
    const banco = JSON.parse(texto)
    const sessao = banco.sessoes.find((item) => item.tokenHash === hashToken(token))
    expect(sessao).toMatchObject({ usuarioId: 'u-medico2' })
    expect(new Date(sessao.expiraEm) - new Date(sessao.criadoEm)).toBe(8 * 60 * 60 * 1000)
  })

  test('e-mail é normalizado (espaços e maiúsculas) e o administrador também entra', async () => {
    const resposta = await servidor.api.post('/api/auth/entrar', { email: '  ADMIN@Teste.Local ', senha: SENHA_PADRAO })
    expect(resposta.status).toBe(200)
    expect(resposta.body.usuario).toMatchObject({ papel: 'administrador', profissionalId: null })
  })

  test('GET /api/auth/sessao identifica a sessão válida e trata ausência/lixo como anônimo', async () => {
    const valida = await servidor.api.get('/api/auth/sessao', { token: TOKENS.medico1 })
    expect(valida.body.usuario).toMatchObject({ id: 'u-medico1', papel: 'profissional' })

    expect((await servidor.api.get('/api/auth/sessao')).body).toEqual({ usuario: null })
    expect((await servidor.api.get('/api/auth/sessao', { token: 'f'.repeat(64) })).body).toEqual({ usuario: null })
    expect((await servidor.api.get('/api/auth/sessao', { cookie: 'bv_sessao=' })).body).toEqual({ usuario: null })
    expect((await servidor.api.get('/api/auth/sessao', { cookie: 'outro=1; bv_sessao_falso=abc' })).body).toEqual({ usuario: null })
  })

  test('logout invalida a sessão no servidor (não apenas no navegador) e limpa o cookie', async () => {
    const entrada = await servidor.api.post('/api/auth/entrar', { email: 'medico1@teste.local', senha: SENHA_PADRAO })
    const token = tokenDe(entrada)
    expect((await servidor.api.get('/api/medico/perfil', { token })).status).toBe(200)

    const saida = await servidor.api.post('/api/auth/sair', {}, { token })
    expect(saida.status).toBe(200)
    expect(saida.body).toEqual({ encerrada: true })
    expect(cookieDe(saida)).toMatch(/^bv_sessao=;/)
    expect(cookieDe(saida)).toMatch(/Max-Age=0/)

    expect((await servidor.api.get('/api/auth/sessao', { token })).body).toEqual({ usuario: null })
    expect((await servidor.api.get('/api/medico/perfil', { token })).status).toBe(401)
    const banco = await servidor.lerBanco()
    expect(banco.sessoes.some((sessao) => sessao.tokenHash === hashToken(token))).toBe(false)
  })

  test('logout sem sessão não falha (idempotente)', async () => {
    const resposta = await servidor.api.post('/api/auth/sair', {})
    expect(resposta.status).toBe(200)
    expect(resposta.body).toEqual({ encerrada: true })
  })

  test('sessão expirada é recusada e removida no próximo login', async () => {
    await servidor.alterarBanco((banco) => {
      banco.sessoes.find((sessao) => sessao.id === 's-medico2').expiraEm = new Date(Date.now() - 1000).toISOString()
    })
    expect((await servidor.api.get('/api/auth/sessao', { token: TOKENS.medico2 })).body).toEqual({ usuario: null })
    expect((await servidor.api.get('/api/medico/perfil', { token: TOKENS.medico2 })).status).toBe(401)

    await servidor.api.post('/api/auth/entrar', { email: 'medico1@teste.local', senha: SENHA_PADRAO })
    const banco = await servidor.lerBanco()
    expect(banco.sessoes.some((sessao) => sessao.id === 's-medico2')).toBe(false)
  })
})

describe('Sessão — revogação por mudança de status da conta', () => {
  let servidor
  beforeAll(async () => { servidor = await iniciarServidor() })
  afterAll(() => servidor.parar())

  test('profissional que deixa de estar aprovado perde o acesso imediatamente', async () => {
    expect((await servidor.api.get('/api/medico/perfil', { token: TOKENS.medico1 })).status).toBe(200)

    await servidor.alterarBanco((banco) => {
      banco.usuarios.find((usuario) => usuario.id === 'u-medico1').status = 'inativo'
    })

    expect((await servidor.api.get('/api/medico/perfil', { token: TOKENS.medico1 })).status).toBe(401)
    expect((await servidor.api.get('/api/auth/sessao', { token: TOKENS.medico1 })).body).toEqual({ usuario: null })
  })

  test('administrador inativo perde o acesso ao painel', async () => {
    expect((await servidor.api.get('/api/admin/painel', { token: TOKENS.admin })).status).toBe(200)
    await servidor.alterarBanco((banco) => {
      banco.usuarios.find((usuario) => usuario.id === 'u-admin').status = 'inativo'
    })
    expect((await servidor.api.get('/api/admin/painel', { token: TOKENS.admin })).status).toBe(401)
  })

  test('sessão cujo usuário foi removido do banco é recusada', async () => {
    await servidor.alterarBanco((banco) => {
      banco.usuarios = banco.usuarios.filter((usuario) => usuario.id !== 'u-medico2')
    })
    expect((await servidor.api.get('/api/medico/perfil', { token: TOKENS.medico2 })).status).toBe(401)
  })
})

describe('Login — credenciais e status da conta', () => {
  let servidor
  beforeAll(async () => { servidor = await iniciarServidor() })
  afterAll(() => servidor.parar())

  test('senha errada e e-mail inexistente recebem a mesma resposta (sem enumerar contas)', async () => {
    const senhaErrada = await servidor.api.post('/api/auth/entrar', { email: 'medico1@teste.local', senha: 'errada-errada' })
    const semConta = await servidor.api.post('/api/auth/entrar', { email: 'ninguem@teste.local', senha: SENHA_PADRAO })

    expect(senhaErrada.status).toBe(401)
    expect(semConta.status).toBe(401)
    expect(senhaErrada.body).toEqual(semConta.body)
    expect(senhaErrada.body.erro).toBe('E-mail ou senha incorretos.')
    expect(cookieDe(senhaErrada)).toBe('')
    expect(cookieDe(semConta)).toBe('')
  })

  test('profissional com solicitação pendente não entra e recebe a orientação correta', async () => {
    const resposta = await servidor.api.post('/api/auth/entrar', { email: 'sol-a@teste.local', senha: SENHA_PADRAO })
    expect(resposta.status).toBe(403)
    expect(resposta.body.erro).toMatch(/em análise/)
    expect(cookieDe(resposta)).toBe('')
  })

  test.each(['rejeitado@teste.local', 'inativo@teste.local'])('conta %s não entra', async (email) => {
    const resposta = await servidor.api.post('/api/auth/entrar', { email, senha: SENHA_PADRAO })
    expect(resposta.status).toBe(403)
    expect(resposta.body.erro).toMatch(/não está autorizada/)
    expect(cookieDe(resposta)).toBe('')
  })

  test('status incorreto só é revelado depois da senha correta (conta pendente + senha errada = 401)', async () => {
    const resposta = await servidor.api.post('/api/auth/entrar', { email: 'sol-a@teste.local', senha: 'senha-errada-1' })
    expect(resposta.status).toBe(401)
  })
})

describe('Login — validação de entrada', () => {
  let servidor
  beforeAll(async () => { servidor = await iniciarServidor() })
  afterAll(() => servidor.parar())

  test.each([
    ['corpo vazio', {}],
    ['e-mail sem arroba', { email: 'medico1.teste.local', senha: SENHA_PADRAO }],
    ['senha vazia', { email: 'medico1@teste.local', senha: '' }],
    ['senha com mais de 128 caracteres', { email: 'medico1@teste.local', senha: 'x'.repeat(129) }],
    ['e-mail com mais de 160 caracteres', { email: `${'a'.repeat(155)}@b.com`, senha: SENHA_PADRAO }],
    ['tipos inválidos (número)', { email: 12345, senha: 67890 }],
  ])('rejeita com 400: %s', async (_descricao, corpo) => {
    const resposta = await servidor.api.post('/api/auth/entrar', corpo)
    expect(resposta.status).toBe(400)
    expect(resposta.body.erro).toBe('Informe um e-mail e uma senha válidos.')
    expect(cookieDe(resposta)).toBe('')
  })

  test('nenhuma sessão foi criada pelas tentativas inválidas', async () => {
    const banco = await servidor.lerBanco()
    expect(banco.sessoes).toHaveLength(4) // apenas as quatro sessões do banco inicial
  })
})

describe('Login — limite de tentativas (força bruta)', () => {
  let servidor
  beforeAll(async () => { servidor = await iniciarServidor() })
  afterAll(() => servidor.parar())

  test('a 11ª tentativa em 15 min é bloqueada, mesmo com a senha correta', async () => {
    for (let tentativa = 1; tentativa <= 10; tentativa += 1) {
      const resposta = await servidor.api.post('/api/auth/entrar', { email: 'medico1@teste.local', senha: `errada-${tentativa}-x` })
      expect(resposta.status).toBe(401)
    }

    const bloqueada = await servidor.api.post('/api/auth/entrar', { email: 'medico1@teste.local', senha: SENHA_PADRAO })
    expect(bloqueada.status).toBe(429)
    expect(bloqueada.body.erro).toMatch(/Muitas tentativas/)
    expect(cookieDe(bloqueada)).toBe('')
    expect(bloqueada.headers['retry-after']).toBeDefined()
  })
})

// Este grupo faz exatamente 5 solicitações (o limite por hora do servidor).
describe('Solicitação de cadastro profissional — sucesso e duplicidades', () => {
  let servidor
  beforeAll(async () => { servidor = await iniciarServidor() })
  afterAll(() => servidor.parar())

  const corpoValido = (extra = {}) => ({
    nome: '  Dra. Ana Souza ',
    email: ' Ana.Souza@Exemplo.COM ',
    senha: 'Abcdefgh#123', // exatamente 12 caracteres (limite mínimo)
    especialidade: ' Cardiologia ',
    cidade: ' Salvador ',
    modalidades: ['Presencial', 'Teleconsulta', 'Presencial'],
    crm: 'CRM 12.3456',
    uf: 'ba',
    ...extra,
  })

  test('cria usuário e solicitação pendentes, normaliza os dados e guarda só o hash da senha', async () => {
    const antes = await servidor.lerBanco()
    const resposta = await servidor.api.post('/api/auth/solicitacoes-profissionais', corpoValido())

    expect(resposta.status).toBe(202)
    expect(resposta.body.solicitacao.status).toBe('pendente')
    expect(resposta.body.mensagem).toMatch(/três dias úteis/)
    expect(Object.keys(resposta.body.solicitacao).sort()).toEqual(['enviadaEm', 'prazoAnaliseEm', 'status'])

    // Prazo de análise: 3 dias úteis (sábado/domingo não contam) => cai em dia útil, 3 a 5 dias corridos depois.
    const { enviadaEm, prazoAnaliseEm } = resposta.body.solicitacao
    const diasCorridos = Math.round((new Date(prazoAnaliseEm) - new Date(enviadaEm)) / 86400000)
    expect(diasCorridos).toBeGreaterThanOrEqual(3)
    expect(diasCorridos).toBeLessThanOrEqual(5)
    expect([0, 6]).not.toContain(new Date(prazoAnaliseEm).getDay())

    const banco = await servidor.lerBanco()
    expect(banco.usuarios).toHaveLength(antes.usuarios.length + 1)
    const usuario = banco.usuarios.find((item) => item.email === 'ana.souza@exemplo.com')
    expect(usuario).toMatchObject({ nome: 'Dra. Ana Souza', papel: 'profissional', status: 'pendente', profissionalId: null })
    expect(usuario.senhaHash).toMatch(/^\$2[aby]\$12\$/)
    expect(bcrypt.compareSync('Abcdefgh#123', usuario.senhaHash)).toBe(true)
    expect(await servidor.textoDoBanco()).not.toContain('Abcdefgh#123')

    const solicitacao = banco.solicitacoesProfissionais.find((item) => item.usuarioId === usuario.id)
    expect(solicitacao).toMatchObject({
      nome: 'Dra. Ana Souza',
      especialidade: 'Cardiologia',
      cidade: 'Salvador',
      modalidades: ['Presencial', 'Teleconsulta'], // sem duplicatas
      crm: '123456', // apenas dígitos
      uf: 'BA',
      status: 'pendente',
    })
    expect(banco.profissionais).toHaveLength(antes.profissionais.length) // perfil só nasce na aprovação
  })

  test('e-mail já cadastrado (inclusive com outra caixa) é recusado com 409', async () => {
    const resposta = await servidor.api.post('/api/auth/solicitacoes-profissionais', corpoValido({
      email: 'MEDICO1@teste.local', crm: '888888', uf: 'RS',
    }))
    expect(resposta.status).toBe(409)
    expect(resposta.body.erro).toMatch(/e-mail/)
  })

  test('mesmo CRM/UF com formatação diferente é recusado com 409, mas o mesmo CRM em outra UF é aceito', async () => {
    const duplicada = await servidor.api.post('/api/auth/solicitacoes-profissionais', corpoValido({
      email: 'duplicada@exemplo.com', crm: '12-3456', uf: 'BA',
    }))
    expect(duplicada.status).toBe(409)
    expect(duplicada.body.erro).toMatch(/CRM/)

    const outraUf = await servidor.api.post('/api/auth/solicitacoes-profissionais', corpoValido({
      email: 'outra.uf@exemplo.com', crm: '123456', uf: 'SP',
    }))
    expect(outraUf.status).toBe(202)
  })

  test('CRM de solicitação rejeitada pode ser enviado novamente', async () => {
    const resposta = await servidor.api.post('/api/auth/solicitacoes-profissionais', corpoValido({
      email: 'segunda.chance@exemplo.com', crm: '444444', uf: 'SP',
    }))
    expect(resposta.status).toBe(202)
  })
})

describe('Solicitação de cadastro profissional — validação (campos principais)', () => {
  let servidor
  let usuariosAntes
  beforeAll(async () => {
    servidor = await iniciarServidor()
    usuariosAntes = (await servidor.lerBanco()).usuarios.length
  })
  afterAll(() => servidor.parar())

  const base = {
    nome: 'Dr. Carlos Lima', email: 'carlos@exemplo.com', senha: 'SenhaMuitoForte#1',
    especialidade: 'Ortopedia', cidade: 'Recife', modalidades: ['Presencial'], crm: '654321', uf: 'PE',
  }

  test.each([
    ['senha com 11 caracteres', { senha: 'Abcdefgh#12' }],
    ['UF inexistente', { uf: 'XX' }],
    ['modalidade desconhecida', { modalidades: ['Online'] }],
    ['e-mail inválido', { email: 'carlos-exemplo.com' }],
    ['CRM com menos de 4 dígitos', { crm: 'CRM 12' }],
  ])('rejeita com 400: %s', async (_descricao, alteracao) => {
    const resposta = await servidor.api.post('/api/auth/solicitacoes-profissionais', { ...base, ...alteracao })
    expect(resposta.status).toBe(400)
    expect(resposta.body.erro).toMatch(/senha \(mínimo de 12 caracteres\)/)
  })

  test('nada foi gravado pelas tentativas inválidas', async () => {
    expect((await servidor.lerBanco()).usuarios).toHaveLength(usuariosAntes)
  })
})

describe('Solicitação de cadastro profissional — validação (limites e tipos)', () => {
  let servidor
  beforeAll(async () => { servidor = await iniciarServidor() })
  afterAll(() => servidor.parar())

  const base = {
    nome: 'Dr. Carlos Lima', email: 'carlos@exemplo.com', senha: 'SenhaMuitoForte#1',
    especialidade: 'Ortopedia', cidade: 'Recife', modalidades: ['Presencial'], crm: '654321', uf: 'PE',
  }

  test.each([
    ['nome com 2 caracteres', { nome: 'Jo' }],
    ['lista de modalidades vazia', { modalidades: [] }],
    ['CRM com 11 dígitos', { crm: '12345678901' }],
    ['senha com mais de 128 caracteres', { senha: 'x'.repeat(129) }],
    ['campos com tipo errado', { nome: 123, cidade: ['Recife'], modalidades: 'Presencial' }],
  ])('rejeita com 400: %s', async (_descricao, alteracao) => {
    const resposta = await servidor.api.post('/api/auth/solicitacoes-profissionais', { ...base, ...alteracao })
    expect(resposta.status).toBe(400)
  })
})

describe('Solicitação de cadastro profissional — limite por hora', () => {
  let servidor
  beforeAll(async () => { servidor = await iniciarServidor() })
  afterAll(() => servidor.parar())

  test('a 6ª solicitação na mesma hora é bloqueada (mesmo as inválidas contam)', async () => {
    for (let tentativa = 1; tentativa <= 5; tentativa += 1) {
      expect((await servidor.api.post('/api/auth/solicitacoes-profissionais', {})).status).toBe(400)
    }
    const bloqueada = await servidor.api.post('/api/auth/solicitacoes-profissionais', {})
    expect(bloqueada.status).toBe(429)
    expect(bloqueada.body.erro).toMatch(/Muitas solicitações/)
  })
})

describe('Solicitação de cadastro profissional — concorrência', () => {
  let servidor
  beforeAll(async () => { servidor = await iniciarServidor() })
  afterAll(() => servidor.parar())

  const corpo = (extra) => ({
    nome: 'Dr. Corrida Dupla', email: 'corrida@exemplo.com', senha: 'SenhaDaCorrida#1',
    especialidade: 'Urologia', cidade: 'Belém', modalidades: ['Presencial'], crm: '101010', uf: 'PA', ...extra,
  })

  test('duas solicitações simultâneas com o MESMO e-mail: só uma é criada (a outra recebe 409)', async () => {
    const respostas = await Promise.all([
      servidor.api.post('/api/auth/solicitacoes-profissionais', corpo({ crm: '101010' })),
      servidor.api.post('/api/auth/solicitacoes-profissionais', corpo({ crm: '202020' })),
    ])
    expect(respostas.map((r) => r.status).sort()).toEqual([202, 409])
    const banco = await servidor.lerBanco()
    expect(banco.usuarios.filter((u) => u.email === 'corrida@exemplo.com')).toHaveLength(1)
  })

  test('duas solicitações simultâneas com o MESMO CRM/UF e e-mails diferentes: só uma é criada', async () => {
    const respostas = await Promise.all([
      servidor.api.post('/api/auth/solicitacoes-profissionais', corpo({ email: 'um@exemplo.com', crm: '303030' })),
      servidor.api.post('/api/auth/solicitacoes-profissionais', corpo({ email: 'dois@exemplo.com', crm: '303030' })),
    ])
    expect(respostas.map((r) => r.status).sort()).toEqual([202, 409])
    const banco = await servidor.lerBanco()
    expect(banco.solicitacoesProfissionais.filter((x) => x.crm === '303030' && x.uf === 'PA')).toHaveLength(1)
  })
})

describe('Fluxo completo: solicitar → aprovar → entrar', () => {
  test('o profissional só consegue entrar depois da aprovação do administrador', async () => {
    const servidor = await iniciarServidor({ banco: criarBancoDeTeste() })
    try {
      const corpo = {
        nome: 'Dr. Fluxo Completo', email: 'fluxo@exemplo.com', senha: 'SenhaDoFluxo#2026',
        especialidade: 'Neurologia', cidade: 'Curitiba', modalidades: ['Teleconsulta'], crm: '909090', uf: 'PR',
      }
      expect((await servidor.api.post('/api/auth/solicitacoes-profissionais', corpo)).status).toBe(202)

      const antes = await servidor.api.post('/api/auth/entrar', { email: corpo.email, senha: corpo.senha })
      expect(antes.status).toBe(403)

      const painel = await servidor.api.get('/api/admin/painel', { token: TOKENS.admin })
      const solicitacao = painel.body.solicitacoesProfissionais.find((item) => item.email === corpo.email)
      expect(solicitacao).toMatchObject({ status: 'pendente', crm: '909090', uf: 'PR' })

      const decisao = await servidor.api.patch(`/api/admin/solicitacoes-profissionais/${solicitacao.id}`, { decisao: 'aprovado' }, { token: TOKENS.admin })
      expect(decisao.status).toBe(200)

      const depois = await servidor.api.post('/api/auth/entrar', { email: corpo.email, senha: corpo.senha })
      expect(depois.status).toBe(200)
      const token = tokenDe(depois)
      const perfil = await servidor.api.get('/api/medico/perfil', { token })
      expect(perfil.body.profissional).toMatchObject({ nome: 'Dr. Fluxo Completo', especialidade: 'Neurologia' })
    } finally {
      await servidor.parar()
    }
  })
})
