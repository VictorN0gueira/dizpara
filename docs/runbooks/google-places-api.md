# Google Places API — setup, chave e migração pra API "New"

> Detalhes reais do projeto Google Cloud (número/ID do projeto, chave de API) estão em `Acessos/Google Cloud - Places API.md`. Este arquivo nunca terá esses valores — só o processo e o contexto de custo/decisão.

## O que o DizPara usa hoje

`supabase/functions/collect-leads/index.ts` (chamada pela busca manual "Buscar Leads" e pelo Radar de Oportunidades via `run-radar-scans`) usa a chave `GOOGLE_MAPS_API_KEY` (env das Edge Functions) pra três APIs do Google Maps Platform, todas na versão **legada**:
- **Text Search** — busca por nicho + localização.
- **Place Details** — telefone, site, endereço detalhado (hoje: 1 chamada POR LEAD candidato).
- **Place Photo** — foto do estabelecimento (hoje: sob demanda, só quando o lead é aceito/capturado — ver achado 14.3 da auditoria).
- **Geocoding** — normaliza a cidade/estado digitados pra decidir expansão de busca por zona.

## Por que existe um plano de migrar pra "Places API (New)"

O modelo de custo da API legada cobra a Details/Photo **por lead**, não por busca — então o custo cresce ~10x mais rápido que o número de buscas feitas. A API nova permite pedir telefone/site/nota/avaliações **dentro da mesma chamada de Text Search** via `fieldMask`, eliminando a chamada de Details por lead.

**Isso NÃO é automático nem gratuito de usar** — precisa:
1. Habilitar a "Places API (New)" no mesmo projeto Google Cloud (a legada continua habilitada, são APIs separadas no mesmo projeto/billing).
2. Confirmar que a chave de API não tem restrição de API que bloqueie a nova.
3. Fazer uma chamada de teste real (probe) pra confirmar o SKU cobrado pelos campos que o app precisa, ANTES de trocar qualquer chamada de produção.

## Habilitar a API (uma vez só, por projeto)

Ver passo a passo completo com screenshots/telas em `Acessos/Google Cloud - Places API.md`. Resumo:
1. Login no Google Cloud Console com a conta que administra o projeto.
2. Ir em "APIs e serviços" → buscar "Places API (New)" → clicar "Enable"/"Ativar".
3. Confirmar em "Credenciais" → chave de API → "API restrictions" que a nova API está na lista permitida (se a chave usar `Restrict key`).

**Habilitar não custa nada.** Só o uso depois de habilitada é cobrado — e mesmo assim, tem um teste grátis de créditos por tempo limitado (ver `Acessos/Google Cloud - Places API.md` pro estado atual do trial).

## Preços (Places API New, Text Search, faixa de 0-100.000 chamadas/mês)

| SKU | O que inclui | Preço/1.000 chamadas |
|---|---|---|
| Essentials (só IDs) | Place ID | Gratuito |
| Pro | Nome, endereço, tipo, foto | US$ 32,00 |
| Enterprise | + telefone | US$ 35,00 |
| Enterprise + Atmosphere | + nota/avaliações | US$ 40,00 |
| Place Details (separado) | — | US$ 20,00 |
| Place Photo (separado) | — | US$ 7,00 |

*(fonte: [developers.google.com/maps/billing-and-pricing/pricing](https://developers.google.com/maps/billing-and-pricing/pricing) — confirmar de novo antes de qualquer decisão de custo, preços do Google mudam.)*

O `fieldMask` usado pelo DizPara (telefone + nota/avaliações) cai no tier **Enterprise + Atmosphere**. Isso substitui a Details API separada (que custava por lead) — o ganho vem de eliminar N chamadas de Details por N chamadas de Enterprise+Atmosphere, e sim, cada chamada individual fica mais cara, mas a **quantidade total de chamadas cai** (1 busca cobre até 20 resultados numa chamada só).

## Como fazer a chamada de teste (probe)

Nunca trocar código de produção sem antes confirmar o formato real da resposta e o SKU cobrado:

```bash
curl -X POST "https://places.googleapis.com/v1/places:searchText" \
  -H "Content-Type: application/json" \
  -H "X-Goog-Api-Key: <CHAVE_REAL>" \
  -H "X-Goog-FieldMask: places.id,places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.internationalPhoneNumber,places.websiteUri,places.rating,places.userRatingCount,places.types,places.businessStatus,places.photos" \
  -d '{"textQuery":"<nicho> em <cidade>","languageCode":"pt-BR"}'
```

Resposta esperada: `200 OK` com um array `places` contendo os campos pedidos. Erro `403 PERMISSION_DENIED` com `SERVICE_DISABLED` significa que a API ainda não foi habilitada nesse projeto (aguardar alguns minutos depois de habilitar e tentar de novo).

## Trocando de conta Google (pra economizar créditos de trial)

Se for necessário alternar entre contas Google Cloud diferentes (cada uma com seu próprio crédito de trial):
1. Cada projeto tem seu próprio `GOOGLE_MAPS_API_KEY` — trocar de conta significa trocar essa env var nas Edge Functions (`docker-compose.dizpara-secrets.yml` no servidor, ver `deploy-backend-vps.md`) pra chave do projeto atual.
2. Confirmar que a chave nova tem AMBAS as APIs (legada + New) habilitadas antes de trocar — senão a busca de leads para de funcionar até habilitar.
3. Documentar em `Acessos/Google Cloud - Places API.md` qual conta/projeto está ativo no momento, pra não perder o controle de qual crédito está sendo consumido.
