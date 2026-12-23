'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { createClient } from '@/utils/supabase/client';
import { BookOpen, Camera, ChevronRight, FileText, Fingerprint, MessageCircle, Smartphone } from 'lucide-react';
import { PlayerAvatar } from '@/components/player/PlayerAvatar';
import { PlayerSheet } from '@/components/player/PlayerSheet';
import { Section, mutedText, playerTextLink } from '@/components/player/PlayerUI';
import { getInstalledPlatform } from '@/lib/pwa/installed-platform';
import type { PlayerStats } from '@/app/actions/stats';
import manifest from '../../../../../public/manifest.json';

/* ── Identidad ─────────────────────────────────────────────── */

interface ProfileIdentityProps {
  readonly username: string;
  readonly phone: string;
  readonly avatarUrl: string;
  readonly busy: boolean;
  readonly onPickAvatar: () => void;
}

export function ProfileIdentity({ username, phone, avatarUrl, busy, onPickAvatar }: ProfileIdentityProps) {
  return (
    <div className="flex items-center gap-5">
      <div className="relative shrink-0">
        <PlayerAvatar avatar={avatarUrl || null} name={username} size={96} />
        <button
          type="button"
          aria-label="Cambiar avatar"
          onClick={onPickAvatar}
          disabled={busy}
          className="absolute -bottom-1 -right-1 inline-flex h-11 w-11 items-center justify-center rounded-full border border-[#8b6b2e] bg-[#120806] text-brand-gold-light shadow-[0_0_0_3px_#0a0a0a] transition-colors hover:border-brand-gold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light disabled:opacity-60"
        >
          <Camera className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>
      <div className="min-w-0">
        <h1 className="truncate font-display text-[2.125rem] font-bold leading-[1.05] tracking-[-0.02em] text-text-premium lg:text-[2.5rem]">
          {username || 'Jugador'}
        </h1>
        {phone && <p className="mt-1 font-mono text-base tabular-nums text-[#bdb7a6]">{phone}</p>}
      </div>
    </div>
  );
}

/* ── Resumen de juego ───────────────────────────────────────── */

export function ProfileStats({ stats }: { readonly stats: PlayerStats | null }) {
  return (
    <Section
      id="perfil-juego"
      title="Tu juego"
      aside={
        <Link href="/stats" className={playerTextLink}>
          Estadísticas
        </Link>
      }
    >
      <dl className="mt-4 grid grid-cols-3 divide-x divide-[#8b6b2e]/35">
        <StatCell label="Mesas" value={stats?.games_played || 0} />
        <StatCell label="Victorias" value={stats?.games_won || 0} />
        <StatCell label="Primeras" value={stats?.primeras_count || 0} />
      </dl>
    </Section>
  );
}

function StatCell({ label, value }: { readonly label: string; readonly value: number }) {
  return (
    <div className="px-3 py-1 text-center first:pl-0 last:pr-0">
      <dt className="text-base text-[#bdb7a6]">{label}</dt>
      <dd className="mt-1 font-mono text-[1.75rem] font-medium leading-none tabular-nums text-text-premium">{value}</dd>
    </div>
  );
}

/* ── Seguridad ──────────────────────────────────────────────── */

interface LockToggleProps {
  readonly enabled: boolean;
  readonly onToggle: () => void;
}

