const endpoint = 'https://redis-beta1.primerariveradalos4ases.com/v1/coordination'

function deny(status) {
  return new Response(null, { status, headers: { 'Cache-Control': 'no-store' } })
}

export default {
  async fetch(request, env) {
    // Access autentica antes del Worker. El túnel sigue validando la audiencia
    // y el puente comprueba la firma. Este filtro solo limita el tráfico.
    if (request.url !== endpoint || request.method !== 'POST' ||
        !request.headers.get('Cf-Access-Jwt-Assertion')) return deny(403)

    try {
      const { success } = await env.COORDINATION.limit({ key: 'coordination' })
      if (success !== true) return deny(success === false ? 429 : 503)
      // Conservar los bytes firmados. Una respuesta perdida no autoriza un reintento.
      const response = await fetch(request, { redirect: 'manual' })
      if (response.status >= 300 && response.status < 400) return deny(502)
      return response
    } catch {
      return deny(503)
    }
  },
}
