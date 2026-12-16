import { getRulebook } from "@/app/actions/admin-settings";
import { RulesEditor } from "@/components/admin/RulesEditor";
import { Card, CardBody, CardHeader } from "@/components/admin/ui/card";
import { PageHeader } from "@/components/admin/ui/page-header";

const MARKDOWN_HELP: Array<[string, string]> = [
  ["# Título", "Título principal"],
  ["## Subtítulo", "Sección"],
  ["**texto**", "Negrita"],
  ["- elemento", "Lista con viñetas"],
  ["1. elemento", "Lista numerada"],
];

export default async function AdminRulesPage() {
  const initialRules = await getRulebook().catch(() => null);
  if (initialRules === null) {
    return (
      <Card>
        <CardBody>
          <p role="alert">No se pudo leer el reglamento. El editor queda bloqueado para conservar el texto actual.</p>
          <a className="underline" href="/admin/rules">Volver a cargar</a>
        </CardBody>
      </Card>
    );
  }

  return (
    <div>
      <PageHeader
        title="Reglas del local"
        description="Anexo operativo que ven los jugadores. No cambia las reglas técnicas del juego ni el rake que calcula el motor."
      />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="min-w-0 xl:col-span-2">
          <RulesEditor initialContent={initialRules} />
        </div>
        <Card className="h-fit">
          <CardHeader title="Formato Markdown" description="Estructura avisos, horarios y normas del local." />
          <CardBody>
            <dl className="divide-y divide-adm-line rounded-[6px] border border-adm-line">
              {MARKDOWN_HELP.map(([syntax, meaning]) => (
                <div key={syntax} className="flex items-center justify-between gap-3 px-3 py-2">
                  <dt className="font-mono text-[12px] text-adm-fg">{syntax}</dt>
                  <dd className="text-[12px] text-adm-fg-muted">{meaning}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-3 text-[12px] text-adm-fg-muted">Cada cambio queda en el registro de auditoría.</p>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
