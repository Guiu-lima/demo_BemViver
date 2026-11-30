'use strict'

/**
 * Jornada completa entre todas as telas, com três pessoas em navegadores isolados:
 *   profissional (cadastro → acesso → painel médico) · administrador (painel admin) · paciente (início).
 */
const { test, expect } = require('./fixtures.cjs')
const { SENHA, dataEmDias } = require('./ajudantes/servidor-e2e.cjs')

const NOVO = {
  nome: 'Dra. Nova Especialista',
  email: 'nova.especialista@exemplo.com',
  especialidade: 'Hematologia',
  cidade: 'Salvador',
  crm: '445566',
  uf: 'BA',
}

test('cadastro → aprovação → agenda aberta → paciente agenda → profissional cancela → administrador acompanha', async ({
  page: admin, ir, entrarComo, novoContexto, servidor,
}) => {
  const profissional = await novoContexto()
  const paciente = await novoContexto()

  // 1. A profissional solicita acesso (tela de cadastro).
  await profissional.goto(`${servidor.url}/cadastro-profissional.html`)
  await profissional.getByLabel('Nome profissional').fill(NOVO.nome)
  await profissional.getByLabel('E-mail profissional').fill(NOVO.email)
  await profissional.getByLabel('Crie uma senha').fill(SENHA)
  await profissional.getByLabel('Especialidade').fill(NOVO.especialidade)
  await profissional.getByLabel('Cidade de atendimento').fill(NOVO.cidade)
  await profissional.getByLabel('CRM', { exact: true }).fill(NOVO.crm)
  await profissional.getByLabel('Estado do CRM').selectOption(NOVO.uf)
  await profissional.getByLabel('Presencial', { exact: true }).check()
  await profissional.locator('input[name="declaracao"]').check()
  await profissional.getByRole('button', { name: 'Enviar para análise' }).click()
  await expect(profissional.locator('#sucesso-cadastro')).toContainText('Solicitação recebida!')

  // 2. Enquanto não é aprovada, não consegue entrar (tela de acesso).
  await profissional.goto(`${servidor.url}/acesso.html`)
  await profissional.getByLabel('E-mail').fill(NOVO.email)
  await profissional.getByLabel('Senha').fill(SENHA)
  await profissional.locator('#botao-entrar').click()
  await expect(profissional.locator('#mensagem-acesso')).toHaveText('Sua solicitação profissional ainda está em análise.')

  // 3. A administração vê a solicitação e aprova (painel administrativo).
  await entrarComo('admin')
  await ir('painel-admin.html')
  await expect(admin.locator('#total-pendentes')).toHaveText('3')
  await admin.locator('.cartao-solicitacao', { hasText: NOVO.nome }).getByRole('button', { name: 'Aprovar após conferir CRM' }).click()
  await expect(admin.locator('#total-pendentes')).toHaveText('2')
  await expect(admin.locator('#total-profissionais')).toHaveText('5')

  // 4. Agora a profissional entra e abre um horário (painel médico).
  await profissional.locator('#botao-entrar').click()
  await expect(profissional).toHaveURL(/\/painel-medico\.html$/)
  await expect(profissional.getByRole('heading', { level: 1 })).toContainText(`Olá, ${NOVO.nome}.`)
  await expect(profissional.locator('#total-horarios')).toHaveText('0')
  await profissional.locator('#dia-horario').fill(dataEmDias(4))
  await profissional.locator('input[name="hora"]').fill('10:30')
  await profissional.getByRole('button', { name: 'Adicionar à agenda' }).click()
  await expect(profissional.locator('#total-horarios')).toHaveText('1')

  // 5. Um paciente encontra o horário e agenda (tela inicial).
  await paciente.goto(`${servidor.url}/index.html`)
  await paciente.getByLabel('Escolha uma especialidade').selectOption('Hematologia')
  await expect(paciente.locator('.nome-profissional')).toHaveText([NOVO.nome])
  await paciente.getByRole('button', { name: /às 10:30/ }).click()
  await paciente.locator('#dialogo-agendamento input[name="nome"]').fill('Paciente Jornada')
  await paciente.locator('#dialogo-agendamento input[name="email"]').fill('jornada@exemplo.com')
  await paciente.locator('#dialogo-agendamento input[name="telefone"]').fill('71988887777')
  await paciente.getByRole('button', { name: 'Confirmar agendamento' }).click()
  await expect(paciente.locator('.estado-vazio')).toContainText('Não encontramos horários com esses filtros.')

  // 6. A profissional vê a consulta e cancela; o horário volta para a busca.
  await profissional.reload()
  await expect(profissional.locator('#total-consultas')).toHaveText('1')
  await expect(profissional.locator('#total-horarios')).toHaveText('0')
  await expect(profissional.locator('.cartao-agendamento')).toContainText('Paciente Jornada')
  await profissional.getByRole('button', { name: 'Cancelar agendamento' }).click()
  await expect(profissional.locator('#total-consultas')).toHaveText('0')
  await expect(profissional.locator('#total-horarios')).toHaveText('1')

  await paciente.reload()
  await paciente.getByLabel('Escolha uma especialidade').selectOption('Hematologia')
  await expect(paciente.getByRole('button', { name: /às 10:30/ })).toBeVisible()

  // 7. A administração acompanha tudo no painel.
  await admin.getByRole('button', { name: /Atualizar dados/ }).click()
  await expect(admin.locator('#total-confirmados')).toHaveText('3') // as 3 do banco inicial
  await expect(admin.locator('#total-cancelados')).toHaveText('2') // 1 do banco + a da jornada
  await expect(admin.locator('.cartao-agendamento-admin', { hasText: 'Paciente Jornada' })).toContainText('Cancelada')
  await expect(admin.locator('.cartao-profissional-admin', { hasText: NOVO.nome })).toContainText('1 horário livre')
})

test('profissional rejeitada nunca chega a abrir agenda e some da fila da administração', async ({
  page: admin, ir, entrarComo, dialogos, novoContexto, servidor,
}) => {
  dialogos.textoDoPrompt = 'Documentação ilegível'
  await entrarComo('admin')
  await ir('painel-admin.html')
  await admin.locator('.cartao-solicitacao', { hasText: 'Dr. Pedro Pendente' }).getByRole('button', { name: 'Rejeitar' }).click()
  await expect(admin.locator('#total-pendentes')).toHaveText('1')

  const profissional = await novoContexto()
  await profissional.goto(`${servidor.url}/acesso.html`)
  await profissional.getByLabel('E-mail').fill('pendente1@e2e.local')
  await profissional.getByLabel('Senha').fill(SENHA)
  await profissional.locator('#botao-entrar').click()
  await expect(profissional.locator('#mensagem-acesso')).toContainText('não está autorizada a entrar')

  await profissional.goto(`${servidor.url}/painel-medico.html`)
  await expect(profissional).toHaveURL(/\/acesso\.html$/)
})
