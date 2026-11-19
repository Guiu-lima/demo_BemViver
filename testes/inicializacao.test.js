/**
 * Inicialização e configuração do servidor REAL: validação do .env, criação do
 * administrador, preparação/migração do banco, cookies em produção e resiliência
 * a falhas do arquivo de banco de dados.
 */
const { readFile, writeFile } = require('node:fs/promises')
const bcrypt = require('bcryptjs')
const { SENHA_PADRAO, TOKENS, criarBancoDeTeste, dataEmDias, executarAteEncerrar, iniciarServidor } = require('./ajudantes/servidor-de-teste')

const SENHA_ADMIN = 'SenhaAdminForte#1'

describe('Configuração inválida impede a inicialização (falha rápida)', () => {
  test.each([
    ['ADMIN_EMAIL sem ADMIN_PASSWORD', { ADMIN_EMAIL: 'chefe@teste.local' }, /Configure ADMIN_EMAIL e ADMIN_PASSWORD juntos/],
    ['ADMIN_PASSWORD sem ADMIN_EMAIL', { ADMIN_PASSWORD: SENHA_ADMIN }, /Configure ADMIN_EMAIL e ADMIN_PASSWORD juntos/],
    ['senha de administrador com 11 caracteres', { ADMIN_EMAIL: 'chefe@teste.local', ADMIN_PASSWORD: 'Abcdefgh#12' }, /pelo menos 12 caracteres/],
    ['ADMIN_EMAIL de uma conta que não é administradora', { ADMIN_EMAIL: 'medico1@teste.local', ADMIN_PASSWORD: SENHA_ADMIN }, /não é administradora/],
  ])('%s', async (_descricao, env, mensagem) => {
    const { codigo, saida } = await executarAteEncerrar({ env })
    expect(codigo).not.toBeNull()
    expect(codigo).not.toBe(0)
    expect(saida).toMatch(mensagem)
    expect(saida).not.toContain(SENHA_ADMIN) // a senha nunca é escrita nos logs
  })

  test.each([
    ['db.json sem a lista "profissionais"', { agendamentos: [] }, /lista "profissionais"/],
    ['db.json sem a lista "agendamentos"', { profissionais: [] }, /lista "agendamentos"/],
    ['db.json com "profissionais" que não é lista', { profissionais: {}, agendamentos: [] }, /lista "profissionais"/],
  ])('%s', async (_descricao, banco, mensagem) => {
    const { codigo, saida } = await executarAteEncerrar({ banco })
    expect(codigo).not.toBe(0)
    expect(codigo).not.toBeNull()
    expect(saida).toMatch(mensagem)
  })

  test('db.json corrompido (JSON inválido) ou ausente derruba a inicialização', async () => {
    const corrompido = await executarAteEncerrar({ textoDoBanco: '{ isto nao eh json' })
    expect(corrompido.codigo).not.toBe(0)
    expect(corrompido.codigo).not.toBeNull()

    const ausente = await executarAteEncerrar({ banco: null })
    expect(ausente.codigo).not.toBe(0)
    expect(ausente.codigo).not.toBeNull()
  })
})

