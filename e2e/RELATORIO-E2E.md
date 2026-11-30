# Testes E2E (navegador) — BemViver

Complementam os testes Jest de `testes/` (API, regras e contratos estáticos do front-end), que não
cobriam cliques, formulários e renderização. Aqui o **servidor real** roda com banco temporário e um
**Chromium real** (Playwright) usa as telas como uma pessoa usaria. Código de produção alterado: **nenhum**.

## Como rodar

```bash
npm install
npm run test:e2e:instalar   # baixa o Chromium (uma vez)
npm run test:e2e            # roda tudo (relatório HTML em e2e/relatorio)
npx playwright test e2e/acesso.spec.cjs      # só uma tela
npx playwright test --headed                 # vendo o navegador
npm run test:e2e:ui                          # modo interativo
```

`npm test` (Jest) continua separado e ignora a pasta `e2e/`.

## Cobertura por tela — 183 testes

| Arquivo | Tela | Testes | O que valida |
|---|---|---:|---|
| `inicio.spec.cjs` | Início / busca / agendamento | 26 | catálogo, filtros, ordenação, cidade com teclado, formulário e validações, conflito de horário, falhas de API, XSS |
| `assistente.spec.cjs` | Assistente de saúde | 22 | abrir/fechar, resposta formatada, especialidades, histórico, remoção de dados pessoais, triagem de emergência, erros 429/500/503, limite de uso |
| `acesso.spec.cjs` | Acesso equipe / administrativo | 21 | login por perfil, cookie HttpOnly, mensagens de erro, rate limit, sessão existente, API offline |
| `cadastro-profissional.spec.cjs` | Cadastro profissional | 20 | envio válido (bcrypt, prazo), 9 validações nativas, recusas do servidor, limite por hora |
| `painel-medico.spec.cjs` | Painel do profissional | 37 | indicadores, agenda, filtro por dia, abrir/remover horário, cancelar, teste de câmera/microfone, isolamento entre contas |
| `painel-admin.spec.cjs` | Painel administrativo | 25 | indicadores, filtros, aprovar/rejeitar, conflito entre administradores, privacidade do paciente |
| `fluxo-completo.spec.cjs` | Todas, 3 pessoas | 2 | cadastro → aprovação → agenda → paciente agenda → cancelamento → administração |
| `telas-qualidade.spec.cjs` | As 6 variações de tela | 30 | sem rolagem horizontal (375/768/1440 px), acessibilidade básica, zero erros de JS/HTTP |

## Como funciona

- `ajudantes/servidor-e2e.cjs`: sobe `servidor/server.js` em porta livre com `DB_FILE` temporário e dados
  relativos a "hoje" (não envelhecem). Cada teste tem servidor e banco próprios → rodam em paralelo.
- `fixtures.cjs`: reescreve em trânsito o `<meta name="api-base">` (fixo em `localhost:3000`) para a porta
  do teste, bloqueia hosts externos (nada depende da internet) e fornece `entrarComo`, `api`, `dialogos`
  (alert/confirm/prompt) e `novoContexto` (outra pessoa em outro navegador).
- O assistente usa um "Gemini falso" local: nenhuma pergunta sai para a internet.
- Câmera/microfone: dispositivos falsos do Chromium (`playwright.config.cjs`).

## Achados

| # | Gravidade | Achado | Onde |
|---|---|---|---|
| E-1 | Média | **A confirmação de sucesso some na hora.** Ao adicionar/remover horário, cancelar consulta (painel médico) e aprovar/rejeitar solicitação (painel admin), a mensagem é exibida e logo apagada pelo recarregamento (`carregarAgenda()` começa com `mostrarMensagem('')`; `carregarPainel()` termina com ele). A pessoa não vê confirmação. Correção: chamar `mostrarMensagem(...)` **depois** de `await carregarAgenda()/carregarPainel()`. | `scripts/painel-medico.js`, `scripts/painel-admin.js` |
| E-2 | Baixa | O rótulo "Tentar novamente" do teste de câmera nunca aparece (o `finally` não executa porque `desligarEquipamentos()` incrementa `tentativaTeste`); o botão volta a "Iniciar teste", que funciona. | `scripts/painel-medico.js` |

Os testes de E-1 estão como `test.fail` (descrevem o comportamento esperado). Quando o bug for corrigido o
Playwright acusará "teste esperado para falhar passou": troque `test.fail` por `test`.

## Fora do escopo dos E2E (mas encontrado)

- `.env.example` contém uma `GEMINI_API_KEY` preenchida; o teste Jest "a chave não é versionada" já falha por isso.
  Revogue a chave no Google AI Studio, gere outra e deixe o exemplo vazio (`GEMINI_API_KEY=`).
