# Anexos em Templates de Campanha — Design

**Contexto:** logo depois de entregar o editor estruturado de templates (ver [[project_platform_campaign_editor_refinement]]), o usuário pediu suporte a anexo — esquecido no design anterior. Templates de campanha do superadmin (`/admin/campanhas`) passam a poder incluir um arquivo (upload) ou um link externo, enviado como anexo em toda campanha disparada com aquele template.

## Precedente seguido

Campanhas de cliente (`CampaignCreateModal.tsx`) já suportam anexo por upload pro bucket `campaign-media` (privado, signed URL de 10 anos), consumido em `send-email.ts` com validação anti-SSRF (`isPublicHttpUrl`, `_shared/evolution.ts`) e busca única antes do loop de envio. Esta feature espelha esse padrão, adaptado pra conteúdo sem `org_id`.

## Armazenamento

Bucket novo `platform-campaign-media` (não reaproveita `campaign-media`, cujas policies são escopadas por pasta de `org_id` — conteúdo de plataforma não tem org). Privado, `file_size_limit = 52428800` (50MB), `allowed_mime_types` idêntico ao `campaign-media` (imagens, PDF, vídeo, Word). Policies de INSERT/SELECT/DELETE em `storage.objects` gated só por `is_platform_admin()`, sem checagem de pasta.

## Esquema do banco

`platform_campaign_templates` ganha:

```sql
ALTER TABLE public.platform_campaign_templates
  ADD COLUMN media_url  text,
  ADD COLUMN media_type text;
```

Mesmos nomes já usados em `campaigns`/`campaign_steps`, por consistência. Um anexo por template (não por envio) — nulo por padrão, opcional.

## Mecanismo: upload OU link, um campo só

Um campo de texto "Link do anexo" + um botão "Enviar arquivo" ao lado. Comportamento no submit:
- Se um arquivo foi escolhido no botão: sobe pro bucket (`${Date.now()}.${ext}`, sem pasta de org), gera signed URL (TTL 10 anos, mesma constante `315_360_000` já usada em `CampaignCreateModal.tsx`), e essa URL substitui o que estava no campo de texto.
- Se nenhum arquivo foi escolhido: o texto do campo (se não vazio) é salvo como está — um link externo direto, sem upload.
- Campo vazio e nenhum arquivo escolhido: `media_url`/`media_type` ficam `null` (sem anexo).

`media_type` é derivado do `file.type` no caso de upload; no caso de link externo, fica `null` no banco — o tipo real é lido do header `Content-Type` da resposta no momento do envio (mesmo padrão de `send-email.ts`), não precisa ser conhecido de antemão.

## Envio (`send-platform-campaign`)

Busca do anexo acontece **uma vez, antes do loop de destinatários** (não por destinatário — seria uma repetição de rede desnecessária e lenta). Mesma lógica de `send-email.ts`:
- Valida a URL com `isPublicHttpUrl` antes de buscar (bloqueia IP interno/localhost/rede privada) — só agora essa validação passa a ser uma defesa real, já que o link pode ser externo de verdade (não é mais só um valor gerado por nós mesmos, como acontecia só com upload).
- `fetch` com `redirect: 'manual'` (não segue redirect automaticamente) e timeout de 15s.
- Se a busca falhar por qualquer motivo (URL inválida, timeout, erro de rede, redirect), o envio prossegue **sem anexo** — mesmo comportamento tolerante de `send-email.ts`, não trava a campanha inteira por causa de um anexo problemático.
- Anexo entra no envio via `nodemailer` (`attachments: [{ filename, content: buffer, contentType }]`), mesmo objeto já usado em `send-email.ts`. `filename` derivado da URL (`urlParts[urlParts.length-1].split('?')[0]`), com fallback `'anexo'`.

## Editor / prévia

O anexo **não aparece na prévia em iframe** — anexos de e-mail são uma parte MIME separada do corpo HTML, nenhum cliente de e-mail real os renderiza dentro do corpo, então a prévia não precisa simular isso. O campo do anexo fica visível no formulário (com o nome do arquivo/link atual, se houver), mas fora da área que alimenta `renderCampaignEmailHtml`.

## Fora de escopo (decisão do usuário)

Limpeza automática de arquivo órfão no Storage quando um anexo é trocado ou removido — volume esperado é mínimo (poucos templates, uso ocasional do superadmin), não justifica um cron dedicado agora. Revisitar se o volume crescer.

## Testes

- Verificação ao vivo: upload de um arquivo real num template, confirmar signed URL salva e envio real chega com o anexo; colar um link externo (ex.: uma imagem pública qualquer) num outro template, confirmar que chega com esse anexo; um link apontando pra `localhost`/IP privado deve ser bloqueado por `isPublicHttpUrl` e o envio prossegue sem anexo (não trava).
