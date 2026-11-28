# Relatório de testes — BemViver

Data: 19/11/2026 · Stack: Node 22, Express 5, Jest 30, Supertest · Código de produção alterado: **nenhum arquivo**.

## A. Diagnóstico inicial

**Situação encontrada.** 9 arquivos de teste, 19 testes, todos passando — mas **0% de cobertura do código real** (`servidor/` e `scripts/`).

| Arquivo original | Problema |
|---|---|
| `api.test.js` | Montava um Express próprio com rotas inventadas (`/api/health`, `/api/dados`) e testava essas rotas; a API real usa `/api/saude`. |
| `acesso.test.js` | Testava `validarCredenciais`, função definida no próprio teste. Sua regra (senha ≥ 6) **contradiz** o sistema (cadastro exige ≥ 12). |
| `app.test.js`, `painel-admin.test.js`, `painel-medico.test.js`, `testes/agendamento.test.js` | Mesma situação: a lógica testada vive dentro do arquivo de teste. O nome "FALHA ESPERADA" era enganoso (o teste passava). Pasta aninhada `testes/testes/`. |
| `criar-contas-demo.test.js` | Afirmava que um array literal tem tamanho > 0. |
| `servidor.test.js` / `integracao.test.js` | Só verificavam a existência de arquivos (o 3º teste de integração duplicava `servidor.test.js`). |

**Riscos principais:** reserva duplicada/concorrência, autorização (IDOR entre profissionais), sessões, vazamento de dados (`db.json`), falha do banco JSON, validação de entrada.

**Restrições do ambiente:** sem rede (não foi possível instalar `jsdom`, k6, Playwright); `server.js` não exporta o `app` (sobe ao ser importado).

## B. Estratégia de testes

| Tipo | Decisão | Justificativa |
|---|---|---|
| Unitário | **Dispensado** (como categoria isolada) | Quase toda a lógica está em handlers do `server.js`, que não exporta funções; extrair funções exigiria alterar produção. Regras são exercitadas nos testes de API. Scripts de front são scripts clássicos sem `export`. |
| Integração | **Implementado / Melhorado** | Servidor real + banco JSON em arquivo temporário; schema/invariantes do `db.json` e `municipios.json` reais; script de contas demo → login real. |
| Sistema | **Implementado** | Fluxo ponta a ponta: solicitar cadastro → admin aprova → profissional entra → abre horário → paciente reserva → cancela. |
| Aceitação | **Parcial** | Regras do README verificadas (prazo de 3 dias úteis, aprovação cria perfil, cancelamento devolve horário). Aceitação por interface exigiria navegador. |
| Regressão | **Implementado** | `npm test` roda tudo; 4 defeitos conhecidos usam `test.failing` e avisam quando forem corrigidos. |
| Funcional | **Implementado** | Todos os endpoints: sucesso, entradas inválidas, ausentes/nulas, limites, conflitos. |
| Não funcional | **Implementado (segurança, robustez, concorrência)** | Autenticação/sessão, CSRF por Origin, CORS, rate limit, 413/JSON malformado, path traversal, hash de senha/token, privacidade no painel, 500 sem vazar detalhes. Usabilidade/compatibilidade: dispensado (exige navegador). |
| API | **Implementado** | 100% das 15 rotas, com método, status, corpo, cabeçalhos e cookies. |
| Carga | **Parcial (carga leve/concorrência)** | 200 leituras simultâneas; 10 reservas disputando o mesmo horário; 5 aprovações simultâneas. Carga real (k6/autocannon) dispensada: README declara protótipo com JSON em plano gratuito, não pronto para produção. |
| Front-end (interface) | **Dispensado** | Sem `jsdom`/navegador e sem rede. Coberto por testes de contrato estático (ver abaixo). |

## C. Alterações realizadas

**Criados**
- `testes/ajudantes/servidor-de-teste.js` — sobe `server.js` real em processo filho (porta livre, `DB_FILE` temporário, ambiente isolado do `.env`); banco de teste com datas relativas a "hoje".
- `testes/ajudantes/encerrar-com-sigterm.cjs` — encerramento limpo do processo filho.
- `testes/ajudantes/cobertura.cjs` — cobertura V8 dos processos filhos (usa pacotes que já vêm com o Jest).
- `testes/autenticacao.test.js` (42), `testes/inicializacao.test.js` (14), `testes/front-end.test.js` (21).
- `testes/RELATORIO-TESTES.md` (este arquivo).

**Reescritos no mesmo nome** (testavam código copiado no próprio teste): `api.test.js` (40), `agendamento.test.js` (31, movido de `testes/testes/`), `painel-medico.test.js` (39), `painel-admin.test.js` (20), `criar-contas-demo.test.js` (10, agora executa o script de verdade em cópia isolada com verificação por hash de que o `db.json` real não mudou).

**Melhorado:** `integracao.test.js` (18) — de "arquivo existe" para schema, referências, ausência de senha em texto puro, duplo agendamento, higiene de `.gitignore`/`.env.example`/`render.yaml`, e servidor sobre **cópia** do banco real.

**Removidos (com justificativa):**
- `acesso.test.js`, `app.test.js` — testavam funções inexistentes no projeto; o que cabia testar (IDs e chamadas de API dos scripts) está em `front-end.test.js`.
- `servidor.test.js` — duplicado integralmente por `integracao.test.js`.
- `testes/testes/` — pasta aninhada sem função.

**Configuração:** `package.json` ganhou o bloco `"jest": { testEnvironment: node, testTimeout: 30000 }` (bcrypt com custo 12 é lento) e o script `test:cobertura`; `.gitignore` ganhou `coverage/`. **Nenhuma dependência nova.**

