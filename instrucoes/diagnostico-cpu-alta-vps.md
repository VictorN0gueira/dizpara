# Diagnóstico — CPU alta repentina na VPS

> Credenciais reais (IP, usuário, senha SSH) estão em `Acessos/Servidor VPS.md`.
> Este arquivo nunca terá esses valores — só o processo.

## Sintoma

O painel do Easypanel (ou `uptime`/`top` direto) mostra a CPU subindo de repente
de um patamar baixo (2-5%) para 70-80%+, sem nenhuma mudança de tráfego real
que justifique — sem campanha grande disparando, sem pico de leads, sem deploy
recente. **Já aconteceu mais de uma vez neste servidor** (primeiro registrado
2026-08-03): fica alto por um tempo (já ficou por dias numa ocorrência), depois
volta sozinho ao normal, e some tempo depois volta a acontecer.

## Causa raiz conhecida (até agora)

Nas ocorrências investigadas, o culpado **não foi nenhum container de
aplicação** — foi o próprio **`dockerd`** (o daemon do Docker no host)
consumindo 250-300%+ de CPU sozinho, por causa de um acúmulo/vazamento de
leitores de arquivo de log de containers (`*-json.log`) que ficam presos
girando em vez de fechar direito. **A causa exata de por que esses leitores
travam ainda não foi identificada** — só o sintoma foi mitigado (reiniciar o
daemon). Suspeitas não confirmadas: algo relacionado ao próprio dashboard de
monitoramento do Easypanel, ao Portainer, ou a um bug conhecido da versão do
Docker instalada (`29.6.1` em 2026-08-03) no driver de log `json-file`.

## Passo a passo de diagnóstico

**1. Confirmar que não é nenhuma aplicação específica:**

```bash
ps aux --sort=-%cpu | head -10
docker stats --no-stream
```

Se a soma dos `%CPU` em `docker stats` (todos os containers) for baixa, mas
`ps aux` mostrar o processo `/usr/bin/dockerd` sozinho com 100%+ (pode passar
de 100% porque é multi-thread — em 4 núcleos, 300% = 3 núcleos inteiros), é o
mesmo padrão.

**2. Confirmar que é CPU de verdade, não espera de disco (I/O wait):**

```bash
vmstat 1 5
```

Olhar a coluna `wa` — se estiver baixa (perto de 0) e `us`+`sy` explicarem a
maior parte do uso, é CPU real, não gargalo de disco.

**3. Amostrar o `dockerd` por alguns segundos (não confiar num snapshot único
de `top`/`ps`, pode ser um pico momentâneo):**

```bash
top -bn2 -d 2 | grep -A 5 'PID USER'
```

**4. Confirmar o vazamento de file descriptors de log (a assinatura específica
já vista):**

```bash
lsof 2>/dev/null | grep json.log | awk '{print $1}' | sort | uniq -c | sort -rn
```

Se aparecer um número grande (centenas/milhares) e **todos** atribuídos a
`dockerd` (não a `portainer`, `easypanel` ou outro processo cliente), é o
mesmo padrão das ocorrências anteriores.

**5. (Opcional, mais fundo) `strace` no PID do dockerd por alguns segundos pra
ver em que chamada de sistema ele está gastando tempo:**

```bash
timeout 5 strace -f -p $(pgrep -x dockerd) -c 2>&1 | tail -25
```

Um volume enorme de `pread64` (dezenas de milhares em 5s) confirma leitura de
arquivo em loop apertado.

**6. Descartar comprometimento/invasão antes de assumir que é só o bug
conhecido** — checar por processo desconhecido, minerador, ou volume anormal
de tentativas de SSH:

```bash
grep -c 'Failed password' /var/log/auth.log
docker ps -a --format '{{.Names}}\t{{.Status}}'   # nenhum container desconhecido/estranho?
```

Ver também `Acessos/Seguranca - Blindagem VPS.md` — este servidor já teve
exposições reais de segurança mapeadas (SSH sob brute-force, sem fail2ban);
vale conferir se não é isso antes de assumir que é só o bug do Docker.

## Fix (mitigação, não solução definitiva)

```bash
systemctl restart docker
```

**Antes de rodar:** checar se `LiveRestoreEnabled` está ligado —

```bash
curl -s --unix-socket /var/run/docker.sock http://localhost/info | grep -o '"LiveRestoreEnabled":[a-z]*'
```

- Se `true`: os containers continuam rodando durante o restart do daemon
  (mais seguro).
- Se `false` (era o caso em 2026-08-03): **todos os containers reiniciam
  junto** — avisar antes de rodar, mesmo sendo geralmente rápido (containers
  saudáveis voltam em 30-90s). Não é "derrubar o servidor", mas é uma ação de
  impacto real — sempre confirmar com o usuário antes.

## Verificação pós-fix (não considerar resolvido sem isso)

Rodar por pelo menos 2-3 minutos após o restart, olhando a tendência (não só
um ponto):

```bash
# repetir a cada 20-30s por alguns minutos:
uptime
lsof 2>/dev/null | grep json.log | wc -l
ps aux --sort=-%cpu | head -4
```

- `load average` deve estar visivelmente caindo a cada checagem (não
  necessariamente zerado de imediato — logo após reiniciar ~20 containers de
  uma vez é normal um pico transitório de load, que precisa baixar sozinho em
  1-2 minutos).
- A contagem de FDs de log pode voltar a subir rápido (chegou a ~975 em menos
  de 2 minutos numa ocorrência) — isso é esperado e **não é o problema
  voltando**, desde que ela **estabilize** num patamar e pare de crescer, em
  vez de continuar subindo sem parar.
- Confirmar a aplicação funcionando de verdade, não só "container Up":

```bash
curl -s -o /dev/null -w 'frontend HTTP %{http_code}\n' https://dizpara.com/
curl -s -o /dev/null -w 'api HTTP %{http_code}\n' -X POST https://api.dizpara.com/functions/v1/send-whatsapp -H 'Content-Type: application/json' -d '{}'
docker ps -a --filter status=restarting --filter status=exited --format '{{.Names}}\t{{.Status}}'
```

(Esperado: frontend `200`, a função de envio `401` sem autenticação — isso
significa que ela bootou certo e só rejeitou a chamada sem token, não que
quebrou. A última checagem deve vir vazia — nenhum container preso reiniciando
ou parado.)

## Se acontecer de novo e o restart não resolver (ou resolver e voltar rápido)

Isso significaria que a causa raiz real ainda não foi encontrada. Próximos
passos de investigação, em ordem de esforço crescente:

1. Checar se há correlação com o uso do dashboard de monitoramento do
   Easypanel ou do Portainer estarem abertos no navegador ao mesmo tempo do
   pico (ambos fazem polling ao vivo de `docker stats`/logs).
2. Atualizar a versão do Docker (`29.6.1` em 2026-08-03) — pode ser um bug
   conhecido já corrigido em versão mais nova.
3. Considerar ligar `live-restore` no `daemon.json`
   (`/etc/docker/daemon.json`, hoje só tem `log-driver`/`log-opts`) — não
   resolve o vazamento, mas torna reinícios futuros do daemon mais seguros
   (containers não caem junto).

## Registrado em

Memória do Claude: `project_vps_cpu_fd_leak_incident` (sessão de 2026-08-03) —
tem os números exatos da primeira ocorrência investigada a fundo.
