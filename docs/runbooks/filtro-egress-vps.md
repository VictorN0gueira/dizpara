# Filtro de egress do bridge do Supabase (container de Edge Functions)

> **Para quê:** o enriquecimento de leads pelo site (e qualquer `fetch` de URL que o usuário cadastra, como os webhooks de saída) faz a Edge Function abrir conexão com um endereço
> escolhido por terceiros. O `classifyWebhookHost` valida o DNS, mas o `fetch` resolve de novo (DNS rebinding — limite documentado em `_shared/site-enrich/fetch-site.ts`). Este filtro fecha **parte** da
> outra metade **no servidor**: o que sai do bridge do Supabase para endereço link-local ou de rede privada é recusado, mesmo que a checagem de aplicação seja enganada.
> **Limite importante:** a própria sub-rede da stack (kong, db, meta, studio...) é liberada de propósito, então um DNS que alterna entre IP público e um IP da stack continua passando pelos guards
> e alcançando um serviço interno (DNS rebinding para a sub-rede da stack segue ABERTO; ver o CLAUDE.md).
> Pré-condição listada em [enriquecimento-site-lead.md](enriquecimento-site-lead.md) para abrir o recurso aos clientes (vigência 12/11/2026).

## O que bloqueia (e o que NÃO bloqueia)

Escopo: tudo que **sai** da sub-rede de `dizpara_supabase_default` (o container de funções e os vizinhos: kong, db, auth, storage, realtime...) pela cadeia `FORWARD`, avaliado no
`DOCKER-USER` (antes das regras do Docker). Recusa imediata (`tcp-reset`; `icmp-admin-prohibited` para o resto) com um `LOG` limitado (`DZP-EGRESS-BLOCK`) para auditoria.

| Destino | Resultado | Por quê |
|---|---|---|
| `169.254.0.0/16` (link-local, metadados de nuvem) | **bloqueado** | o alvo clássico de SSRF |
| `10/8`, `172.16/12`, `192.168/16`, `100.64/10` | **bloqueado** | redes privadas do provedor, CGNAT |
| a própria sub-rede da stack (`kong`, `db`...) | liberado | é a comunicação interna |
| tráfego **redirecionado pelo Docker (DNAT)** para uma porta publicada | liberado | ver abaixo — sem isso a Evolution API e o próprio dizpara.com quebram |
| qualquer endereço público | liberado | Stripe, Meta, Google, SMTP dos clientes, sites dos leads |

**Por que o DNAT é exceção (a armadilha deste desenho):** `EVOLUTION_API_URL` e o próprio `dizpara.com` resolvem para o **IP público deste mesmo servidor**. O pacote do container chega ao
host, a regra de *published port* o redireciona para o Traefik no `docker_gwbridge` (`172.18.x`, que é RFC1918), e só então ele passa pelo `FORWARD`. Bloquear `172.16/12` sem a exceção
`-m conntrack --ctstate DNAT` derrubaria todo envio pela Evolution e toda chamada do sistema ao próprio site — silenciosamente, sem erro de aplicação (só timeout/recusa de rede).

**O que o filtro NÃO cobre (limites conhecidos):**
- Tráfego do container **para o próprio host** (cadeia `INPUT`): as portas escutando em `0.0.0.0` (22, 80, 443, 2377, 3000, 7946, 9090) já são públicas na internet; o filtro não muda isso. Fechar esses painéis
  é o plano de hardening do servidor (firewall de host; o `ufw` está instalado e inativo), separado deste.
- IPv6: os containers do bridge só têm endereço link-local; não há rota IPv6 de saída. Se o bridge ganhar IPv6, replique as regras com `ip6tables`.
- SSRF para um endereço **público** continua possível por definição (é o que o produto faz: ler sites públicos). O corpo da resposta nunca volta ao usuário; só e-mail e URLs canônicas são gravados.
- Acesso direto a IP de container de **outra** rede Docker (ex.: o Traefik em `172.18.x`) já é descartado pelo próprio Docker no `raw/PREROUTING` (`-d <ip> ! -i <bridge> -j DROP`), antes de qualquer cadeia `filter`
  — não é mérito deste filtro e não serve como teste dele (ver "Armadilhas").

