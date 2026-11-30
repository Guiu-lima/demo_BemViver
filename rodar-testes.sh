#!/usr/bin/env bash
# Roda Jest + Playwright e grava tudo em resultado-testes-AAAAMMDD-HHMM.txt
cd "$(dirname "$0")" || exit 1
ARQ="resultado-testes-$(date +%Y%m%d-%H%M).txt"
export NO_COLOR=1 FORCE_COLOR=0

{
  echo "===== EXECUÇÃO EM $(date '+%d/%m/%Y %H:%M') ====="
  echo "Node: $(node -v)"
  echo
  echo "===== TESTES JEST ====="
  npx jest --runInBand --verbose 2>&1
  JEST=$?
  echo
  echo "===== TESTES E2E (Playwright) ====="
  npx playwright test --reporter=list 2>&1
  E2E=$?
  echo
  echo "===== CÓDIGOS DE SAÍDA ====="
  echo "Jest: $JEST (0 = tudo passou)"
  echo "E2E:  $E2E (0 = tudo passou)"
} | tee "$ARQ"

# remove a chave do Gemini, caso algum teste a imprima
sed -i -E 's/(GEMINI_API_KEY=)[^[:space:]"]+/\1[REMOVIDA]/g; s/AQ\.[A-Za-z0-9_-]{20,}/[CHAVE-REMOVIDA]/g' "$ARQ"
echo
echo "Resultado salvo em: $ARQ"
