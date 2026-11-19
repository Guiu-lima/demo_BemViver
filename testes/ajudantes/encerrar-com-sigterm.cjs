// Pré-carregado nos processos filhos dos testes (node --require).
// Faz o servidor encerrar de forma limpa ao receber SIGTERM, o que permite
// descarregar a cobertura V8 quando ela está habilitada. Não altera o servidor.
process.on('SIGTERM', () => process.exit(0))
