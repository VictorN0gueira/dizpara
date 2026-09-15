# Landing: animação estável + faixa de CTA com âncora de preço — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans para executar este plano tarefa por tarefa. Os passos usam checkbox (`- [ ]`) pra rastreamento.

**Goal:** Parar a oscilação de ~540 px que a animação de campanha provoca na Landing (sem remover a animação) e acrescentar uma faixa de CTA que ancora o preço do plano Básico no valor do DAS do MEI.

**Architecture:** Duas mudanças independentes na Landing pública. A primeira isola a animação num contêiner de altura fixa, com a lista de mensagens rolando por dentro, e pausa os timers fora da tela. A segunda cria um componente de faixa que recebe preço e cota por props do array `plans` que já existe, sem repetir números no código.

**Tech Stack:** React 18.3.1, TypeScript, Vite, Tailwind, framer-motion, Playwright (só para medição/verificação).

**Spec:** `docs/superpowers/specs/2026-09-15-landing-animacao-e-cta-preco-design.md` — leia antes de começar, principalmente a seção "Conferência de veracidade", que explica por que o texto do CTA é exatamente esse.

**Sobre testes:** este projeto **não tem testes de componente** (o vitest cobre `src/lib/**` e o Deno cobre as Edge Functions). Não invente TDD aqui. A verificação de cada tarefa é: `pnpm build` limpo + medição por script Playwright + conferência visual. Isso está detalhado nos passos.

**IMPORTANTE — execução:** nenhuma etapa toca produção até a Tarefa 4. O deploy real da Tarefa 4 **exige confirmação explícita do usuário** antes de ser disparado.

---

## Estrutura de arquivos

| Arquivo | Responsabilidade | Tarefa |
|---|---|---|
| `src/shared/components/landing/CampaignAnimation.tsx` | Animação da seção "campanhas": altura fixa, rolagem interna, pausa fora da tela, reduced-motion | 1 e 2 |
| `src/shared/components/landing/PriceAnchorCta.tsx` (novo) | Faixa de CTA com âncora de preço; recebe preço e cota por props | 3 |
| `src/features/landing/Landing.tsx` | Renderiza a faixa nova entre o `KanbanDemo` e a seção `#pricing`, passando os valores de `plans[0]` | 3 |
| `medir_pulo.py` (no scratchpad da sessão, fora do repo) | Script de medição antes/depois | 1 e 4 |

---

### Task 1: Altura fixa e rolagem automática na animação

**Files:**
- Modify: `src/shared/components/landing/CampaignAnimation.tsx`

- [x] **Step 1: Medir o estado atual (linha de base)**

Crie `medir_pulo.py` no diretório de scratchpad da sessão (NÃO no repo) com este conteúdo:

```python
from playwright.sync_api import sync_playwright
import sys, time

url = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:4173/"

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
    page.goto(url, wait_until="networkidle")
    page.wait_for_timeout(1500)
    page.evaluate("document.querySelector('#campanhas').scrollIntoView({block:'start'})")
    page.wait_for_timeout(1000)

    alturas = []
    for _ in range(72):  # 36s = ~3 ciclos de 11,5s
        m = page.evaluate("""() => ({
            sec: Math.round(document.querySelector('#campanhas').getBoundingClientRect().height),
            doc: Math.round(document.documentElement.scrollHeight)
        })""")
        alturas.append((m['sec'], m['doc']))
        time.sleep(0.5)
    b.close()

secs = [a[0] for a in alturas]
docs = [a[1] for a in alturas]
print(f"secao : min={min(secs)} max={max(secs)} variacao={max(secs)-min(secs)}px")
print(f"pagina: min={min(docs)} max={max(docs)} variacao={max(docs)-min(docs)}px")
print("RESULTADO:", "ESTAVEL" if max(docs)-min(docs) == 0 else "OSCILANDO")
```

Rode contra produção (que ainda tem o código antigo):

```bash
"C:\Users\santo\AppData\Local\Programs\Python\Python312\python" medir_pulo.py https://dizpara.com/
```

Esperado: `RESULTADO: OSCILANDO`, com variação da página perto de 540px. Anote o número — é a linha de base.

