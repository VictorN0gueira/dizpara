# Sinais e enriquecimento no Radar de Oportunidades

## Contexto

O Radar (`/radar`) mostra oportunidades como cards compactos (nome, categoria, cidade, score, avaliação, telefone) antes do usuário decidir aceitar ou recusar. As oportunidades **são leads de verdade** — a mesma tabela `leads`, só com `radar_status = 'pendente'` (`src/pages/Radar.tsx:280-288`). O "Aceitar" (`radar_accept_opportunity`, migration 286) só faz `UPDATE leads SET radar_status = 'aceito'` — nenhum outro campo é tocado, então qualquer dado gravado enquanto o lead está no Radar sobrevive intacto quando ele vira lead normal.

Hoje o Radar não mostra nem permite descobrir: CNPJ, e-mail, validade de WhatsApp. Isso porque:
1. A query do Radar (`Radar.tsx:281`) só busca `name, phone, website, rating, review_count, business_status, category, city, state` — nem pede essas colunas.
2. Mesmo se pedisse, **essas colunas normalmente estão vazias** para leads recém-capturados: a captura via Google Maps (`collect-leads/index.ts`) nunca preenche `email`, `cnpj` ou `whatsapp_valid` — isso só acontece depois, via 4 ações manuais que hoje existem **só** em `Leads.tsx`: "Buscar e-mails" (RDAP), "Descobrir CNPJ" (RDAP), "Enriquecer CNPJ" (API paga com rate limit), "Validar WhatsApp".

Decisão do usuário: trazer essas 4 ações pro Radar (não só exibir o que já existe), pra decidir aceitar/recusar com mais informação — e os badges de exibição.

## Decisões

- As 4 ações de enriquecimento são extraídas de `Leads.tsx` para um hook compartilhado (`useLeadEnrichmentActions`) — evita duplicar rate-limit/elegibilidade em dois arquivos (mesma classe de bug que já mordeu este projeto: filtro de export 3x, `podeContatar`, cota de IA).
- O picker de e-mail ambíguo (modal que aparece quando o RDAP encontra 2+ candidatos) também é extraído como componente compartilhado (`AmbiguousEmailPickerDialog`), usado nas duas telas.
- Os badges de exibição **não precisam de componente novo**: `LeadQualitySignals` (`src/components/features/leads/LeadQualitySignals.tsx`) já renderiza CNPJ, e-mail estimado, WhatsApp válido/inválido, avaliação, categoria, site, notas, opt-out e negócio fechado — é só passar a query do Radar com os campos que faltam e renderizar o componente no card.
- `Leads.tsx` é refatorado pra consumir o hook em vez de suas funções inline — comportamento idêntico, sem mudança visível pro usuário nessa tela.
- Nenhuma mudança em `radar_accept_opportunity` nem em qualquer RPC/schema — o comportamento de "aceitar preserva o enriquecimento" já é garantido pela arquitetura atual.

## Mudanças

### 1. Query do Radar — adicionar as colunas que faltam

`Radar.tsx:281`, adicionar ao `.select(...)`: `email, email_source, cnpj, company_name, whatsapp_valid, notes, unsubscribed_email, unsubscribed_whatsapp`. A interface `Opportunity` (`Radar.tsx:64-77`) ganha os campos correspondentes.

### 2. Badges no card do Radar — reusar `LeadQualitySignals`

Renderizar `<LeadQualitySignals lead={{ ...o, radar_status: 'pendente' }} />` no card (mesmo padrão de `LeadRow.tsx:157`). Como todo item desta tela tem `radar_status: 'pendente'`, o badge "Radar" (que só aparece pra `'aceito'`) nunca aparece aqui — comportamento correto, não é um bug. Adicionar também um link `mailto:` pro e-mail (quando existir), ao lado do telefone já exibido — mesmo padrão de `LeadRow.tsx:191`.

### 3. Hook compartilhado `useLeadEnrichmentActions`

