#!/bin/sh
set -e

# Na primeira execução, copia o banco de exemplo para o volume persistente.
if [ ! -f "$DB_FILE" ]; then
  mkdir -p "$(dirname "$DB_FILE")"
  cp /app/dados/db.json "$DB_FILE"
  echo "Banco inicial criado em $DB_FILE"
fi

exec "$@"
