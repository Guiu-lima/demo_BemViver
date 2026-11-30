'use strict'

/**
 * Infraestrutura dos testes E2E (navegador de verdade).
 *
 * Cada teste recebe o servidor REAL (`servidor/server.js`) em um processo próprio, com:
 *   - porta livre;
 *   - banco JSON temporário (DB_FILE) — `dados/db.json` nunca é lido nem gravado;
 *   - variáveis de ambiente controladas (o `.env` do desenvolvedor não vaza para os testes);
 *   - nenhuma chamada à internet: o assistente de saúde aponta para um "Gemini falso" local.
 *
 * É um arquivo `.cjs` e independente de `testes/ajudantes/` porque o Jest transforma aquele
 * helper em tempo de execução, enquanto o Playwright carrega os arquivos como Node puro.
 */
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const http = require('node:http')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const bcrypt = require('bcryptjs')

const RAIZ = path.resolve(__dirname, '..', '..')
const CAMINHO_SERVIDOR = path.join(RAIZ, 'servidor', 'server.js')

const SENHA = 'SenhaForte#123'

// Tokens de sessão fixos (gravados como hash no banco). Permitem abrir um painel já "logado"
// sem passar pela tela de acesso — a tela de acesso tem os seus próprios testes.
const TOKENS = {
  medico1: 'a1'.repeat(32),
  medico2: 'b2'.repeat(32),
  admin: 'c3'.repeat(32),
  orfao: 'd4'.repeat(32),
}

const EMAILS = {
  medico1: 'medico1@e2e.local',
  medico2: 'medico2@e2e.local',
  admin: 'admin@e2e.local',
  pendente: 'pendente1@e2e.local',
  pendente2: 'pendente2@e2e.local',
  rejeitado: 'rejeitado@e2e.local',
  inativo: 'inativo@e2e.local',
  orfao: 'orfao@e2e.local',
}

const processosAtivos = new Set()
process.on('exit', () => {
  for (const filho of processosAtivos) filho.kill('SIGKILL')
})

/** Data local (YYYY-MM-DD) daqui a N dias — mesma regra do servidor. */
function dataEmDias(dias) {
  const data = new Date()
  data.setDate(data.getDate() + dias)
  const mes = String(data.getMonth() + 1).padStart(2, '0')
  const dia = String(data.getDate()).padStart(2, '0')
  return `${data.getFullYear()}-${mes}-${dia}`
}

const hashToken = (token) => createHash('sha256').update(token).digest('hex')

/**
 * Banco determinístico. Todas as datas são relativas a "hoje", então os testes não envelhecem.
 *
 *  Profissionais (4)                         horários futuros
 *   prof-e-001 Dra. Ana Clínica      Clínica geral  São Paulo       5  (Presencial + Teleconsulta)
 *   prof-e-002 Dr. Bruno Dermato     Dermatologia   Rio de Janeiro  2  (Teleconsulta)
 *   prof-e-003 Dra. Carla Sem Agenda Pediatria      Brasília        0  (Presencial)
 *   prof-e-004 Dr. Diego Cardio      Cardiologia    Salvador        1  (Presencial)
 *
 *  Agendamentos: 3 confirmados + 1 cancelado. Solicitações: 2 pendentes + 1 rejeitada.
 */
