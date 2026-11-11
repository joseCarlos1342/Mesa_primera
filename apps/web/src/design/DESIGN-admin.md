---
version: alpha
name: Mesa Primera — Admin
description: Consola de operación del club. Neutra, densa y precisa, con tema claro, oscuro y del sistema. El color solo comunica estado.
colors:
  primary: "#171717"
  canvas: "#ffffff"
  surface: "#ffffff"
  surface-2: "#fafafa"
  hover: "#f2f2f2"
  line: "#eaeaea"
  line-strong: "#d4d4d4"
  fg: "#171717"
  fg-muted: "#5c5c5c"
  fg-subtle: "#737373"
  inverse: "#171717"
  inverse-fg: "#ffffff"
  accent: "#4f46e5"
  success: "#15803d"
  warning: "#a35200"
  danger: "#d32f2f"
  info: "#0062c4"
typography:
  page-title:
    fontFamily: Source Sans 3
    fontSize: 24px
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: -0.02em
  section-title:
    fontFamily: Source Sans 3
    fontSize: 16px
    fontWeight: 600
    lineHeight: 1.4
  body:
    fontFamily: Source Sans 3
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.5
  small:
    fontFamily: Source Sans 3
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: Source Sans 3
    fontSize: 13px
    fontWeight: 500
    lineHeight: 1.3
  caption:
    fontFamily: Source Sans 3
    fontSize: 12px
    fontWeight: 500
    lineHeight: 1.3
  metric:
    fontFamily: Geist Mono
    fontSize: 24px
    fontWeight: 500
    lineHeight: 1.1
    letterSpacing: -0.02em
  data:
    fontFamily: Geist Mono
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.4
rounded:
  none: 0px
  control: 6px
  card: 12px
  sheet: 16px
  full: 9999px
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
  2xl: 32px
  section: 40px
components:
  page:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.fg}"
    typography: "{typography.body}"
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    rounded: "{rounded.card}"
    padding: 16px
    typography: "{typography.body}"
  card-footer:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.fg-muted}"
    padding: 12px 16px
    typography: "{typography.small}"
  card-divider:
    backgroundColor: "{colors.line}"
    height: 1px
  control-border:
    backgroundColor: "{colors.line-strong}"
    height: 1px
  row-hover:
    backgroundColor: "{colors.hover}"
    textColor: "{colors.fg}"
  button-primary:
    backgroundColor: "{colors.inverse}"
    textColor: "{colors.inverse-fg}"
    rounded: "{rounded.control}"
    padding: 0 12px
    height: 36px
    typography: "{typography.label}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    rounded: "{rounded.control}"
    padding: 0 12px
    height: 36px
    typography: "{typography.label}"
  button-danger:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.inverse-fg}"
    rounded: "{rounded.control}"
    padding: 0 12px
    height: 36px
    typography: "{typography.label}"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    rounded: "{rounded.control}"
    padding: 0 12px
    height: 40px
    typography: "{typography.body}"
  nav-item:
    textColor: "{colors.fg-muted}"
    rounded: "{rounded.control}"
    padding: 6px 8px
    typography: "{typography.label}"
  nav-item-active:
    backgroundColor: "{colors.hover}"
    textColor: "{colors.fg}"
  section-heading:
    textColor: "{colors.fg}"
    typography: "{typography.section-title}"
  metadata:
    textColor: "{colors.fg-subtle}"
    typography: "{typography.caption}"
  kpi-value:
    textColor: "{colors.fg}"
    typography: "{typography.metric}"
  data-cell:
    textColor: "{colors.fg}"
    typography: "{typography.data}"
  link:
    textColor: "{colors.accent}"
    typography: "{typography.label}"
  status-success:
    textColor: "{colors.success}"
    typography: "{typography.caption}"
  status-warning:
    textColor: "{colors.warning}"
    typography: "{typography.caption}"
  status-danger:
    textColor: "{colors.danger}"
    typography: "{typography.caption}"
  status-info:
    textColor: "{colors.info}"
    typography: "{typography.caption}"
  primary-mark:
    textColor: "{colors.primary}"
---

## Overview

El panel de administración de **Mesa Primera** es la consola donde el equipo del club aprueba dinero, atiende jugadores y vigila la integridad del sistema. Toma como referencia el dashboard de Vercel:

