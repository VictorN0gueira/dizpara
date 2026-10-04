import path from 'path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react-swc'
import { sentryVitePlugin } from '@sentry/vite-plugin'

export default defineConfig({
  plugins: [
    react(),
    ...(process.env.SENTRY_AUTH_TOKEN
      ? [
          sentryVitePlugin({
            org: process.env.SENTRY_ORG ?? 'dizpara',
            project: process.env.SENTRY_PROJECT ?? 'dizpara-frontend',
            authToken: process.env.SENTRY_AUTH_TOKEN,
            telemetry: false,
            // Fase 18.2 (ALTO): sem isso, os .map ficam em dist/ depois do
            // upload e o Dockerfile os publicaria junto com o site (source
            // maps públicos vazam a estrutura interna do bundle). O
            // Dockerfile também tem um `find ... -delete` de defesa em
            // profundidade, mas a opção correta é configurar aqui, na fonte.
            sourcemaps: { filesToDeleteAfterUpload: ['./dist/**/*.map'] },
          }),
        ]
      : []),
  ],
  build: {
    sourcemap: !!process.env.SENTRY_AUTH_TOKEN,
  },
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
  // Sem manualChunks: o split automático do Vite mantém os vendors usados só em
  // rotas lazy (recharts→Dashboard, @dnd-kit→Pipeline) DENTRO dos chunks dessas
  // rotas — não são pré-carregados na /auth nem no 1º paint da landing.
  // O formato-objeto de manualChunks colocava esses ~577kb no modulepreload da
  // entrada; o formato-função criava dependência circular entre vendors. O
  // padrão do Vite é o mais correto e seguro aqui.
})
