/**
 * Contratos do front-end (sem navegador): os scripts de `scripts/` são scripts clássicos que
 * tocam o DOM no carregamento e não exportam nada, e não há jsdom instalado. Por isso aqui se
 * valida o que é verificável de forma estática e confiável:
 *   1. cada script compila (sem erro de sintaxe);
 *   2. cada `#id` buscado no JS existe no HTML que carrega o script;
 *   3. cada chamada de API do JS corresponde a uma rota REAL do servidor (método + caminho);
 *   4. regras de segurança/acessibilidade básicas.
 * Comportamento de interface (cliques, renderização) NÃO é coberto — ver RELATORIO-TESTES.md.
 */
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { RAIZ } = require('./ajudantes/servidor-de-teste')

const ler = (...partes) => fs.readFileSync(path.join(RAIZ, ...partes), 'utf8')
const paginas = fs.readdirSync(path.join(RAIZ, 'paginas')).filter((arquivo) => arquivo.endsWith('.html'))
const scriptsDoNavegador = ['acesso.js', 'app.js', 'assistente.js', 'painel-admin.js', 'painel-medico.js']

/** { 'acesso.js': ['acesso.html', 'cadastro-profissional.html'], ... } a partir das tags <script>. */
function paginasPorScript() {
  const mapa = {}
  for (const pagina of paginas) {
    for (const [, script] of ler('paginas', pagina).matchAll(/<script[^>]*\ssrc="\.\.\/scripts\/([\w-]+\.js)(?:\?[^"]*)?"/g)) {
      (mapa[script] ||= []).push(pagina)
    }
  }
  return mapa
}

describe('scripts do navegador', () => {
  test.each(scriptsDoNavegador)('%s compila sem erro de sintaxe', (script) => {
    expect(() => new vm.Script(ler('scripts', script), { filename: script })).not.toThrow()
  })

  test('toda tag <script> das páginas aponta para um arquivo existente', () => {
    const mapa = paginasPorScript()
    expect(Object.keys(mapa).sort()).toEqual([...scriptsDoNavegador].sort())
    for (const script of Object.keys(mapa)) expect(fs.existsSync(path.join(RAIZ, 'scripts', script))).toBe(true)
  })

  test('toda página inclui o <meta name="api-base"> apontando para a porta padrão do servidor', () => {
    for (const pagina of paginas) {
      expect(ler('paginas', pagina)).toMatch(/<meta name="api-base" content="http:\/\/localhost:3000\/api"/)
    }
  })
})

