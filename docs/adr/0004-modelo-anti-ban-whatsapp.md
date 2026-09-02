# 0004 — Modelo anti-ban pra envio via WhatsApp

**Status:** Aceito, vigente.

## Contexto

WhatsApp bane números que enviam em volume/velocidade fora do padrão humano, especialmente números novos. A plataforma depende de contas de WhatsApp reais dos usuários (via Evolution API) continuarem ativas.

## Decisão

Camadas de proteção aplicadas em toda campanha/automação que envia WhatsApp, não opcionais:

- **Aquecimento por dia de vida da conexão** (`warmup.ts`) — teto de envio diário cresce progressivamente até maturidade.
- **Perfil de risco por instância**, com possibilidade de freio manual/automático quando sinais de risco aparecem.
- **Horário de funcionamento e limite diário** configuráveis por campanha, com fallback pra próximo horário útil.
- **Velocidade de envio com jitter** (intervalo aleatório entre mensagens, não fixo).
- **Segredo de webhook por instância** (não mais um segredo único pra toda a plataforma) — impede forjar evento de qualquer org sabendo só o `instance_name`.

## Consequências

- **Positivo:** reduz taxa de banimento de números reais de clientes — é a diferença entre a plataforma ser usável ou não pra WhatsApp.
- **Negativo:** throughput de envio é deliberadamente mais lento que "o máximo tecnicamente possível" — trade-off aceito, é o modelo de negócio.
- Qualquer feature nova que envie WhatsApp precisa passar por essas mesmas camadas — nunca chamar a Evolution API direto sem elas.