Novo arquivo `src/hooks/useLeadEnrichmentActions.ts`, extraindo de `Leads.tsx` (linhas 1051-1230): `bulkFindEmails`, `bulkFindCnpj`, `bulkEnrichCnpj`, `bulkValidateWhatsApp`, mais os estados de progresso (`findingEmails`, `findingCnpjRdap`, `cnpjProgress`, `validatingWhatsApp`) e a fila de e-mails ambíguos (`ambiguousEmailQueue`/`applyAmbiguousEmailPicks`). Assinatura: recebe `{ leads, selected, orgId, qc, connectedWaInstance }` (os dados que cada função já usa hoje) e devolve as funções + estados + setters, sem nenhuma mudança de lógica — é uma extração pura, mesmo texto de toast, mesmo rate limit (10/min CNPJ, batch 100 WhatsApp), mesmo throttle RDAP (600ms).

`connectedWaInstance` (query da instância de WhatsApp conectada, hoje em `Leads.tsx:1173-1187`) continua sendo buscado por quem usa o hook (Leads.tsx e Radar.tsx cada um com sua própria `useQuery`, já que é uma query barata e cacheada por `queryKey` — não precisa entrar no hook).

### 4. Componente compartilhado `AmbiguousEmailPickerDialog`

Novo arquivo `src/components/features/leads/AmbiguousEmailPickerDialog.tsx`, extraindo o JSX de `Leads.tsx:2648-2694` (o modal "Escolher e-mail (N)"). Props: `{ queue, onChange, onApply, onClose }` — mesmo comportamento, mesmo texto.

### 5. `Leads.tsx` — refatorar para consumir o hook e o componente

Substituir as funções inline (1051-1230) e o JSX do modal (2648-2694) pelas chamadas ao hook/componente novos. Comportamento observável idêntico — mesmos botões, mesmos textos, mesmos rate limits.

### 6. `Radar.tsx` — novos botões na barra de seleção

Na barra que já existe quando há itens selecionados (`Radar.tsx:1080-1126`, ao lado de "Recusar"/"Aceitar"/"Aceitar e enviar"), adicionar os mesmos 4 botões de `Leads.tsx` (Buscar e-mails, Descobrir CNPJ, Enriquecer CNPJ (N), Validar WhatsApp), usando o hook. Renderizar também o `AmbiguousEmailPickerDialog` quando a fila não estiver vazia. A instância de WhatsApp conectada é buscada com a mesma query já usada em `Leads.tsx` (`whatsapp_instances`, `status='connected'`).

Após qualquer enriquecimento bem-sucedido, invalidar `['radar-opportunities', orgId]` (em vez de `['leads', ...]`, que é o que `Leads.tsx` invalida) — os cards do Radar usam essa queryKey própria.

## Testes / verificação

1. Numa oportunidade com site `.br` sem e-mail nem CNPJ: selecionar, clicar "Buscar e-mails" e "Descobrir CNPJ" — confirmar que aplicam (ou abrem o picker, se ambíguo) e que os badges aparecem no card sem precisar aceitar o lead.
2. Aplicar "Enriquecer CNPJ" num lead que já tem CNPJ descoberto — confirmar respeito ao rate limit (10/min) com a mesma fila sequencial já usada em Leads.
3. "Validar WhatsApp" sem nenhuma instância conectada — confirmar a mesma mensagem de erro já usada em Leads.
4. Aceitar um lead que foi enriquecido no Radar — abrir `/leads`, localizar o lead e confirmar que CNPJ/e-mail/WhatsApp válido aparecem lá, sem precisar re-enriquecer.
5. Picker de e-mail ambíguo — confirmar que abre, permite escolher por lead, e aplica corretamente tanto a partir do Radar quanto de Leads (mesmo componente).
6. Conferir que `Leads.tsx` continua funcionando exatamente como antes (regressão zero) depois da extração do hook/componente.
