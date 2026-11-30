'use strict'

/**
 * Verificações transversais nas 5 telas: responsividade, acessibilidade básica e saúde técnica
 * (nenhum erro de JavaScript, nenhuma requisição local falhando).
 */
const { test, expect } = require('./fixtures.cjs')

const TELAS = [
  { nome: 'Início', caminho: 'index.html', conta: null },
  { nome: 'Acesso da equipe', caminho: 'acesso.html', conta: null },
  { nome: 'Acesso administrativo', caminho: 'acesso.html?perfil=administrador', conta: null },
  { nome: 'Cadastro profissional', caminho: 'cadastro-profissional.html', conta: null },
  { nome: 'Painel médico', caminho: 'painel-medico.html', conta: 'medico1' },
  { nome: 'Painel administrativo', caminho: 'painel-admin.html', conta: 'admin' },
]

const LARGURAS = [
  ['celular', 375, 812],
  ['tablet', 768, 1024],
  ['desktop', 1440, 900],
]

/** Espera a tela terminar de carregar os dados (indicadores/listas) antes de medir. */
async function abrirTela(page, ir, entrarComo, tela) {
  if (tela.conta) await entrarComo(tela.conta)
  await ir(tela.caminho)
  await page.waitForLoadState('networkidle')
  await expect(page.locator('h1')).toBeVisible()
}

for (const tela of TELAS) {
  test.describe(tela.nome, () => {
    for (const [rotulo, largura, altura] of LARGURAS) {
      test(`sem rolagem horizontal no ${rotulo} (${largura}px)`, async ({ page, ir, entrarComo }) => {
        await page.setViewportSize({ width: largura, height: altura })
        await abrirTela(page, ir, entrarComo, tela)

        const { rolagem, janela } = await page.evaluate(() => ({
          rolagem: document.documentElement.scrollWidth,
          janela: window.innerWidth,
        }))
        expect(rolagem, `a página tem ${rolagem}px de largura numa janela de ${janela}px`).toBeLessThanOrEqual(janela)
      })
    }

    test('acessibilidade básica: idioma, um único h1, imagens com alt, controles com nome', async ({ page, ir, entrarComo }) => {
      await abrirTela(page, ir, entrarComo, tela)

      await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR')
      await expect(page.locator('h1')).toHaveCount(1)

      const problemas = await page.evaluate(() => {
        const achados = []
        const descrever = (elemento) => `${elemento.tagName.toLowerCase()}${elemento.id ? `#${elemento.id}` : ''}${elemento.className && typeof elemento.className === 'string' ? `.${elemento.className.split(' ')[0]}` : ''}`
        for (const imagem of document.querySelectorAll('img')) {
          if (!imagem.hasAttribute('alt')) achados.push(`imagem sem alt: ${descrever(imagem)}`)
        }
        for (const controle of document.querySelectorAll('input:not([type="hidden"]), select, textarea')) {
          const nome = controle.labels?.length || controle.getAttribute('aria-label') || controle.getAttribute('aria-labelledby') || controle.title
          if (!nome) achados.push(`campo sem rótulo: ${descrever(controle)}`)
        }
        for (const elemento of document.querySelectorAll('button, a[href]')) {
          const nome = elemento.innerText.trim() || elemento.getAttribute('aria-label') || elemento.title
          if (!nome) achados.push(`botão/link sem nome: ${descrever(elemento)}`)
        }
        return achados
      })
      expect(problemas).toEqual([])
    })

    test('carrega sem erros de JavaScript nem requisições locais falhando', async ({ page, ir, entrarComo }) => {
      const problemas = []
      const local = (endereco) => { try { return new URL(endereco).hostname === '127.0.0.1' } catch { return false } }
      page.on('pageerror', (erro) => problemas.push(`erro de JavaScript: ${erro.message}`))
      page.on('console', (mensagem) => {
        if (mensagem.type() === 'error' && (!mensagem.location().url || local(mensagem.location().url))
          && !mensagem.location().url.includes('favicon')) problemas.push(`console.error: ${mensagem.text()}`)
      })
      page.on('requestfailed', (requisicao) => { if (local(requisicao.url())) problemas.push(`falhou: ${requisicao.url()}`) })
      page.on('response', (resposta) => {
        if (local(resposta.url()) && resposta.status() >= 400 && !resposta.url().includes('favicon')) {
          problemas.push(`HTTP ${resposta.status()}: ${resposta.url()}`)
        }
      })

      await abrirTela(page, ir, entrarComo, tela)
      expect(problemas).toEqual([])
    })
  })
}
