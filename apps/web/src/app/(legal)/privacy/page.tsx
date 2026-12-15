import type { Metadata } from 'next'
import landing from '@/components/landing/landing.module.css'
import { Eye, Lock, Smartphone, Database, UserCheck, Trash2, Mail } from 'lucide-react'

export const metadata: Metadata = {
  title: 'Política de Privacidad',
  description: 'Política de privacidad de la Beta 1 de Primera Riverada los 4 Ases. Cómo usamos tus datos de juego, tus movimientos de fichas de prueba y tus reportes.',
  alternates: { canonical: 'https://primerariveradalos4ases.com/privacy' },
  robots: { index: true, follow: true },
}

function SectionIcon({ icon: Icon }: { icon: React.ComponentType<{ className?: string }> }) {
  return (
    <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#8b6b2e] bg-[#0a2c20]">
      <Icon className="h-5 w-5 text-brand-gold-light" aria-hidden="true" />
    </span>
  )
}

export default function PrivacyPage() {
  return (
    <article>
      <header className={`${landing.felt} ${landing.rim} px-5 pb-14 pt-12 sm:px-8 md:pb-20 md:pt-16 lg:px-14`}>
        <div className="mx-auto max-w-3xl">
          <h1 className="font-display font-bold leading-[0.98] tracking-[-0.02em] text-text-premium [font-size:clamp(2.4rem,6vw,4.25rem)]">
            Política <span className="italic text-brand-gold-light">de Privacidad</span>
          </h1>
          <p className="mt-4 text-lg text-[#d9d3bf]">Actualizada el 14 de diciembre de 2026</p>
        </div>
      </header>

      <div className="mx-auto max-w-3xl space-y-12 px-5 py-12 sm:px-8 md:py-16">

      {/* Intro */}
      <section className="space-y-4 text-lg leading-relaxed text-[#d9d3bf] md:text-xl">
        <p>
          <strong className="text-text-premium">Primera Riverada los 4 Ases</strong> (&ldquo;nosotros&rdquo;, &ldquo;la plataforma&rdquo;) opera
          el sitio web <strong className="font-semibold text-text-premium">primerariveradalos4ases.com</strong> y la aplicación web
          progresiva (PWA) asociada. Esta Política de Privacidad describe cómo recopilamos, usamos, almacenamos y
          protegemos tu información personal cuando participas en la Beta 1. En esta prueba se utilizan fichas sin valor monetario.
        </p>
        <p>
          Al registrarte o usar nuestra plataforma, aceptas las prácticas descritas en esta política. Si no estás de
          acuerdo, por favor no utilices nuestros servicios.
        </p>
      </section>

      {/* Section 1 */}
      <section className="space-y-4">
        <h2 className="flex items-center gap-3 border-b border-[#8b6b2e]/45 pb-3 font-display text-[1.625rem] font-bold leading-tight text-text-premium md:text-[2rem]">
          <SectionIcon icon={Eye} />
          1. Información que Recopilamos
        </h2>
        <div className="space-y-4 text-lg leading-relaxed text-[#d9d3bf] md:pl-12">
          <h3 className="text-lg font-semibold text-text-premium">Datos proporcionados por ti</h3>
          <ul className="list-none space-y-2.5">
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Nombre y apodo</strong> — usamos tu nombre para el registro. Los demás jugadores pueden ver tu apodo en la mesa y al buscar a quién enviar fichas.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Número de celular (+57)</strong> — utilizado como identificador principal y para verificación mediante código SMS (OTP).</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Correo electrónico (Google)</strong> — si el acceso con Google está disponible y lo eliges, recibimos el nombre y el correo electrónico asociados a tu cuenta.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Avatar seleccionado</strong> — la imagen de perfil que escoges dentro de nuestras opciones predefinidas.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">PIN de acceso</strong> — almacenado de forma segura (hasheado) para proteger tu cuenta.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-border-gold" />
              <span><strong className="text-text-premium">Soporte y reportes</strong> — «Contar un problema» asocia a tu cuenta el motivo, la sección (Inicio, Lobby o Mesa) y el texto o audio que decidas enviar. Fuera de la mesa puedes grabar hasta dos minutos. Pedimos permiso al pulsar «Grabar audio». Puedes escuchar, repetir o descartar la nota antes de enviarla. El chat de voz de la mesa queda fuera de la grabación. Solo tú y el personal autorizado de soporte pueden escucharla durante 30 días desde el envío. Después se bloquea el acceso y se programa su eliminación automática. La referencia del caso y el motivo se conservan en el historial de soporte. Evita compartir cartas, contraseñas, datos personales o bancarios.</span>
            </li>
          </ul>
          <h3 className="mt-6 text-lg font-semibold text-text-premium">Datos recopilados automáticamente</h3>
          <ul className="list-none space-y-2.5">
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Información del dispositivo</strong> — identificador de dispositivo de confianza para la política de sesión segura.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Registros de actividad</strong> — jugadas y resultados que permiten revisar una partida finalizada y detectar posibles irregularidades.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Movimientos de fichas de prueba</strong> — registramos la bienvenida, la recarga, los envíos y las entradas y salidas de fichas en las partidas.</span>
            </li>
          </ul>
        </div>
      </section>

      {/* Section 2 */}
      <section className="space-y-4">
        <h2 className="flex items-center gap-3 border-b border-[#8b6b2e]/45 pb-3 font-display text-[1.625rem] font-bold leading-tight text-text-premium md:text-[2rem]">
          <SectionIcon icon={Database} />
          2. Cómo Usamos tu Información
        </h2>
        <div className="space-y-3 text-lg leading-relaxed text-[#d9d3bf] md:pl-12">
          <p>Utilizamos tu información personal para los siguientes fines:</p>
          <ul className="list-none space-y-2.5">
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Autenticación y seguridad</strong> — verificar tu identidad mediante OTP por SMS, PIN, Google OAuth y política de dispositivos de confianza.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Operación de mesas de juego</strong> — gestionar partidas en tiempo real, asignación de turnos, distribución de cartas y cálculo de resultados.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Billetera de prueba</strong> — calcular tu saldo, aplicar los límites de la beta y mostrarte el historial de tus movimientos.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Prevención de fraude y colusión</strong> — analizar patrones de juego para detectar y prevenir comportamientos fraudulentos o colusivos entre jugadores.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Soporte</strong> — revisar tus reportes y las repeticiones de partidas finalizadas para resolver problemas y mejorar el juego.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Comunicación</strong> — enviarte códigos por SMS, alertas de seguridad y avisos de la plataforma.</span>
            </li>
          </ul>
        </div>
      </section>

      {/* Section 3 */}
      <section className="space-y-4">
        <h2 className="flex items-center gap-3 border-b border-[#8b6b2e]/45 pb-3 font-display text-[1.625rem] font-bold leading-tight text-text-premium md:text-[2rem]">
          <SectionIcon icon={Lock} />
          3. Cómo Protegemos tu Información
        </h2>
        <div className="space-y-3 text-lg leading-relaxed text-[#d9d3bf] md:pl-12">
          <ul className="list-none space-y-2.5">
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span>Todas las comunicaciones están cifradas mediante <strong className="text-text-premium">TLS/HTTPS</strong>.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span>Los PINs se almacenan mediante <strong className="text-text-premium">funciones hash seguras</strong> y nunca en texto plano.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span>Las <strong className="text-text-premium">reglas de acceso</strong> de la base de datos restringen quién puede consultar tu información privada.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span>La <strong className="text-text-premium">&ldquo;ceguera administrativa&rdquo;</strong> impide que los administradores vean el estado activo de las partidas en curso.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span>El <strong className="text-text-premium">historial de fichas</strong> conserva cada movimiento. Las correcciones se registran por separado.</span>
            </li>
          </ul>
        </div>
      </section>

      {/* Section 4 */}
      <section className="space-y-4">
        <h2 className="flex items-center gap-3 border-b border-[#8b6b2e]/45 pb-3 font-display text-[1.625rem] font-bold leading-tight text-text-premium md:text-[2rem]">
          <SectionIcon icon={Smartphone} />
          4. Servicios de Terceros
        </h2>
        <div className="space-y-3 text-lg leading-relaxed text-[#d9d3bf] md:pl-12">
          <p>Los servicios que intervienen dependen de las funciones que utilices y de su disponibilidad durante la beta.</p>
          <ul className="list-none space-y-2.5">
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Supabase</strong> — autenticación, base de datos y almacenamiento seguro.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Google OAuth</strong> — acceso con tu cuenta de Google, si eliges esta opción.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Twilio Verify</strong> — envío de códigos de verificación SMS al número de celular colombiano registrado.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-border-gold" />
              <span><strong className="text-text-premium">Cloudflare Turnstile</strong> — comprobación contra registros automatizados.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-border-gold" />
              <span><strong className="text-text-premium">OneSignal</strong> — avisos en tu dispositivo si activas las notificaciones.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-border-gold" />
              <span><strong className="text-text-premium">LiveKit</strong> — chat de voz en las mesas. Puedes jugar sin activar el micrófono.</span>
            </li>
          </ul>
          <p>
            No vendemos, alquilamos ni compartimos tu información personal con terceros con fines comerciales o publicitarios.
          </p>
        </div>
      </section>

      {/* Section 5 */}
      <section className="space-y-4">
        <h2 className="flex items-center gap-3 border-b border-[#8b6b2e]/45 pb-3 font-display text-[1.625rem] font-bold leading-tight text-text-premium md:text-[2rem]">
          <SectionIcon icon={UserCheck} />
          5. Tus Derechos
        </h2>
        <div className="space-y-3 text-lg leading-relaxed text-[#d9d3bf] md:pl-12">
          <p>
            De conformidad con la <strong className="text-text-premium">Ley 1581 de 2012</strong> (Ley de Protección de Datos Personales de Colombia) y
            sus decretos reglamentarios, tienes derecho a:
          </p>
          <ul className="list-none space-y-2.5">
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Conocer</strong> — acceder a los datos personales que hemos recopilado sobre ti.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Actualizar y rectificar</strong> — solicitar la corrección de datos inexactos o incompletos.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Revocar autorización</strong> — retirar tu consentimiento para el tratamiento de tus datos.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span><strong className="text-text-premium">Solicitar eliminación</strong> — pedir la supresión de tus datos personales cuando no exista obligación legal de retenerlos.</span>
            </li>
          </ul>
          <p className="mt-2 text-base text-[#bdb7a6]">
            El registro de movimientos de fichas es inmutable y se conserva para auditoría.
          </p>
        </div>
      </section>

      {/* Section 6 */}
      <section className="space-y-4">
        <h2 className="flex items-center gap-3 border-b border-[#8b6b2e]/45 pb-3 font-display text-[1.625rem] font-bold leading-tight text-text-premium md:text-[2rem]">
          <SectionIcon icon={Trash2} />
          6. Retención y Eliminación de Datos
        </h2>
        <div className="space-y-3 text-lg leading-relaxed text-[#d9d3bf] md:pl-12">
          <p>
            Conservamos tu información personal mientras tu cuenta esté activa o sea necesaria para prestarte los servicios.
            Para consultar qué ocurre con tus datos al finalizar la beta, escribe al correo de contacto indicado abajo.
          </p>
          <p>
            Si solicitas la eliminación de tu cuenta, se aplican estas medidas.
          </p>
          <ul className="list-none space-y-2.5">
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span>Tu perfil, apodo y datos de autenticación serán eliminados.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span>Los registros de tus repeticiones serán anonimizados.</span>
            </li>
            <li className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c5a059]" />
              <span>Los movimientos de fichas de prueba se conservarán de forma anónima para auditoría.</span>
            </li>
          </ul>
        </div>
      </section>

      {/* Section 7 */}
      <section className="space-y-4">
        <h2 className="flex items-center gap-3 border-b border-[#8b6b2e]/45 pb-3 font-display text-[1.625rem] font-bold leading-tight text-text-premium md:text-[2rem]">
          <SectionIcon icon={Mail} />
          7. Contacto
        </h2>
        <div className="space-y-3 text-lg leading-relaxed text-[#d9d3bf] md:pl-12">
          <p>
            Si tienes preguntas, solicitudes o reclamos relacionados con esta política de privacidad o el tratamiento
            de tus datos personales, puedes contactarnos a través de:
          </p>
          <div className="mt-4 rounded-lg border border-[#8b6b2e]/60 bg-[#120806] p-5">
            <p className="text-text-premium font-semibold">Primera Riverada los 4 Ases</p>
            <p className="text-base">
              Correo electrónico:{' '}
              <a href="mailto:soporte@primerariveradalos4ases.com" className="break-all font-semibold text-brand-gold-light underline decoration-brand-gold/50 underline-offset-4 hover:decoration-brand-gold">
                soporte@primerariveradalos4ases.com
              </a>
            </p>
          </div>
        </div>
      </section>

      {/* Divider */}
      <div className="border-t border-[#8b6b2e]/45 pt-6 text-base text-[#bdb7a6]">
        Esta política de privacidad puede ser actualizada periódicamente. Te notificaremos sobre cambios significativos
        a través de la plataforma.
      </div>
      </div>
    </article>
  )
}
