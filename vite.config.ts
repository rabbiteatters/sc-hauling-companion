import react from '@vitejs/plugin-react'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'

const rootDir = dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8')) as {
  version: string
}
const appVersion = pkg.version
const buildTime = new Date().toISOString()

function versionJsonPlugin(): Plugin {
  const payload = () =>
    JSON.stringify({ version: appVersion, builtAt: buildTime }, null, 0)

  return {
    name: 'version-json',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.split('?')[0] ?? ''
        if (
          url === '/version.json' ||
          url === '/sc-hauling-companion/version.json'
        ) {
          res.setHeader('Content-Type', 'application/json')
          res.setHeader('Cache-Control', 'no-store')
          res.end(payload())
          return
        }
        next()
      })
    },
    writeBundle(options) {
      const outDir = options.dir ?? resolve(rootDir, 'dist')
      writeFileSync(resolve(outDir, 'version.json'), payload())
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  base: '/sc-hauling-companion/',
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __APP_BUILD_TIME__: JSON.stringify(buildTime),
  },
  plugins: [react(), versionJsonPlugin()],
  server: {
    proxy: {
      // SCMDB has no CORS — proxy data dumps in dev for live Demo fills
      '/scmdb-data': {
        target: 'https://scmdb.net',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/scmdb-data/, '/data'),
      },
      // RSI citizen dossiers for Your-name short-bio verification
      '/rsi-citizen': {
        target: 'https://robertsspaceindustries.com',
        changeOrigin: true,
        secure: true,
        rewrite: (path) => path.replace(/^\/rsi-citizen/, ''),
      },
    },
  },
})
