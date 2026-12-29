type DeviceRecord = { user_id: string; fingerprint: unknown };

// Los registros antiguos guardaban texto. Los objetos de registerDevice
// también incluyen una fecha de uso que cambia entre sesiones.
function deviceKey(value: unknown) {
  const hash = value && typeof value === "object" && "hash" in value ? value.hash : value;
  return typeof hash === "string" ? hash.trim() : "";
}

/** Señal para revisión manual. Dos registros de una cuenta no son dos titulares. */
export function sharedDeviceUsers(records: Iterable<DeviceRecord>) {
  const firstOwner = new Map<string, string>();
  const shared = new Set<string>();
  for (const { user_id, fingerprint } of records) {
    const key = deviceKey(fingerprint);
    if (!key || !user_id) continue;
    const owner = firstOwner.get(key);
    if (!owner) firstOwner.set(key, user_id);
    else if (owner !== user_id) {
      shared.add(owner);
      shared.add(user_id);
    }
  }
  return shared;
}
