"use client";

import { PlayingCard } from "@/components/landing/PlayingCard";
import { TEACHING_HANDS, cardId, type HandKind } from "@/components/landing/primeraHands";
import { Section } from "@/components/player/PlayerUI";

interface PlayerStats {
  games_played: number;
  games_won: number;
  current_streak: number;
  best_streak: number;
  primeras_count: number;
  chivos_count: number;
  segundas_count: number;
  total_won_cents: number;
  total_lost_cents: number;
  total_rake_paid_cents: number;
}

export function StatsDashboard({ stats }: { stats: PlayerStats }) {
  const winRate = stats.games_played > 0 ? Math.round((stats.games_won / stats.games_played) * 100) : 0;
  const totalSpecialPlays = stats.primeras_count + stats.chivos_count + stats.segundas_count;
  const handCounts: Record<Exclude<HandKind, "puntos">, number> = {
    segunda: stats.segundas_count,
    chivo: stats.chivos_count,
    primera: stats.primeras_count,
  };

  return (
    <div className="space-y-12">
      <section aria-label="Resumen">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-7 md:grid-cols-4">
          <Metric title="Partidas" value={stats.games_played} />
          <Metric title="Victorias" value={`${winRate}%`} sub={`${stats.games_won} victorias`} />
          <Metric title="Racha actual" value={stats.current_streak} sub={`Mejor: ${stats.best_streak}`} />
          <Metric title="Jugadas especiales" value={totalSpecialPlays} sub="Segundas, chivos y primeras" />
        </dl>
      </section>

      <Section id="stats-manos" title="Manos especiales" className="min-w-0">
        <p className="mt-3 text-base text-[#bdb7a6]">Cuántas veces las has cantado, de la más alta a la más baja.</p>
        <ul className="mt-2 divide-y divide-[#8b6b2e]/30">
          {TEACHING_HANDS.filter((hand) => hand.kind !== "puntos").map((hand) => (
            <li key={hand.kind} className="flex items-center gap-4 py-4">
              <span aria-hidden="true" className="flex shrink-0 pl-1">
                {hand.cards.map((card, index) => (
                  <span key={cardId(card)} className="-ml-4 w-9 first:ml-0" style={{ transform: `rotate(${(index - 1.5) * 7}deg)` }}>
                    <PlayingCard card={card} sizes="36px" decorative />
                  </span>
                ))}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-display text-[1.375rem] font-bold leading-tight text-text-premium">{hand.title}</span>
                <span className="block text-base leading-snug text-[#bdb7a6]">{hand.rule}</span>
              </span>
              <span className="shrink-0 font-mono text-[2rem] font-medium leading-none tabular-nums text-text-premium">
                {handCounts[hand.kind as Exclude<HandKind, "puntos">]}
              </span>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

function Metric({ title, value, sub }: { title: string; value: string | number; sub?: string }) {
  return (
    <div className="border-l border-[#8b6b2e]/50 pl-4">
      <dt className="text-base text-[#bdb7a6]">{title}</dt>
      <dd className="mt-1.5 font-mono text-[2.25rem] font-medium leading-none tabular-nums text-text-premium">{value}</dd>
      {sub && <dd className="mt-1.5 text-base text-[#d9d3bf]">{sub}</dd>}
    </div>
  );
}
