import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'

// Config padrão do template Vite React-TS — as dependências já estavam
// instaladas (@eslint/js, eslint-plugin-react-hooks, eslint-plugin-react-refresh,
// typescript-eslint, globals) mas este arquivo nunca existiu no repo, então
// `npm run lint` sempre falhou e as regras de hooks do React nunca rodaram.
export default tseslint.config(
  // .worktrees/ e .claude/ guardam cópias inteiras do projeto (worktrees de agentes/branches, no .gitignore): sem
  // ignorá-las o lint varria ~2.300 problemas que não são do repo e `pnpm lint` nunca fechava.
  { ignores: ['dist', 'supabase/functions/**', '.worktrees/**', '.claude/**'] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true },
      ],
    },
  },
)