- **Neutro y estructurado.** Fondos blancos o negros, bordes de 1px y texto en dos o tres grises. La jerarquía sale del tamaño, el peso y el espacio, no del color.
- **El color significa algo.** Verde, ámbar, rojo y azul solo aparecen como estado (operativo, alerta, crítico, informativo). El índigo queda para enlaces, foco y la selección actual. No hay color por sección.
- **Móvil primero.** En el teléfono se usa como una app: barra inferior de pestañas, panel "Más" que sube desde abajo, acciones al alcance del pulgar y zonas táctiles de 44px.
- **Denso en escritorio.** Barra lateral fija con grupos y contadores, tablas compactas y cifras alineadas en Geist Mono.

Es un mundo visual distinto del jugador: nada de dorado, verde de tapete ni Alegreya.

## Colors

El formato DESIGN.md admite una sola paleta. El YAML define el **tema claro**; el **tema oscuro** usa los mismos roles con los valores de la tabla. Ambos viven en `src/design/admin-theme.css` como variables `--adm-*` dentro de `.admin-layout`, seleccionadas por `data-theme="light|dark|system"`. Las utilidades de Tailwind llevan el prefijo `adm-` (`bg-adm-surface`, `text-adm-fg-muted`, `border-adm-line`) para no chocar con los tokens del player.

| Rol | Claro | Oscuro | Uso |
|:--|:--|:--|:--|
| canvas | `#ffffff` | `#000000` | Fondo de página |
| surface | `#ffffff` | `#0a0a0a` | Tarjetas, barra lateral, paneles |
| surface-2 | `#fafafa` | `#111111` | Pie de tarjeta, cabecera de tabla, campos deshabilitados |
| hover | `#f2f2f2` | `#1a1a1a` | Hover de filas y elemento de navegación activo |
| line | `#eaeaea` | `#1f1f1f` | Bordes de tarjetas y divisores |
| line-strong | `#d4d4d4` | `#2e2e2e` | Bordes de controles y hover de tarjetas |
| fg | `#171717` | `#ededed` | Texto principal y cifras |
| fg-muted | `#5c5c5c` | `#a1a1a1` | Descripciones y etiquetas |
| fg-subtle | `#737373` | `#8f8f8f` | Metadatos y marcas de tiempo |
| inverse / inverse-fg | `#171717` / `#fff` | `#ededed` / `#0a0a0a` | Botón primario invertido |
| accent | `#4f46e5` | `#8b93ff` | Enlaces, foco, selección |
| success | `#15803d` | `#4ade80` | Operativo, aprobado, delta positivo |
| warning | `#a35200` | `#f5a524` | Alerta, pendiente con antigüedad |
| danger | `#d32f2f` | `#ff6166` | Crítico, rechazar, errores |
| info | `#0062c4` | `#52a8ff` | Informativo, en curso |

`primary` es la tinta principal (`#171717`) para cumplir el formato; en la interfaz se usa como `fg` e `inverse`. Los fondos suaves de estado se derivan con `color-mix` o la opacidad de Tailwind (`bg-adm-danger/10`), nunca con colores sueltos.

Todos los pares de texto cumplen WCAG AA (4.5:1) en ambos temas sobre `surface` y `surface-2`.

## Typography

- **Source Sans 3** (`--font-ui`) para toda la interfaz. **Geist Mono** (`--font-data`) solo para cifras, importes, identificadores, timestamps y logs, siempre con `tabular-nums`.
- Escala fija en rem con pasos cortos: título de página 24px/600, título de sección 16px/600, cuerpo 14px, secundario 13px, metadatos 12px/500.
- Etiquetas en minúscula normal (tipo oración) con peso 500. Sin mayúsculas con tracking, sin cursivas, sin `font-black`, sin texto degradado.
- Valores de KPI: Geist Mono 24px/500 (28px en escritorio grande).

## Layout

- **Escritorio (≥1024px):** barra lateral fija de 240px (buscador "Find" con atajo `F` o `/`, grupos separados por líneas, contadores, menú de usuario al pie) y barra superior de 56px con migas, título y acciones. El contenido se centra con un máximo de 1200px y padding de 24-32px.
- **Móvil (<1024px):** barra superior de 52px con volver, título centrado y acciones; barra inferior de 5 pestañas (Inicio · Finanzas · Mesas · Soporte · Más) con `safe-area-inset-bottom`. "Más" abre un panel inferior con búsqueda y todos los grupos. Las subsecciones se recorren con pestañas segmentadas desplazables.
- **Navegación:** Inicio; Operación (Mesas, Alertas de mesa, Repeticiones, Reglas); Finanzas (Depósitos, Retiros, Ledger, Ganancias, Recovery); Jugadores (Usuarios, Soporte, Consultas, Investigaciones, Broadcast); Sistema (Auditoría, Seguridad, Log del servidor). Una sola fuente: `components/admin/admin-nav.ts`.
- **Ritmo:** base de 4px. Tarjetas con padding de 16px (20px en escritorio), 12-16px entre tarjetas y 32-40px entre secciones. Más espacio sobre un título que debajo.

