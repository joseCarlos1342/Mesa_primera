// El piloto solo permite teléfono, PIN y SMS. No intercambiar códigos OAuth
// ni reenviar parámetros de callbacks antiguos.
export function GET() {
  return new Response(null, { status: 410, headers: { 'Cache-Control': 'no-store' } })
}
