export function isClientExcluded(configuredClients: unknown, clientName?: string): boolean {
  if (!Array.isArray(configuredClients) || !clientName) return false;
  const normalized = clientName.trim().toLowerCase();
  return configuredClients.some(
    (configured) => typeof configured === 'string'
      && configured.trim().toLowerCase() === normalized,
  );
}
