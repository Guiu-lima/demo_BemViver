/**
 * Integração entre o código e os DADOS reais do projeto (dados/db.json, dados/municipios.json)
 * e higiene de configuração. Os arquivos reais são apenas LIDOS; para subir o servidor sobre
 * eles, usa-se uma cópia temporária.
 *
 * Melhorias sobre a versão anterior: em vez de só checar que os arquivos existem e que o
 * primeiro município tem `nome`, valida esquemas e invariantes (ids únicos, referências,
 * ausência de senha em texto puro, duplo agendamento) e executa o servidor de verdade.
 */
const fs = require('node:fs')
const path = require('node:path')
const { RAIZ, iniciarServidor } = require('./ajudantes/servidor-de-teste')

const lerJson = (...partes) => JSON.parse(fs.readFileSync(path.join(RAIZ, ...partes), 'utf8'))
const UFS = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO']
const MODALIDADES = ['Presencial', 'Teleconsulta']
const dataReal = (texto) => /^\d{4}-\d{2}-\d{2}$/.test(texto) && new Date(`${texto}T00:00:00Z`).toISOString().slice(0, 10) === texto
const horaReal = (texto) => /^([01]\d|2[0-3]):[0-5]\d$/.test(texto)

describe('dados/municipios.json', () => {
  const municipios = lerJson('dados', 'municipios.json')

  test('contém os 5.571 municípios do IBGE, todos com nome e UF válidos', () => {
    expect(Array.isArray(municipios)).toBe(true)
    expect(municipios).toHaveLength(5571)
    for (const municipio of municipios) {
      expect(typeof municipio.nome).toBe('string')
      expect(municipio.nome.trim()).not.toBe('')
      expect(UFS).toContain(municipio.uf)
    }
  })

  test('não há municípios repetidos (nome + UF) e todos os 27 estados estão presentes', () => {
    const chaves = municipios.map((municipio) => `${municipio.nome} - ${municipio.uf}`)
    expect(new Set(chaves).size).toBe(chaves.length)
    expect(new Set(municipios.map((municipio) => municipio.uf)).size).toBe(27)
  })

  test('as cidades dos profissionais de demonstração existem na lista oficial', () => {
    const existentes = new Set(municipios.map((municipio) => `${municipio.nome} - ${municipio.uf}`))
    for (const cidade of ['São Paulo - SP', 'Rio de Janeiro - RJ', 'Brasília - DF']) expect(existentes.has(cidade)).toBe(true)
  })
})

describe('dados/db.json — esquema e invariantes', () => {
  const banco = lerJson('dados', 'db.json')

  test('é um objeto com as listas que o servidor exige para iniciar', () => {
    expect(Array.isArray(banco.profissionais)).toBe(true)
    expect(Array.isArray(banco.agendamentos)).toBe(true)
    for (const lista of ['usuarios', 'solicitacoesProfissionais', 'sessoes']) {
      expect(Array.isArray(banco[lista] ?? [])).toBe(true)
    }
  })

  describe('profissionais', () => {
    test('ids únicos e campos obrigatórios coerentes', () => {
      const ids = banco.profissionais.map((profissional) => profissional.id)
      expect(new Set(ids).size).toBe(ids.length)
      for (const profissional of banco.profissionais) {
        for (const campo of ['id', 'nome', 'especialidade', 'cidade']) {
          expect(typeof profissional[campo]).toBe('string')
          expect(profissional[campo].trim()).not.toBe('')
        }
        expect(profissional.modalidades.length).toBeGreaterThan(0)
        for (const modalidade of profissional.modalidades) expect(MODALIDADES).toContain(modalidade)
        if (profissional.uf) expect(UFS).toContain(profissional.uf)
      }
    })

    test('horários têm data/hora reais, modalidade oferecida pelo profissional e não se repetem', () => {
      for (const profissional of banco.profissionais) {
        const vistos = new Set()
        for (const horario of profissional.horarios) {
          expect(dataReal(horario.data)).toBe(true)
          expect(horaReal(horario.hora)).toBe(true)
          expect(profissional.modalidades).toContain(horario.modalidade)
          const chave = `${horario.data} ${horario.hora}`
          expect(vistos.has(chave)).toBe(false) // dois horários iguais permitiriam reservar duas vezes
          vistos.add(chave)
        }
      }
    })
  })

  describe('agendamentos', () => {
    test('referem profissionais existentes e têm status válido', () => {
      const ids = new Set(banco.profissionais.map((profissional) => profissional.id))
      for (const agendamento of banco.agendamentos) {
        expect(ids.has(agendamento.profissionalId)).toBe(true)
        expect([undefined, 'confirmado', 'cancelado']).toContain(agendamento.status)
        expect(dataReal(agendamento.data)).toBe(true)
        expect(MODALIDADES).toContain(agendamento.modalidade)
      }
    })

    test('nunca há duas consultas confirmadas no mesmo profissional/data/hora', () => {
      const chaves = banco.agendamentos
        .filter((agendamento) => (agendamento.status || 'confirmado') === 'confirmado')
        .map((agendamento) => `${agendamento.profissionalId}|${agendamento.data}|${agendamento.hora}`)
      expect(new Set(chaves).size).toBe(chaves.length)
    })

    test('um horário reservado não continua listado como disponível', () => {
      for (const agendamento of banco.agendamentos.filter((item) => (item.status || 'confirmado') === 'confirmado')) {
        const profissional = banco.profissionais.find((item) => item.id === agendamento.profissionalId)
        expect(profissional.horarios.some((h) => h.data === agendamento.data && h.hora === agendamento.hora)).toBe(false)
      }
    })
  })

  describe('usuários e sessões (segurança dos dados em repouso)', () => {
    const usuarios = banco.usuarios || []

    test('nenhuma senha em texto puro: só `senhaHash` bcrypt, e e-mails únicos em minúsculas', () => {
      const emails = usuarios.map((usuario) => usuario.email)
      expect(new Set(emails).size).toBe(emails.length)
      for (const usuario of usuarios) {
        expect(usuario.email).toBe(usuario.email.trim().toLowerCase())
        expect(usuario.senhaHash).toMatch(/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/)
        for (const campo of ['senha', 'password', 'pass', 'pwd']) expect(usuario).not.toHaveProperty(campo)
        expect(['administrador', 'profissional']).toContain(usuario.papel)
      }
    })

    test('profissional aprovado aponta para um perfil existente', () => {
      const ids = new Set(banco.profissionais.map((profissional) => profissional.id))
      for (const usuario of usuarios.filter((item) => item.papel === 'profissional' && item.status === 'aprovado')) {
        expect(ids.has(usuario.profissionalId)).toBe(true)
      }
    })

    test('solicitações apontam para contas profissionais existentes', () => {
      const porId = new Map(usuarios.map((usuario) => [usuario.id, usuario]))
      for (const solicitacao of banco.solicitacoesProfissionais || []) {
        expect(porId.get(solicitacao.usuarioId)?.papel).toBe('profissional')
        expect(UFS).toContain(solicitacao.uf)
        expect(solicitacao.crm).toMatch(/^\d{4,10}$/)
      }
    })

    test('sessões guardam somente o hash do token (nunca o token)', () => {
      for (const sessao of banco.sessoes || []) {
        expect(sessao.tokenHash).toMatch(/^[0-9a-f]{64}$/)
        expect(sessao).not.toHaveProperty('token')
      }
    })
  })
})

