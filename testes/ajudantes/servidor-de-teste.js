'use strict'

/**
 * Infraestrutura compartilhada pelos testes de API/integração.
 *
 * Por que processo filho? `servidor/server.js` não exporta o `app`: ele prepara o
 * banco e chama `listen()` ao ser importado. Em vez de alterar o código de
 * produção, os testes iniciam o servidor REAL em outro processo, com:
 *   - uma porta livre;
 *   - um banco JSON temporário (variável DB_FILE) — o `dados/db.json` do projeto
 *     nunca é lido nem gravado por estes testes;
 *   - variáveis de ambiente controladas (não herdam .env do desenvolvedor).
 */
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const bcrypt = require('bcryptjs')
const request = require('supertest')

const RAIZ = path.resolve(__dirname, '..', '..')
const CAMINHO_SERVIDOR = path.join(RAIZ, 'servidor', 'server.js')
const PRELOAD = path.join(__dirname, 'encerrar-com-sigterm.cjs')

const ORIGEM_LOCAL = 'http://localhost:5500'
const SENHA_PADRAO = 'SenhaForte#123'

// Tokens de sessão fixos, gravados (como hash) no banco de teste.
const TOKENS = {
  medico1: 'a1'.repeat(32),
  medico2: 'b2'.repeat(32),
  admin: 'c3'.repeat(32),
  medicoOrfao: 'd4'.repeat(32),
}

const processosAtivos = new Set()
process.on('exit', () => {
  for (const filho of processosAtivos) filho.kill('SIGKILL')
})

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex')
}

/** Mesma lógica do servidor: data local (YYYY-MM-DD) daqui a N dias. */
function dataEmDias(dias) {
  const data = new Date()
  data.setDate(data.getDate() + dias)
  const mes = String(data.getMonth() + 1).padStart(2, '0')
  const dia = String(data.getDate()).padStart(2, '0')
  return `${data.getFullYear()}-${mes}-${dia}`
}

/**
 * Banco mínimo e determinístico. As datas são sempre relativas a "hoje" para que
 * os testes não envelheçam (o db.json real tem horários que vão ficando no passado).
 */
function criarBancoDeTeste() {
  const hash = bcrypt.hashSync(SENHA_PADRAO, 4) // custo baixo: só acelera os testes
  const agora = new Date().toISOString()
  const usuario = (id, email, papel, status, extra = {}) => ({
    id, nome: `Conta ${id}`, email, senhaHash: hash, papel, status, criadoEm: agora, ...extra,
  })
  const solicitacao = (id, usuarioId, crm, uf, status = 'pendente') => ({
    id,
    usuarioId,
    nome: `Solicitante ${id}`,
    email: `${id}@teste.local`,
    especialidade: 'Cardiologia',
    cidade: 'Salvador',
    modalidades: ['Presencial'],
    crm,
    uf,
    status,
    enviadaEm: agora,
    prazoAnaliseEm: agora,
  })

  const horariosDoPrimeiro = []
  for (let dia = 3; dia <= 9; dia += 1) {
    for (const hora of ['09:00', '10:00', '11:00', '14:00', '15:00']) {
      horariosDoPrimeiro.push({ data: dataEmDias(dia), hora, modalidade: 'Presencial' })
    }
    horariosDoPrimeiro.push({ data: dataEmDias(dia), hora: '16:00', modalidade: 'Teleconsulta' })
  }
  // Horário vencido que continua gravado no banco (situação real após alguns dias).
  horariosDoPrimeiro.push({ data: dataEmDias(-2), hora: '08:00', modalidade: 'Presencial' })

  const sessao = (id, usuarioId, token) => ({
    id,
    usuarioId,
    tokenHash: hashToken(token),
    criadoEm: agora,
    expiraEm: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
  })

  return {
    versao: 1,
    versaoCatalogoDemonstracao: 3,
    profissionais: [
      {
        id: 'prof-t-001', nome: 'Dra. Teste Um', especialidade: 'Clínica geral', cidade: 'São Paulo', uf: 'SP',
        modalidades: ['Presencial', 'Teleconsulta'], horarios: horariosDoPrimeiro,
      },
      {
        id: 'prof-t-002', nome: 'Dr. Teste Dois', especialidade: 'Dermatologia', cidade: 'Rio de Janeiro', uf: 'RJ',
        modalidades: ['Teleconsulta'],
        horarios: [
          { data: dataEmDias(3), hora: '14:00', modalidade: 'Teleconsulta' },
          { data: dataEmDias(6), hora: '09:00', modalidade: 'Teleconsulta' },
        ],
      },
      {
        id: 'prof-t-003', nome: 'Dra. Sem Horarios', especialidade: 'Pediatria', cidade: 'Brasília', uf: 'DF',
        modalidades: ['Presencial'], horarios: [],
      },
    ],
    agendamentos: [],
    usuarios: [
      usuario('u-medico1', 'medico1@teste.local', 'profissional', 'aprovado', { profissionalId: 'prof-t-001' }),
      usuario('u-medico2', 'medico2@teste.local', 'profissional', 'aprovado', { profissionalId: 'prof-t-002' }),
      usuario('u-orfao', 'orfao@teste.local', 'profissional', 'aprovado', { profissionalId: 'prof-inexistente' }),
      usuario('u-admin', 'admin@teste.local', 'administrador', 'ativo'),
      usuario('u-pend-a', 'sol-a@teste.local', 'profissional', 'pendente', { profissionalId: null }),
      usuario('u-pend-b', 'sol-b@teste.local', 'profissional', 'pendente', { profissionalId: null }),
      usuario('u-pend-c', 'sol-c@teste.local', 'profissional', 'pendente', { profissionalId: null }),
      usuario('u-pend-e', 'sol-e@teste.local', 'profissional', 'pendente', { profissionalId: null }),
      usuario('u-rejeitado', 'rejeitado@teste.local', 'profissional', 'rejeitado', { profissionalId: null }),
      usuario('u-inativo', 'inativo@teste.local', 'profissional', 'inativo', { profissionalId: null }),
    ],
    solicitacoesProfissionais: [
      solicitacao('sol-a', 'u-pend-a', '111111', 'SP'),
      solicitacao('sol-b', 'u-pend-b', '222222', 'RJ'),
      solicitacao('sol-c', 'u-pend-c', '333333', 'MG'),
      solicitacao('sol-d', 'u-inexistente', '555555', 'BA'),
      solicitacao('sol-e', 'u-pend-e', '666666', 'PR'),
      solicitacao('sol-rejeitada', 'u-rejeitado', '444444', 'SP', 'rejeitado'),
    ],
    sessoes: [
      sessao('s-medico1', 'u-medico1', TOKENS.medico1),
      sessao('s-medico2', 'u-medico2', TOKENS.medico2),
      sessao('s-admin', 'u-admin', TOKENS.admin),
      sessao('s-orfao', 'u-orfao', TOKENS.medicoOrfao),
    ],
  }
}

