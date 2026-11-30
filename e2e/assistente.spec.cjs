'use strict'

/**
 * Tela 1b — Assistente de saúde (chat flutuante da página inicial: scripts/assistente.js).
 *
 * O servidor real é iniciado com GEMINI_API_URL apontando para um "Gemini falso" local:
 * nenhuma pergunta sai para a internet e o teste vê exatamente o que o servidor enviou ao provedor.
 */
const { test: base, expect } = require('./fixtures.cjs')

const AVISO = 'Informação educativa: não substitui consulta com médico ou farmacêutico.'
const BOAS_VINDAS = 'Olá! Posso explicar para que serve um medicamento'

const comIA = (env = {}) => base.extend({
  opcoesServidor: async ({ geminiFalso }, use) => {
    await use({ env: { GEMINI_API_KEY: 'chave-e2e', GEMINI_API_URL: geminiFalso.url, ...env } })
  },
})
const test = comIA()

const painel = (page) => page.locator('#assistente-painel')
const campo = (page) => page.getByLabel('Sua pergunta')
const balaoUsuario = (page) => page.locator('.assistente-msg-usuario')
const balaoAssistente = (page) => page.locator('.assistente-msg-assistente')

async function abrirAssistente(page) {
  await page.getByRole('button', { name: 'Assistente de saúde', exact: true }).click()
  await expect(painel(page)).toBeVisible()
}

/**
 * Envia a pergunta e, por padrão, espera a resposta terminar (aria-busy volta a "false").
 * Atenção: o balão "Digitando…" também é um balão do assistente, então contar balões não
 * indica que a resposta chegou.
 */
async function perguntar(page, texto, { aguardar = true } = {}) {
  await campo(page).fill(texto)
  await page.getByRole('button', { name: 'Enviar' }).click()
  if (aguardar) await expect(page.locator('#assistente-conversa')).toHaveAttribute('aria-busy', 'false')
}

const textoEnviado = (falso, indice = 0) => JSON.stringify(falso.chamadas[indice]?.corpo)

test.describe('abrir e fechar', () => {
  test('começa fechado; o botão flutuante abre com boas-vindas, exemplos e foco no campo', async ({ page, ir }) => {
    await ir('index.html')
    await expect(painel(page)).toBeHidden()

    const abrir = page.locator('#assistente-abrir')
    await abrir.click()
    await expect(painel(page)).toBeVisible()
    await expect(abrir).toHaveAttribute('aria-expanded', 'true')
    await expect(balaoAssistente(page)).toHaveCount(1)
    await expect(balaoAssistente(page)).toContainText(BOAS_VINDAS)
    await expect(page.locator('.assistente-exemplo')).toHaveText([
      'Para que serve a losartana?',
      'Estou com manchas na pele. Qual especialista procuro?',
      'Quais são os efeitos comuns do ibuprofeno?',
    ])
    await expect(campo(page)).toBeFocused()
    await expect(page.locator('.assistente-aviso')).toContainText('Emergência? Ligue 192')
  })

  test('o link do menu abre o painel; o botão flutuante alterna; × e Escape fecham devolvendo o foco', async ({ page, ir }) => {
    await ir('index.html')
    const abrir = page.locator('#assistente-abrir')

    await page.getByRole('navigation', { name: 'Navegação principal' }).getByRole('link', { name: 'Assistente de saúde' }).click()
    await expect(painel(page)).toBeVisible()

    await abrir.click() // alterna: fecha
    await expect(painel(page)).toBeHidden()
    await expect(abrir).toHaveAttribute('aria-expanded', 'false')

    await abrir.click()
    await page.getByRole('button', { name: 'Fechar assistente' }).click()
    await expect(painel(page)).toBeHidden()
    await expect(abrir).toBeFocused()

    await abrir.click()
    await campo(page).press('Escape')
    await expect(painel(page)).toBeHidden()
    await expect(abrir).toBeFocused()
  })

  test('reabrir mantém a conversa (só "Nova conversa" a apaga)', async ({ page, ir }) => {
    await ir('index.html')
    await abrirAssistente(page)
    await perguntar(page, 'Para que serve a losartana?')
    await expect(balaoAssistente(page)).toHaveCount(2)

    await page.getByRole('button', { name: 'Fechar assistente' }).click()
    await abrirAssistente(page)
    await expect(balaoUsuario(page)).toHaveText('Para que serve a losartana?')
    await expect(balaoAssistente(page)).toHaveCount(2)
  })
})

