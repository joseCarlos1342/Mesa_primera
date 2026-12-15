// Ensayo contra el artefacto de CI. Jest no reproduce la sustitución de
// NEXT_PUBLIC_* durante la compilación de Next.js.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import process from 'node:process'

const require = createRequire(import.meta.url)
const { register } = require('../.next/server/instrumentation.js')

assert.equal(process.env.MESA_BETA_TARGET, 'local')
assert.equal(process.env.NEXT_PUBLIC_SUPABASE_URL, 'http://localhost:54321')
assert.doesNotThrow(register)

// La PWA local conserva su worker sin cargar el SDK de push.
const sw = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8')
assert.doesNotMatch(sw, /worker-[\da-f]+\.js|onesignal\.com/)
assert.match(sw, /importScripts\([^)]*beta-cache-cleanup-v1\.mjs/)
assert.doesNotMatch(sw, /cacheName\s*:\s*["'](?:apis|pages(?:-rsc(?:-prefetch)?)?|start-url|cross-origin|static-[\w-]+)["']/)
process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID = 'otro'
assert.throws(register, /notificaciones incompatible con Beta 1/)
delete process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID

// Un artefacto local no se puede servir como un despliegue de Vercel.
process.env.VERCEL = '1'
process.env.VERCEL_GIT_COMMIT_REF = 'main'
assert.throws(register, /Publicación web incompatible con Beta 1/)
delete process.env.VERCEL
delete process.env.VERCEL_GIT_COMMIT_REF

// Dos orígenes locales válidos por separado deben fallar si se mezclan.
process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321'
assert.throws(register, /cambió desde la compilación/)
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://otro.example.org'
assert.throws(register, /incompatible con Beta 1/)
delete process.env.MESA_BETA_TARGET
process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost:54321'
assert.throws(register, /incompatible con Beta 1/)
