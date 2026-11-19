/**
 * scripts/criar-contas-demo.js executado de verdade, dentro de uma cópia isolada do projeto.
 *
 * O script grava em `../dados/db.json` relativo à PRÓPRIA localização. Por isso ele é copiado
 * para uma pasta temporária (com um db.json de teste e um link para node_modules) e executado
 * ali. O db.json real do projeto nunca é tocado — e isso é conferido por hash no fim.
 */
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } = require('node:fs/promises')
const { readFileSync } = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const bcrypt = require('bcryptjs')
const { RAIZ, SENHA_PADRAO, iniciarServidor } = require('./ajudantes/servidor-de-teste')

const SCRIPT_REAL = path.join(RAIZ, 'scripts', 'criar-contas-demo.js')
const BANCO_REAL = path.join(RAIZ, 'dados', 'db.json')
const sha = (conteudo) => createHash('sha256').update(conteudo).digest('hex')

const perfil = (id, nome, extra = {}) => ({
  id, nome, especialidade: 'Clínica geral', cidade: 'São Paulo', uf: 'SP', modalidades: ['Presencial'], horarios: [], ...extra,
})

function bancoBase(extra = {}) {
  return {
    versao: 1,
    versaoCatalogoDemonstracao: 3,
    profissionais: [
      perfil('prof-demo-001', 'Dra. Marina Duarte'),
      perfil('prof-demo-002', 'Dr. André Martins'), // acento deve sair do e-mail
      perfil('prof-demo-003', 'Dra. Camila Reis'),
      perfil('prof-real-9', 'Dr. Não É Demonstração'),
    ],
    agendamentos: [],
    usuarios: [],
    solicitacoesProfissionais: [],
    sessoes: [],
    ...extra,
  }
}

async function criarSandbox(banco) {
  const diretorio = await mkdtemp(path.join(os.tmpdir(), 'bemviver-demo-'))
  await mkdir(path.join(diretorio, 'scripts'))
  await mkdir(path.join(diretorio, 'dados'))
  await copyFile(SCRIPT_REAL, path.join(diretorio, 'scripts', 'criar-contas-demo.js'))
  await writeFile(path.join(diretorio, 'package.json'), '{ "type": "module" }')
  await symlink(path.join(RAIZ, 'node_modules'), path.join(diretorio, 'node_modules'), 'dir')
  const caminhoBanco = path.join(diretorio, 'dados', 'db.json')
  await writeFile(caminhoBanco, JSON.stringify(banco, null, 2))
  return { diretorio, caminhoBanco, lerBanco: async () => JSON.parse(await readFile(caminhoBanco, 'utf8')) }
}

function executar(diretorio) {
  return new Promise((resolver) => {
    const filho = spawn(process.execPath, ['scripts/criar-contas-demo.js'], { cwd: diretorio, stdio: ['ignore', 'pipe', 'pipe'] })
    let saida = ''
    filho.stdout.on('data', (parte) => { saida += parte })
    filho.stderr.on('data', (parte) => { saida += parte })
    const limite = setTimeout(() => filho.kill('SIGKILL'), 60000)
    filho.on('exit', (codigo) => { clearTimeout(limite); resolver({ codigo, saida }) })
  })
}

/** Linhas "nome<TAB>e-mail<TAB>senha" impressas pelo script. */
const credenciaisDe = (saida) => saida.split('\n')
  .filter((linha) => linha.split('\t').length === 3)
  .map((linha) => { const [nome, email, senha] = linha.split('\t'); return { nome, email, senha } })

