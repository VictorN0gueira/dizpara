# DizPara — Identidade da marca

> Documento oficial de marca. Define o que é o DizPara, como ele se comunica, e como aparece visualmente. Toda mensagem, tela, e‐mail ou imagem da plataforma deve respeitar este guia.

**Versão**: 1.0 · **Última atualização**: 2026-05-18

---

## 1. Identidade

### Nome
**DizPara** — trocadilho com "Diz Para [seu lead]".

O nome conta a história do produto numa palavra: **dizer**, **comunicar**, **alcançar** — o oposto de ficar parado com uma planilha de contatos sem ação.

### Tagline
> **"Encontre quem precisa. Diga o que importa."**

Variações curtas para contextos diferentes:
- Headline (landing): *Captação e disparo de leads que vendem em piloto automático.*
- Resumo (1 frase): *Plataforma brasileira que captura leads do Google Maps e dispara campanhas de WhatsApp e e-mail sem você suar.*
- Pitch elevador (15s): *"O DizPara é o atalho de quem vende: captura empresas direto do Google Maps, escreve a mensagem certa com IA, e dispara WhatsApp ou e-mail respeitando o ritmo seguro pra não tomar ban. Em 10 minutos você tem uma campanha rodando."*

### Propósito
Tornar acessível a **prospecção ativa qualificada** — algo que hoje só agências grandes ou times comerciais bem estruturados conseguem fazer. O DizPara democratiza a coleta + disparo, sem precisar de equipe técnica.

### Promessa central
**Captura → Personalização → Disparo → Resultado.** Tudo num único lugar, em português, pensado pra realidade do empreendedor brasileiro (com Pix, com WhatsApp, com Google Maps Brasil, com leis BR de comunicação).

---

## 2. O que é o DizPara (descrição funcional)

DizPara é um **SaaS multi-tenant brasileiro** de **captação e disparo de leads B2B**. Resolve o ciclo completo:

| Etapa | O que o DizPara faz |
|---|---|
| **1. Captura** | Busca empresas no Google Maps por categoria + cidade + raio. Importa nome, telefone, e-mail, site, endereço, foto, avaliação. Dedup automático por `place_id`. |
| **2. Enriquecimento** | Quando o lead tem site `.br` mas falta e-mail, consulta o RDAP do Registro.br automaticamente em background pra preencher o e-mail do dono. |
| **3. Organização** | Tags, grupos, status (novo / em contato / convertido / descartado), campos customizados, importação CSV. |
| **4. Personalização** | Gerador com IA (Claude/GPT) escreve a mensagem certa por tom (formal, urgente, empático) e canal (WhatsApp ou e-mail). Variáveis `{nome}`, `{empresa}`, `{cidade}` etc. |
| **5. Disparo** | E-mail via SMTP/Gmail (com anexos) · WhatsApp via Evolution API com **anti-ban** (delay aleatório, velocidade lenta/média/rápida, limite diário, horário de funcionamento, variantes A/B/C, aquecimento de número novo). |
| **6. Controle** | Pausar, retomar, reiniciar campanha. Notificação automática se o número for banido ou desconectar. Detecção de erros categorizados (sem WhatsApp, e-mail inexistente, login SMTP rejeitado, etc). |
| **7. Automação** | Gatilhos (lead criado, mudou status, agendado) → ações (enviar WhatsApp, adicionar tag, mover de grupo). |
| **8. Gestão** | Calendário de campanhas, conexões SMTP/WhatsApp, billing Stripe, painel SuperAdmin pra equipe da plataforma. |

### O que o DizPara **NÃO** é
- ❌ Não é um CRM completo (foco em prospecção fria, não em pipeline de vendas com forecast)
- ❌ Não é uma ferramenta de growth hacking duvidoso (recusa práticas que aumentam risco de ban da Meta)
- ❌ Não é genérico/global — foi feito pro mercado **brasileiro** (preço em BRL, leis daqui, integrações daqui)
- ❌ Não vende leads prontos — você captura os seus

---

## 3. Posicionamento

### Quem é o DizPara
A ferramenta operacional de quem **precisa começar a prospectar hoje**, sem time de growth nem orçamento de 4 dígitos por mês.

### Quem não é o cliente
- Quem manda 50 mil mensagens iguais por dia (vai banir, e a gente avisa)
- Empresas enterprise que querem Salesforce
- Quem nunca quer aprender o produto (tem onboarding mas exige 30 min de envolvimento)

### Personas

**Persona primária: O Solopreneur acelerado**
- Dono de agência pequena, freelancer com produto digital, dono de e-commerce iniciante, profissional liberal que vende serviço B2B
- 25-45 anos, mora em capital brasileira
- Tem o produto/serviço, falta volume de contato
- Já tentou Apollo / RD / Hubspot e achou caro ou complicado
- Quer ver mensagem saindo no mesmo dia

**Persona secundária: O time comercial pequeno (2-5 pessoas)**
- Agência de marketing terceirizando prospecção pro cliente
- SDR júnior numa startup B2B brasileira
- Consultor que vende pra MEs/EPPs