test.describe('perguntas e respostas', () => {
  test('resposta formatada (negrito e lista), aviso fixo e botão da especialidade (só as que existem no catálogo)', async ({ page, ir, geminiFalso }) => {
    geminiFalso.responder({
      resposta: 'Use **protetor solar** todos os dias.\n- Evite o sol forte\n- Hidrate a pele',
      // "Astrologia" não existe no catálogo e "dermatologia" repetida/sem acento canônico é normalizada.
      especialidades: ['dermatologia', 'Astrologia', 'Dermatologia'],
      urgencia: 'rotina',
    })
    await ir('index.html')
    await abrirAssistente(page)
    await perguntar(page, 'Estou com manchas na pele.')

    await expect(balaoUsuario(page)).toHaveText('Estou com manchas na pele.')
    const resposta = balaoAssistente(page).last()
    await expect(resposta.locator('strong')).toHaveText('protetor solar')
    await expect(resposta.locator('ul li')).toHaveText(['Evite o sol forte', 'Hidrate a pele'])
    await expect(resposta.locator('.assistente-nota')).toContainText(AVISO)
    await expect(resposta.locator('.assistente-especialidade')).toHaveText(['Ver profissionais: Dermatologia'])
    await expect(page.locator('.assistente-msg-digitando')).toHaveCount(0)
    await expect(page.locator('.assistente-exemplo')).toHaveCount(0) // exemplos somem após a 1ª pergunta
    await expect(campo(page)).toHaveValue('')
    await expect(campo(page)).toBeFocused()
  })

  test('"Ver profissionais" aplica o filtro de especialidade na busca da página', async ({ page, ir, geminiFalso }) => {
    geminiFalso.responder({ resposta: 'Procure um dermatologista.', especialidades: ['Dermatologia'], urgencia: 'rotina' })
    await ir('index.html')
    await abrirAssistente(page)
    await perguntar(page, 'Manchas na pele, qual especialista?')
    await page.getByRole('button', { name: 'Ver profissionais: Dermatologia' }).click()

    await expect(page.getByLabel('Escolha uma especialidade')).toHaveValue('Dermatologia')
    await expect(page.locator('.nome-profissional')).toHaveText(['Dr. Bruno Dermato'])
    await expect(painel(page)).toBeVisible() // em tela larga o painel continua aberto
  })

  test('em tela pequena o painel fecha para não cobrir os resultados', async ({ page, ir, geminiFalso }) => {
    geminiFalso.responder({ resposta: 'Procure um cardiologista.', especialidades: ['Cardiologia'], urgencia: 'rotina' })
    await page.setViewportSize({ width: 600, height: 900 })
    await ir('index.html')
    await abrirAssistente(page)
    await perguntar(page, 'Dor no coração há semanas, quem procuro?')
    await page.getByRole('button', { name: 'Ver profissionais: Cardiologia' }).click()

    await expect(painel(page)).toBeHidden()
    await expect(page.locator('.nome-profissional')).toHaveText(['Dr. Diego Cardio'])
  })

  test('clicar num exemplo envia a pergunta na hora', async ({ page, ir, geminiFalso }) => {
    await ir('index.html')
    await abrirAssistente(page)
    await page.getByRole('button', { name: 'Para que serve a losartana?' }).click()

    await expect(balaoUsuario(page)).toHaveText('Para que serve a losartana?')
    await expect(page.locator('#assistente-conversa')).toHaveAttribute('aria-busy', 'false')
    await expect(page.locator('.assistente-msg-digitando')).toHaveCount(0)
    await expect.poll(() => geminiFalso.chamadas.length).toBe(1)
    expect(textoEnviado(geminiFalso)).toContain('Para que serve a losartana?')
  })

  test('Enter envia; Shift+Enter quebra a linha; pergunta vazia não é enviada', async ({ page, ir, geminiFalso }) => {
    await ir('index.html')
    await abrirAssistente(page)

    await campo(page).press('Enter') // vazio: bloqueado pela validação do formulário
    await expect(balaoUsuario(page)).toHaveCount(0)

    await campo(page).fill('linha 1')
    await campo(page).press('Shift+Enter')
    await campo(page).pressSequentially('linha 2')
    await expect(campo(page)).toHaveValue('linha 1\nlinha 2')
    expect(geminiFalso.chamadas).toHaveLength(0)

    await campo(page).press('Enter')
    await expect(balaoUsuario(page)).toHaveCount(1)
    await expect.poll(() => geminiFalso.chamadas.length).toBe(1)
  })

  test('o campo limita a pergunta a 500 caracteres', async ({ page, ir }) => {
    await ir('index.html')
    await abrirAssistente(page)
    await expect(campo(page)).toHaveAttribute('maxlength', '500')
    await expect(campo(page)).toHaveAttribute('required', '')
  })

  test('durante o envio o botão e o campo ficam bloqueados e aparece "Digitando…"', async ({ page, ir }) => {
    await page.route('**/api/assistente', async (rota) => {
      await new Promise((resolver) => { setTimeout(resolver, 700) })
      await rota.fallback()
    })
    await ir('index.html')
    await abrirAssistente(page)
    await perguntar(page, 'Para que serve a losartana?', { aguardar: false })

    await expect(page.locator('.assistente-msg-digitando')).toHaveText('Digitando…')
    await expect(page.getByRole('button', { name: 'Enviar' })).toBeDisabled()
    await expect(campo(page)).toHaveJSProperty('readOnly', true)
    await expect(page.locator('#assistente-conversa')).toHaveAttribute('aria-busy', 'true')

    await expect(page.locator('.assistente-msg-digitando')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Enviar' })).toBeEnabled()
    await expect(page.locator('#assistente-conversa')).toHaveAttribute('aria-busy', 'false')
  })
})

test.describe('histórico e privacidade', () => {
  test('a segunda pergunta leva o histórico; "Nova conversa" zera tudo', async ({ page, ir, geminiFalso }) => {
    geminiFalso.responder({ resposta: 'Primeira resposta do modelo.', especialidades: [], urgencia: 'nenhuma' })
    await ir('index.html')
    await abrirAssistente(page)

    await perguntar(page, 'Primeira pergunta sobre ibuprofeno')
    await expect(balaoAssistente(page)).toHaveCount(2)
    await perguntar(page, 'Segunda pergunta')
    await expect(balaoAssistente(page)).toHaveCount(3)

    expect(textoEnviado(geminiFalso, 0)).not.toContain('Primeira resposta do modelo.')
    expect(textoEnviado(geminiFalso, 1)).toContain('Primeira pergunta sobre ibuprofeno')
    expect(textoEnviado(geminiFalso, 1)).toContain('Primeira resposta do modelo.')

    await page.getByRole('button', { name: 'Nova conversa' }).click()
    await expect(balaoUsuario(page)).toHaveCount(0)
    await expect(balaoAssistente(page)).toHaveCount(1)
    await expect(balaoAssistente(page)).toContainText(BOAS_VINDAS)
    await expect(page.locator('.assistente-exemplo')).toHaveCount(3)

    await perguntar(page, 'Pergunta depois do reinício')
    await expect(balaoAssistente(page)).toHaveCount(2)
    expect(textoEnviado(geminiFalso, 2)).not.toContain('Primeira pergunta sobre ibuprofeno')
  })

  test('e-mail, CPF e telefone são removidos antes de a pergunta sair do servidor', async ({ page, ir, geminiFalso }) => {
    await ir('index.html')
    await abrirAssistente(page)
    await perguntar(page, 'Meu e-mail é joao.silva@exemplo.com, CPF 123.456.789-09, telefone (11) 98888-7777. Posso tomar dipirona?')
    await expect(balaoAssistente(page)).toHaveCount(2)

    const enviado = textoEnviado(geminiFalso)
    expect(enviado).toContain('[e-mail removido]')
    expect(enviado).toContain('[CPF removido]')
    expect(enviado).toContain('[telefone removido]')
    expect(enviado).not.toContain('joao.silva@exemplo.com')
    expect(enviado).not.toContain('123.456.789-09')
    expect(enviado).not.toContain('98888-7777')
  })

  test('resposta com HTML do modelo é exibida como texto (sem executar script)', async ({ page, ir, geminiFalso }) => {
    geminiFalso.responder({
      resposta: '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script> **ok**',
      especialidades: [],
      urgencia: 'nenhuma',
    })
    await ir('index.html')
    await abrirAssistente(page)
    await perguntar(page, 'Teste de segurança')

    const resposta = balaoAssistente(page).last()
    await expect(resposta).toContainText('<img src=x onerror=')
    await expect(page.locator('#assistente-conversa img, #assistente-conversa script')).toHaveCount(0)
    expect(await page.evaluate(() => window.__xss)).toBeUndefined()
  })
})

test.describe('emergências (triagem local, sem chamar o provedor)', () => {
  test('sintoma grave mostra alerta destacado com o 192 e não consulta a IA', async ({ page, ir, geminiFalso }) => {
    await ir('index.html')
    await abrirAssistente(page)
    await perguntar(page, 'Estou com dor forte no peito e falta de ar')

    const alerta = page.locator('.assistente-msg-urgente')
    await expect(alerta).toBeVisible()
    await expect(alerta).toContainText('192')
    await expect(alerta.locator('.assistente-especialidade')).toHaveCount(0)
    expect(geminiFalso.chamadas).toHaveLength(0)
  })

  test('sofrimento emocional grave mostra o CVV (188) e não consulta a IA', async ({ page, ir, geminiFalso }) => {
    await ir('index.html')
    await abrirAssistente(page)
    await perguntar(page, 'não quero mais viver')

    const alerta = page.locator('.assistente-msg-urgente')
    await expect(alerta).toContainText('CVV no 188')
    expect(geminiFalso.chamadas).toHaveLength(0)
  })

  test('urgência "emergencia" vinda do modelo também é destacada e cita o 192', async ({ page, ir, geminiFalso }) => {
    geminiFalso.responder({ resposta: 'Procure atendimento agora.', especialidades: [], urgencia: 'emergencia' })
    await ir('index.html')
    await abrirAssistente(page)
    await perguntar(page, 'Meu braço está formigando há horas')

    const alerta = page.locator('.assistente-msg-urgente')
    await expect(alerta).toContainText('ligue 192')
  })
})

test.describe('erros do serviço', () => {
  test('limite gratuito do provedor (429) mostra mensagem amigável e devolve o texto ao campo', async ({ page, ir, geminiFalso }) => {
    geminiFalso.responder(() => ({ status: 429, corpo: { error: { status: 'RESOURCE_EXHAUSTED' } } }))
    await ir('index.html')
    await abrirAssistente(page)
    await perguntar(page, 'Para que serve a losartana?')

    await expect(page.locator('.assistente-msg-erro')).toHaveText(
      'O assistente atingiu o limite gratuito de uso por agora. Tente de novo em alguns minutos.',
    )
    await expect(campo(page)).toHaveValue('Para que serve a losartana?')
    await expect(page.getByRole('button', { name: 'Enviar' })).toBeEnabled()
  })

  test('provedor instável (500) mostra mensagem amigável sem detalhes técnicos', async ({ page, ir, geminiFalso }) => {
    geminiFalso.responder(() => ({ status: 500, corpo: { error: { status: 'INTERNAL', message: 'detalhe interno secreto' } } }))
    await ir('index.html')
    await abrirAssistente(page)
    await perguntar(page, 'Para que serve a losartana?')

    await expect(page.locator('.assistente-msg-erro')).toHaveText('O serviço de IA está instável no momento. Tente novamente em instantes.')
    await expect(page.locator('#assistente-conversa')).not.toContainText('detalhe interno secreto')
  })

  test('API fora do ar mostra como iniciar o servidor', async ({ page, ir }) => {
    await ir('index.html')
    await abrirAssistente(page)
    await page.route('**/api/assistente', (rota) => rota.abort())
    await perguntar(page, 'Para que serve a losartana?')

    await expect(page.locator('.assistente-msg-erro')).toContainText('Não foi possível conectar à API local')
  })
})

base.describe('servidor sem GEMINI_API_KEY', () => {
  base('mostra que o assistente ainda não foi configurado e preserva a pergunta digitada', async ({ page, ir }) => {
    await ir('index.html')
    await abrirAssistente(page)
    await perguntar(page, 'Para que serve a losartana?')

    await expect(page.locator('.assistente-msg-erro')).toHaveText('O assistente de saúde ainda não foi configurado neste servidor.')
    await expect(campo(page)).toHaveValue('Para que serve a losartana?')
  })

  base('a triagem de emergência continua funcionando sem a chave', async ({ page, ir }) => {
    await ir('index.html')
    await abrirAssistente(page)
    await perguntar(page, 'meu filho desmaiou agora')

    await expect(page.locator('.assistente-msg-urgente')).toContainText('192')
  })
})

comIA({ ASSISTENTE_LIMITE: '1' }).describe('limite de perguntas por endereço', () => {
  comIA({ ASSISTENTE_LIMITE: '1' })('a segunda pergunta seguida é barrada com aviso para aguardar', async ({ page, ir }) => {
    await ir('index.html')
    await abrirAssistente(page)
    await perguntar(page, 'Primeira pergunta')
    await expect(balaoAssistente(page)).toHaveCount(2)

    await perguntar(page, 'Segunda pergunta')
    await expect(page.locator('.assistente-msg-erro')).toHaveText(
      'Muitas perguntas em pouco tempo. Aguarde alguns minutos e tente novamente.',
    )
  })
})