/** Interruptor del bloqueo biométrico (`role="switch"`). */
export function LockToggle({ enabled, onToggle }: LockToggleProps) {
  return (
    <div className="flex min-h-[4.5rem] items-center gap-4 py-3">
      <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[#8b6b2e]/70 bg-[#0a2c20] text-brand-gold-light">
        <Fingerprint className="h-5 w-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-lg font-semibold text-text-premium" id="lock-label">
          Bloqueo con huella o rostro
        </span>
        <span className="block text-base text-[#bdb7a6]">Pide tu huella o tu rostro al abrir la app.</span>
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label="Activar bloqueo biométrico"
        onClick={onToggle}
        className={`relative h-8 w-14 shrink-0 rounded-full transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a0a0a] ${
          enabled ? 'bg-brand-gold' : 'bg-[#35180f] shadow-[inset_0_0_0_1px_rgba(139,107,46,0.8)]'
        }`}
      >
        <span
          className={`absolute left-1 top-1 h-6 w-6 rounded-full shadow-md transition-transform duration-200 ${
            enabled ? 'translate-x-6 bg-[#0a0a0a]' : 'translate-x-0 bg-[#d9d3bf]'
          }`}
        />
      </button>
    </div>
  );
}

const pushCategories = {
  invites: 'Invitaciones a jugar',
  friends: 'Solicitudes de amistad',
  messages: 'Mensajes de amigos',
  wallet: 'Billetera y transferencias',
  support: 'Soporte y reclamos',
  account: 'Seguridad y sanciones',
  admin: 'Mensajes de administración',
  promotions: 'Promociones',
  announcements: 'Anuncios y mantenimiento',
  other: 'Otros avisos',
};

export function PushPreferences({ userId }: { userId: string }) {
  const [settings, setSettings] = useState<Record<string, boolean> | null>(null);
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const supabase = createClient();

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const { data, error } = await supabase.from('push_preferences')
          .select('category,enabled').eq('user_id', userId);
        if (error || !Array.isArray(data)) throw new Error();
        if (active) setSettings(Object.fromEntries(data.map(row => [row.category, row.enabled])));
      } catch {
        if (active) setError('No se pudieron cargar tus preferencias.');
      }
    }
    void load();
    return () => { active = false; };
  }, [supabase, userId, retry]);

  async function save(category: string, enabled: boolean) {
    setSaving(true);
    setError('');
    try {
      const { data, error } = await supabase.from('push_preferences')
        .upsert({ user_id: userId, category, enabled }, { onConflict: 'user_id,category' })
        .select('user_id,category,enabled').single();
      if (error || data?.user_id !== userId || data.category !== category || data.enabled !== enabled) {
        throw new Error();
      }
      setSettings({ ...settings, [category]: enabled });
    } catch {
      setError('No se pudo confirmar el cambio. Inténtalo de nuevo.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Section id="perfil-avisos" title="Notificaciones push">
      <p className={`mt-3 text-base ${mutedText}`}>
        Elige qué avisos recibir en tus dispositivos con notificaciones activadas.
        Todos los mensajes seguirán en tu bandeja.
      </p>
      {error && <p role="alert" className="mt-3 text-base text-danger">{error}</p>}
      {!settings ? error ? (
        <button type="button" className={playerTextLink} onClick={() => { setError(''); setRetry(retry + 1); }}>
          Reintentar
        </button>
      ) : <p role="status">Cargando preferencias…</p> : (
        <fieldset className="mt-3 divide-y divide-brand-gold/20" disabled={saving} aria-busy={saving}>
          <legend className="sr-only">Tipos de notificaciones push</legend>
          {Object.entries(pushCategories).map(([category, label]) => (
            <label key={category} className="flex min-h-14 cursor-pointer items-center justify-between gap-3 py-2 text-lg text-text-premium">
              {label}
              <input type="checkbox" className="size-6 shrink-0 accent-brand-gold focus-visible:ring-2 focus-visible:ring-brand-gold-light"
                checked={settings[category] ?? true} onChange={saving ? undefined : event => void save(category, event.target.checked)} disabled={saving} />
            </label>
          ))}
        </fieldset>
      )}
    </Section>
  );
}

/* ── Ayuda ──────────────────────────────────────────────────── */

function HelpRow({ icon: Icon, label, href, onClick }: { readonly icon: typeof BookOpen; readonly label: ReactNode; readonly href?: string; readonly onClick?: () => void }) {
  const className =
    '-mx-2 flex min-h-16 w-[calc(100%+1rem)] items-center gap-4 rounded-lg px-2 text-left text-lg font-semibold text-text-premium transition-colors hover:bg-[#1b0d08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light';
  const body = (
    <>
      <Icon className="h-6 w-6 shrink-0 text-[#c5a059]" aria-hidden="true" />
      <span className="flex-1">{label}</span>
      <ChevronRight className="h-5 w-5 shrink-0 text-[#c5a059]" aria-hidden="true" />
    </>
  );
  return href ? (
    <Link href={href} className={className}>
      {body}
    </Link>
  ) : (
    <button type="button" onClick={onClick} className={className}>
      {body}
    </button>
  );
}

const androidIcon = manifest.icons.find((icon) => icon.purpose === 'maskable');

function AndroidIconHelp() {
  const [installed, setInstalled] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    setInstalled(getInstalledPlatform() === 'android');
  }, []);

  if (!installed || !androidIcon) return null;

  return (
    <li>
      <HelpRow icon={Smartphone} label="Ícono de la aplicación" onClick={() => setOpen(true)} />
      <PlayerSheet open={open} onClose={() => setOpen(false)} title="Ícono de la aplicación">
        <div className="flex items-center gap-4">
          <Image
            src={androidIcon.src}
            alt="Ícono actual de 4 Ases"
            width={80}
            height={80}
            unoptimized
            className="size-20 shrink-0 rounded-full"
          />
          <p className="text-lg">Este es el ícono actual de 4 Ases. Chrome puede tardar en cambiarlo.</p>
        </div>
        <h3 className="mt-5 text-lg font-semibold">¿Todavía ves el anterior?</h3>
        <ol className="mt-2 list-decimal space-y-2 pl-6 text-lg marker:text-brand-gold">
          <li>Conecta el celular al cargador y a una red Wi-Fi.</li>
          <li>Abre 4 Ases desde la pantalla de inicio. Si Chrome te pide confirmar el cambio, revisa el ícono y acepta si lo reconoces.</li>
          <li>Cierra 4 Ases desde las aplicaciones recientes para que Chrome pueda actualizarla.</li>
        </ol>
        <details className="mt-3 text-lg">
          <summary className={`${playerTextLink} cursor-pointer`}>Solicitar una revisión en Chrome</summary>
          <p>
            Escribe <strong>chrome://webapks</strong> en la barra de direcciones de Chrome.
            Busca <strong>4 Ases</strong> y toca <strong>Update</strong> si aparece.
            Después, abre y cierra la app de nuevo.
          </p>
        </details>
      </PlayerSheet>
    </li>
  );
}

export function ProfileHelp() {
  return (
    <Section id="perfil-ayuda" title="Ayuda">
      <ul className="mt-1 divide-y divide-[#8b6b2e]/30">
        <li>
          <HelpRow icon={MessageCircle} label="Hablar con soporte" onClick={() => window.dispatchEvent(new CustomEvent('open-support-chat'))} />
        </li>
        <AndroidIconHelp />
        <li>
          <HelpRow icon={BookOpen} label="Reglas del juego" href="/rules" />
        </li>
        <li>
          <HelpRow icon={FileText} label="Términos y privacidad" href="/terms" />
        </li>
      </ul>
    </Section>
  );
}
