# Rendimiento del resumen de repeticiones

**Medición local del 29 de diciembre de 2026 (UTC).** Se mantiene la consulta directa. El percentil 95 de PostgreSQL fue de 139,83 ms en el ensayo con solicitudes de recarga y retiro. El objetivo de 300 ms se aplica a la acción completa. Falta medir la latencia de red, autorización, transporte y renderizado en el entorno comercial antes de dar por cumplido ese objetivo.

## Cómo repetir el ensayo

Usar la [copia local de solo esquema](../testing/TESTING.md) y la versión que le corresponde. El ensayo rechaza combinar la carga sintética con `--data`. Requiere PostgreSQL local con espacio para el clúster, los índices y los archivos temporales.

```sh
python3 -B supabase/rehearsal/rehearse.py \
  --schema "$MESA_SCHEMA" --after "$MESA_REMOTE_VERSION" --restore-drill --benchmark
```

La [carga de prueba](../../supabase/rehearsal/benchmark.sql) crea 2.000 jugadores y 25.000 partidas cerradas de siete plazas. Cada jugador recibe una recarga de 26.000.000 de centavos y solicita un retiro de 1.000.000 de centavos. La RPC administrativa procesa las 4.000 solicitudes y registra cada decisión. Las RPC de juego ejecutan 175.000 apuestas, 25.000 premios y 25.000 comisiones. La prueba repite el último premio de cada lote de 500 partidas y comprueba el desglose de cada mano y las referencias de los 229.000 asientos iniciales.

A continuación, 500 jugadores envían fichas desde su billetera y otros 500 desde la mesa. Cada uno reintenta su envío con la misma referencia. El ensayo coteja las 1.000 órdenes con sus recibos y sus 2.000 asientos. Recorre los 231.000 movimientos en orden por cuenta y comprueba que el saldo inicial de cada uno coincide con el cierre anterior, que el importe explica el cambio y que cada billetera concilia con el libro mayor.

Los 50 reintentos de premio y los 1.000 de transferencia conservaron el saldo conjunto de 49.925.000.000 centavos. El resumen devolvió 75.000.000 centavos en comisiones. Las cuentas y los movimientos son sintéticos.

## Medición SQL

El proceso reinicia su propio clúster temporal para vaciar la memoria compartida de PostgreSQL. El sistema operativo puede conservar páginas. Ejecuta la función con el rol `authenticated` y un administrador sintético con AAL2. Hace una lectura inicial y 30 lecturas en caliente. El percentil 95 corresponde al puesto 29 en orden ascendente.

| Medida | Resultado |
|---|---:|
| Tamaño de `game_replays` con índices | 17.317.888 bytes |
| Tamaño de `ledger` con índices | 173.834.240 bytes |
| `work_mem` | 4 MB |
| Primera lectura | 137,332 ms |
| Mediana en caliente | 123,199 ms |
| Percentil 95 en caliente | 139,834 ms |

Extracto de `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM public.get_admin_replays_summary()`. El ensayo imprime los dos planes completos.

```text
Primera lectura
Function Scan on get_admin_replays_summary (actual time=137.298..137.299 rows=1 loops=1)
  Buffers: shared hit=1334 read=10279 dirtied=262, temp read=3568 written=3573
Planning Time: 0.082 ms
Execution Time: 137.332 ms

Percentil 95 en caliente
Function Scan on get_admin_replays_summary (actual time=139.803..139.804 rows=1 loops=1)
  Buffers: shared hit=11633 read=0, temp read=3568 written=3573
Planning Time: 0.067 ms
Execution Time: 139.834 ms
```

En un ensayo anterior con el mismo número de partidas, el plan interno mostró que el recuento de participantes distintos ordenó 175.000 filas con `external merge` y usó 17.504 kB de espacio temporal. La primera medición exploratoria dio 128,136 ms de p95. La carga del equipo durante las pruebas de navegador varió entre ensayos. Los tiempos locales sirven para contrastar cambios en condiciones comparables.

La conciliación financiera completa tardó entre 887 y 1.008 ms en cinco mediciones, con una mediana de 949 ms. El resumen del panel y la auditoría del motor coincidieron. En el ensayo del 28 de diciembre con 229.000 asientos, el resumen de repeticiones había alcanzado 184,68 ms de p95. Las diferencias de carga entre ejecuciones impiden atribuir la variación a un cambio de código.

El motor ejecutó seis análisis de integridad de entre 441 y 502 ms. El reparto repetido hace que 2.000 parejas compartan aproximadamente seis de cada siete partidas. La mitad también tiene transferencias. Se crearon 1.000 avisos y 1.000 alertas críticas con un registro de auditoría por pareja. Los análisis siguientes no duplicaron las alertas. Se comprobó que las billeteras, las solicitudes, las transferencias y el número de movimientos quedaron intactos. Esta distribución comprueba la clasificación de señales. El coste puede aumentar con más parejas distintas.

## Cuándo revisar

Si la acción supera los 300 ms de p95, separar primero el coste de SQL del resto de la petición. Si domina el recuento de participantes, comparar una tabla normalizada o agregados incrementales con el mismo ensayo y una regresión funcional. Un índice GIN sobre el JSON de jugadores no evita expandir el conjunto completo.
