import { Link } from 'react-router-dom'

export default function DescadastroPage() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4">
      <div className="bg-white rounded-2xl shadow-md p-10 max-w-md w-full text-center">
        <div className="w-14 h-14 rounded-full bg-green-100 flex items-center justify-center mx-auto mb-5">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#16a34a" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="20 6 9 17 4 12" />
          </svg>
        </div>
        <h1 className="text-xl font-bold text-slate-900 mb-2">Descadastro confirmado</h1>
        <p className="text-sm text-slate-500 leading-relaxed mb-4">
          Você não receberá mais e-mails desta lista.<br />
          Sua solicitação foi registrada com sucesso.
        </p>
        <p className="text-xs text-slate-400 border-t border-slate-100 pt-4 mt-2">
          Seus dados são tratados conforme a{' '}
          <Link to="/lgpd" className="underline hover:text-slate-600 transition-colors">
            Lei Geral de Proteção de Dados (LGPD)
          </Link>
          . Para exercer outros direitos sobre seus dados, acesse nossa{' '}
          <Link to="/privacidade" className="underline hover:text-slate-600 transition-colors">
            Política de Privacidade
          </Link>
          .
        </p>
      </div>
    </div>
  )
}
