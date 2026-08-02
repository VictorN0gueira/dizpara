# Backup automático do banco — Cloudflare R2

> Credenciais reais (Access Key ID / Secret Access Key / endpoint do R2) estão em
> `Acessos/Cloudeflare.md`. Este arquivo nunca terá esses valores — só o processo.

## Visão geral

Configurado em 2026-08-02 (Fase 22 da auditoria completa — antes disso não existia
NENHUM backup automatizado do banco, só um dump manual único de 2026-07-20).

- **O quê:** `pg_dump` em formato custom (comprimido, `--compress=6`) do banco inteiro
  (`postgres`), incluindo os schemas `public`, `auth`, `storage`, `cron`, etc.
- **Onde roda:** cron do sistema operacional da VPS (`crontab -l` como root) — **não**
  é um `pg_cron` dentro do Postgres, porque precisa rodar `docker exec` e `rclone`,
  coisas de fora do banco.
- **Quando:** todo dia às 06:00 UTC (03:00 BRT) — horário de baixíssimo tráfego, não
  coincide com nenhum cron de negócio conhecido.
- **Script:** `/root/backup_dizpara_db.sh` na VPS (não versionado no repo — é
  infraestrutura da VPS, como o `docker-compose.dizpara-secrets.yml`).
- **Log:** `/root/backup_dizpara_db.log` na VPS.
- **Observabilidade (2026-08-02):** cada execução grava 1 linha em
  `public.system_backup_log` (sucesso ou falha, com tamanho/erro) via `psql`
  direto como superuser dentro do próprio script — a tabela não tem `GRANT
  INSERT` pra nenhuma role da API (migration 431), só o script consegue
  escrever nela. Consumido pela função `admin_system_stats()` e exibido no
  painel `/admin/sistema` (SuperAdmin), que sinaliza "stale" se o último
  backup tiver mais de 26h mesmo com status `success`.
- **Destino:** bucket R2 `dizpara-db-backups` (Cloudflare, plano gratuito até 10GB —
  o banco inteiro hoje tem 63MB, então mesmo sem nenhuma compressão dá pra guardar
  bem mais de 1 ano de backups diários dentro do limite grátis).
- **Retenção:** 30 dias no R2 (backups mais antigos são apagados automaticamente
  pelo próprio script, via `rclone delete --min-age 30d`), 2 dias localmente na VPS
  (o R2 é a cópia "de verdade"; a local é só um buffer temporário caso o upload falhe).

## Como o rclone está configurado

Config em `/root/.config/rclone/rclone.conf` (remote chamado `r2`, `chmod 600`,
só o `root` lê). Testar conectividade a qualquer momento:

```bash
rclone lsl r2:dizpara-db-backups
```

## Como restaurar um backup

1. Escolher o backup (lista por data, mais recente por último):
   ```bash
   rclone lsl r2:dizpara-db-backups
   ```
2. Baixar pra VPS:
   ```bash
   mkdir -p /root/restore
   rclone copy r2:dizpara-db-backups/dizpara_YYYYMMDD_HHMMSS.dump /root/restore/
   ```
3. Copiar pra dentro do container do banco:
   ```bash
   docker cp /root/restore/dizpara_YYYYMMDD_HHMMSS.dump dizpara_supabase-db-1:/tmp/restore.dump
   ```
4. **Confirmar antes de restaurar de verdade** — `pg_restore --list` só lê o
   índice do arquivo, não toca em nada:
   ```bash
   docker exec dizpara_supabase-db-1 pg_restore --list /tmp/restore.dump
   ```
5. Restaurar (⚠️ **`--clean` apaga os objetos existentes antes de recriar** — só
   rodar isso se a intenção for realmente substituir o estado atual do banco,
   nunca num banco de produção saudável sem certeza absoluta):
   ```bash
   docker exec dizpara_supabase-db-1 pg_restore -U postgres -d postgres --clean --if-exists /tmp/restore.dump
   ```
6. Apagar o arquivo temporário de dentro do container depois:
   ```bash
   docker exec dizpara_supabase-db-1 rm /tmp/restore.dump
   ```

## Testado ao vivo em 2026-08-02

- Rodado manualmente uma vez: dump de 2.88MB, upload confirmado no bucket via
  `rclone lsl`.
- `pg_restore --list` confirmou 2131 entradas de TOC (schemas, tabelas, extensões,
  dados) — arquivo estruturalmente íntegro e restaurável.
- Cron registrado via `crontab -l` (não é `pg_cron` — é cron do SO).
- Reconfirmado no mesmo dia após adicionar a escrita em `system_backup_log`:
  rodado 2x manualmente, `INSERT 0 1` visível no output e linha real
  confirmada via `SELECT ... FROM system_backup_log` (achado real na primeira
  tentativa: a chamada de sucesso tinha ficado só na função, sem ser
  efetivamente chamada no fim do script — corrigido e reverificado).

## O que NÃO está coberto por este backup

- **Storage (buckets `lead-photos`, `campaign-media`, `avatars`, etc.)** — os
  arquivos binários em si não são copiados, só as referências/metadados que já
  estão no schema `storage` do dump. Se o disco da VPS falhar, os arquivos de
  mídia enviados pelos usuários se perdem mesmo com o banco restaurado. Considerar
  um backup separado do volume de Storage se isso for crítico.
- **Secrets do Vault** (`vault.decrypted_secrets`) — o dump inclui a tabela
  criptografada, mas a restauração num ambiente novo exige a MESMA chave de
  criptografia do Postgres (`pgsodium`/`pg_crypto` key) que já está configurada
  nesta VPS — não é portável pra outro servidor sem essa chave.