function portaLivre() {
  return new Promise((resolver, rejeitar) => {
    const sondagem = net.createServer()
    sondagem.once('error', rejeitar)
    sondagem.listen(0, '127.0.0.1', () => {
      const { port } = sondagem.address()
      sondagem.close(() => resolver(port))
    })
  })
}

function montarAmbiente(caminhoBanco, porta, extra) {
  const ambiente = { ...process.env }
  for (const chave of ['RENDER', 'RENDER_EXTERNAL_URL', 'NODE_ENV', 'DB_FILE', 'PORT', 'TZ']) {
    delete ambiente[chave]
  }
  Object.assign(ambiente, {
    NODE_ENV: 'test',
    PORT: String(porta),
    DB_FILE: caminhoBanco,
    // Definidas (mesmo vazias) para que um .env local não vaze para os testes.
    ADMIN_EMAIL: '',
    ADMIN_PASSWORD: '',
    // Idem para o assistente de saúde: nenhum teste fala com a API real do Gemini.
    GEMINI_API_KEY: '',
    GEMINI_API_URL: '',
    GEMINI_MODEL: '',
    GEMINI_MODEL_RESERVA: '',
  }, extra)
  if (process.env.BV_COBERTURA_DIR) ambiente.NODE_V8_COVERAGE = process.env.BV_COBERTURA_DIR
  return ambiente
}