### Competidores e como nos diferenciamos
| Competidor | O que ele faz bem | Onde perdemos | Onde ganhamos |
|---|---|---|---|
| Apollo / Lusha | Banco gigante de leads US | Caro em BRL, fraco no Brasil | Capturamos direto do Google Maps BR, em pt-BR |
| RD Station | CRM brasileiro robusto | Foco em inbound, prospecção é só anexo | Somos especialistas em prospecção ativa |
| dispara.ai | Disparo WhatsApp focado | Não captura, só dispara | Cobrimos captura + enrich + disparo num só lugar |
| Make/n8n | Flexibilidade infinita | Não-técnico não usa | Funciona em 10 minutos sem código |

---

## 4. Voz e tom

### Os 4 eixos da voz DizPara

| Eixo | Onde a gente fica | Por quê |
|---|---|---|
| **Formal ↔ Casual** | **Casual** (8/10) | Falamos com empreendedor brasileiro, não com diretor de TI |
| **Sério ↔ Divertido** | **Misto** (6/10 — sério com toques de bom humor) | A prospecção é coisa séria (dinheiro do cliente), mas a gente não é chato |
| **Técnico ↔ Simples** | **Simples** (8/10) | A gente esconde a complexidade — usuário não precisa saber o que é RDAP, só que o e-mail apareceu |
| **Autoridade ↔ Parceiro** | **Parceiro** (7/10) | A gente avisa do risco de ban, sugere caminho — mas o usuário decide |

### Princípios de redação

1. **Português brasileiro real.** "E-mail" e "email" tudo bem. "Você" sempre, "tu" nunca, "o senhor" só em template formal. Sem "neste" / "deste" — usar "nesse" / "desse" se for falar.
2. **Verbo na 1ª pessoa do plural quando a plataforma fala.** *"Pausamos a campanha porque..."* — soa parceiro, não robô.
3. **Frases curtas. Ponto final.** Frase com mais de 25 palavras provavelmente quer ser duas frases.
4. **Sem floreios.** *"A robusta solução tecnológica de ponta"* → *"O DizPara"*.
5. **Mostrar, não declarar.** *"Somos rápidos"* → *"De busca a primeiro disparo: 8 minutos."*
6. **Erros amigáveis com solução.** Em vez de *"Erro 500: Internal Server Error"* → *"Conexão com o WhatsApp foi encerrada. Verifique se o app está aberto no celular."*

### Palavras que a gente usa (e que não usa)

| ✅ Usar | ❌ Evitar |
|---|---|
| Capturar leads | Lead generation, lead gen |
| Disparo, disparar | Send blast, broadcast |
| Reconectar / pausar / retomar | Reset, abort, terminate |
| Número, conta de e-mail | Endpoint, instance, account |
| "Você" | "O usuário", "o cliente" |
| "Anti-ban" | "Compliance" (no contexto técnico) |
| Empreendedor, dono | "Stakeholder", "decision maker" |

### Exemplos de copy

**❌ Errado:**
> "Otimize sua jornada de prospecção com inteligência artificial de última geração, alavancando insights data-driven para escalar seu pipeline B2B."

**✅ Certo:**
> "Capture 200 padarias em São Paulo, deixa a IA escrever a mensagem, dispara no WhatsApp. Em 1 hora."

---

## 5. Sistema visual

### Paleta principal

| Token | Hex | Onde usar |
|---|---|---|
| **Brand Navy** | `#0A0A93` | Cor primária. Sidebar, headers, brand. Transmite seriedade e confiança. |
| **Brand Blue** | `#008BFE` | Cor secundária. Botões principais, links, gradients junto com Navy. |
| **Brand Cyan** | `#09C0E0` | Accent. Highlights, badges de status "novo", barras de progresso boas. |
| **Brand Lime** | `#BCE34F` | Call-to-action principal. Reservado pra ações de conversão (Disparar, Capturar). Usar com moderação — é o "verde dinheiro" do produto. |

### Cores funcionais (apoio)

| Token | Hex | Uso |
|---|---|---|
| Success | `#10B981` | "Enviado", confirmações, gráficos positivos |
| Warning | `#F59E0B` | Avisos de aquecimento (warm-up), alertas amarelos |
| Danger | `#EF4444` | Erros, falhas, ações destrutivas |
| Purple (admin) | `#A855F7` | Exclusivo do painel SuperAdmin — sinaliza "modo poder" |

### Cores neutras (escala de cinza)

Usamos a escala `zinc-*` do Tailwind como base (`zinc-50` até `zinc-950`). Cor de texto principal: `zinc-900` no light mode, `zinc-100` no dark.

### Gradient assinatura
Sempre que precisar de um gradiente "brand", use:
```css
background: linear-gradient(135deg, #0A0A93 0%, #008BFE 100%);
```
Aparece em: logo, sidebar, cards de destaque, banners.

### Tipografia