describe('integração: servidor real sobre uma cópia do db.json real', () => {
  test('inicia, atende a busca e não altera o arquivo original', async () => {
    const caminhoReal = path.join(RAIZ, 'dados', 'db.json')
    const antes = fs.readFileSync(caminhoReal)
    const servidor = await iniciarServidor({ banco: JSON.parse(antes.toString('utf8')) })
    try {
      expect((await servidor.api.get('/api/saude')).status).toBe(200)

      const opcoes = await servidor.api.get('/api/opcoes')
      expect(opcoes.status).toBe(200)
      expect(opcoes.body.especialidades.length).toBeGreaterThan(0)
      expect(opcoes.body.cidades).toHaveLength(5571)

      const busca = await servidor.api.get('/api/profissionais')
      expect(busca.status).toBe(200)
      expect(Array.isArray(busca.body.profissionais)).toBe(true)
      expect(busca.text).not.toMatch(/senhaHash|tokenHash/)
    } finally {
      await servidor.parar()
    }
    expect(Buffer.compare(fs.readFileSync(caminhoReal), antes)).toBe(0)
  })
})

describe('higiene de configuração', () => {
  test('.gitignore protege .env e node_modules', () => {
    const linhas = fs.readFileSync(path.join(RAIZ, '.gitignore'), 'utf8').split(/\r?\n/).map((linha) => linha.trim())
    expect(linhas).toContain('.env')
    expect(linhas).toContain('node_modules/')
  })

  test('.env.example não traz senha preenchida', () => {
    const exemplo = fs.readFileSync(path.join(RAIZ, '.env.example'), 'utf8')
    expect(exemplo).toMatch(/^ADMIN_PASSWORD=\s*$/m)
  })

  test('render.yaml não grava credenciais (variáveis do administrador ficam como sync:false)', () => {
    const yaml = fs.readFileSync(path.join(RAIZ, 'render.yaml'), 'utf8')
    expect(yaml).toMatch(/key: ADMIN_PASSWORD\s+sync: false/)
    expect(yaml).toMatch(/key: ADMIN_EMAIL\s+sync: false/)
  })

  test('package.json: scripts de execução e teste apontam para arquivos que existem', () => {
    const pacote = lerJson('package.json')
    expect(pacote.scripts.test).toMatch(/jest/)
    expect(fs.existsSync(path.join(RAIZ, 'servidor', 'server.js'))).toBe(true)
    expect(pacote.scripts.start).toBe('node servidor/server.js')
    expect(fs.existsSync(path.join(RAIZ, 'scripts', 'criar-contas-demo.js'))).toBe(true)
  })
})
