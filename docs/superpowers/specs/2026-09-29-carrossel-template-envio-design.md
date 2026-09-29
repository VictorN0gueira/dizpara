# Envio de template com carrossel — Design

## Contexto

A Fase 3 (templates ricos) sempre suportou CRIAR templates com carrossel (`whatsapp_templates`, estúdio, validação) — `dzp_spike_carrossel` é um exemplo real, aprovado pela Meta. Mas o **envio** de um template de carrossel nunca foi implementado: `buildTemplateSendComponents` (`_shared/whatsapp/template-send.ts:103-107`) tem só um comentário dizendo que fica de fora, decisão de escopo do Bloco 2a/6 da Fase 3. Descoberto ao vivo em 2026-09-29, testando envio real de todos os tipos de template.

O `TemplateBindings` (v1, já documentado no plano macro da Fase 3) **já previa** essa estrutura desde o início:
```json
{ "cards": [ { "header": {...media}, "body": {...}, "buttons": {...} } ] }
```
E `buildTemplateSendComponents` já recebe `media.cards?: ResolvedMedia[]` na assinatura — só o corpo da função nunca foi escrito pra usar isso.

## Escopo

**Dentro do escopo:**
- Envio de template com carrossel funcionando nos 3 motores (campanhas, sequência multicanal, automações clássicas + Fluxos PLUS) — via o módulo compartilhado `buildTemplateSendComponents`/`meta-dispatch.ts`, sem duplicar lógica por motor
- Resolução de mídia por card (`resolveSendTimeMedia` → mídia de cada card, não só do header principal)
- Formulário de vínculos (`TemplateBindingsForm`) ganha suporte a carrossel: acordeão por card, cada um com sua mídia/variáveis/botões
- Validação dos limites de carrossel também no momento do envio (defesa em profundidade, mesmo que a criação já valide)
- Verificação ao vivo de que carrossel em mensagem livre (Bloco 2b, fora da janela de template) já funciona — só teste, não implementação

**Fora do escopo:**
- Qualquer mudança na CRIAÇÃO de templates de carrossel (já funciona)
- Migração de templates de carrossel existentes com mídia ausente (`dzp_spike_carrossel` tem o mesmo problema de `media_assets` vazio que `dzp_spike_rico_img` tinha — será corrigido como parte dos testes, reusando o fix já aplicado em `handleEdit`)

## Arquitetura

### 1. Backend — `buildTemplateSendComponents` (`_shared/whatsapp/template-send.ts`)

Novo branch para `tpl.isCarousel`, substituindo o comentário-placeholder (linhas 103-107):

```typescript
// CAROUSEL — cada card resolve seu próprio header/body/buttons, na mesma
// ordem em que foram criados (a Graph API exige envio com exatamente o
// número de cards do template aprovado, na ordem).
if (tpl.isCarousel && tpl.cards) {
  const cardComponents = tpl.cards.map((card, cardIndex) => {
    const cardParams: MetaTemplateComponent[] = []
    const cardMedia = media.cards?.[cardIndex] ?? {}
    if (card.header && card.header.format !== 'TEXT') {
      const mediaType = card.header.format.toLowerCase() as 'image' | 'video'
      cardParams.push({
        type: 'header',
        parameters: [{ type: mediaType, [mediaType]: cardMedia.id ? { id: cardMedia.id } : { link: cardMedia.link } } as unknown as MetaTemplateAnyParameter],
      })
    }
    const cardBindings = bindings.cards?.[cardIndex]
    const variableMap = (card.body.match(/\{\{(\d+)\}\}/g) ?? []).map(m => m.replace(/\D/g, ''))
    if (variableMap.length > 0) {
      const bodyParams = variableMap.map(varName => resolveBodyBinding(cardBindings?.body?.[varName], lead, now))
      cardParams.push({ type: 'body', parameters: buildPositionalParameters(variableMap, lead).map((p, i) => ({ ...p, text: bodyParams[i] || ' ' })) })
    }
    card.buttons.forEach((b, i) => {
      const comp = paramFromButton(b, cardBindings?.buttons?.[String(i)], i)
      if (comp) cardParams.push(comp)
    })
    return { card_index: cardIndex, components: cardParams }
  })
  components.push({ type: 'carousel', cards: cardComponents } as unknown as MetaTemplateComponent)
}
```

Requer: `ParsedTemplate` já expor `cards` (confirmar shape exato em `template-types.ts`/`template-parse.ts` antes de codificar — não assumir, ler o parser real primeiro); `TemplateBindings` ganhar `cards?: Array<{ body?: ...; buttons?: ... }>` (extensão do tipo já documentado).

### 2. Backend — mídia por card (`template-send-media.ts`)

`resolveSendTimeMedia` ganha um segundo retorno (`cards?: ResolvedMedia[]`), iterando `media_assets.cards[]` (array já previsto no schema da migration 530, nunca populado) da mesma forma que já resolve `media_assets.header` — mesmo padrão de download do Storage + upload via `uploadMediaViaPhoneEndpoint`, um card por vez.

### 3. Frontend — `TemplateBindingsForm`

Quando `template.isCarousel`, renderiza um `Accordion` (um item por card, seguindo o padrão já usado em outros lugares do wizard) — dentro de cada item: seletor de mídia (herdar do template / trocar), campos de variável do corpo (mesmo componente reusado do modo não-carrossel), e um campo por botão dinâmico (sufixo de URL / intenção de quick reply). Reusa os MESMOS subcomponentes já existentes pro modo normal, só iterando por card.

### 4. Validação no envio

Reusar `TEMPLATE_LIMITS` (`_shared/plan-limits.ts`) — checar no `meta-dispatch.ts`, antes de chamar `buildTemplateSendComponents`, que o número de cards resolvidos bate com o número de cards do template aprovado (a Graph API rejeita se não bater exatamente).

### 5. Verificação de carrossel livre (Bloco 2b)

Task de teste dedicada: enviar uma mensagem livre com carrossel (via automação ou envio direto, dentro da janela de 24h) pro lead de teste, confirmar entrega real. Se falhar, vira achado novo (fora do escopo de implementação desta spec, mas documentado).

## Testes

- Unitário: `buildTemplateSendComponents` com um `ParsedTemplate` de carrossel fixture (2 cards), confirmando estrutura exata do componente `carousel` gerado
- Unitário: `resolveSendTimeMedia` resolvendo mídia de múltiplos cards
- Frontend: `TemplateBindingsForm` renderiza acordeão correto pra template de carrossel (vitest)
- Ao vivo: enviar campanha real com `dzp_spike_carrossel` (depois de corrigir sua mídia, mesmo fix de `handleEdit`) pro lead de teste, confirmar entrega
- Ao vivo: testar 1 envio via automação/Fluxo PLUS com template de carrossel (cobertura dos motores gêmeos)
- Ao vivo: carrossel em mensagem livre — verificação separada, não bloqueia esta spec

## Riscos conhecidos

- Estrutura exata do payload de envio de carrossel (`{type: 'carousel', cards: [...]}`) foi documentada nos spikes do Bloco 0 mas nunca exercitada pelo pipeline real — validar contra a resposta real da Graph API no primeiro teste ao vivo, ajustar se o formato não bater
- `dzp_spike_carrossel` tem o mesmo problema de mídia vazia que `dzp_spike_rico_img` tinha — precisa do mesmo fix (edição + reenvio, reaprovação da Meta) antes do teste ao vivo funcionar