- [x] **Step 2: Adicionar o ref e o efeito de rolagem automática no `WhatsAppMockup`**

Em `CampaignAnimation.tsx`, dentro de `function WhatsAppMockup()`, logo abaixo de `const startRef = useRef<number | null>(null)` (linha ~35), acrescente:

```tsx
  const messagesRef = useRef<HTMLDivElement | null>(null)
```

E, logo acima do `return (` do componente (linha ~206), acrescente o efeito:

```tsx
  // Rola a lista até o fim a cada mensagem nova. A área tem altura FIXA
  // (ver abaixo), então isso rola por dentro do celular, sem mexer na altura
  // da página — era essa altura variável que fazia a Landing inteira subir e
  // descer ~540px a cada ciclo (medido em 2026-09-15, viewport 390x844).
  useEffect(() => {
    const el = messagesRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }, [visibleSteps])
```

- [x] **Step 3: Trocar a lista de mensagens para altura fixa com rolagem**

Ainda em `WhatsAppMockup`, troque a div das mensagens (linha ~245):

```tsx
      {/* Messages */}
      <div className="px-3 py-4 space-y-3 min-h-[300px]">
```

por:

```tsx
      {/* Messages — altura FIXA + rolagem interna (ver comentário do efeito acima) */}
      <div
        ref={messagesRef}
        className="px-3 py-4 space-y-3 h-[360px] overflow-y-auto [&::-webkit-scrollbar]:hidden"
        style={{ scrollbarWidth: 'none' }}
      >
```

- [x] **Step 4: Dar altura fixa ao contêiner das duas abas**

Em `function CampaignAnimation()`, troque a div que envolve o `AnimatePresence` (linha ~514):

```tsx
            {/* Mockup area */}
            <div className="w-full relative">
```

por:

```tsx
            {/* Mockup area — altura FIXA: os dois mockups têm alturas naturais
                diferentes e o e-mail ainda expande sozinho; com os dois
                posicionados absolutamente dentro de uma caixa de altura fixa,
                nenhuma dessas mudanças empurra o restante da página. */}
            <div className="w-full relative h-[470px] sm:h-[500px]">
```

- [x] **Step 5: Posicionar as duas abas absolutamente dentro do contêiner**

Nas duas `motion.div` de dentro do `AnimatePresence` (linhas ~517 e ~527), acrescente `className="absolute inset-0"`:

```tsx
                {activeTab === 'whatsapp' ? (
                  <motion.div
                    key="whatsapp"
                    className="absolute inset-0"
                    initial={{ opacity: 0, x: -20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 20 }}
                    transition={{ duration: 0.3, ease: 'easeInOut' }}
                  >
                    <WhatsAppMockup />
                  </motion.div>
                ) : (
                  <motion.div
                    key="email"
                    className="absolute inset-0"
                    initial={{ opacity: 0, x: 20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -20 }}
                    transition={{ duration: 0.3, ease: 'easeInOut' }}
                  >
                    <EmailMockup />
                  </motion.div>
                )}
```

- [x] **Step 6: Build e medição local**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
npx vite preview --port 4173
```

Em outro terminal:

```bash
"C:\Users\santo\AppData\Local\Programs\Python\Python312\python" medir_pulo.py http://localhost:4173/
```

Esperado: `RESULTADO: ESTAVEL`, com `variacao=0px` na página. Se ainda oscilar, o culpado é alguma altura interna que escapou — confira se as duas `motion.div` receberam `absolute inset-0`.

Encerre o `vite preview` (Ctrl+C) quando terminar.

- [x] **Step 7: Conferir visualmente que a animação continua rodando**

Com o `vite preview` no ar, abra `http://localhost:4173/#campanhas` no navegador e confirme, por 2 ciclos:
- as mensagens aparecem uma a uma e a lista **rola sozinha** até a última;
- a troca WhatsApp ↔ E-mail acontece;
- o corpo do e-mail expande;
- nada fora do celular se mexe.

- [x] **Step 8: Commit**

