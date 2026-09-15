# Landing: animação estável + faixa de CTA com âncora de preço — Design

> **Status: implementado e em produção em 2026-09-15.** Commits `5d45677` (altura fixa
> e rolagem interna), `61d622b` (pausa fora da tela + `prefers-reduced-motion`),
> `d09e59e` (clique manual na aba não rearma o ciclo com reduced-motion),
> `4b76dea` (faixa de CTA) e `c9b287d` (contraste do rodapé da faixa).
> Medido ao vivo em `https://dizpara.com/`: oscilação de **0 px** (era ≈540 px).

## Contexto

Duas demandas do usuário (2026-09-15), ambas na Landing pública:

1. **A página "sobe e desce sozinha", principalmente no celular**, por causa da animação de campanha (`CampaignAnimation`). O usuário quer o problema resolvido **sem remover a animação**.
2. **Criar um CTA novo** com o ângulo "por um valor mensal do MEI, você consegue clientes", mais forte do que a formulação inicial.

### Medição do problema (não é suposição)

Medido ao vivo em `https://dizpara.com/`, viewport 390×844 (celular), observando `#campanhas` e `document.documentElement.scrollHeight` a cada 0,5s:

| Momento | Altura da seção | Altura da página | Causa |
|---|---|---|---|
| 0,0s | 1303 px | 20269 px | início do ciclo |
| 5,0s | 1569 px (+266) | 20535 px (+266) | mensagens do WhatsApp sendo adicionadas |
| 7,0s | 1031 px (−538) | 19997 px (−538) | troca pra aba E-mail (mockup mais baixo) |
| 10,0s | 1278 px (+247) | 20244 px (+247) | corpo do e-mail expandindo (`height: 0 → auto`) |

**A página inteira oscila ~540 px a cada ciclo de ~11,5s, indefinidamente.** Num celular de 844 px de altura, isso é mais de meia tela. Tudo abaixo da seção se desloca — é a "subida e descida" relatada.

**Três causas somadas, todas em `src/shared/components/landing/CampaignAnimation.tsx`:**

1. `WhatsAppMockup`: a lista de mensagens tem `min-h-[300px]` mas cresce livremente conforme os 6 passos entram (linha ~245). No fim do ciclo, `setVisibleSteps([])` zera tudo e a altura despenca.
2. `CampaignAnimation`: troca automática de aba a cada 9,5s entre `WhatsAppMockup` e `EmailMockup`, que têm alturas naturais diferentes (linha ~371).
3. `EmailMockup`: o corpo expande animando `height: 0 → auto` aos 3s (linha ~319).

## Objetivo

- Altura da página **constante** enquanto a animação roda, em qualquer viewport.
- Animação **preservada** — e, no WhatsApp, mais realista do que hoje.
- Uma faixa de CTA nova que ancore o preço do plano de entrada em algo que o público (MEI / pequena empresa) já paga todo mês.

## Parte 1 — Estabilizar a animação

### Arquitetura

Tudo dentro de `src/shared/components/landing/CampaignAnimation.tsx`. Nenhum outro arquivo muda.

**1. Contêiner do mockup com altura fixa.** A `div` que envolve o `AnimatePresence` das duas abas (hoje `className="w-full relative"`, linha ~514) ganha altura fixa por breakpoint e os dois mockups passam a ser posicionados absolutamente dentro dela:

- contêiner: `relative h-[470px] sm:h-[500px]`
- cada `motion.div` de aba: `absolute inset-0`

Consequência: **qualquer** mudança de altura interna (inclusive a expansão do e-mail, que fica preservada como está hoje) deixa de afetar o fluxo da página. Resolve as causas 2 e 3 de uma vez.

**2. Área de mensagens com altura fixa e rolagem automática.** A lista de mensagens do WhatsApp (linha ~245) troca `min-h-[300px]` por altura fixa + rolagem escondida:

```tsx
<div
  ref={messagesRef}
  className="px-3 py-4 space-y-3 h-[360px] overflow-y-auto [&::-webkit-scrollbar]:hidden"
  style={{ scrollbarWidth: 'none' }}
>
```

E um efeito que rola até o fim sempre que um passo novo aparece:

```tsx
useEffect(() => {
  const el = messagesRef.current
  if (!el) return
  el.scrollTo({ top: el.scrollHeight, behavior: prefersReducedMotion ? 'auto' : 'smooth' })
}, [visibleSteps, prefersReducedMotion])
```

Resultado visual: as mensagens sobem sozinhas por dentro do celular, como numa conversa real — comportamento **melhor** que o atual, além de resolver a causa 1.

**3. Pausar fora da tela.** Hoje os `setInterval`/`setTimeout` do `WhatsAppMockup` e o auto-switch de abas rodam desde o mount, mesmo com a seção fora da viewport (a Landing tem ~20.000 px de altura, então na maior parte do tempo ela está fora). Um `IntersectionObserver` na `<section id="campanhas">` controla isso: ao sair da tela, limpa timers; ao entrar, reinicia o ciclo. Ganho de bateria/CPU no celular, sem mudança visual.

**4. Respeitar `prefers-reduced-motion`.** Quando o usuário pede menos movimento no sistema operacional: os 6 passos aparecem de uma vez (estado final), sem loop, sem troca automática de aba e sem rolagem suave. As abas continuam clicáveis manualmente.

### O que NÃO muda

- Conteúdo das 6 mensagens, textos, cores, barra de progresso, ordem e tempos dos passos.
- A troca automática entre WhatsApp e E-mail (continua em 9,5s).
- A expansão do corpo do e-mail (continua animando; só deixa de empurrar a página).
- Qualquer outra seção da Landing.

## Parte 2 — Faixa de CTA com âncora de preço

### Onde entra

Componente novo `src/shared/components/landing/PriceAnchorCta.tsx`, renderizado em `src/features/landing/Landing.tsx` **entre o `KanbanDemo` e a seção `#pricing`** (hoje linhas ~1099–1105).

Ritmo visual da página nesse ponto: claro (Como funciona) → **escuro (faixa nova)** → claro (Preços). A faixa usa o mesmo gradiente escuro da marca já usado no CTA final (`linear-gradient(160deg, #0A0A93, #050540)`), com acento lime `#BCE34F` no botão.

### Achado durante o design (corrige a ideia original)

A primeira versão do texto prometia "dispara suas campanhas por WhatsApp e e-mail" por R$ 87. **Isso seria falso:** o plano Básico (`Landing.tsx:266-282`) inclui 200 leads/mês do Google Maps e campanhas de e-mail ilimitadas, mas traz explicitamente `WhatsApp não incluído`. WhatsApp começa no Starter, R$ 187 (`Landing.tsx:301-304`).

O texto abaixo promete **apenas o que o plano de R$ 87 entrega**, e aponta o WhatsApp como passo seguinte, sem esconder nem inflar.

### A âncora

Valores oficiais do DAS do MEI em 2026: comércio **R$ 82,05**, serviços **R$ 86,05**, comércio+serviços **R$ 87,05**. O plano Básico custa **R$ 87,00** — praticamente o mesmo que o MEI de serviços já paga de imposto, e 5 centavos a menos que o MEI misto. É uma comparação que o público faz de cabeça, porque todo MEI sabe quanto paga de DAS.

### Conteúdo (texto final, aprovado após a conferência de veracidade abaixo)

- **Selo:** PARA MEI E PEQUENAS EMPRESAS
- **Título:** Custa quase o mesmo que o seu DAS. A diferença é que este aqui procura cliente por você.
- **Subtítulo:** Por R$ 87 por mês, o DizPara garimpa 200 empresas por mês no Google Maps — do jeito que você procuraria no celular, só que sozinho — e dispara suas campanhas de e-mail sem limite.
- **Três provas (chips):** `R$ 2,90 por dia` · `R$ 0,44 por empresa encontrada` · `Sem fidelidade`
- **Botão:** Começar agora → (`/auth?tab=signup`)
- **Rodapé pequeno:** Quer disparar por WhatsApp também? A partir do Starter. · DAS do MEI de serviços em 2026: R$ 86,05.

### Conferência de veracidade (exigida pelo usuário antes de aprovar o texto)

Toda afirmação do texto foi checada contra o sistema real e contra os nossos próprios documentos legais. Motivo: pelo CDC (arts. 30 e 37), a publicidade vincula quem anuncia, e uma promessa na Landing que os Termos negam é contradição interna.