describe('scripts/criar-contas-demo.js', () => {
  const hashDoBancoRealAntes = sha(readFileSync(BANCO_REAL))
  const sandboxes = []
  const novoSandbox = async (banco) => {
    const sandbox = await criarSandbox(banco)
    sandboxes.push(sandbox.diretorio)
    return sandbox
  }
  afterAll(async () => {
    for (const diretorio of sandboxes) await rm(diretorio, { recursive: true, force: true })
  })

  test('guarda de segurança: o script resolve o banco pela própria localização (não pelo cwd nem caminho absoluto)', () => {
    const codigo = readFileSync(SCRIPT_REAL, 'utf8')
    expect(codigo).toMatch(/new URL\('\.\.\/dados\/db\.json', import\.meta\.url\)/)
  })

  test('cria uma conta aprovada por perfil de demonstração, com senha aleatória guardada só como hash', async () => {
    const sandbox = await novoSandbox(bancoBase())
    const { codigo, saida } = await executar(sandbox.diretorio)

    expect(codigo).toBe(0)
    const banco = await sandbox.lerBanco()
    expect(banco.usuarios).toHaveLength(3)
    expect(banco.usuarios.map((usuario) => usuario.email).sort()).toEqual([
      'andre.martins@demo.bemviver.test', // sem acento
      'camila.reis@demo.bemviver.test',
      'marina.duarte@demo.bemviver.test',
    ])
    for (const usuario of banco.usuarios) {
      expect(usuario).toMatchObject({ papel: 'profissional', status: 'aprovado', demonstracao: true })
      expect(usuario.profissionalId).toMatch(/^prof-demo-00[123]$/)
      expect(usuario.senhaHash).toMatch(/^\$2[aby]\$12\$/)
    }
    // perfis de demonstração marcados; perfil que não é de demonstração fica intacto e sem conta
    expect(banco.profissionais.filter((p) => p.demonstracao === true).map((p) => p.id)).toEqual(
      ['prof-demo-001', 'prof-demo-002', 'prof-demo-003'],
    )
    const real = banco.profissionais.find((p) => p.id === 'prof-real-9')
    expect(real).toEqual(bancoBase().profissionais[3])
    expect(banco.usuarios.some((u) => u.profissionalId === 'prof-real-9')).toBe(false)

    // credenciais impressas: formato, unicidade e correspondência com o hash gravado
    const credenciais = credenciaisDe(saida)
    expect(credenciais).toHaveLength(3)
    expect(new Set(credenciais.map((c) => c.senha)).size).toBe(3)
    const texto = await readFile(sandbox.caminhoBanco, 'utf8')
    for (const credencial of credenciais) {
      expect(credencial.senha).toMatch(/^BV-[A-Za-z0-9_-]{24}$/)
      const usuario = banco.usuarios.find((item) => item.email === credencial.email)
      expect(bcrypt.compareSync(credencial.senha, usuario.senhaHash)).toBe(true)
      expect(texto).not.toContain(credencial.senha)
    }
    expect(saida).toMatch(/Contas criadas: 3/)
    expect(await readdir(path.join(sandbox.diretorio, 'dados'))).toEqual(['db.json']) // sem .tmp sobrando
  })

  test('integração: as credenciais geradas funcionam no login do servidor real', async () => {
    const sandbox = await novoSandbox(bancoBase())
    const { saida } = await executar(sandbox.diretorio)
    const [primeira] = credenciaisDe(saida)

    const servidor = await iniciarServidor({ caminhoBanco: sandbox.caminhoBanco, diretorio: path.join(sandbox.diretorio, 'dados') })
    try {
      const entrada = await servidor.api.post('/api/auth/entrar', { email: primeira.email, senha: primeira.senha })
      expect(entrada.status).toBe(200)
      expect(entrada.body.usuario).toMatchObject({ papel: 'profissional', email: primeira.email })
      expect(entrada.body.usuario.profissionalId).toMatch(/^prof-demo-/)

      const errada = await servidor.api.post('/api/auth/entrar', { email: primeira.email, senha: `${primeira.senha}x` })
      expect(errada.status).toBe(401)
    } finally {
      await servidor.parar({ limpar: false })
    }
  })

  test('é idempotente: repetir não altera o banco nem imprime senhas', async () => {
    const sandbox = await novoSandbox(bancoBase())
    await executar(sandbox.diretorio)
    const antes = await readFile(sandbox.caminhoBanco, 'utf8')

    const { codigo, saida } = await executar(sandbox.diretorio)
    expect(codigo).toBe(0)
    expect(saida).toMatch(/nenhuma senha foi alterada/)
    expect(credenciaisDe(saida)).toHaveLength(0)
    expect(await readFile(sandbox.caminhoBanco, 'utf8')).toBe(antes)
  })

  test('só cria conta para o perfil que ainda não tem e não altera as senhas existentes', async () => {
    const sandbox = await novoSandbox(bancoBase())
    await executar(sandbox.diretorio)
    const completo = await sandbox.lerBanco()
    const removida = completo.usuarios.find((u) => u.profissionalId === 'prof-demo-002')
    completo.usuarios = completo.usuarios.filter((u) => u.id !== removida.id)
    await writeFile(sandbox.caminhoBanco, JSON.stringify(completo, null, 2))

    const { codigo, saida } = await executar(sandbox.diretorio)
    expect(codigo).toBe(0)
    expect(credenciaisDe(saida).map((c) => c.email)).toEqual(['andre.martins@demo.bemviver.test'])

    const final = await sandbox.lerBanco()
    expect(final.usuarios).toHaveLength(3)
    for (const original of completo.usuarios) {
      expect(final.usuarios.find((u) => u.id === original.id).senhaHash).toBe(original.senhaHash)
    }
  })

  test('e-mail já ocupado por outra conta recebe sufixo com o final do id do perfil', async () => {
    const sandbox = await novoSandbox(bancoBase({
      usuarios: [{ id: 'u-x', nome: 'Outra', email: 'marina.duarte@demo.bemviver.test', senhaHash: 'x', papel: 'profissional', status: 'aprovado', profissionalId: 'prof-outro' }],
    }))
    const { codigo, saida } = await executar(sandbox.diretorio)
    expect(codigo).toBe(0)
    expect(credenciaisDe(saida).map((c) => c.email)).toContain('marina.duarte.001@demo.bemviver.test')
    const banco = await sandbox.lerBanco()
    expect(banco.usuarios.find((u) => u.id === 'u-x').senhaHash).toBe('x') // conta alheia intacta
  })

  test.each([
    ['perfil vinculado a conta que não é profissional', () => bancoBase({
      usuarios: [{ id: 'u-adm', email: 'adm@x.test', papel: 'administrador', profissionalId: 'prof-demo-001' }],
    }), /não é profissional/],
    ['banco sem nenhum perfil de demonstração', () => bancoBase({ profissionais: [perfil('prof-real-1', 'Dr. Real')] }), /Nenhum perfil de demonstração/],
    ['banco sem a lista "usuarios"', () => { const banco = bancoBase(); delete banco.usuarios; return banco }, /listas "profissionais" e "usuarios"/],
  ])('falha com mensagem clara e sem gravar nada: %s', async (_descricao, criarBanco, mensagem) => {
    const sandbox = await novoSandbox(criarBanco())
    const antes = await readFile(sandbox.caminhoBanco, 'utf8')
    const { codigo, saida } = await executar(sandbox.diretorio)
    expect(codigo).not.toBe(0)
    expect(saida).toMatch(mensagem)
    expect(await readFile(sandbox.caminhoBanco, 'utf8')).toBe(antes)
  })

  test('o db.json REAL do projeto não foi alterado por nenhum destes testes', () => {
    expect(sha(readFileSync(BANCO_REAL))).toBe(hashDoBancoRealAntes)
    expect(SENHA_PADRAO).toBeDefined()
  })
})
