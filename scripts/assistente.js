// Assistente de saúde: chat flutuante da página inicial.
// Fica dentro de uma função para não colidir com as constantes globais de app.js.
(() => {
  const elementoMetaApi = document.querySelector('meta[name="api-base"]')
  const apiLocal = new URL(elementoMetaApi?.content || 'http://localhost:3000/api')
  const API_BASE = ['localhost', '127.0.0.1'].includes(window.location.hostname)
    ? `${window.location.protocol}//${window.location.hostname}:${apiLocal.port || '3000'}/api`
    : `${window.location.origin}/api`

  const LIMITE_HISTORICO = 6
  const LIMITE_TEXTO_HISTORICO = 600
  const MENSAGEM_BOAS_VINDAS = 'Olá! Posso explicar para que serve um medicamento, tirar dúvidas gerais de saúde e indicar qual especialista procurar. '
    + 'Não indico remédios nem doses: isso é com seu médico ou farmacêutico.'
  const EXEMPLOS = [
    'Para que serve a losartana?',
    'Estou com manchas na pele. Qual especialista procuro?',
    'Quais são os efeitos comuns do ibuprofeno?',
  ]

  const botaoAbrir = document.querySelector('#assistente-abrir')
  const painel = document.querySelector('#assistente-painel')
  const botaoFechar = document.querySelector('#assistente-fechar')
  const botaoNova = document.querySelector('#assistente-nova')
  const conversa = document.querySelector('#assistente-conversa')
  const exemplos = document.querySelector('#assistente-sugestoes')
  const formulario = document.querySelector('#assistente-form')
  const campo = document.querySelector('#assistente-mensagem')
  const botaoEnviar = document.querySelector('#assistente-enviar')

  // A conversa vive só na memória desta aba: nada é salvo no navegador.
  let historico = []
  let enviando = false

  async function requisitarApi(caminho, opcoes = {}) {
    let resposta
    const cabecalhos = { Accept: 'application/json', ...opcoes.headers }
    if (opcoes.body) cabecalhos['Content-Type'] = 'application/json'

    try {
      resposta = await fetch(`${API_BASE}${caminho}`, { ...opcoes, credentials: 'include', headers: cabecalhos })
    } catch {
      throw new Error('Não foi possível conectar à API local. Inicie o servidor com “npm run api” e tente novamente.')
    }

    const dados = await resposta.json().catch(() => ({}))
    if (!resposta.ok) {
      throw new Error(dados.erro || 'Não foi possível concluir esta ação. Tente novamente.')
    }
    return dados
  }

  // ── renderização segura (apenas nós de texto criados pelo DOM; nada de HTML vindo da IA) ──────

  function escreverLinha(elemento, linha) {
    for (const trecho of linha.split(/(\*\*[^*]+\*\*)/)) {
      if (!trecho) continue
      if (/^\*\*[^*]+\*\*$/.test(trecho)) {
        const negrito = document.createElement('strong')
        negrito.textContent = trecho.slice(2, -2)
        elemento.append(negrito)
      } else {
        elemento.append(document.createTextNode(trecho))
      }
    }
  }

  function escreverTexto(destino, texto) {
    let lista = null
    for (const linhaBruta of texto.split('\n')) {
      const linha = linhaBruta.trim()
      if (!linha) {
        lista = null
        continue
      }
      const item = linha.match(/^[-•*]\s+(.*)$/)
      if (item) {
        if (!lista) {
          lista = document.createElement('ul')
          destino.append(lista)
        }
        const li = document.createElement('li')
        escreverLinha(li, item[1])
        lista.append(li)
      } else {
        lista = null
        const paragrafo = document.createElement('p')
        escreverLinha(paragrafo, linha)
        destino.append(paragrafo)
      }
    }
  }

  function rolarParaOFim() {
    conversa.scrollTop = conversa.scrollHeight
  }

  function adicionarMensagem(papel, texto, classeExtra = '') {
    const balao = document.createElement('div')
    balao.className = `assistente-msg assistente-msg-${papel} ${classeExtra}`.trim()
    escreverTexto(balao, texto)
    conversa.append(balao)
    rolarParaOFim()
    return balao
  }

  function irParaEspecialidade(nome) {
    const atalho = [...document.querySelectorAll('.atalho-especialidade')]
      .find((botao) => botao.dataset.especialidade === nome)
    if (atalho) {
      atalho.click()
    } else {
      const seletor = document.querySelector('#especialidade')
      if (seletor) {
        seletor.value = nome
        seletor.dispatchEvent(new Event('change'))
      }
      document.querySelector('#resultados')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
    // Em telas pequenas o painel cobriria os resultados.
    if (window.matchMedia('(max-width: 720px)').matches) fecharPainel()
  }

  function adicionarResposta(dados) {
    const balao = adicionarMensagem('assistente', dados.resposta, dados.urgencia === 'emergencia' ? 'assistente-msg-urgente' : '')

    if (Array.isArray(dados.especialidades) && dados.especialidades.length) {
      const acoes = document.createElement('div')
      acoes.className = 'assistente-especialidades'
      for (const nome of dados.especialidades) {
        const botao = document.createElement('button')
        botao.type = 'button'
        botao.className = 'assistente-especialidade'
        botao.textContent = `Ver profissionais: ${nome}`
        botao.addEventListener('click', () => irParaEspecialidade(nome))
        acoes.append(botao)
      }
      balao.append(acoes)
    }

    if (dados.aviso) {
      const aviso = document.createElement('p')
      aviso.className = 'assistente-nota'
      aviso.textContent = dados.aviso
      balao.append(aviso)
    }
    rolarParaOFim()
  }

  // ── comportamento ─────────────────────────────────────────────────────────────────────

  function definirEnviando(valor) {
    enviando = valor
    botaoEnviar.disabled = valor
    campo.readOnly = valor
    conversa.setAttribute('aria-busy', String(valor))
  }

  function mostrarExemplos() {
    exemplos.replaceChildren()
    for (const texto of EXEMPLOS) {
      const botao = document.createElement('button')
      botao.type = 'button'
      botao.className = 'assistente-exemplo'
      botao.textContent = texto
      botao.addEventListener('click', () => {
        campo.value = texto
        formulario.requestSubmit()
      })
      exemplos.append(botao)
    }
  }

  function reiniciarConversa() {
    historico = []
    conversa.replaceChildren()
    adicionarMensagem('assistente', MENSAGEM_BOAS_VINDAS)
    mostrarExemplos()
  }

  async function enviarPergunta(evento) {
    evento.preventDefault()
    const texto = campo.value.trim()
    if (!texto || enviando) return

    definirEnviando(true)
    exemplos.replaceChildren()
    adicionarMensagem('usuario', texto)
    campo.value = ''
    const digitando = adicionarMensagem('assistente', 'Digitando…', 'assistente-msg-digitando')

    try {
      const dados = await requisitarApi('/assistente', {
        method: 'POST',
        body: JSON.stringify({ mensagem: texto, historico: historico.slice(-LIMITE_HISTORICO) }),
      })
      digitando.remove()
      adicionarResposta(dados)
      historico.push(
        { papel: 'usuario', texto: texto.slice(0, LIMITE_TEXTO_HISTORICO) },
        { papel: 'assistente', texto: dados.resposta.slice(0, LIMITE_TEXTO_HISTORICO) },
      )
      historico = historico.slice(-LIMITE_HISTORICO)
    } catch (erro) {
      digitando.remove()
      adicionarMensagem('assistente', erro.message, 'assistente-msg-erro')
      campo.value = texto
    } finally {
      definirEnviando(false)
      campo.focus()
    }
  }

  function abrirPainel() {
    painel.hidden = false
    botaoAbrir.setAttribute('aria-expanded', 'true')
    if (!conversa.childElementCount) reiniciarConversa()
    campo.focus()
  }

  function fecharPainel() {
    painel.hidden = true
    botaoAbrir.setAttribute('aria-expanded', 'false')
  }

  for (const gatilho of document.querySelectorAll('[data-abrir-assistente]')) {
    gatilho.addEventListener('click', (evento) => {
      evento.preventDefault()
      if (painel.hidden) abrirPainel()
      else if (gatilho === botaoAbrir) fecharPainel()
      else campo.focus()
    })
  }
  botaoFechar.addEventListener('click', () => {
    fecharPainel()
    botaoAbrir.focus()
  })
  botaoNova.addEventListener('click', reiniciarConversa)
  formulario.addEventListener('submit', enviarPergunta)
  campo.addEventListener('keydown', (evento) => {
    if (evento.key === 'Enter' && !evento.shiftKey && !evento.isComposing) {
      evento.preventDefault()
      formulario.requestSubmit()
    }
  })
  painel.addEventListener('keydown', (evento) => {
    if (evento.key === 'Escape') {
      fecharPainel()
      botaoAbrir.focus()
    }
  })
})()
