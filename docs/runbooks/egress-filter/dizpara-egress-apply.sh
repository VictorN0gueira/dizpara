#!/bin/bash
# Filtro de egress do bridge do Supabase (container de Edge Functions e os vizinhos da mesma rede).
# Runbook: docs/runbooks/filtro-egress-vps.md. Instalado em /usr/local/sbin/dizpara-egress-apply e acionado pela unidade
# dizpara-egress.service (sobe depois do Docker e roda de novo quando o Docker reinicia).
#
# O que faz: dentro do DOCKER-USER (avaliado ANTES das regras do Docker), tudo que SAI desse bridge para endereco link-local/privado
# e recusado, EXCETO o trafego interno da propria stack e o que o Docker redireciona (DNAT) para uma porta publicada. Motivo: o
# classifyWebhookHost valida o DNS e o fetch resolve de novo (DNS rebinding); com isso, um site de lead malicioso nao alcanca
# metadados de nuvem nem redes privadas do provedor, mesmo se enganar a checagem de aplicacao.
#
# Por que o DNAT precisa ser excecao: EVOLUTION_API_URL e o proprio dizpara.com resolvem para o IP publico DESTE servidor; o pacote
# volta pelo host e a regra de "published port" o redireciona para o Traefik em 172.18.x (RFC1918). Sem a excecao, todo envio pela
# Evolution API e toda chamada ao proprio site quebrariam.
#
# FALHA ABERTA de proposito: sem sub-rede legivel (rede recriada, Docker fora) nao aplica nada e sai 0 — um filtro com sub-rede
# velha nao casa com ninguem, entao o pior caso e voltar ao estado anterior (sem filtro), nunca derrubar a stack.
set -u

NET="${DZP_EGRESS_NETWORK:-dizpara_supabase_default}"
CHAIN="DIZPARA-EGRESS"
BLOCK="DIZPARA-EGRESS-BLOCK"
IPT="iptables -w 5"

subnet=""
for _ in $(seq 1 30); do
  subnet=$(docker network inspect "$NET" -f '{{range .IPAM.Config}}{{.Subnet}} {{end}}' 2>/dev/null | awk '{print $1}')
  [ -n "$subnet" ] && break
  sleep 1
done
if [ -z "$subnet" ]; then
  echo "[egress] rede $NET sem sub-rede: nenhuma regra aplicada (falha aberta)"
  exit 0
fi
if ! [[ "$subnet" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}/[0-9]{1,2}$ ]]; then
  echo "[egress] sub-rede inesperada ($subnet): nenhuma regra aplicada (falha aberta)"
  exit 0
fi
if ! $IPT -S DOCKER-USER >/dev/null 2>&1; then
  echo "[egress] cadeia DOCKER-USER inexistente: nenhuma regra aplicada (falha aberta)"
  exit 0
fi

# Cadeias proprias: recriar e idempotente (-N falha se existe, entao so limpa).
$IPT -N "$BLOCK" 2>/dev/null || $IPT -F "$BLOCK"
$IPT -N "$CHAIN" 2>/dev/null || $IPT -F "$CHAIN"

# Bloqueio: loga (limitado, para nao encher o log) e RECUSA na hora, para o fetch falhar rapido em vez de gastar o prazo do lead.
$IPT -A "$BLOCK" -m limit --limit 6/min --limit-burst 10 -j LOG --log-prefix "DZP-EGRESS-BLOCK " --log-level 4
$IPT -A "$BLOCK" -p tcp -j REJECT --reject-with tcp-reset
$IPT -A "$BLOCK" -j REJECT --reject-with icmp-admin-prohibited

$IPT -A "$CHAIN" ! -s "$subnet" -j RETURN                       # so filtra o que SAI do bridge do Supabase
$IPT -A "$CHAIN" -d "$subnet" -j RETURN                         # trafego interno da stack (kong, db, auth...)
$IPT -A "$CHAIN" -m conntrack --ctstate DNAT -j RETURN          # porta publicada / hairpin pelo IP publico (Traefik, Evolution)
for dst in 169.254.0.0/16 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10; do
  $IPT -A "$CHAIN" -d "$dst" -j "$BLOCK"
done
$IPT -A "$CHAIN" -j RETURN

# So depois de a cadeia estar completa: liga no DOCKER-USER (no topo, uma unica vez).
$IPT -C DOCKER-USER -j "$CHAIN" 2>/dev/null || $IPT -I DOCKER-USER 1 -j "$CHAIN"

echo "[egress] filtro ativo para $subnet (link-local e redes privadas bloqueados, exceto interno e DNAT)"
exit 0
