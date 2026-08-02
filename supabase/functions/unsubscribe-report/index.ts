// Edge Function: unsubscribe-report
// Pública (deploy com --no-verify-jwt) — link de descadastro no rodapé dos
// e-mails de "Relatório Semanal" (weekly-report) e "Resumo do Radar"
// (send-radar-digest). Achado 21.2 da auditoria completa: esses e-mails iam
// pro owner da org sem NENHUMA forma de opt-out — LGPD exige descadastro
// pra qualquer e-mail automático que não seja estritamente transacional.
//
// Mesma lição da Fase 4.2 (opt-out de campanha): GET só mostra uma página de
// confirmação — não executa nada — pra um pré-fetch de scanner de segurança
// corporativo não desativar o relatório sem o dono saber. Só POST confirma.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const REPORT_LABELS: Record<string, string> = {
  weekly: 'Relatório Semanal',
  radar: 'Resumo do Radar',
}

const REPORT_COLUMNS: Record<string, string> = {
  weekly: 'weekly_report_opt_out',
  radar: 'radar_digest_opt_out',
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]!))
}

function htmlResponse(body: string, status = 200) {
  return new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
}

Deno.serve(async (req) => {
  try {
    const url = new URL(req.url)
    const profileId = url.searchParams.get('id') ?? ''
    const report = url.searchParams.get('report') ?? ''

    const isValidUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(profileId)
    if (!isValidUuid || !REPORT_LABELS[report]) {
      return htmlResponse('<p>Link inválido.</p>', 400)
    }

    const reportLabel = REPORT_LABELS[report]

    if (req.method !== 'POST') {
      const confirmHtml = `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>Cancelar ${escapeHtml(reportLabel)}</title></head>
<body style="font-family:sans-serif;max-width:480px;margin:4rem auto;padding:0 1rem">
  <h2>Parar de receber o ${escapeHtml(reportLabel)}?</h2>
  <p>Você continuará recebendo notificações do produto normalmente — isso só desliga este e-mail automático.</p>
  <form method="POST" action="">
    <button type="submit" style="padding:.75rem 1.5rem;background:#d32f2f;color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:1rem">
      Confirmar cancelamento
    </button>
  </form>
</body>
</html>`
      return htmlResponse(confirmHtml)
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )
    const column = REPORT_COLUMNS[report]
    const { error } = await supabase.from('profiles').update({ [column]: true }).eq('id', profileId)
    if (error) {
      console.error('[unsubscribe-report] falha ao atualizar profile:', error.message)
      return htmlResponse('<p>Erro ao processar. Tente novamente em instantes.</p>', 500)
    }

    return htmlResponse(`<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>Cancelado</title></head>
<body style="font-family:sans-serif;max-width:480px;margin:4rem auto;padding:0 1rem">
  <h2>Pronto — você não vai mais receber o ${escapeHtml(reportLabel)}.</h2>
  <p>Você pode reativar a qualquer momento em Configurações no DizPara.</p>
</body>
</html>`)
  } catch (err) {
    console.error('[unsubscribe-report] erro inesperado:', err instanceof Error ? err.message : String(err))
    return htmlResponse('<p>Erro inesperado. Tente novamente em instantes.</p>', 500)
  }
})
