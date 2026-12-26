/** Compte les échecs par clé (IP) sur une fenêtre glissante ; au-delà de `max`, la clé est bloquée. */
export const createFailureLimiter = (opts: { max: number; windowMs: number; now?: () => number }) => {
  const now = opts.now ?? Date.now
  const failures = new Map<string, number[]>()

  const recent = (key: string): number[] => {
    const since = now() - opts.windowMs
    const kept = (failures.get(key) ?? []).filter((at) => at > since)
    if (kept.length) failures.set(key, kept)
    else failures.delete(key)
    return kept
  }

  return {
    blocked: (key: string): boolean => recent(key).length >= opts.max,
    fail(key: string): void {
      failures.set(key, [...recent(key), now()])
    },
  }
}

/**
 * Adresse du client : nginx ajoute en dernier l'adresse du saut précédent (Tailscale Funnel/serve),
 * qui a lui-même ajouté celle du client. L'avant-dernier élément de X-Forwarded-For est donc la
 * première valeur que le client ne peut pas forger ; les éléments plus à gauche viennent de lui.
 */
export const clientIp = (request: Request): string => {
  const hops = (request.headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean)
  return (hops.length >= 2 ? hops.at(-2) : hops[0]) ?? 'local'
}