```bash
git add src/shared/components/landing/CampaignAnimation.tsx
git commit -m "fix(landing): altura fixa e rolagem interna na animacao de campanha

A lista de mensagens crescia livremente e os dois mockups tinham alturas
diferentes, fazendo a pagina inteira oscilar ~540px a cada ciclo (medido em
viewport 390x844). Agora as mensagens rolam por dentro de uma area de altura
fixa e os mockups ficam absolutos numa caixa fixa.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 2: Pausar fora da tela e respeitar "reduzir movimento"

**Files:**
- Modify: `src/shared/components/landing/CampaignAnimation.tsx`

- [x] **Step 1: Importar o hook de reduced-motion do framer-motion**

No topo do arquivo (linha 3), troque:

```tsx
import { motion, AnimatePresence } from 'framer-motion'
```

por:

```tsx
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion'
```

`useReducedMotion` já é usado assim em `src/features/landing/Landing.tsx:4` — é o padrão do projeto, não crie hook próprio.

- [x] **Step 2: Fazer o `WhatsAppMockup` aceitar as duas flags**

Troque a assinatura (linha ~30):

```tsx
function WhatsAppMockup() {
```

por:

```tsx
function WhatsAppMockup({ isPaused, prefersReduced }: { isPaused: boolean; prefersReduced: boolean }) {
```

- [x] **Step 3: Respeitar reduced-motion na rolagem automática**

Troque o efeito criado na Tarefa 1 (o que tem `el.scrollTo`) por:

```tsx
  useEffect(() => {
    const el = messagesRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: prefersReduced ? 'auto' : 'smooth' })
  }, [visibleSteps, prefersReduced])
