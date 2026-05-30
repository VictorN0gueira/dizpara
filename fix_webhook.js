const fs = require('fs');

// Ler o arquivo com caminho relativo
let content = fs.readFileSync('supabase/functions/stripe-webhook/index.ts', 'utf8');

// BUG M6: Adicionar verificação de grace period expirado
const m6Check = `      // BUG M6: Verificar se grace period já expirou (log warning, não bloqueia)
      if (existing.grace_period_end && new Date(existing.grace_period_end) < new Date()) {
        console.warn(\`[stripe-webhook] Grace period already expired for \${existing.org_id} — consider notifying customer\`)
      }
`;

// Encontrar a posição para inserir M6
const m6InsertPos = content.indexOf('      // Só inicia o grace period se ainda não estiver contando');
if (m6InsertPos > -1) {
  content = content.substring(0, m6InsertPos) + m6Check + '\n' + content.substring(m6InsertPos);
  console.log('✓ BUG M6 corrigido com sucesso!');
} else {
  console.error('✗ Não conseguiu encontrar o local para inserir BUG M6');
}

// BUG A4: Adicionar handler para 'invoice.payment_action_requires_action'
const a4Handler = `
    // ── 3D SECURE OU AUTENTICAÇÃO ADICIONAL NECESSÁRIA ──────────────────────
    case 'invoice.payment_action_requires_action': {
      const invoice = event.data.object as Stripe.Invoice
      const subscriptionId = invoice.subscription as string
      if (!subscriptionId) break

      const { data: existing } = await supabase
        .from('subscriptions')
        .select('org_id')
        .eq('stripe_subscription_id', subscriptionId)
        .single()
      if (!existing) break

      // 3D Secure ou autenticação adicional necessária
      await supabase.from('subscriptions').update({
        status: 'past_due',
        grace_period_end: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
      }).eq('stripe_subscription_id', subscriptionId)

      console.log(\`[stripe-webhook] 3DS required for subscription \${subscriptionId}\`)
      break
    }`;

// Encontrar o break do case 'invoice.payment_failed'
const paymentFailedStart = content.indexOf("case 'invoice.payment_failed':");
if (paymentFailedStart > -1) {
  const nextBreakAfterPaymentFailed = content.indexOf('\n      break\n', paymentFailedStart);
  if (nextBreakAfterPaymentFailed > -1) {
    const insertPos = nextBreakAfterPaymentFailed + '\n      break\n'.length;
    content = content.substring(0, insertPos) + a4Handler + '\n' + content.substring(insertPos);
    console.log('✓ BUG A4 corrigido com sucesso!');
  }
} else {
  console.error('✗ Não conseguiu encontrar o caso para inserir BUG A4');
}

// Salvar o arquivo
fs.writeFileSync('supabase/functions/stripe-webhook/index.ts', content, 'utf8');
console.log('✓ Arquivo salvo com sucesso!');