describe('contrato HTML ↔ JavaScript', () => {
  const mapa = paginasPorScript()

  test.each(scriptsDoNavegador)('todo #id usado em %s existe no HTML que o carrega', (script) => {
    const codigo = ler('scripts', script)
    const usados = new Set([
      ...[...codigo.matchAll(/querySelector(?:All)?\(\s*['"][^'"]*#([\w-]+)/g)].map((m) => m[1]),
      ...[...codigo.matchAll(/getElementById\(\s*['"]([\w-]+)['"]/g)].map((m) => m[1]),
    ])
    expect(usados.size).toBeGreaterThan(0)

    const html = mapa[script].map((pagina) => ler('paginas', pagina)).join('\n')
    const ausentes = [...usados].filter((id) => !new RegExp(`\\sid="${id}"`).test(html))
    expect(ausentes).toEqual([])
  })

  test('ids são únicos dentro de cada página', () => {
    for (const pagina of paginas) {
      const ids = [...ler('paginas', pagina).matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])
      const repetidos = ids.filter((id, i) => ids.indexOf(id) !== i)
      expect({ pagina, repetidos }).toEqual({ pagina, repetidos: [] })
    }
  })
})

describe('contrato front-end ↔ API', () => {
  const rotasDoServidor = [...ler('servidor', 'server.js').matchAll(/aplicativo\.(get|post|patch|put|delete)\('(\/api[^']*)'/g)]
    .map(([, metodo, rota]) => ({ metodo: metodo.toUpperCase(), padrao: rota.replace(/:\w+/g, ':p') }))

  function chamadasDe(script) {
    const codigo = ler('scripts', script)
    const chamadas = []
    for (const encontro of codigo.matchAll(/requisitarApi\(\s*([`'"])([^`'"]*)\1([\s\S]{0,300})/g)) {
      const caminho = encontro[2].replace(/\?.*$/, '').replace(/\$\{[^}]+\}/g, ':p')
      const metodo = encontro[3].match(/method:\s*['"](\w+)['"]/)?.[1]?.toUpperCase() || 'GET'
      chamadas.push({ metodo, caminho: `/api${caminho}` })
    }
    return chamadas
  }

  test.each(scriptsDoNavegador)('toda chamada de API de %s existe no servidor com o mesmo método', (script) => {
    const chamadas = chamadasDe(script)
    for (const { metodo, caminho } of chamadas) {
      const existe = rotasDoServidor.some((rota) => rota.metodo === metodo && rota.padrao === caminho)
      expect({ metodo, caminho, existe }).toEqual({ metodo, caminho, existe: true })
    }
  })

  test('o conjunto de chamadas foi realmente encontrado (o teste não é vazio)', () => {
    const total = scriptsDoNavegador.flatMap(chamadasDe)
    expect(total.length).toBeGreaterThanOrEqual(12)
    expect(total.map((c) => `${c.metodo} ${c.caminho}`)).toEqual(expect.arrayContaining([
      'POST /api/auth/entrar',
      'POST /api/agendamentos',
      'GET /api/admin/painel',
      'PATCH /api/admin/solicitacoes-profissionais/:p',
      'DELETE /api/medico/agendamentos/:p',
    ]))
  })
})

describe('segurança e qualidade básica do front-end', () => {
  test('nenhum script usa eval, new Function ou document.write', () => {
    for (const script of scriptsDoNavegador) {
      expect(ler('scripts', script)).not.toMatch(/\beval\s*\(|new Function\s*\(|document\.write\s*\(/)
    }
  })

  test('innerHTML só recebe texto estático já existente (dados de pacientes/profissionais usam textContent)', () => {
    const violacoes = []
    for (const script of scriptsDoNavegador) {
      ler('scripts', script).split('\n').forEach((texto, indice) => {
        if (!/innerHTML|insertAdjacentHTML|outerHTML/.test(texto)) return
        if (!/innerHTML\s*=\s*textoOriginal\b|textoOriginal\s*=\s*\w+\.innerHTML/.test(texto)) violacoes.push(`${script}:${indice + 1}`)
      })
    }
    expect(violacoes).toEqual([])
  })

  test('todas as páginas têm idioma, título, charset e viewport', () => {
    for (const pagina of paginas) {
      const html = ler('paginas', pagina)
      expect(html).toMatch(/<html[^>]*\slang="pt-BR"/)
      expect(html).toMatch(/<title>[^<]+<\/title>/)
      expect(html).toMatch(/<meta charset="utf-8"/i)
      expect(html).toMatch(/name="viewport"/)
    }
  })

  test('toda imagem tem texto alternativo e nenhum link target=_blank fica sem rel=noopener', () => {
    for (const pagina of paginas) {
      const html = ler('paginas', pagina)
      for (const [tag] of html.matchAll(/<img\b[^>]*>/g)) expect(tag).toMatch(/\salt="/)
      for (const [tag] of html.matchAll(/<a\b[^>]*target="_blank"[^>]*>/g)) expect(tag).toMatch(/rel="[^"]*noopener/)
    }
  })

  test('campos de senha usam type=password (não exibem a senha na tela)', () => {
    for (const pagina of ['acesso.html', 'cadastro-profissional.html']) {
      const campos = [...ler('paginas', pagina).matchAll(/<input\b[^>]*name="senha"[^>]*>/g)].map((m) => m[0])
      expect(campos.length).toBeGreaterThan(0)
      for (const campo of campos) expect(campo).toMatch(/type="password"/)
    }
  })
})