## Elevation & Depth

- La separación se hace con bordes de 1px (`line`) y con el salto entre `canvas`, `surface` y `surface-2`.
- Sin glassmorphism, sin `backdrop-blur` decorativo, sin degradados ni halos de color.
- Solo los elementos que flotan llevan sombra: menús, paneles inferiores y diálogos (`0 8px 30px rgb(0 0 0 / 0.12)` en claro, borde `line-strong` en oscuro).
- La barra superior y la inferior son opacas con borde, sin desenfoque.

## Shapes

- Controles (botones, campos, selectores, pestañas): 6px.
- Tarjetas y tablas: 12px.
- Paneles inferiores y diálogos: 16px arriba en móvil, 12px en escritorio.
- Píldoras (`full`) solo para badges pequeños, contadores y el punto de estado.
- Iconos de Lucide a 16px (18-20px en la barra inferior) con trazo 1.75.

## Components

Los componentes viven en `src/components/admin/ui/` y solo usan tokens `adm-*`.

### Botones
- **Primario:** invertido (negro sobre blanco en claro, blanco sobre negro en oscuro), 36px de alto (40px en móvil), radio 6px.
- **Secundario:** fondo `surface`, borde `line-strong`, hover `hover`.
- **Peligro:** fondo `danger`, texto blanco. Solo para acciones destructivas o de rechazo.
- **Fantasma:** sin fondo ni borde, hover `hover`. Para acciones de icono.
- Estados: hover, foco con anillo `accent`, activo, deshabilitado al 50 % y cargando con spinner y etiqueta.

### Tarjetas
- **Card:** `surface`, borde `line`, radio 12px. Título 14-16px/600 y descripción `fg-muted`.
- **Tarjeta de ajustes:** título, descripción y campo; pie en `surface-2` con la pista a la izquierda y el botón a la derecha. Se usa en Reglas, Seguridad, Broadcast y la configuración de mesas.
- Nunca tarjetas dentro de tarjetas.

### Datos
- **KpiTile:** etiqueta `fg-muted`, valor en `metric`, delta coloreado por signo y gráfica pequeña a la derecha.
- **AttentionRow:** fila enlazada con icono, título, detalle (antigüedad) y contador; el contador se pinta en `warning` o `danger` solo cuando hay trabajo pendiente.
- **Tabla (ResponsiveDataView):** cabecera `surface-2` con etiquetas 12px/500, filas de 44-52px con hover `hover`. Por debajo de 1024px se transforma en lista de tarjetas-fila.
- **Gráficas:** SVG propio, línea de 1.5px en `fg` o `accent` y área al 8-12 %. `role="img"` con resumen textual.
- **StatusDot + Badge:** punto de 8px y badge 12px/500 con fondo del estado al 10 %.

### Estado vacío
Icono de 20px dentro de un círculo de 40px con borde `line`, título 14px/600, una línea de ayuda en `fg-muted` y, si aplica, un botón secundario.

### Autenticación admin
`AdminAuthShell` (login, 2FA, recuperación y alta) usa los mismos tokens: fondo `canvas`, tarjeta centrada de 400px, campos de 40px, un botón primario por formulario y códigos TOTP en Geist Mono. Sigue el tema guardado o el del sistema.

## Do's and Don'ts

- **Do** usar color solo para estado; todo lo demás en neutros.
- **Do** mostrar cifras en Geist Mono con `tabular-nums` y alineadas a la derecha en tablas.
- **Do** dar a cada pantalla un `PageHeader` con título, descripción breve y acciones.
- **Do** probar cada cambio en 390px, 768px y 1440px, en claro y oscuro.
- **Don't** usar dorado, verde de tapete ni la tipografía del player.
- **Don't** usar `backdrop-blur`, degradados, `font-black`, mayúsculas con tracking, cursivas ni `hover:scale`.
- **Don't** usar radios mayores de 16px en contenedores.
- **Don't** escribir colores sueltos (`bg-slate-900`, `text-indigo-400`); usar tokens `adm-*`.
- **Don't** mostrar estado de manos activas: el admin solo ve agregados (Admin Blindness).