## Arquivos

Versionados em [`egress-filter/`](egress-filter/); instalados na VPS (nunca com IP no repositório):

| Arquivo | Destino na VPS | Função |
|---|---|---|
| `dizpara-egress-apply.sh` | `/usr/local/sbin/dizpara-egress-apply` | monta as cadeias `DIZPARA-EGRESS` e `DIZPARA-EGRESS-BLOCK` e liga no `DOCKER-USER`. **Idempotente** e **falha aberta**: sem sub-rede legível, não aplica nada e sai 0 |
| `dizpara-egress-rollback.sh` | `/usr/local/sbin/dizpara-egress-rollback` | desfaz exatamente isso (tira o salto, esvazia e apaga as cadeias) |
| `dizpara-egress.service` | `/etc/systemd/system/dizpara-egress.service` | `oneshot` depois do Docker, `PartOf=docker.service` (quando o Docker reinicia, remove e reaplica) |

A sub-rede é lida **na hora** de `docker network inspect dizpara_supabase_default` — nunca o nome do bridge (`br-<id>` muda quando a rede é recriada). **Depois de recriar a rede
(`docker compose down` / `up`), reaplique** (`systemctl restart dizpara-egress`): com a sub-rede antiga a regra deixa de casar e o servidor volta, em silêncio, a ficar sem filtro (falha aberta de propósito).

## Instalar / reaplicar com segurança (nunca "no escuro")

Regra do projeto para mexer em firewall de produção: **auto-rollback independente da sessão SSH + prova ao vivo + health das funções contra baseline.**

1. **Baseline** (somente leitura): com `bash` dentro do container de funções (`/dev/tcp`; o container tem `bash` e `timeout`, não `curl`), abrir TCP para os destinos que DEVEM funcionar (kong, db, `dizpara.com`, `api.dizpara.com`,
   o host da Evolution, o IP público `:443`, SMTP, Stripe, Meta, Google, DNS) e para os que DEVEM falhar (metadata, `10.x`, `192.168.x`, CGNAT, `172.20.0.1`, `172.31.255.1`); e `POST {}` em todas as funções pelo
   IP do kong, guardando os códigos HTTP (hoje 73 funções; só `auth-forgot` e `meta-whatsapp-webhook` respondem 200 a esse corpo vazio, o resto 4xx).
2. Subir os 3 arquivos (LF, não CRLF), `bash -n` nos dois scripts.
3. Agendar o **auto-rollback**: `systemd-run --unit=dzp-egress-autorollback --on-active=20min /usr/local/sbin/dizpara-egress-rollback` (timer do systemd — se a sessão cair, o filtro sai sozinho).
4. Rodar `dizpara-egress-apply`; conferir `iptables -S DOCKER-USER` (um único salto para `DIZPARA-EGRESS`, no topo) e `iptables -S DIZPARA-EGRESS`.
5. Repetir as probes: os liberados têm de abrir; os bloqueados têm de **recusar rápido (< 2,5 s)**. Isso é o que distingue "o filtro recusou" de "ninguém respondeu" — antes do filtro os destinos
   privados já "fechavam" por falta de rota, mas só com o timeout de 5 s. Comparar o health das funções com o baseline (zero diferenças).
6. Observar tráfego real alguns minutos: `journalctl -k | grep DZP-EGRESS-BLOCK` e `iptables -L DIZPARA-EGRESS -v -n -x` (contadores).
7. Só então cancelar o timer (`systemctl stop dzp-egress-autorollback.timer dzp-egress-autorollback.service`), `systemctl daemon-reload`, `systemctl enable --now dizpara-egress.service`, e repetir probes + health.

## Verificar e reverter