**Problemas dos próprios testes encontrados e resolvidos durante a execução:** contagem acima do rate limit (5/h) em um grupo; horário inexistente no fixture; acoplamento entre dois testes por dado artificial; um teste artificial e lento (comparar hashes reais com senha de teste) foi **removido**.

## D. Resultados da execução

| Métrica | Valor |
|---|---|
| Suítes | 9 aprovadas / 9 |
| Testes | **235 executados, 235 aprovados, 0 reprovados, 0 ignorados** (4 são `test.failing`: defeitos conhecidos, ver E) |
| Estabilidade | 3 execuções consecutivas idênticas; também em `TZ=America/Sao_Paulo` |
| Tempo | ≈ 20 s |
| Cobertura de `servidor/server.js` | **97,59% linhas · 98,37% branches · 100% funções** (antes: 0%) |

Não coberto: ramos defensivos `catch → proximo(erro)` (exigem falha de disco/escrita) e a validação de `municipios.json` inválido (arquivo fixo do projeto). Cobertura de `scripts/criar-contas-demo.js`: executado nos testes, **não medido** (roda em cópia). Front-end (`scripts/*.js`): **não medido**.

**Validação por mutação (manual, em cópia):** 5 defeitos introduzidos de propósito (reserva duplicada, IDOR no cancelamento, token em texto puro, rota inexistente no front, painel admin sem checagem de papel) — **todos detectados**.

## E. Defeitos encontrados (código de produção NÃO alterado) e recomendações

| ID | Gravidade | Defeito | Evidência / teste |
|---|---|---|---|
| D-1 | Baixa | Origem `http://[::1]` é recusada: `new URL().hostname` devolve `[::1]` (com colchetes) e a lista tem `'::1'`. | `api.test.js` (test.failing) |
| D-2 | **Média** | `POST /api/agendamentos` aceita horário **no passado** se ele ainda estiver gravado (a busca o esconde; a API não valida). Reproduzido: 201 para 14/11 estando em 16/11. | `agendamento.test.js` |
| D-3 | Média | README diz que rejeitar exige motivo, mas só o navegador exige; a API aceita (200) sem motivo. | `painel-admin.test.js` |
| D-4 | Baixa | Validação de data usa `toISOString()` e rejeita toda data válida em servidores com fuso UTC+ (ex.: Asia/Tokyo). Brasil e Render (UTC) não são afetados. | `painel-medico.test.js` |

Quando um defeito for corrigido, o `test.failing` correspondente **falhará**: troque-o por `test` normal.

**Outras observações (sem teste):**
- `dados/db.json` versionado contém uma conta administrativa `admin@admin.com` e hashes de sessão: troque a credencial e remova esses dados do repositório antes de publicar (README já avisa que não é para dados reais).
- Login de e-mail inexistente responde mais rápido que senha errada (não executa bcrypt): possível enumeração de contas por tempo. Baixo risco.
- Rota `/api/...` inexistente devolve 404 em HTML (não JSON); JSON malformado devolve a mensagem interna do parser.
- Concorrência: a fila de gravação em memória protege **um processo**; com mais de uma instância, haveria corrida (limite do banco JSON, já documentado no README).

**Limitações / pendências:**
- Interface (cliques, renderização, teleconsulta/câmera) sem teste automatizado: recomendado `jest-environment-jsdom` ou Playwright quando houver rede.
- Teste de carga real (k6/autocannon) e testes de falha de escrita em disco (permissão negada) não executados.
- `criar-contas-demo.js` e `server.js` poderiam exportar funções puras (ex.: `dataEmDiasUteis`, validadores) para permitir testes unitários sem mudar o comportamento.

## Como executar
```bash
npm test               # suíte completa
npm run test:cobertura # suíte + cobertura do servidor (HTML em coverage/index.html)
```

## Assistente de saúde (Gemini) — `testes/assistente.test.js`

56 testes novos (suíte total: 291). Nenhum deles usa a internet: o servidor real é iniciado com `GEMINI_API_URL` apontando para um "Gemini falso" criado no próprio teste, que registra o que recebeu.

**Cobertura:** validação de entrada (400); funcionamento sem chave (503, e emergência ainda atendida); triagem local de emergência e crise emocional (SAMU 192 / CVV 188) com checagem de que **o Gemini não é chamado**; casos que NÃO devem disparar a triagem ("tomei muito café", "quero matar o tempo"); chave enviada só no cabeçalho; remoção de CPF/e-mail/telefone antes de enviar ao Google (inclusive no histórico); instrução de segurança com o catálogo real; filtro de especialidades inventadas; saída fora do formato, bloqueio do provedor e "pensamento" do modelo; erros 429/5xx/403 sem vazar detalhes, chave ou texto da pergunta (resposta e log); modelo de reserva; limite de uso por endereço; chave ausente de `scripts/` e `paginas/`; avisos de privacidade presentes na página.

**Verificação manual (Chromium/Playwright, desktop e celular):** abrir/fechar (botão, Esc, foco), exemplos, resposta com negrito/lista, botão "Ver profissionais" filtrando a busca, emergência destacada, "Nova conversa". Sem erros de JavaScript no console.

**Limitações:** a chamada ao Gemini real não é automatizada (depende de chave e de cota) — validar uma vez com a sua chave; o esquema de resposta estruturada foi escrito conforme a documentação, mas só o provedor real confirma a aceitação. A triagem por expressões regulares é conservadora, não exaustiva: não substitui avaliação clínica.