describe('Conta administrativa inicial (ADMIN_EMAIL / ADMIN_PASSWORD)', () => {
  test('é criada uma única vez, com e-mail normalizado e senha somente em hash', async () => {
    const semAdmin = criarBancoDeTeste()
    semAdmin.usuarios = semAdmin.usuarios.filter((usuario) => usuario.papel !== 'administrador')
    semAdmin.sessoes = semAdmin.sessoes.filter((sessao) => sessao.usuarioId !== 'u-admin')

    const env = { ADMIN_EMAIL: '  Chefe@Teste.Local ', ADMIN_PASSWORD: SENHA_ADMIN }
    const primeiro = await iniciarServidor({ banco: semAdmin, env })
    let hashCriado
    try {
      expect(primeiro.saida()).toContain('Conta administrativa inicial criada para chefe@teste.local')
      expect(primeiro.saida()).not.toContain(SENHA_ADMIN)

      const banco = await primeiro.lerBanco()
      const contas = banco.usuarios.filter((usuario) => usuario.email === 'chefe@teste.local')
      expect(contas).toHaveLength(1)
      expect(contas[0]).toMatchObject({ papel: 'administrador', status: 'ativo', nome: 'Administrador BemViver' })
      expect(bcrypt.compareSync(SENHA_ADMIN, contas[0].senhaHash)).toBe(true)
      expect(await primeiro.textoDoBanco()).not.toContain(SENHA_ADMIN)
      hashCriado = contas[0].senhaHash

      const entrada = await primeiro.api.post('/api/auth/entrar', { email: 'chefe@teste.local', senha: SENHA_ADMIN })
      expect(entrada.status).toBe(200)
      expect(entrada.body.usuario.papel).toBe('administrador')
    } finally {
      await primeiro.parar({ limpar: false })
    }

    // Segunda inicialização com o mesmo banco: não duplica nem recria a conta.
    const segundo = await iniciarServidor({ caminhoBanco: primeiro.caminhoBanco, diretorio: primeiro.diretorio, env })
    try {
      expect(segundo.saida()).not.toContain('Conta administrativa inicial criada')
      const contas = (await segundo.lerBanco()).usuarios.filter((usuario) => usuario.email === 'chefe@teste.local')
      expect(contas).toHaveLength(1)
      expect(contas[0].senhaHash).toBe(hashCriado)
    } finally {
      await segundo.parar()
    }
  })
})

describe('Preparação e migração do banco', () => {
  test('banco vazio recebe o catálogo de demonstração (15 perfis, 14 especialidades) e as listas que faltam', async () => {
    const servidor = await iniciarServidor({ banco: { profissionais: [], agendamentos: [] } })
    try {
      const banco = await servidor.lerBanco()
      expect(banco.versaoCatalogoDemonstracao).toBe(3)
      expect(banco.usuarios).toEqual([])
      expect(banco.solicitacoesProfissionais).toEqual([])
      expect(banco.sessoes).toEqual([])

      const ids = banco.profissionais.map((profissional) => profissional.id)
      expect(ids).toEqual(Array.from({ length: 15 }, (_v, i) => `prof-demo-${String(i + 1).padStart(3, '0')}`))
      expect(new Set(banco.profissionais.map((profissional) => profissional.especialidade)).size).toBe(14)
      for (const profissional of banco.profissionais) {
        expect(['SP', 'RJ', 'DF']).toContain(profissional.uf)
        expect(profissional.modalidades.length).toBeGreaterThan(0)
        expect(profissional.horarios.length).toBeGreaterThan(0)
      }

      // Todos os horários do catálogo gerado são futuros e aparecem na busca pública.
      const { body } = await servidor.api.get('/api/profissionais')
      expect(body.profissionais).toHaveLength(15)
      const hoje = dataEmDias(0)
      expect(body.profissionais.every((p) => p.horarios.every((h) => h.data > hoje))).toBe(true)
    } finally {
      await servidor.parar()
    }
  })

  test('banco antigo preserva os registros existentes, acrescenta só o que falta e define a UF', async () => {
    const antigo = {
      profissionais: [
        { id: 'prof-x', nome: 'Dr. Existente', especialidade: 'Cirurgia', cidade: 'Natal', modalidades: ['Presencial'], horarios: [] },
        { id: 'prof-demo-001', nome: 'Nome Personalizado', especialidade: 'Clínica geral', cidade: 'São Paulo', modalidades: ['Presencial'], horarios: [] },
      ],
      agendamentos: [{ id: 'ag-antigo', profissionalId: 'prof-x', data: '2025-01-01', hora: '09:00', status: 'confirmado' }],
    }
    const servidor = await iniciarServidor({ banco: JSON.parse(JSON.stringify(antigo)) })
    try {
      const banco = await servidor.lerBanco()
      expect(banco.profissionais).toHaveLength(16) // 2 existentes + 14 que faltavam
      const ids = banco.profissionais.map((profissional) => profissional.id)
      expect(new Set(ids).size).toBe(ids.length)

      expect(banco.profissionais.find((p) => p.id === 'prof-x')).toEqual(antigo.profissionais[0]) // intacto, sem uf
      expect(banco.profissionais.find((p) => p.id === 'prof-demo-001')).toMatchObject({ nome: 'Nome Personalizado', uf: 'SP' })
      expect(banco.agendamentos).toEqual(antigo.agendamentos)
      expect(banco.versaoCatalogoDemonstracao).toBe(3)
    } finally {
      await servidor.parar()
    }
  })

  test('reiniciar um banco já migrado não altera nenhum dado (idempotência)', async () => {
    const primeiro = await iniciarServidor({ banco: { profissionais: [], agendamentos: [] } })
    const depoisDoPrimeiro = await primeiro.lerBanco()
    await primeiro.parar({ limpar: false })

    const segundo = await iniciarServidor({ caminhoBanco: primeiro.caminhoBanco, diretorio: primeiro.diretorio })
    try {
      expect(await segundo.lerBanco()).toEqual(depoisDoPrimeiro)
    } finally {
      await segundo.parar()
    }
  })
})