```

- [x] **Step 4: Trocar o efeito do loop por um que pausa e respeita reduced-motion**

Troque o `useEffect` do loop (linhas ~195-204):

```tsx
  useEffect(() => {
    startAnimation()
    const loopTimer = setInterval(startAnimation, LOOP_DURATION_MS)
    return () => {
      clearInterval(loopTimer)
      timersRef.current.forEach(clearTimeout)
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
```

por:

```tsx
  useEffect(() => {
    // Quem pediu menos movimento no sistema vê a conversa inteira montada,
    // sem loop e sem barra de progresso correndo.
    if (prefersReduced) {
      setVisibleSteps(steps.map((s) => s.id))
      setProgress(100)
      return
    }
    // Pausado = seção fora da tela. A Landing tem ~20.000px de altura, então
    // sem isso os timers rodariam o tempo todo, gastando bateria no celular.
    if (isPaused) {
      timersRef.current.forEach(clearTimeout)
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      return
    }
    startAnimation()
    const loopTimer = setInterval(startAnimation, LOOP_DURATION_MS)
    return () => {
      clearInterval(loopTimer)
      timersRef.current.forEach(clearTimeout)
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPaused, prefersReduced])
```

- [x] **Step 5: Observar a visibilidade da seção no componente principal**

Em `function CampaignAnimation()`, troque o bloco de estado e efeito (linhas ~363-381):

```tsx
  const [activeTab, setActiveTab] = useState<TabId>('whatsapp')
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const startAutoSwitch = () => {
    if (intervalRef.current) clearInterval(intervalRef.current)
    // 9,5s (era 8s) — o passo 6 novo (clique em botão) só aparece em 8s;
    // com o intervalo antigo a aba trocava pra e-mail antes de dar tempo
    // de ler o passo.
    intervalRef.current = setInterval(() => {
      setActiveTab((prev) => (prev === 'whatsapp' ? 'email' : 'whatsapp'))
    }, 9500)
  }

  useEffect(() => {
    startAutoSwitch()
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current)
    }
  }, [])
```

por:

```tsx
  const [activeTab, setActiveTab] = useState<TabId>('whatsapp')
  const [isPaused, setIsPaused] = useState(true)
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const sectionRef = useRef<HTMLElement | null>(null)
  const prefersReduced = useReducedMotion() ?? false

  const startAutoSwitch = () => {
    if (intervalRef.current) clearInterval(intervalRef.current)
    // 9,5s (era 8s) — o passo 6 novo (clique em botão) só aparece em 8s;
    // com o intervalo antigo a aba trocava pra e-mail antes de dar tempo
    // de ler o passo.
    intervalRef.current = setInterval(() => {
      setActiveTab((prev) => (prev === 'whatsapp' ? 'email' : 'whatsapp'))
    }, 9500)
  }

  // Só anima enquanto a seção está na tela.
  useEffect(() => {
    const el = sectionRef.current
    if (!el) return
    const obs = new IntersectionObserver(
      ([entry]) => setIsPaused(!entry.isIntersecting),
      { threshold: 0.15 },
    )
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  useEffect(() => {
    if (isPaused || prefersReduced) {
      if (intervalRef.current) clearInterval(intervalRef.current)
      return
    }
    startAutoSwitch()
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPaused, prefersReduced])
```

- [x] **Step 6: Ligar o ref na section e passar as flags pro mockup**

Na `<section>` (linha ~410), acrescente o `ref`:

```tsx
    <section
      id="campanhas"
      ref={sectionRef}
      className="py-24 overflow-hidden"
      style={{ background: 'linear-gradient(180deg, #ffffff 0%, #f0f4ff 100%)' }}
    >
```

E na renderização do mockup (linha ~524), passe as props:

```tsx
                    <WhatsAppMockup isPaused={isPaused} prefersReduced={prefersReduced} />
```

- [x] **Step 7: Build e verificação**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
npx vite preview --port 4173
```

Confira em `http://localhost:4173/`:
1. Com a página no topo, a animação **não** roda; ao rolar até a seção, ela começa.
2. Rode a medição de novo: `medir_pulo.py http://localhost:4173/` → `RESULTADO: ESTAVEL`.
3. No DevTools (F12 → Ctrl+Shift+P → "Show Rendering" → "Emulate CSS prefers-reduced-motion: reduce"), recarregue: a conversa aparece inteira de uma vez, sem loop, e as abas ainda trocam ao clicar.

- [x] **Step 8: Commit**

```bash
git add src/shared/components/landing/CampaignAnimation.tsx
git commit -m "perf(landing): pausa a animacao fora da tela e respeita reduced-motion

Os timers rodavam desde o mount numa pagina de ~20.000px, mesmo com a secao
longe da viewport. Agora um IntersectionObserver liga e desliga o ciclo, e
quem pede menos movimento no sistema ve a conversa ja montada.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 3: Faixa de CTA com âncora de preço

**Files:**
- Create: `src/shared/components/landing/PriceAnchorCta.tsx`
- Modify: `src/features/landing/Landing.tsx`

- [x] **Step 1: Criar o componente**

Crie `src/shared/components/landing/PriceAnchorCta.tsx` com exatamente este conteúdo:

```tsx
import { Link } from 'react-router-dom'
import { ArrowRight } from '@phosphor-icons/react'

// DAS do MEI de SERVIÇOS em 2026: INSS R$81,05 (5% do salário mínimo de
// R$1.621) + ISS R$5,00. Comércio paga R$82,05 e comércio+serviços R$87,05.
// É o único número deste arquivo que não vem do nosso sistema — confira e
// atualize quando o salário mínimo mudar (vale a partir de janeiro).
const DAS_MEI_SERVICOS_2026 = 86.05

interface PriceAnchorCtaProps {
  /** Preço mensal do plano de entrada, em reais. Vem de `plans[0].monthly`. */
  monthly: number
  /** Leads capturados por mês no plano de entrada. Vem de `BASICO_LEADS_MES`. */
  leadsPerMonth: number
}

/**
 * Faixa entre "Como funciona" e a tabela de preços: ancora o preço do plano de
 * entrada no DAS que o público (MEI) já paga todo mês.
 *
 * Preço e cota chegam por props de propósito. O CLAUDE.md registra que o preço
 * já está duplicado em 6 lugares e que esquecer um deles numa reprecificação
 * deixa tela mostrando valor errado — este componente não vira o sétimo.
 */
export function PriceAnchorCta({ monthly, leadsPerMonth }: PriceAnchorCtaProps) {
  const brl = (v: number) =>
    v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  const porDia = monthly / 30
  const porLead = monthly / leadsPerMonth

  const chips = [
    `R$ ${brl(porDia)} por dia`,
    `R$ ${brl(porLead)} por empresa encontrada`,
    'Sem fidelidade',
  ]

  return (
    <section
      className="py-16 sm:py-20 relative overflow-hidden"
      style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}
    >
      <div
        className="absolute inset-0 opacity-10 pointer-events-none"
        style={{
          backgroundImage:
            'linear-gradient(rgba(9,192,224,0.2) 1px, transparent 1px), linear-gradient(90deg, rgba(9,192,224,0.2) 1px, transparent 1px)',
          backgroundSize: '50px 50px',
        }}
      />

      <div className="max-w-3xl mx-auto px-4 sm:px-6 text-center relative z-10">
        <span className="inline-block text-[11px] font-black uppercase tracking-widest text-brand-lime mb-5">
          Para MEI e pequenas empresas
        </span>

        <h2 className="text-2xl sm:text-4xl font-extrabold text-white mb-5 leading-tight">
          Custa quase o mesmo que o seu DAS.{' '}
          <span className="block sm:inline">
            A diferença é que este aqui procura cliente por você.
          </span>
        </h2>

        <p className="text-white/70 text-base sm:text-lg mb-8 leading-relaxed">
          Por R$ {brl(monthly)} por mês, o DizPara garimpa {leadsPerMonth} empresas por mês no
          Google Maps — do jeito que você procuraria no celular, só que sozinho — e dispara suas
          campanhas de e-mail sem limite.
        </p>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-2 sm:gap-3 mb-8">
          {chips.map((chip) => (
            <span
              key={chip}
              className="w-full sm:w-auto px-4 py-2 rounded-full text-sm font-semibold text-white/90 bg-white/10 border border-white/15"
            >
              {chip}
            </span>
          ))}
        </div>

        <Link to="/auth?tab=signup" className="inline-block w-full sm:w-auto">
          <button
            className="w-full sm:w-auto inline-flex items-center justify-center gap-3 px-8 py-4 rounded-2xl font-extrabold text-base transition-all duration-200 group"
            style={{
              background: 'linear-gradient(135deg, #BCE34F, #a8cc44)',
              color: '#0A0A93',
              boxShadow: '0 8px 40px rgba(188,227,79,0.35)',
            }}
          >
            Começar agora
            <ArrowRight size={18} weight="bold" className="group-hover:translate-x-1 transition-transform" />
          </button>
        </Link>

        <p className="text-white/40 text-xs mt-6 leading-relaxed">
          Quer disparar por WhatsApp também? A partir do Starter. · DAS do MEI de serviços em
          2026: R$ {brl(DAS_MEI_SERVICOS_2026)}.
        </p>
      </div>
    </section>
  )
}
```

- [x] **Step 2: Declarar a cota do plano de entrada como constante única**

Em `src/features/landing/Landing.tsx`, logo **acima** do array `plans` (hoje linha 254), acrescente:

```tsx
// Cota de captura do plano de entrada. Usada na feature do plano e na faixa de
// âncora de preço — declarada uma vez pra não divergirem (ver CLAUDE.md sobre
// preço/cota duplicados em 6 lugares).
const BASICO_LEADS_MES = 200
```

E troque a feature do Básico (linha 266):

```tsx
      { text: '200 leads capturados/mês via Google Maps', included: true },
```

por:

```tsx
      { text: `${BASICO_LEADS_MES} leads capturados/mês via Google Maps`, included: true },
```

- [x] **Step 3: Importar o componente na Landing**

Ainda em `Landing.tsx`, junto dos outros imports de componentes de landing (procure a linha que importa `KanbanDemo`), acrescente:

```tsx
import { PriceAnchorCta } from '@/shared/components/landing/PriceAnchorCta'
```

Se o `KanbanDemo` estiver sendo importado com `lazy(...)`, siga o mesmo padrão do arquivo em vez deste import direto.

- [x] **Step 4: Renderizar a faixa entre o Kanban e os preços**

Entre o bloco `{/* ─── KANBAN DEMO ─── */}` e o bloco `{/* ─── PRICING ─── */}` (hoje por volta das linhas 1099-1105), acrescente:

```tsx
      {/* ─── ÂNCORA DE PREÇO (antes dos planos) ─── */}
      <PriceAnchorCta monthly={plans[0].monthly} leadsPerMonth={BASICO_LEADS_MES} />
```

- [x] **Step 5: Build**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```

Esperado: build limpo, sem erro de TypeScript. Se o `tsc` reclamar que `BASICO_LEADS_MES` é usado antes de ser declarado, confirme que a constante está acima do array `plans`.

- [x] **Step 6: Conferir o texto contra os números reais**

Com `npx vite preview --port 4173`, abra a Landing e confirme na faixa nova:
- o preço exibido é **R$ 87,00** e bate com o card "Básico" logo abaixo;
- os chips mostram **R$ 2,90 por dia** e **R$ 0,44 por empresa encontrada**;
- o texto diz "campanhas de e-mail sem limite" e **não** promete WhatsApp (o Básico não tem WhatsApp — `OrgContext.tsx:26`);
- o rodapé cita o DAS de R$ 86,05.

- [x] **Step 7: Conferir responsivo e tema escuro**

No DevTools, com o modo dispositivo ligado, confira a faixa em **320, 390, 768 e 1440 px**: o título não deve estourar, os chips empilham no celular e o botão ocupa a largura toda. Ative o tema escuro do site (botão no topo da Landing) e confirme que a faixa continua legível — ela tem fundo escuro próprio, então não deve mudar.

- [x] **Step 8: Commit**

```bash
git add src/shared/components/landing/PriceAnchorCta.tsx src/features/landing/Landing.tsx
git commit -m "feat(landing): faixa de CTA ancorando o preco do Basico no DAS do MEI

Preco e cota vem de plans[0] e de uma constante unica, nao hardcoded no
componente. Texto conferido contra os limites reais do plano e contra a secao
8(a) dos Termos, que nao garante resultado de vendas.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 4: Verificação final e deploy

**Files:** nenhum arquivo novo.

- [x] **Step 1: Parar aqui e pedir confirmação explícita do usuário antes do deploy**

Não dispare o webhook sem um "pode" explícito nesta conversa.

- [x] **Step 2: Medição final local, 3 ciclos completos**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
npx vite preview --port 4173
```

Em outro terminal:

```bash
"C:\Users\santo\AppData\Local\Programs\Python\Python312\python" medir_pulo.py http://localhost:4173/
```

Esperado: `variacao=0px` e `RESULTADO: ESTAVEL`. Compare com a linha de base da Tarefa 1 (≈540px) e registre os dois números.

- [x] **Step 3: Confirmar que está tudo commitado e pushado**

```bash
git status --short
git log --oneline -4
git push origin main
```

- [x] **Step 4: Disparar o deploy (só após a confirmação do Step 1)**

```bash
curl -s -X POST "<URL_DO_WEBHOOK_EM_Acessos/Easypanel.md>"
```

Resposta esperada: `Deploying...`. O build leva de 2 a 4 minutos.

- [x] **Step 5: Confirmar que o deploy subiu, por conteúdo (não por hash)**

```bash
curl -s https://dizpara.com/ | grep -c "Custa quase o mesmo que o seu DAS"
```

Esperado: `1`. O CLAUDE.md registra que conferir o hash do `index-*.js` NÃO prova publicação; aqui a checagem é por string literal nova, que a minificação preserva. A Landing é pré-renderizada (`scripts/generate-seo.mjs`), então o texto aparece no HTML.

- [x] **Step 6: Medição em produção**

```bash
"C:\Users\santo\AppData\Local\Programs\Python\Python312\python" medir_pulo.py https://dizpara.com/
```

Esperado: `RESULTADO: ESTAVEL`, `variacao=0px`.

- [x] **Step 7: Conferência visual em produção**

No celular de verdade (não só no emulador), abra `https://dizpara.com/`, role até a seção de campanhas e confirme que a página não se mexe mais sozinha. Depois role até a faixa nova e confira o texto.

- [x] **Step 8: Marcar plano e spec como concluídos e commitar**

```bash
git add docs/superpowers/plans/2026-09-15-landing-animacao-e-cta-preco.md docs/superpowers/specs/2026-09-15-landing-animacao-e-cta-preco-design.md
git commit -m "docs: marca a estabilizacao da animacao e a faixa de CTA como concluidas

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
git push origin main
```
