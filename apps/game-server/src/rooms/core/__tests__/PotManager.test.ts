import { describe, it, expect } from 'vitest';
import { mainDepartureRequiresReview, calculateSidePots, planPotAwards, type SidePotPlayer } from '../PotManager';

const p = (id: string, totalMainBet: number): SidePotPlayer => ({ id, totalMainBet });
const folded = (id: string, totalMainBet: number): SidePotPlayer => ({ id, totalMainBet, eligible: false });

describe('custodia de los aportes antes de la liquidación', () => {
  const table = {
    state: {phase:'SHOWDOWN',pot:1000,piquePot:0},
    handAwardsPublished:false, closingAwardsInFlight:false, apuesta4DismissBlocked:false,
    pendingShowdownData:{persisted:true},
  };
  const seat = {id:'p1',supabaseUserId:'u1',totalMainBet:0,isWaiting:false};

  it('durante la apertura solo retiene la identidad que está escribiendo', () => {
    const opening = {...table,state:{...table.state,phase:'LOBBY',pot:0},openingBetInFlightUserId:'u1'};
    expect(mainDepartureRequiresReview(opening,seat)).toBe(true);
    expect(mainDepartureRequiresReview(opening,{...seat,supabaseUserId:'u2'})).toBe(false);
  });

  it('conserva al jugador del pique integrado hasta publicar los premios', () => {
    expect(mainDepartureRequiresReview(table,seat)).toBe(true);
    expect(mainDepartureRequiresReview(table,{...seat,isWaiting:true})).toBe(false);
    expect(mainDepartureRequiresReview({...table,handAwardsPublished:true},seat)).toBe(false);
    expect(mainDepartureRequiresReview({...table,pendingShowdownData:null},seat)).toBe(false);
  });

  it('agrupa niveles repetidos y conserva el importe de los retirados sin premiarlos', () => {
    const pots = calculateSidePots([p('a',0), p('b',301), folded('c',301), p('d',100)]);
    expect(pots).toEqual([
      {amount:300, eligiblePlayerIds:['d','b']},
      {amount:402, eligiblePlayerIds:['b']},
    ]);
    expect(planPotAwards(402,[])).toBeNull();
  });
});

describe('ID-24 plan de premios por pozo', () => {
  it.each([
    [101, 1, 100], [1999, 1899, 100], [2000, 1900, 100], [2001, 1801, 200],
    [4000, 3800, 200], [4001, 3701, 300],
    [2_147_483_647, 2_040_109_447, 107_374_200],
  ])('bruto %i: un neto de %i y comisión de %i', (amount, payout, rake) => {
    expect(planPotAwards(amount, ['a'])).toEqual([{ winnerId: 'a', potAmount: amount, payout, rake }]);
  });

  it.each([0, 99, 100, 2_147_483_648])('bruto %i no produce una orden para un único ganador', amount => {
    expect(planPotAwards(amount, ['a'])).toBeNull();
  });

  // Regla del dueño del producto: la comisión se cobra sobre lo ganado, no sobre lo apostado.
  it.each([
    [400, 100, 300, 100], [400_000, 100_000, 385_000, 15_000],
    [400_000, 400_000, 400_000, 0],
    [2_000_100, 0, 1_900_000, 100_100], [101, 1, 1, 100],
  ])('bruto %i con %i aportados por el ganador: neto %i y comisión %i', (amount, staked, payout, rake) => {
    expect(planPotAwards(amount, ['a'], ['a'], staked)).toEqual([{ winnerId: 'a', potAmount: amount, payout, rake }]);
  });

  it.each([-1, 1.5])('un aporte no verificable (%s) no genera orden', staked => {
    expect(planPotAwards(100_000, ['a'], ['a'], staked)).toBeNull();
  });

  it('un aporte mayor que el pozo se rechaza en vez de recortarse', () => {
    expect(planPotAwards(500_000, ['a'], ['a'], 600_000)).toBeNull();
  });

  it('resta lo aportado por todos los ganadores antes de repartir', () => {
    expect(planPotAwards(400_000, ['a', 'b'], ['b', 'a'], 200_000)).toEqual([
      { winnerId: 'b', potAmount: 400_000, payout: 195_000, rake: 5000 },
      { winnerId: 'a', potAmount: 400_000, payout: 195_000, rake: 5000 },
    ]);
  });

  it.each([2, 3, 4, 5, 6, 7])('divide el neto y la comisión una vez con %i ganadores', n => {
    const seats = Array.from({ length: n }, (_, i) => `p${i}`);
    const awards = planPotAwards(2001, [...seats].reverse(), ['retirado', ...seats]);
    expect(awards?.map(award => award.winnerId)).toEqual(seats);
    for (const [key, total] of [['payout', 1801], ['rake', 200]] as const) {
      const amounts = awards!.map(award => award[key]);
      expect(amounts.reduce((sum, amount) => sum + amount, 0)).toBe(total);
      const residue = total % n;
      expect(amounts.slice(0, residue)).toEqual(Array<number>(residue).fill(Math.ceil(total / n)));
      expect(amounts.slice(residue)).toEqual(Array<number>(n - residue).fill(Math.floor(total / n)));
    }
  });

  it('no usa el orden de llegada si no se conoce el asiento de un empatado', () => {
    expect(planPotAwards(2001, ['a', 'b'], ['b', 'c'])).toBeNull();
    expect(planPotAwards(2001, ['a', 'b'], ['b', 'b'])).toBeNull();
  });
});