describe('Cookie de sessão em produção', () => {
  test('com NODE_ENV=production o cookie recebe o atributo Secure', async () => {
    const servidor = await iniciarServidor({ env: { NODE_ENV: 'production' } })
    try {
      const resposta = await servidor.api.post('/api/auth/entrar', { email: 'medico1@teste.local', senha: SENHA_PADRAO })
      expect(resposta.status).toBe(200)
      const cookie = resposta.headers['set-cookie'][0]
      expect(cookie).toMatch(/; Secure/)
      expect(cookie).toMatch(/HttpOnly/)

      const saida = await servidor.api.post('/api/auth/sair', {}, { token: TOKENS.medico2 })
      expect(saida.headers['set-cookie'][0]).toMatch(/; Secure/)
    } finally {
      await servidor.parar()
    }
  })
})

describe('Falha do banco de dados em tempo de execução', () => {
  test('arquivo corrompido gera 500 genérico (sem vazar detalhes), e a API se recupera quando ele volta', async () => {
    const servidor = await iniciarServidor()
    try {
      const original = await readFile(servidor.caminhoBanco, 'utf8')
      await writeFile(servidor.caminhoBanco, '{ corrompido')

      const leitura = await servidor.api.get('/api/profissionais')
      expect(leitura.status).toBe(500)
      expect(leitura.body).toEqual({ erro: 'Ocorreu um erro na API local. Consulte o terminal do servidor.' })
      expect(leitura.text).not.toMatch(/SyntaxError|JSON|\.js|node_modules|at /)

      const escrita = await servidor.api.post('/api/agendamentos', {
        profissionalId: 'prof-t-001', data: dataEmDias(3), hora: '09:00', modalidade: 'Presencial',
        nome: 'Maria da Silva', email: 'maria@exemplo.com', telefone: '11987654321',
      })
      expect(escrita.status).toBe(500)

      const sessao = await servidor.api.get('/api/auth/sessao', { token: TOKENS.medico1 })
      expect(sessao.status).toBe(500) // sem banco não há como validar a sessão: falha fechada

      expect((await servidor.api.get('/api/saude')).status).toBe(200) // rota que não usa o banco

      // Restaura o arquivo: a fila de gravação não pode ter ficado travada pela falha anterior.
      await writeFile(servidor.caminhoBanco, original)
      expect((await servidor.api.get('/api/profissionais')).status).toBe(200)
      const recuperada = await servidor.api.post('/api/agendamentos', {
        profissionalId: 'prof-t-001', data: dataEmDias(3), hora: '09:00', modalidade: 'Presencial',
        nome: 'Maria da Silva', email: 'maria@exemplo.com', telefone: '11987654321',
      })
      expect(recuperada.status).toBe(201)
    } finally {
      await servidor.parar()
    }
  })
})