| Afirmação | Verificação | Resultado |
|---|---|---|
| R$ 87/mês | `Landing.tsx:258` (`monthly: 87`) + preço real no Stripe (repaginação de 2026-09-06) | ✅ |
| 200 empresas/mês | `OrgContext.tsx:9-14` — `PLAN_LIMITS.basico = 200` (captura por ciclo) | ✅ |
| Campanhas de e-mail sem limite | `OrgContext.tsx:38-41` — cota só existe para WhatsApp; comentário: "e-mail continua ilimitado" | ✅ |
| R$ 2,90 por dia | 87 ÷ 30 = 2,90 | ✅ |
| R$ 0,44 por empresa | 87 ÷ 200 = 0,435, arredondado **para cima** (não subestima o custo) | ✅ |
| Sem fidelidade | `Termos.tsx` seção 6 — cancelamento a qualquer momento, sem prazo mínimo | ✅ |
| DAS de serviços R$ 86,05 | INSS R$ 81,05 (5% do salário mínimo de R$ 1.621, Agência Brasil) + ISS R$ 5,00 | ✅ |

**Duas correções que a conferência forçou:**

1. **"Custa o mesmo que o seu DAS" → "Custa quase o mesmo".** Para o MEI de serviços o DAS é R$ 86,05 contra R$ 87,00 do plano: o DizPara custa 95 centavos **a mais**. Só para o MEI misto (R$ 87,05) é que custa menos. "O mesmo" seria impreciso.
2. **"traz cliente" → "procura cliente por você".** `Termos.tsx` seção 8(a) diz que o DizPara "não se responsabiliza por resultados de vendas ou conversões geradas via campanhas". Prometer cliente na Landing contradiria o próprio contrato. O texto novo descreve o que a ferramenta faz (busca empresas e dispara campanhas), sem garantir conversão.

Pelo mesmo motivo, o texto diz "200 empresas do Google Maps" e nunca "200 empresas ativas": a seção 8(d) dos Termos avisa que o Google Maps pode listar estabelecimentos já fechados.

### Preço não pode ser hardcoded

O `CLAUDE.md` registra uma armadilha real: o preço já está duplicado em 6 lugares independentes, e esquecer um deles numa reprecificação deixa tela mostrando valor errado. Para não criar o 7º:

- `PriceAnchorCta` recebe `props` derivadas do array `plans` que já existe na `Landing.tsx` (`plans[0].monthly` e a cota de leads do plano);
- os valores derivados (R$ 2,90/dia e R$ 0,44/lead) são **calculados em tempo de render** a partir de `monthly` e da cota, nunca escritos à mão;
- o único número fixo no componente é o DAS de referência (R$ 86,05), que não vem do nosso sistema. Fica com comentário citando ano e fonte, para quem revisar em 2027 saber que precisa atualizar.

### Responsivo e acessível

- Mobile: título em `text-2xl`, chips empilhados, botão largura total.
- Desktop: título `text-4xl`, chips em linha, botão automático.
- Contraste conferido sobre o fundo escuro; o botão lime sobre azul escuro já é o padrão do CTA final.

## Riscos e mitigação

| Risco | Mitigação |
|---|---|
| Altura fixa corta conteúdo em telas muito estreitas (< 360 px) | Alturas definidas por breakpoint e conferidas em 320/390/768/1440 antes do deploy |
| Rolagem automática "puxar" a página em vez do contêiner | `scrollTo` é chamado no elemento da lista, não em `window`; o contêiner tem altura fixa e `overflow-y: auto` |
| Faixa nova alongar demais a página no celular | Conteúdo enxuto, `py` menor no mobile; medido antes/depois |
| Texto do CTA prometer o que o plano não entrega | Já corrigido nesta spec; a revisão final confere cada afirmação contra as features reais de `plans[0]` |

## Verificação

1. `pnpm build` limpo.
2. Repetir a medição desta spec (mesmo script, viewport 390×844) e confirmar **variação de altura igual a zero** durante 3 ciclos completos da animação.
3. Conferir visualmente em 320, 390, 768 e 1440 px que a animação roda e que a faixa nova aparece corretamente, nos temas claro e escuro.
4. Confirmar com `prefers-reduced-motion: reduce` ativo que a conversa aparece montada e sem loop.
5. Deploy pelo runbook do Easypanel e verificação em produção por conteúdo real (não só hash do bundle).
