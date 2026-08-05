# Envio de Campanha Filtrado por Org — Design

**Contexto:** logo depois da feature de anexos (ver [[project_platform_campaign_attachments]]), o usuário pediu uma forma de disparar uma campanha só pra organizações específicas — pra testar um template controladamente antes de mandar pra toda a audiência real.

## Comportamento

O botão "Enviar agora" em `/admin/campanhas` hoje dispara sempre pra audiência completa (`platform_campaign_audience()`, sem filtro). Passa a abrir um modal com duas opções:

1. **Enviar pra todos os destinatários** (padrão, comportamento idêntico ao de hoje).
2. **Enviar só pra orgs específicas (teste)** — revela uma lista de checkboxes com as organizações existentes (hoje só 3 — lista simples, sem busca, resolve) e, junto dela, um checkbox independente **"Incluir também leads da Landing"** — controla à parte se os leads sem org (`landing_leads`) entram no envio filtrado. Os dois controles são ortogonais: escolher orgs não implica nem exclui os leads da Landing automaticamente. Esse checkbox só aparece quando o modo "orgs específicas" está ativo — no modo "todos", a audiência completa (perfis + landing leads) sai como já sai hoje, sem controle extra pra esconder.

A contagem de destinatários é recalculada a cada mudança de seleção (mesmo endpoint de contagem já existente, agora com os filtros aplicados), antes do envio ser confirmado.

## Banco

`platform_campaign_audience()` ganha dois parâmetros opcionais, com defaults que preservam o comportamento atual quando chamada sem argumentos:

```sql
CREATE OR REPLACE FUNCTION public.platform_campaign_audience(
  p_org_ids uuid[] DEFAULT NULL,
  p_include_landing_leads boolean DEFAULT true
)
RETURNS TABLE (email text, origin text, ref_id uuid)
```

- `p_org_ids IS NULL` → sem restrição de org (todos os perfis opt-in, igual hoje).
- `p_org_ids` preenchido → só perfis opt-in cujo `org_id` está no array.
- `p_include_landing_leads = false` → a branch de `landing_leads` inteira é omitida da consulta.
- Chamada `platform_campaign_audience()` sem nenhum argumento continua devolvendo exatamente a audiência completa de hoje — nenhum call-site existente (envio real de produção) precisa mudar.

## Edge Function

`send-platform-campaign`:
- **POST** (envio real): body ganha `org_ids?: string[]` e `include_landing_leads?: boolean` opcionais, repassados pra RPC como estão (`undefined`/ausente → `NULL`/`true`, os defaults do banco).
- **GET `?count=true`** (contagem): mesmos dois parâmetros, via query string, pro modal recalcular a contagem antes de confirmar.

## Frontend

Novo componente local `SendCampaignModal` em `AdminCampaigns.tsx` (substitui o `confirm()` genérico usado hoje pelo botão "Enviar agora" — um `AlertDialog` simples não comporta uma lista de checkboxes). Busca a lista de organizações (`supabase.from('organizations').select('id, name')`) uma vez ao abrir. Estado local: modo (`'todos' | 'orgs'`), `Set<string>` de org ids selecionadas, `includeLandingLeads: boolean`. A cada mudança relevante, recalcula a contagem via `getPlatformCampaignAudienceCount(orgIds?, includeLandingLeads?)` (assinatura estendida do helper já existente em `src/lib/admin.ts`). Confirmar dispara `sendPlatformCampaign(templateId, orgIds?, includeLandingLeads?)` (mesma extensão).

## Testes

- Verificação ao vivo: disparar um template de teste com "orgs específicas" marcando só a própria org de teste (sem incluir leads da Landing) e confirmar que a contagem e o envio batem só com essa org; repetir marcando "incluir leads da Landing" junto e confirmar que a contagem sobe conforme esperado; confirmar que "todos os destinatários" continua batendo com a audiência completa de antes desta mudança.
