export const ADMIN_PAGE_SIZE = 20;

// Los números también se validan al invocar directamente una acción del servidor.
export function adminPage(value: unknown): number {
  const text = typeof value === "number" ? String(value) : value;
  return typeof text === "string" && /^[1-9]\d{0,6}$/.test(text) ? Number(text) : 1;
}

// El extremo superior de range en PostgREST es inclusivo. La fila adicional
// permite ofrecer la página siguiente sin volver a calcular los agregados.
export function adminPageRange(page: number): [number, number] {
  const start = (adminPage(page) - 1) * ADMIN_PAGE_SIZE;
  return [start, start + ADMIN_PAGE_SIZE];
}