```bash
iptables -S DOCKER-USER                 # deve ter exatamente 1 linha de salto: -A DOCKER-USER -j DIZPARA-EGRESS
iptables -L DIZPARA-EGRESS -v -n -x     # contadores por faixa (pkts de BLOCK > 0 = alguem tentou)
journalctl -k --since -1day | grep DZP-EGRESS-BLOCK | tail
systemctl is-enabled dizpara-egress.service; systemctl is-active dizpara-egress.service

/usr/local/sbin/dizpara-egress-rollback                  # reverte agora
systemctl disable --now dizpara-egress.service           # e nao volta no proximo boot
```

**Se algo "do nada" falhar com recusa para um destino privado** (ex.: um serviço novo atrás de IP privado): confira o `journalctl -k | grep DZP-EGRESS-BLOCK` — o filtro registra o destino que recusou.
Se o destino for legítimo, acrescente-o como exceção no `dizpara-egress-apply.sh` (versionado) e reaplique, em vez de desligar o filtro.

## Armadilhas já pagas (resumo)

- **Não filtre pelo nome do bridge** (`-i br-...`): muda quando a rede é recriada. Use a sub-rede lida ao vivo.
- **Não esqueça o DNAT** (seção acima). O sintoma de esquecer é a Evolution parar de enviar e as chamadas ao próprio site darem recusa — sem nenhuma linha de erro no código.
- **Probe que "fecha" antes do filtro não prova o filtro.** O primeiro `apply` (08/10/2026) reverteu sozinho porque dois probes de "acesso direto ao Traefik/Easypanel pelo IP do `docker_gwbridge`" deviam ser
  recusados rápido e demoraram 5 s: o Docker já descarta esse tráfego no `raw/PREROUTING`, antes do `DOCKER-USER`, então ele nunca chegava ao filtro (com ou sem regras dava timeout). O teste estava errado,
  não o filtro — todos os 11 destinos liberados abriram e os 5 privados foram recusados em 0,2 s. Teste o filtro com endereço privado que **não** seja de uma rede Docker (`172.20.0.1`, `172.31.255.1`, `10.x`, `192.168.x`).
- **`iptables -S DOCKER-USER` vazio não é "sem Docker"**: o Docker só cria a cadeia; ele não a limpa ao reiniciar, mas um *reboot* esvazia o kernel — por isso existe a unidade systemd.
- **Nunca `systemctl restart docker` para testar a persistência**: reinicia todos os containers de produção (`live-restore` desligado). A unidade foi provada com `systemctl restart dizpara-egress.service`.

## APLICADO em 2026-11-09: restringir o container de Edge Functions DENTRO da stack

**Por que existe:** o filtro acima libera de propósito a sub-rede da própria stack. Um DNS que alterna entre um IP público e um IP da stack (DNS rebinding) passa pelos guards de URL, que resolvem o nome uma vez, e o `fetch` resolve de novo. Medido ao vivo em 2026-11-08, de dentro do container de funções: `meta` e `analytics` respondem 200, `kong` 401, `studio` 404; o código de produção do container só conversa com `kong:8000` e `db:5432` (conexões observadas em `/proc`). O código já recusa porta fora de 80/443 e corpo JSON/HTML/XML (mitigação parcial, ver o CLAUDE.md); esta regra é a barreira de rede que fecha de verdade.

**Estado:** APLICADO e persistido em 2026-11-09 (backup do script antigo: `/usr/local/sbin/dizpara-egress-apply.bak_20261109_000321`). Medido: `kong:8000` e `db:5432` continuam abertos; `meta`, `studio`, `analytics`, `rest`, `storage`, `auth`, `vector`, `imgproxy` e `supavisor` passaram de abertos a fechados (recusa em menos de 25 ms); DNS e HTTPS externos (a própria API, a Evolution, o Stripe) abrem; boot-health das 74 funções idêntico ao baseline (nenhum 5xx); numa janela de 90 s de tráfego real, 0 bloqueios do filtro, 0 erros de conexão nas funções e 7 de 7 respostas dos crons com HTTP 200. O endereço `172.19.0.1` (o próprio host: portas 3000 e 22) NÃO fecha com esta regra e não deve: o tráfego para ele passa pela cadeia `INPUT`, não pela `DOCKER-USER` (o limite já descrito no começo deste runbook). A 1ª tentativa reverteu sozinha justamente porque o script esperava fechar essas duas portas: era a expectativa do teste que estava errada, não o filtro.

