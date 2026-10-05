import { Link } from 'react-router-dom'
import { ArrowLeft, Info } from '@phosphor-icons/react'
import { useOrg } from '@/app/providers/OrgContext'
import { LgpdExportSection, DeleteAccountSection } from './components/AccountDataSections'

// Rota /conta (Fase A3c, 2026-10-04): exportar e apagar os próprios dados (LGPD, art. 18) continua possível com
// pagamento pendente, sem plano ou conta suspensa. O servidor já permitia (export-user-data e delete-account
// não checam assinatura); só o redirecionamento do AppLayout impedia o acesso a Configurações. A rota é isenta
// dos dois gates em paymentGate.resolveGate e fica de fora do PermissionRoute: todo membro tem direito aos
// próprios dados, mesmo sem a permissão de cobrança.
export default function AccountDataPage() {
  const { org, currentRole, needsPlan, isOverdue, hasPermission } = useOrg()
  const suspended = !!org?.suspended_at
  const restricted = needsPlan || isOverdue || suspended
  // Quem não tem can_access_billing não abre /billing (o PermissionRoute o devolveria ao Dashboard e o gate de
  // volta para cá): em vez do link, é orientado a falar com o responsável pela conta (revisão da Fase A3c).
  const canAccessBilling = hasPermission('can_access_billing')

  return (
    <div className="max-w-4xl space-y-8">
      <div>
        <h2 className="text-2xl font-bold">Meus dados</h2>
        <p className="text-sm text-muted-foreground mt-1">
          Exportar ou apagar meus dados é um direito seu, garantido pela LGPD.
        </p>
      </div>

      {restricted && (
        <div className="flex items-start gap-3 rounded-2xl p-4 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800">
          <Info size={18} weight="fill" className="text-amber-500 flex-shrink-0 mt-0.5" />
          <div className="text-sm text-amber-800 dark:text-amber-300 space-y-1">
            <p>Esta página continua disponível mesmo com pagamento pendente ou conta suspensa.</p>
            {/* Conta suspensa: /billing só levaria de volta à tela de suspensão, então o link não aparece. */}
            {!suspended && !canAccessBilling && (
              <p>Para regularizar o pagamento, fale com o responsável pela conta.</p>
            )}
            {!suspended && canAccessBilling && (
              <Link
                to="/billing"
                className="inline-flex items-center gap-1 font-semibold underline underline-offset-2 hover:text-amber-900 dark:hover:text-amber-200 transition-colors"
              >
                <ArrowLeft size={14} /> Voltar para Planos & Faturamento
              </Link>
            )}
          </div>
        </div>
      )}

      <LgpdExportSection />

      {/* Zona de risco — apenas dono (mesma regra de Configurações) */}
      {currentRole === 'owner' && <DeleteAccountSection />}
    </div>
  )
}