describe('PotManager — calculateSidePots', () => {
  it('apuestas iguales producen un único pot con todos los elegibles', () => {
    const pots = calculateSidePots([p('a', 100), p('b', 100), p('c', 100)]);
    expect(pots).toEqual([
      { amount: 300, eligiblePlayerIds: ['a', 'b', 'c'] },
    ]);
  });

  it('un all-in asimétrico genera main pot + side pot', () => {
    // a all-in con 50, b y c apostaron 100
    const pots = calculateSidePots([p('a', 50), p('b', 100), p('c', 100)]);
    expect(pots).toEqual([
      { amount: 150, eligiblePlayerIds: ['a', 'b', 'c'] },
      { amount: 100, eligiblePlayerIds: ['b', 'c'] },
    ]);
  });

  it('incluye contribuciones de jugadores retirados pero no los hace elegibles', () => {
    expect(calculateSidePots([folded('folded', 100), p('active', 100)])).toEqual([
      { amount: 200, eligiblePlayerIds: ['active'] },
    ]);
  });

  it('tres niveles distintos generan tres side pots', () => {
    const pots = calculateSidePots([p('a', 30), p('b', 70), p('c', 100)]);
    // nivel 30: 30*3=90 elegibles a,b,c
    // nivel 70: (70-30)*2=80 elegibles b,c
    // nivel 100: (100-70)*1=30 elegibles c
    expect(pots).toEqual([
      { amount: 90, eligiblePlayerIds: ['a', 'b', 'c'] },
      { amount: 80, eligiblePlayerIds: ['b', 'c'] },
      { amount: 30, eligiblePlayerIds: ['c'] },
    ]);
  });

  it('heads-up con apuestas iguales: un solo pot', () => {
    expect(calculateSidePots([p('a', 200), p('b', 200)])).toEqual([
      { amount: 400, eligiblePlayerIds: ['a', 'b'] },
    ]);
  });

  it('heads-up con apuestas distintas: solo main pot al nivel menor', () => {
    expect(calculateSidePots([p('a', 50), p('b', 200)])).toEqual([
      { amount: 100, eligiblePlayerIds: ['a', 'b'] },
      { amount: 150, eligiblePlayerIds: ['b'] },
    ]);
  });

  it('jugadores con bet 0 no generan pots vacíos', () => {
    const pots = calculateSidePots([p('a', 0), p('b', 0), p('c', 100)]);
    // nivel 0: amount 0 → omitido
    // nivel 100: 100*1 = 100 elegibles c
    expect(pots).toEqual([
      { amount: 100, eligiblePlayerIds: ['c'] },
    ]);
  });

  it('todos con bet 0 retornan array vacío', () => {
    expect(calculateSidePots([p('a', 0), p('b', 0)])).toEqual([]);
  });

  it('array vacío retorna []', () => {
    expect(calculateSidePots([])).toEqual([]);
  });

  it('no muta el array de entrada', () => {
    const players: SidePotPlayer[] = [p('a', 100), p('b', 50)];
    const snapshot = JSON.stringify(players);
    calculateSidePots(players);
    expect(JSON.stringify(players)).toBe(snapshot);
  });

  it('preserva el id correctamente al ordenar', () => {
    // Entrada en orden distinto al de bets
    const pots = calculateSidePots([p('hi', 100), p('lo', 50), p('mid', 75)]);
    expect(pots).toEqual([
      { amount: 150, eligiblePlayerIds: ['lo', 'mid', 'hi'] },
      { amount: 50, eligiblePlayerIds: ['mid', 'hi'] },
      { amount: 25, eligiblePlayerIds: ['hi'] },
    ]);
  });

  it('suma de side pots equivale a la suma total de bets', () => {
    const players = [p('a', 30), p('b', 70), p('c', 100), p('d', 100)];
    const totalBets = players.reduce((acc, q) => acc + q.totalMainBet, 0);
    const totalPots = calculateSidePots(players).reduce((acc, sp) => acc + sp.amount, 0);
    expect(totalPots).toBe(totalBets);
  });

  it.each([
    { count: 2, bets: [300, 300], amounts: [600], eligible: [['1', '2']] },
    { count: 3, bets: [100, 300, 300], amounts: [300, 400], eligible: [['1', '2', '3'], ['2', '3']] },
    { count: 4, bets: [100, 100, 300, 300], amounts: [400, 400], eligible: [['1', '2', '3', '4'], ['3', '4']] },
    { count: 5, bets: [100, 100, 200, 300, 300], amounts: [500, 300, 200],
      eligible: [['1', '2', '3', '4', '5'], ['3', '4', '5'], ['4', '5']] },
    { count: 6, bets: [100, 100, 200, 200, 300, 300], amounts: [600, 400, 200],
      eligible: [['1', '2', '3', '4', '5', '6'], ['3', '4', '5', '6'], ['5', '6']] },
    { count: 7, bets: [100, 100, 200, 200, 300, 300, 300], amounts: [700, 500, 300],
      eligible: [['1', '2', '3', '4', '5', '6'], ['3', '4', '5', '6'], ['5', '6']] },
  ])('ID-22 con $count: bruto por nivel y elegibilidad aunque cambie el orden de entrada', ({ bets, amounts, eligible }) => {
    const contributors = bets.map((amount, i) => i === 6 ? folded(String(i + 1), amount) : p(String(i + 1), amount));
    const pots = calculateSidePots(contributors.reverse());
    expect(pots.map(pot => pot.amount)).toEqual(amounts);
    expect(pots.map(pot => [...pot.eligiblePlayerIds].sort())).toEqual(eligible);
    expect(pots.reduce((total, pot) => total + pot.amount, 0)).toBe(bets.reduce((total, amount) => total + amount, 0));
  });
});