**Depois de recriar o container de funções** (`up -d`, o IP pode mudar): `systemctl restart dizpara-egress`. Um `restart` simples preserva o IP (172.19.0.9 antes e depois do deploy de 2026-11-08), então os deploys de Edge Function por `restart functions` não precisam disso.

**O bloco** entra em `/usr/local/sbin/dizpara-egress-apply`, imediatamente ANTES da linha `$IPT -A "$CHAIN" -d "$subnet" -j RETURN` (a que libera o resto da sub-rede). `ESTABLISHED,RELATED` vem primeiro: sem ele as RESPOSTAS às conexões que o kong abre para a função (origem = função) seriam recusadas.

```bash
FUNCS="${DZP_EGRESS_FUNCTIONS_CONTAINER:-dizpara_supabase-functions-1}"
fn_ip=$(docker inspect -f '{{(index .NetworkSettings.Networks "'"$NET"'").IPAddress}}' "$FUNCS" 2>/dev/null)
if [[ "$fn_ip" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; then
  $IPT -A "$CHAIN" -s "$fn_ip" -d "$subnet" -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
  $IPT -A "$CHAIN" -s "$fn_ip" -d "$subnet" -p tcp -m multiport --dports 8000,5432 -j RETURN
  $IPT -A "$CHAIN" -s "$fn_ip" -d "$subnet" -j "$BLOCK"
  echo "[egress] origem $FUNCS ($fn_ip): dentro da stack só kong:8000 e db:5432"
else
  echo "[egress] container $FUNCS sem IP legível: regras da origem de funções não aplicadas (falha aberta)"
fi
```

**Procedimento seguro** (mesma disciplina do filtro: nada "no escuro"):

1. Sondas ANTES, de dentro do container de funções (`bash` + `/dev/tcp`, não há `curl`): `kong:8000` e `db:5432` abertos; `meta:8080`, `studio:3000`, `analytics`, `rest`, `storage`, `auth` e o host pelo gateway devem estar abertos hoje.
2. Backup do script (`cp -p ... .bak_<data>`) e um rollback AUTOMÁTICO independente da sessão: `systemd-run --on-active=900 --unit=dizpara-egress-revert /bin/bash -c 'cp -p <bak> <script> && systemctl restart dizpara-egress'`.
3. Instalar o script novo (mesmo dono e modo), `bash -n`, `systemctl restart dizpara-egress`, conferir `iptables -S DIZPARA-EGRESS`.
4. Sondas DEPOIS: `kong:8000` e `db:5432` continuam abertos; os outros serviços da stack ficam fechados e RÁPIDO (recusa em menos de 3 s, não timeout). EXCEÇÃO: o próprio host (`172.19.0.1`, portas 3000 e 22) passa pela `INPUT` e tem que ficar COMO ESTAVA, aberto; exigir que ele feche reverte uma regra correta à toa. Se qualquer outra sonda falhar, reverter na hora.
5. DNS e HTTPS externos a partir do container (`api.stripe.com:443`, o host da Evolution, `api.dizpara.com:443`): têm que continuar abrindo.
6. Boot-health das 74 funções contra um baseline tirado ANTES, e 90 s de tráfego real conferindo `journalctl -k | grep DZP-EGRESS-BLOCK`. Só então cancelar o timer (`systemctl stop dizpara-egress-revert.timer`).

**Reverter:** copiar o `.bak_<data>` de volta e `systemctl restart dizpara-egress`. **Depois de recriar o container de funções** (o IP é lido por NOME na hora de aplicar): `systemctl restart dizpara-egress`.
