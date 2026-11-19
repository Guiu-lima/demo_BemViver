'use strict'
/**
 * Cobertura do servidor, medido com a cobertura V8 nativa do Node nos processos filhos
 * que os testes iniciam (o Jest só enxerga o próprio processo, onde server.js nunca roda).
 * Usa apenas pacotes que já acompanham o Jest (v8-to-istanbul, istanbul-lib-*).
 *
 * Uso: npm run test:cobertura   →   relatório de texto + coverage/lcov-report (HTML)
 */
const { spawnSync } = require('node:child_process')
const { mkdtempSync, readdirSync, readFileSync, rmSync } = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { fileURLToPath } = require('node:url')
const v8ToIstanbul = require('v8-to-istanbul')
const libCoverage = require('istanbul-lib-coverage')
const libReport = require('istanbul-lib-report')
const reports = require('istanbul-reports')

const raiz = path.resolve(__dirname, '..', '..')
const alvo = path.join(raiz, 'servidor', 'server.js')
const pasta = mkdtempSync(path.join(os.tmpdir(), 'bemviver-v8-'))

const execucao = spawnSync(process.execPath, [path.join(raiz, 'node_modules', 'jest', 'bin', 'jest.js'), '--runInBand', ...process.argv.slice(2)], {
  cwd: raiz,
  stdio: 'inherit',
  env: { ...process.env, BV_COBERTURA_DIR: pasta },
})

async function main() {
  const mapa = libCoverage.createCoverageMap({})
  for (const arquivo of readdirSync(pasta).filter((nome) => nome.startsWith('coverage-'))) {
    const { result } = JSON.parse(readFileSync(path.join(pasta, arquivo), 'utf8'))
    const script = result.find((item) => item.url.startsWith('file:') && fileURLToPath(item.url) === alvo)
    if (!script) continue // processo que falhou antes de carregar o servidor
    const conversor = v8ToIstanbul(alvo, 0, undefined)
    await conversor.load()
    conversor.applyCoverage(script.functions)
    mapa.merge(conversor.toIstanbul())
  }
  const contexto = libReport.createContext({ dir: path.join(raiz, 'coverage'), coverageMap: mapa })
  reports.create('text').execute(contexto)
  reports.create('html').execute(contexto)
  rmSync(pasta, { recursive: true, force: true })
  process.exit(execucao.status ?? 1)
}
main().catch((erro) => { console.error(erro); process.exit(1) })
