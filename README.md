# Paintball Arena — servidor Cloudflare

Tudo em um projeto só: o jogo (`public/index.html`), as salas em tempo real (Durable Objects),
o chat de voz (sinalização) e o ranking (banco D1).

## Publicar sem instalar nada (GitHub + Cloudflare)

1. Crie uma conta grátis em github.com e um repositório novo chamado `paintball`.
2. No repositório, clique em "uploading an existing file" e ARRASTE para a página todo o conteúdo desta pasta
   (as pastas `src` e `public` e os arquivos `wrangler.toml`, `package.json`, `package-lock.json`, `schema.sql`, `.gitignore`).
   Clique em "Commit changes".
3. Na Cloudflare (dash.cloudflare.com): Storage & databases → D1 SQL database → Create → nome `paintball`.
   Copie o "Database ID".
4. No GitHub, abra `wrangler.toml`, clique no lápis, troque `COLE-AQUI-O-DATABASE-ID` pelo ID copiado e salve (Commit).
5. Na Cloudflare: Workers & Pages → Create → Import a repository (Connect to Git) → escolha o repositório `paintball`.
   O nome do Worker precisa ser `paintball`. Deixe o comando de build vazio e o de deploy como `npx wrangler deploy`.
6. Quando terminar, abra o endereço `https://paintball.SEUSUBDOMINIO.workers.dev` e jogue.
   Para jogar com amigos, mande esse endereço. Qualquer alteração futura no GitHub publica sozinha.

## Rodar no seu computador (opcional, precisa de Node.js)

    npm install
    npm run dev      # abre em http://localhost:8787

## O que tem aqui

- `src/index.js`  — Worker: salas (/ws), ranking (/api/leaderboard) e registro de partidas (/api/match)
- `public/index.html` — o jogo
- `wrangler.toml` — configuração (salas + banco + arquivos do jogo)
- `schema.sql` — tabelas do D1 (o servidor já as cria sozinho; arquivo só de referência)
