import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve, join, dirname, basename } from 'node:path'
import { cpSync, existsSync, promises as fs } from 'node:fs'
import { execSync } from 'node:child_process'

/**
 * The Android app's web part (src/mobile), built to out/mobile for Capacitor (capacitor.config.ts).
 *
 * `npm run mobile:dev` serves it in a browser for quick work on the phone layout: the library is
 * then a folder on this computer (OBELUS_MOBILE_LIBRARY), reached through the /__fs routes below
 * (mobile/platform/devFs.ts). Those routes exist only in the dev server, never in the app.
 */

function copyPdfAssets(): Plugin {
  return {
    name: 'copy-pdf-assets',
    buildStart() {
      for (const d of ['cmaps', 'standard_fonts', 'iccs', 'wasm']) {
        const to = resolve(__dirname, 'src/mobile/public/pdfjs', d)
        if (!existsSync(to)) cpSync(resolve(__dirname, 'node_modules/pdfjs-dist', d), to, { recursive: true })
      }
    }
  }
}

function devLibrary(): Plugin {
  const root = resolve(process.env.OBELUS_MOBILE_LIBRARY ?? join(process.env.USERPROFILE ?? '.', '.local', 'obelus-test-library'))
  /** Paths come in as /lib/..., the library as the app sees it; anything outside it is refused. */
  const real = (p: string): string => {
    const rel = p.replace(/^\/lib\/?/, '')
    const full = resolve(root, rel)
    if (full !== root && !full.startsWith(root + '\\') && !full.startsWith(root + '/')) throw Object.assign(new Error('outside'), { code: 'EPERM' })
    return full
  }
  return {
    name: 'obelus-dev-library',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__fs', async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://x')
        const op = url.pathname.slice(1)
        const path = url.searchParams.get('path') ?? ''
        const to = url.searchParams.get('to') ?? ''
        const body = async (): Promise<Buffer> => {
          const chunks: Buffer[] = []
          for await (const c of req) chunks.push(c as Buffer)
          return Buffer.concat(chunks)
        }
        try {
          let out: unknown = null
          if (op === 'read') {
            const data = await fs.readFile(real(path))
            res.setHeader('content-type', 'application/octet-stream')
            res.end(data)
            return
          } else if (op === 'write') {
            const file = real(path)
            await fs.mkdir(dirname(file), { recursive: true })
            await fs.writeFile(`${file}.tmp-dev`, await body())
            await fs.rename(`${file}.tmp-dev`, file)
          } else if (op === 'list') {
            out = (await fs.readdir(real(path), { withFileTypes: true })).map((d) => ({ name: d.name, dir: d.isDirectory() }))
          } else if (op === 'mkdir') await fs.mkdir(real(path), { recursive: true })
          else if (op === 'remove') await fs.rm(real(path), { recursive: true, force: true })
          else if (op === 'rename') {
            await fs.mkdir(dirname(real(to)), { recursive: true })
            await fs.rename(real(path), real(to))
          } else if (op === 'copy') await fs.copyFile(real(path), real(to))
          else if (op === 'stat') {
            const s = await fs.stat(real(path)).catch(() => null)
            out = s ? { mtime: s.mtimeMs, dir: s.isDirectory() } : null
          } else if (op === 'info') out = { root: '/lib', name: basename(root) }
          else throw new Error(`Unknown operation ${op}`)
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify({ ok: true, out }))
        } catch (e) {
          res.statusCode = 200
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify({ ok: false, code: (e as NodeJS.ErrnoException).code ?? '', message: String(e) }))
        }
      })
    }
  }
}

/**
 * KaTeX's fonts come as woff2, woff and ttf; every WebView the app runs on takes woff2, the first
 * one KaTeX's stylesheet lists, so the other two are left out of the build (a smaller APK).
 */
function onlyWoff2Fonts(): Plugin {
  return {
    name: 'only-woff2-fonts',
    generateBundle(_options, bundle) {
      for (const name of Object.keys(bundle)) if (/KaTeX_.*\.(woff|ttf)$/.test(name)) delete bundle[name]
    }
  }
}

/**
 * The desktop's pdf.ts (imported here) points pdf.js at its worker file by URL; the phone runs the
 * worker from pdfWorker.ts instead (pdfSetup.ts), so that second copy of the worker is left out.
 */
function noDesktopPdfWorker(): Plugin {
  const stub = '\0desktop-pdf-worker-url'
  return {
    name: 'no-desktop-pdf-worker',
    enforce: 'pre',
    resolveId(id) {
      return id === 'pdfjs-dist/build/pdf.worker.min.mjs?url' ? stub : null
    },
    load(id) {
      return id === stub ? 'export default ""' : null
    }
  }
}

/** Which build this is, shown in Settings → About: the commit (with + if files were changed since) and the day. */
function buildLabel(): string {
  try {
    const commit = execSync('git rev-parse --short HEAD', { cwd: __dirname }).toString().trim()
    const changed = execSync('git status --porcelain --untracked-files=no', { cwd: __dirname }).toString().trim() !== ''
    return `${commit}${changed ? '+' : ''}, ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`
  } catch {
    return new Date().toISOString().slice(0, 10)
  }
}

export default defineConfig({
  root: resolve(__dirname, 'src/mobile'),
  base: './',
  define: { __OBELUS_DEV__: 'false', __OBELUS_BUILD__: JSON.stringify(buildLabel()) },
  plugins: [noDesktopPdfWorker(), copyPdfAssets(), react(), devLibrary(), onlyWoff2Fonts()],
  server: { port: 5199, strictPort: true },
  build: {
    outDir: resolve(__dirname, 'out/mobile'),
    emptyOutDir: true,
    target: 'es2022'
  }
})