function iniciarProcesso(caminhoBanco, porta, extra) {
  const filho = spawn(process.execPath, ['--require', PRELOAD, CAMINHO_SERVIDOR], {
    cwd: RAIZ,
    env: montarAmbiente(caminhoBanco, porta, extra),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  processosAtivos.add(filho)
  let saida = ''
  filho.stdout.on('data', (parte) => { saida += parte })
  filho.stderr.on('data', (parte) => { saida += parte })
  const encerrado = new Promise((resolver) => {
    filho.once('exit', (codigo, sinal) => {
      processosAtivos.delete(filho)
      resolver({ codigo, sinal })
    })
  })
  return { filho, encerrado, saida: () => saida }
}

function cliente(url) {
  const aplicar = (requisicao, { token, origem = ORIGEM_LOCAL, cookie } = {}) => {
    if (origem) requisicao.set('Origin', origem)
    if (token) requisicao.set('Cookie', `bv_sessao=${token}`)
    if (cookie) requisicao.set('Cookie', cookie)
    return requisicao
  }
  return {
    get: (caminho, opcoes) => aplicar(request(url).get(caminho), opcoes),
    post: (caminho, corpo, opcoes) => aplicar(request(url).post(caminho).send(corpo), opcoes),
    patch: (caminho, corpo, opcoes) => aplicar(request(url).patch(caminho).send(corpo), opcoes),
    delete: (caminho, corpo, opcoes) => aplicar(request(url).delete(caminho).send(corpo), opcoes),
  }
}

/**
 * Inicia o servidor real e espera a mensagem de "ativo".
 * @param {object} [opcoes]
 * @param {object} [opcoes.banco] conteúdo inicial do banco (padrão: criarBancoDeTeste())
 * @param {string} [opcoes.caminhoBanco] reutiliza um banco existente (reinício do servidor)
 * @param {object} [opcoes.env] variáveis de ambiente adicionais
 */
async function iniciarServidor({ banco, caminhoBanco: bancoExistente, diretorio: diretorioExistente, env = {} } = {}) {
  const diretorio = diretorioExistente || await mkdtemp(path.join(os.tmpdir(), 'bemviver-teste-'))
  const caminhoBanco = bancoExistente || path.join(diretorio, 'db.json')
  if (!bancoExistente) {
    await writeFile(caminhoBanco, JSON.stringify(banco || criarBancoDeTeste(), null, 2))
  }

  const porta = await portaLivre()
  const { filho, encerrado, saida } = iniciarProcesso(caminhoBanco, porta, env)

  await new Promise((resolver, rejeitar) => {
    const limite = setTimeout(() => {
      filho.kill('SIGKILL')
      rejeitar(new Error(`Servidor não ficou pronto em 20s.\n${saida()}`))
    }, 20000)
    const verificar = setInterval(() => {
      if (saida().includes('API de demonstração ativa')) {
        clearTimeout(limite)
        clearInterval(verificar)
        resolver()
      }
    }, 50)
    encerrado.then(({ codigo }) => {
      clearTimeout(limite)
      clearInterval(verificar)
      rejeitar(new Error(`Servidor encerrou antes de ficar pronto (código ${codigo}).\n${saida()}`))
    })
  })

  const url = `http://127.0.0.1:${porta}`
  const lerBanco = async () => JSON.parse(await readFile(caminhoBanco, 'utf8'))
  return {
    url,
    porta,
    diretorio,
    caminhoBanco,
    api: cliente(url),
    lerBanco,
    textoDoBanco: () => readFile(caminhoBanco, 'utf8'),
    /** Edita o arquivo do banco diretamente (só entre requisições, nunca durante uma). */
    async alterarBanco(alteracao) {
      const banco = await lerBanco()
      await alteracao(banco)
      await writeFile(caminhoBanco, JSON.stringify(banco, null, 2))
    },
    saida,
    async parar({ limpar = true } = {}) {
      filho.kill('SIGTERM')
      const limite = setTimeout(() => filho.kill('SIGKILL'), 5000)
      await encerrado
      clearTimeout(limite)
      if (limpar) await rm(diretorio, { recursive: true, force: true })
    },
  }
}

/**
 * Executa o servidor esperando que ele ENCERRE sozinho (falhas de configuração/inicialização).
 * Se ele ficar de pé por mais de 15 s, é derrubado e `codigo` volta nulo.
 */
async function executarAteEncerrar({ banco, textoDoBanco, env = {} } = {}) {
  const diretorio = await mkdtemp(path.join(os.tmpdir(), 'bemviver-teste-'))
  const caminhoBanco = path.join(diretorio, 'db.json')
  if (textoDoBanco !== undefined) await writeFile(caminhoBanco, textoDoBanco)
  else if (banco !== null) await writeFile(caminhoBanco, JSON.stringify(banco || criarBancoDeTeste(), null, 2))

  const { filho, encerrado, saida } = iniciarProcesso(caminhoBanco, await portaLivre(), env)
  const limite = setTimeout(() => filho.kill('SIGKILL'), 15000)
  const { codigo } = await encerrado
  clearTimeout(limite)
  let bancoFinal = null
  try {
    bancoFinal = JSON.parse(await readFile(caminhoBanco, 'utf8'))
  } catch {
    // banco ausente ou inválido: o teste decide se isso é esperado
  }
  await rm(diretorio, { recursive: true, force: true })
  return { codigo, saida: saida(), bancoFinal }
}

module.exports = {
  RAIZ,
  ORIGEM_LOCAL,
  SENHA_PADRAO,
  TOKENS,
  cliente,
  criarBancoDeTeste,
  dataEmDias,
  executarAteEncerrar,
  hashToken,
  iniciarServidor,
}
