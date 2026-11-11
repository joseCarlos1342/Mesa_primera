import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Bell,
  BookOpen,
  Film,
  Gamepad2,
  Home,
  LayoutGrid,
  LifeBuoy,
  Megaphone,
  MessageSquare,
  RotateCcw,
  Scale,
  ScrollText,
  Search,
  ShieldCheck,
  SquareTerminal,
  TrendingUp,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react'

export type AdminNavCountKey = 'deposits' | 'withdrawals' | 'support' | 'alerts'
export type AdminNavCounts = Partial<Record<AdminNavCountKey, number>>

export type AdminNavItem = {
  href: string
  label: string
  icon: LucideIcon
  /** Rutas hijas que marcan este elemento como activo. */
  match?: RegExp
  count?: AdminNavCountKey
  /** Etiquetas para las migas de las subrutas. */
  children?: Array<{ match: RegExp; label: string }>
}

export type AdminNavGroup = { id: string; label: string; items: AdminNavItem[] }

export const ADMIN_HOME: AdminNavItem = { href: '/admin', label: 'Inicio', icon: Home, match: /^\/admin\/?$/ }

export const ADMIN_NAV: AdminNavGroup[] = [
  {
    id: 'operacion',
    label: 'Operación',
    items: [
      { href: '/admin/tables', label: 'Mesas', icon: Gamepad2, match: /^\/admin\/(tables|spectate)(\/|$)/, children: [{ match: /^\/admin\/spectate\//, label: 'Supervisión de mesa' }] },
      { href: '/admin/alerts', label: 'Alertas de mesa', icon: Bell, count: 'alerts' },
      { href: '/admin/replays', label: 'Repeticiones', icon: Film, children: [{ match: /^\/admin\/replays\/[^/]+/, label: 'Detalle de partida' }] },
      { href: '/admin/rules', label: 'Reglas', icon: BookOpen },
    ],
  },
  {
    id: 'finanzas',
    label: 'Finanzas',
    items: [
      { href: '/admin/deposits', label: 'Depósitos', icon: ArrowDownToLine, count: 'deposits' },
      { href: '/admin/withdrawals', label: 'Retiros', icon: ArrowUpFromLine, count: 'withdrawals' },
      { href: '/admin/ledger', label: 'Ledger', icon: Wallet, children: [{ match: /^\/admin\/ledger\/[^/]+/, label: 'Historial del jugador' }] },
      { href: '/admin/ganancias', label: 'Ganancias', icon: TrendingUp },
      { href: '/admin/recovery', label: 'Recovery', icon: RotateCcw, children: [{ match: /^\/admin\/recovery\/[^/]+\/refunds/, label: 'Reembolsos' }] },
    ],
  },
  {
    id: 'jugadores',
    label: 'Jugadores',
    items: [
      { href: '/admin/users', label: 'Usuarios', icon: Users },
      { href: '/admin/support', label: 'Soporte', icon: MessageSquare, count: 'support' },
      {
        href: '/admin/consultas',
        label: 'Consultas',
        icon: Search,
        children: [
          { match: /^\/admin\/consultas\/archive/, label: 'Archivo' },
          { match: /^\/admin\/consultas\/[^/]+/, label: 'Detalle' },
        ],
      },
      {
        href: '/admin/disputes',
        label: 'Investigaciones',
        icon: Scale,
        children: [
          { match: /^\/admin\/disputes\/new/, label: 'Nueva' },
          { match: /^\/admin\/disputes\/[^/]+/, label: 'Detalle' },
        ],
      },
      { href: '/admin/broadcast', label: 'Broadcast', icon: Megaphone, children: [{ match: /^\/admin\/broadcast\/history/, label: 'Historial' }] },
    ],
  },
  {
    id: 'sistema',
    label: 'Sistema',
    items: [
      { href: '/admin/audit', label: 'Auditoría', icon: ScrollText },
      { href: '/admin/security', label: 'Seguridad', icon: ShieldCheck },
      { href: '/admin/server-log', label: 'Log del servidor', icon: SquareTerminal },
    ],
  },
]

/** Pestañas fijas de la barra inferior en móvil; "Más" abre el panel con todo. */
export const ADMIN_TABS: Array<AdminNavItem & { groupId?: string }> = [
  ADMIN_HOME,
  { href: '/admin/deposits', label: 'Finanzas', icon: Wallet, groupId: 'finanzas', count: 'deposits' },
  { href: '/admin/tables', label: 'Mesas', icon: LayoutGrid, match: /^\/admin\/(tables|spectate)(\/|$)/ },
  { href: '/admin/support', label: 'Soporte', icon: LifeBuoy, count: 'support' },
]

export function isItemActive(item: AdminNavItem, pathname: string) {
  if (item.match) return item.match.test(pathname)
  return pathname === item.href || pathname.startsWith(`${item.href}/`)
}

export function findActive(pathname: string) {
  if (isItemActive(ADMIN_HOME, pathname)) return { group: undefined, item: ADMIN_HOME }
  for (const group of ADMIN_NAV) {
    const item = group.items.find((candidate) => isItemActive(candidate, pathname))
    if (item) return { group, item }
  }
  return { group: undefined, item: undefined }
}

export function isTabActive(tab: (typeof ADMIN_TABS)[number], pathname: string) {
  if (tab.groupId) return findActive(pathname).group?.id === tab.groupId
  return isItemActive(tab, pathname)
}

export type AdminCrumb = { label: string; href?: string }

/** Migas y destino de "volver" calculados desde la ruta. */
export function getBreadcrumbs(pathname: string): { crumbs: AdminCrumb[]; title: string; backHref?: string } {
  const { group, item } = findActive(pathname)
  if (!item || item === ADMIN_HOME) return { crumbs: [], title: 'Inicio' }
  const child = item.children?.find((candidate) => candidate.match.test(pathname))
  const crumbs: AdminCrumb[] = []
  if (group) crumbs.push({ label: group.label })
  if (child) {
    crumbs.push({ label: item.label, href: item.href }, { label: child.label })
    return { crumbs, title: child.label, backHref: item.href }
  }
  crumbs.push({ label: item.label })
  return { crumbs, title: item.label }
}

export function sumCounts(counts: AdminNavCounts, keys: Array<AdminNavCountKey | undefined>) {
  return keys.reduce((total, key) => total + (key ? counts[key] ?? 0 : 0), 0)
}
