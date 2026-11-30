'use strict'

/**
 * Fixtures do Playwright compartilhadas por todas as telas.
 *
 *  servidor      servidor real + banco temporário (um por teste, isolamento total)
 *  page          página já "ligada" ao servidor (ver `prepararContexto`)
 *  ir(pagina)    abre `paginas/<pagina>` no servidor do teste
 *  entrarComo()  injeta o cookie de sessão de uma conta semeada (sem passar pela tela de acesso)
 *  api           cliente HTTP (com Origin válido) para preparar/consultar estado fora da interface
 *  dialogos      registra e responde alert/confirm/prompt do navegador
 *  novoContexto  segundo navegador isolado (ex.: paciente × profissional no mesmo teste)
 */
const { test: base, expect, request } = require('@playwright/test')
const {
  TOKENS, criarBanco, criarGeminiFalso, iniciarServidor,
} = require('./ajudantes/servidor-e2e.cjs')

/**
 * As páginas trazem `<meta name="api-base" content="http://localhost:3000/api">` e os scripts só
 * usam a PORTA dessa meta. Como cada teste sobe o servidor em uma porta livre, o HTML é reescrito
 * em trânsito para apontar para essa porta — sem tocar no código de produção.
 * Qualquer pedido a hosts externos (foto do Unsplash etc.) é bloqueado: nada depende da internet.
 */
async function prepararContexto(contexto, servidor) {
  await contexto.route('**/*', async (rota) => {
    const requisicao = rota.request()
    const { hostname } = new URL(requisicao.url())
    if (hostname !== '127.0.0.1') {
      await rota.abort()
      return
    }
    if (requisicao.resourceType() === 'document') {
      const resposta = await rota.fetch()
      const html = (await resposta.text())
        .replaceAll('http://localhost:3000/api', `http://127.0.0.1:${servidor.porta}/api`)
      await rota.fulfill({ response: resposta, body: html })
      return
    }
    await rota.continue()
  })
}

const test = base.extend({
  // Sobrescreva em um arquivo de teste (test.extend) para mudar o ambiente do servidor.
  opcoesServidor: async ({}, use) => { await use({}) },

  geminiFalso: async ({}, use) => {
    const falso = criarGeminiFalso()
    falso.url = await falso.iniciar()
    await use(falso)
    await falso.parar()
  },

  servidor: async ({ opcoesServidor }, use) => {
    const servidor = await iniciarServidor({ banco: criarBanco(), ...opcoesServidor })
    await use(servidor)
    await servidor.parar()
  },

  context: async ({ context, servidor }, use) => {
    await prepararContexto(context, servidor)
    await use(context)
  },

  ir: async ({ page, servidor }, use) => {
    await use((pagina) => page.goto(`${servidor.url}/${pagina}`))
  },

  entrarComo: async ({ context, servidor }, use) => {
    await use((conta) => context.addCookies([{ name: 'bv_sessao', value: TOKENS[conta], url: servidor.url }]))
  },

  api: async ({ servidor }, use) => {
    const contexto = await request.newContext({
      baseURL: servidor.url,
      extraHTTPHeaders: { Origin: servidor.url },
    })
    await use(contexto)
    await contexto.dispose()
  },

  dialogos: [async ({ page }, use) => {
    const estado = { registro: [], confirmar: true, textoDoPrompt: '' }
    page.on('dialog', async (dialogo) => {
      estado.registro.push({ tipo: dialogo.type(), mensagem: dialogo.message() })
      if (dialogo.type() === 'confirm' && !estado.confirmar) await dialogo.dismiss()
      else if (dialogo.type() === 'prompt') await dialogo.accept(estado.textoDoPrompt)
      else await dialogo.accept()
    })
    await use(estado)
  }, { auto: true }],

  novoContexto: async ({ browser, servidor }, use) => {
    const abertos = []
    await use(async () => {
      const contexto = await browser.newContext({ locale: 'pt-BR', permissions: ['camera', 'microphone'] })
      await prepararContexto(contexto, servidor)
      abertos.push(contexto)
      const pagina = await contexto.newPage()
      pagina.on('dialog', (dialogo) => dialogo.accept())
      return pagina
    })
    for (const contexto of abertos) await contexto.close()
  },
})

module.exports = { test, expect, request }