| Função | Fonte | Peso | Quando |
|---|---|---|---|
| Display / Hero | **Montserrat** | 800 (ExtraBold) | Headlines, números de KPI |
| UI / Body | **Montserrat** | 400-600 | Texto de interface |
| Mono / código | **JetBrains Mono** | 400 | IDs, código, logs, audit JSON |

**Fallback stack**: `'Montserrat', system-ui, -apple-system, 'Segoe UI', sans-serif`.

### Princípios visuais

1. **Cantos arredondados generosos.** `border-radius: 12px-24px` é padrão. Nunca quadrados duros.
2. **Glassmorphism com moderação.** Backdrop blur em modais e overlays — sutil, não exagerado.
3. **Sombras suaves.** Nunca sombra preta dura. Usar `shadow-sm` / `shadow-lg` da escala Tailwind.
4. **Espaçamento respira.** Padding interno mínimo de 16px em componentes grandes.
5. **Ícones outline (Phosphor Icons).** Weight: regular pra estado normal, fill pra ativo/selected.
6. **Movimento sutil.** Animações `transition-all duration-200`. Nada que demore mais de 300ms na UI.

---

## 6. Logo

### O que a logo precisa transmitir
1. **Comunicação direta** — o ato de "dizer" / "alcançar"
2. **Velocidade controlada** — disparo, mas com inteligência (anti-ban)
3. **Confiança técnica** — é uma plataforma, não brincadeira
4. **Brasileiridade discreta** — sem clichês (não pode ter bandeira, samambaia, etc), mas com energia BR

### Conceito da nova logo
A nova marca é uma **letra D estilizada em duas camadas**:
- A **camada externa** é a curva clássica do D, em **Brand Navy**, transmitindo solidez/confiança
- A **camada interna** é uma curva eco/onda em **Brand Blue → Cyan** com gradient, representando a mensagem se propagando pra fora — o "diz" saindo

Resultado: um símbolo que funciona em qualquer tamanho (de 16px favicon a outdoor), que conta a história do produto sem precisar de explicação, e que é distinguível à distância — nada parecido com Telegram (avião), Mailchimp (macaco), ou os outros do mercado.

### Variantes a entregar
1. **Logo Mark** (só símbolo) — `branding/logo-mark.svg`
2. **Wordmark horizontal** (símbolo + "DizPara") — `branding/logo-horizontal.svg`
3. **Wordmark empilhado** (símbolo em cima, texto embaixo) — `branding/logo-stacked.svg`
4. **Versão monocromática** (preta ou branca, pra fundos especiais) — `branding/logo-mono.svg`
5. **Favicon 32x32** — versão simplificada otimizada para tamanho pequeno

### Regras de uso
- **Espaço seguro mínimo**: o equivalente à altura da letra "D" do logo ao redor.
- **Tamanho mínimo legível**: 16px de altura no digital, 8mm impresso.
- **Não pode**: girar, distorcer, mudar cores fora da paleta, aplicar sombras, colocar em fundo conflitante (ex: azul cyan sobre azul cyan).
- **Em fundo escuro**: usar versão monocromática branca ou wordmark com símbolo em gradient (mantém contraste).
- **Em fundo claro**: versão colorida padrão.
- **Em fundo de imagem**: aplicar backdrop sutil (overlay 40% navy) ou usar mono branca.

---

## 7. Aplicações da marca

| Superfície | Como aparece |
|---|---|
| Sidebar do app | Logo horizontal pequeno (16-20px) + nome em ExtraBold |
| Loading screen | Logo Mark com pulse animation |
| Favicon | Versão Mark otimizada 32x32 |
| Landing page | Wordmark grande, gradient navy→blue |
| E-mails transacionais | Logo Mark monocromático navy + nome ao lado |
| Notificações in-app | Só ícone Mark em cor brand |
| Documentos PDF (relatórios admin) | Logo horizontal no header de cada página |
| Redes sociais (avatar) | Mark centralizado em fundo brand-navy ou gradient |

---

## 8. Tom emocional

| Quando o usuário sente... | A marca responde com... |
|---|---|
| Ansiedade ("vou tomar ban") | Tranquilização técnica + explicação clara |
| Vitória ("primeira campanha rodou!") | Comemoração sutil, sem confete excessivo |
| Frustração ("erro 500") | Empatia + caminho de solução, nunca jargão |
| Curiosidade ("o que é warm-up?") | Explicação em 1 frase + link pra detalhe |

---

## Apêndice — Cheatsheet para times

Cole numa Slack/Notion como referência rápida:

```
DizPara em 1 minuto:
• SaaS BR de captura+disparo de leads B2B
• Google Maps → enrich → WhatsApp/Email → resultado
• Voz: casual + simples + parceiro
• Cores: Navy #0A0A93 · Blue #008BFE · Cyan #09C0E0 · Lime #BCE34F
• Font: Montserrat (corpo/UI), JetBrains Mono (código)
• Logo: D com onda interna, gradient navy→blue
• NUNCA: "stakeholder", "engagement", "alavancar", logo girado/distorcido
```
