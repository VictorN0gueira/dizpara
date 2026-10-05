import { useState } from 'react'
import { CircleNotch, DownloadSimple, Warning } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/shared/lib/supabase'
import { useAuth } from '@/app/providers/AuthContext'
import { useOrg } from '@/app/providers/OrgContext'
import { Button } from '@/shared/ui/button'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { SettingRow } from './SettingRow'

// Exportar e apagar os próprios dados (LGPD). Blocos extraídos VERBATIM de Settings.tsx na Fase A3c
// (2026-10-04) para a rota /conta funcionar também com pagamento pendente ou conta suspensa — o servidor já
// permitia (export-user-data e delete-account não checam assinatura), só a tela impedia. Settings.tsx e
// AccountData.tsx usam estes mesmos componentes: a lógica sensível (exclusão de conta) existe em um lugar só.

export function LgpdExportSection() {
  const [exporting, setExporting] = useState(false)

  async function handleExport() {
    setExporting(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) throw new Error('Sessão expirada. Faça login novamente.')

      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/export-user-data`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
          },
        }
      )

      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        throw new Error(json.error ?? `Erro ${res.status}`)
      }

      const blob = await res.blob()
      const contentDisposition = res.headers.get('Content-Disposition') ?? ''
      const fileNameMatch = contentDisposition.match(/filename="([^"]+)"/)
      const fileName = fileNameMatch?.[1] ?? 'dizpara-meus-dados.json'

      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = fileName
      a.click()
      URL.revokeObjectURL(url)

      toast.success('Dados exportados com sucesso!')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao exportar dados')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      <div className="px-6 py-4 border-b">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Privacidade e Portabilidade</p>
      </div>
      <div className="px-6">
        <SettingRow
          label="Exportar meus dados"
          description="Baixe um arquivo JSON com todos os seus dados: perfil, organização, leads, campanhas, campos personalizados e tags. Direito garantido pela LGPD, Art. 18, V."
        >
          <div className="flex items-center gap-4">
            <Button
              variant="outline"
              size="sm"
              onClick={handleExport}
              disabled={exporting}
            >
              {exporting
                ? <CircleNotch size={14} className="animate-spin" />
                : <DownloadSimple size={14} />}
              {exporting ? 'Exportando...' : 'Exportar meus dados'}
            </Button>
            <p className="text-xs text-muted-foreground">Formato JSON · inclui leads e campanhas</p>
          </div>
        </SettingRow>
      </div>
    </div>
  )
}

// Zona de risco — só o dono vê (quem renderiza decide: `currentRole === 'owner'`). A trava é a mesma de
// sempre: digitar o nome exato da organização E a senha antes de o botão habilitar.
export function DeleteAccountSection() {
  const { signOut } = useAuth()
  const { org } = useOrg()
  const { confirm, dialog } = useAlertDialog()
  const [isDeletingAccount, setIsDeletingAccount] = useState(false)
  const [deleteConfirmText, setDeleteConfirmText] = useState('')
  const [deletePassword, setDeletePassword] = useState('')

  function handleDeleteAccount() {
    confirm({
      title: 'Deletar conta permanentemente?',
      description:
        'Todos os seus dados, organização, leads, campanhas e configurações serão ' +
        'apagados permanentemente. Esta ação não pode ser desfeita.',
      confirmLabel: 'Sim, deletar tudo',
      variant: 'destructive',
      onConfirm: async () => {
        const password = deletePassword
        setDeleteConfirmText('')
        setDeletePassword('')
        setIsDeletingAccount(true)
        try {
          const { data: { session } } = await supabase.auth.getSession()
          if (!session) throw new Error('Sessão expirada')
          const res = await fetch(
            `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/delete-account`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${session.access_token}`,
                apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ password }),
            }
          )
          const json = await res.json()
          if (!json.ok) throw new Error(json.error ?? 'Falha ao deletar conta')
          toast.success('Conta deletada com sucesso.')
          await signOut()
        } catch (err) {
          toast.error(err instanceof Error ? err.message : 'Erro ao deletar conta')
          setIsDeletingAccount(false)
        }
      },
    })
  }

  return (
    <>
      {dialog}
      <div className="bg-card border border-destructive/20 rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-destructive/10 bg-destructive/5">
          <p className="text-xs font-semibold text-destructive uppercase tracking-wider">Zona de risco</p>
        </div>
        <div className="px-6">
          <SettingRow label="Excluir conta" description="Remove permanentemente sua conta, organização, leads, campanhas e os dados associados do banco de dados, na hora — não há prazo de carência e não há como desfazer pelo painel (cópias de segurança internas são descartadas em até 30 dias; detalhes na Política de Privacidade, seção 8). Esta ação é irreversível e não pode ser desfeita.">
            <div className="flex flex-col gap-2 items-end">
              <input
                type="text"
                placeholder={`Digite "${org?.name}" para confirmar`}
                value={deleteConfirmText}
                onChange={e => setDeleteConfirmText(e.target.value)}
                className="h-8 px-3 text-xs rounded-lg border border-destructive/40 bg-destructive/5 focus:outline-none focus:ring-1 focus:ring-destructive/60 w-52"
              />
              <input
                type="password"
                placeholder="Digite sua senha para confirmar"
                value={deletePassword}
                onChange={e => setDeletePassword(e.target.value)}
                autoComplete="current-password"
                className="h-8 px-3 text-xs rounded-lg border border-destructive/40 bg-destructive/5 focus:outline-none focus:ring-1 focus:ring-destructive/60 w-52"
              />
              <Button
                variant="destructive"
                size="sm"
                onClick={handleDeleteAccount}
                disabled={isDeletingAccount || deleteConfirmText !== (org?.name ?? '') || !deletePassword}
              >
                {isDeletingAccount
                  ? <CircleNotch size={14} className="animate-spin mr-1" />
                  : <Warning size={14} weight="fill" />}
                {isDeletingAccount ? 'Deletando...' : 'Deletar minha conta'}
              </Button>
            </div>
          </SettingRow>
        </div>
      </div>
    </>
  )
}