function criarBanco() {
  const hash = bcrypt.hashSync(SENHA, 4) // custo baixo: só acelera os testes
  const agora = new Date().toISOString()
  const usuario = (id, email, papel, status, extra = {}) => ({
    id, nome: `Conta ${id}`, email, senhaHash: hash, papel, status, criadoEm: agora, ...extra,
  })
  const sessao = (id, usuarioId, token) => ({
    id,
    usuarioId,
    tokenHash: hashToken(token),
    criadoEm: agora,
    expiraEm: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
  })
  const horario = (dias, hora, modalidade) => ({ data: dataEmDias(dias), hora, modalidade })
  const agendamento = (id, profissional, dias, hora, modalidade, paciente, extra = {}) => ({
    id,
    profissionalId: profissional.id,
    profissional: profissional.nome,
    especialidade: profissional.especialidade,
    cidade: profissional.cidade,
    modalidade,
    data: dataEmDias(dias),
    hora,
    paciente,
    criadoEm: agora,
    status: 'confirmado',
    ficticio: true,
    ...extra,
  })
  const solicitacao = (id, usuarioId, nome, email, especialidade, cidade, crm, uf, modalidades, status = 'pendente') => ({
    id, usuarioId, nome, email, especialidade, cidade, modalidades, crm, uf, status,
    enviadaEm: agora,
    prazoAnaliseEm: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
  })

  const ana = {
    id: 'prof-e-001', nome: 'Dra. Ana Clínica', especialidade: 'Clínica geral', cidade: 'São Paulo', uf: 'SP',
    modalidades: ['Presencial', 'Teleconsulta'],
    horarios: [
      horario(2, '09:00', 'Presencial'),
      horario(2, '10:00', 'Teleconsulta'),
      horario(2, '14:00', 'Presencial'),
      horario(3, '09:00', 'Presencial'),
      horario(6, '11:00', 'Presencial'),
      horario(-2, '08:00', 'Presencial'), // vencido, mas ainda gravado (situação real após alguns dias)
    ],
  }
  const bruno = {
    id: 'prof-e-002', nome: 'Dr. Bruno Dermato', especialidade: 'Dermatologia', cidade: 'Rio de Janeiro', uf: 'RJ',
    modalidades: ['Teleconsulta'],
    horarios: [horario(1, '14:00', 'Teleconsulta'), horario(5, '09:00', 'Teleconsulta')],
  }
  const carla = {
    id: 'prof-e-003', nome: 'Dra. Carla Sem Agenda', especialidade: 'Pediatria', cidade: 'Brasília', uf: 'DF',
    modalidades: ['Presencial'], horarios: [],
  }
  const diego = {
    id: 'prof-e-004', nome: 'Dr. Diego Cardio', especialidade: 'Cardiologia', cidade: 'Salvador', uf: 'BA',
    modalidades: ['Presencial'], horarios: [horario(2, '15:00', 'Presencial')],
  }

  return {
    versao: 1,
    versaoCatalogoDemonstracao: 3,
    profissionais: [ana, bruno, carla, diego],
    agendamentos: [
      agendamento('ag-presencial', ana, 3, '16:00', 'Presencial',
        { nome: 'Paciente Presencial', email: 'paciente.presencial@exemplo.com', telefone: '11999990001' }),
      agendamento('ag-tele', ana, 5, '10:00', 'Teleconsulta',
        { nome: 'Paciente Tele', email: 'paciente.tele@exemplo.com', telefone: '11999990002' }),
      agendamento('ag-cancelado', ana, 4, '16:00', 'Presencial',
        { nome: 'Paciente Cancelado', email: 'paciente.cancelado@exemplo.com', telefone: '11999990003' },
        { status: 'cancelado' }),
      agendamento('ag-dermato', bruno, 2, '09:00', 'Teleconsulta',
        { nome: 'Paciente Dermato', email: 'paciente.dermato@exemplo.com', telefone: '21999990004' }),
    ],
    usuarios: [
      usuario('u-medico1', EMAILS.medico1, 'profissional', 'aprovado', { profissionalId: 'prof-e-001' }),
      usuario('u-medico2', EMAILS.medico2, 'profissional', 'aprovado', { profissionalId: 'prof-e-002' }),
      usuario('u-orfao', EMAILS.orfao, 'profissional', 'aprovado', { profissionalId: 'prof-inexistente' }),
      usuario('u-admin', EMAILS.admin, 'administrador', 'ativo'),
      usuario('u-pend-1', EMAILS.pendente, 'profissional', 'pendente', { profissionalId: null }),
      usuario('u-pend-2', EMAILS.pendente2, 'profissional', 'pendente', { profissionalId: null }),
      usuario('u-rejeitado', EMAILS.rejeitado, 'profissional', 'rejeitado', { profissionalId: null }),
      usuario('u-inativo', EMAILS.inativo, 'profissional', 'inativo', { profissionalId: null }),
    ],
    solicitacoesProfissionais: [
      solicitacao('sol-1', 'u-pend-1', 'Dr. Pedro Pendente', EMAILS.pendente, 'Neurologia', 'Salvador',
        '111111', 'BA', ['Presencial']),
      solicitacao('sol-2', 'u-pend-2', 'Dra. Paula Pendente', EMAILS.pendente2, 'Psiquiatria', 'Recife',
        '222222', 'PE', ['Presencial', 'Teleconsulta']),
      solicitacao('sol-rejeitada', 'u-rejeitado', 'Dr. Rui Rejeitado', EMAILS.rejeitado, 'Urologia', 'Santos',
        '333333', 'SP', ['Presencial'], 'rejeitado'),
    ],
    sessoes: [
      sessao('s-medico1', 'u-medico1', TOKENS.medico1),
      sessao('s-medico2', 'u-medico2', TOKENS.medico2),
      sessao('s-admin', 'u-admin', TOKENS.admin),
      sessao('s-orfao', 'u-orfao', TOKENS.orfao),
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
  for (const chave of ['RENDER', 'RENDER_EXTERNAL_URL', 'NODE_ENV', 'DB_FILE', 'PORT']) delete ambiente[chave]
  return Object.assign(ambiente, {
    NODE_ENV: 'test',
    PORT: String(porta),
    DB_FILE: caminhoBanco,
    // Definidas (mesmo vazias) para que o .env local não vaze para os testes.
    ADMIN_EMAIL: '',
    ADMIN_PASSWORD: '',
    GEMINI_API_KEY: '',
    GEMINI_API_URL: '',
    GEMINI_MODEL: '',
    GEMINI_MODEL_RESERVA: '',
    ASSISTENTE_LIMITE: '1000',
  }, extra)
}

/**
 * Inicia o servidor real e espera ficar pronto.
 * @param {object} [opcoes]
 * @param {object} [opcoes.banco] banco inicial (padrão: criarBanco())
 * @param {object} [opcoes.env]   variáveis de ambiente adicionais
 */
async function iniciarServidor({ banco, env = {} } = {}) {
  const diretorio = await fs.mkdtemp(path.join(os.tmpdir(), 'bemviver-e2e-'))
  const caminhoBanco = path.join(diretorio, 'db.json')
  await fs.writeFile(caminhoBanco, JSON.stringify(banco || criarBanco(), null, 2))

  const porta = await portaLivre()
  const filho = spawn(process.execPath, [CAMINHO_SERVIDOR], {
    cwd: RAIZ,
    env: montarAmbiente(caminhoBanco, porta, env),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  processosAtivos.add(filho)

  let saida = ''
  filho.stdout.on('data', (parte) => { saida += parte })
  filho.stderr.on('data', (parte) => { saida += parte })
  const encerrado = new Promise((resolver) => {
    filho.once('exit', (codigo) => {
      processosAtivos.delete(filho)
      resolver(codigo)
    })
  })

  await new Promise((resolver, rejeitar) => {
    const limite = setTimeout(() => {
      filho.kill('SIGKILL')
      rejeitar(new Error(`Servidor não ficou pronto em 20s.\n${saida}`))
    }, 20000)
    const verificar = setInterval(() => {
      if (saida.includes('API de demonstração ativa')) {
        clearTimeout(limite)
        clearInterval(verificar)
        resolver()
      }
    }, 40)
    encerrado.then((codigo) => {
      clearTimeout(limite)
      clearInterval(verificar)
      rejeitar(new Error(`Servidor encerrou antes de ficar pronto (código ${codigo}).\n${saida}`))
    })
  })

  const lerBanco = async () => JSON.parse(await fs.readFile(caminhoBanco, 'utf8'))
  let parado = false
  return {
    // 127.0.0.1 (e não "localhost"): o servidor escuta só em IPv4 e o Chromium pode resolver
    // "localhost" para ::1.
    url: `http://127.0.0.1:${porta}`,
    porta,
    diretorio,
    lerBanco,
    /** Edita o arquivo do banco diretamente (só entre requisições, nunca durante uma). */
    async alterarBanco(alteracao) {
      const atual = await lerBanco()
      await alteracao(atual)
      await fs.writeFile(caminhoBanco, JSON.stringify(atual, null, 2))
    },
    saida: () => saida,
    async parar() {
      if (parado) return
      parado = true
      filho.kill('SIGTERM')
      const limite = setTimeout(() => filho.kill('SIGKILL'), 5000)
      await encerrado
      clearTimeout(limite)
      await fs.rm(diretorio, { recursive: true, force: true })
    },
  }
}

/** Resposta no formato real da API do Gemini, com o JSON estruturado dentro de `text`. */
const respostaGemini = (objeto) => ({
  candidates: [{ content: { parts: [{ text: JSON.stringify(objeto) }] }, finishReason: 'STOP' }],
})

/** "Gemini falso": registra o que o servidor enviou e responde o que o teste mandar. */
function criarGeminiFalso() {
  const chamadas = []
  let comportamento = () => ({
    status: 200,
    corpo: respostaGemini({ resposta: 'Resposta padrão do Gemini falso.', especialidades: [], urgencia: 'nenhuma' }),
  })
  const servidor = http.createServer((requisicao, resposta) => {
    let texto = ''
    requisicao.on('data', (parte) => { texto += parte })
    requisicao.on('end', () => {
      chamadas.push({ caminho: requisicao.url, corpo: texto ? JSON.parse(texto) : null })
      const { status, corpo } = comportamento(chamadas.length)
      resposta.writeHead(status, { 'Content-Type': 'application/json' })
      resposta.end(JSON.stringify(corpo))
    })
  })
  return {
    chamadas,
    /** Define a resposta: objeto { resposta, especialidades, urgencia } ou função (n) => { status, corpo }. */
    responder(definicao) {
      comportamento = typeof definicao === 'function'
        ? definicao
        : () => ({ status: 200, corpo: respostaGemini(definicao) })
    },
    iniciar: () => new Promise((resolver) => {
      servidor.listen(0, '127.0.0.1', () => resolver(`http://127.0.0.1:${servidor.address().port}`))
    }),
    parar: () => new Promise((resolver) => { servidor.close(() => resolver()) }),
  }
}

module.exports = {
  EMAILS,
  RAIZ,
  SENHA,
  TOKENS,
  criarBanco,
  criarGeminiFalso,
  dataEmDias,
  iniciarServidor,
}
