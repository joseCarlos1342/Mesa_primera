# Seguridad y prevención del fraude

La [seguridad administrativa](../admin/ADMIN_SECURITY.md) define el segundo factor, la privacidad y el acceso a datos. Las [investigaciones del panel](../admin/ADMIN.md#11-investigaciones-internas) permiten revisar señales históricas sin acceder a las cartas de una mano activa.

## Estado al 28 de diciembre de 2026

- **Comercial en pruebas locales.** Detección de alta coincidencia, cambios de cuenta en un navegador de confianza y ganancias en una dirección. Las transferencias directas y dos envíos del mismo importe por una tercera cuenta pueden elevar la prioridad. El [análisis de partidas cerradas](mejoras_anti_colusion.md#12-revisión-de-partidas-cerradas) describe los umbrales, la deduplicación y el aviso crítico para revisión.
- **Pruebas con cuentas sintéticas.** El panel diferencia la coincidencia en mesas llenas de una señal adicional por dispositivo. Con segundo factor se puede [clasificar un aviso y vincularlo a una investigación](../admin/README.md#cómo-buscar-un-aviso-del-motor). El resumen de 30 días separa los cierres sin indicios de aquellos con información insuficiente. Se ensayaron también los [límites de acceso y transferencias](mejoras_anti_colusion.md#14-límites-de-acceso-y-transferencias) por IP, teléfono, titular y emisor.
- **Antes de publicar.** Verificar las migraciones y la entrega de avisos en la instalación comercial. Calibrar los umbrales de coincidencia y los límites en redes compartidas a partir de revisiones reales. Toda sanción requiere revisión.
- **Propuestas.** Vista unificada de fraude, cadenas con más de un intermediario, validación de indicios en partidas cerradas y criterios para medidas reversibles.

El [plan de mejoras](mejoras_anti_colusion.md#4-plan-de-ejecución-priorizado) detalla las propuestas. Registrar cada entrega con su prueba, edición y referencia al cambio integrado. Consultar los [criterios del piloto](../README.md#beta-1) por separado.
