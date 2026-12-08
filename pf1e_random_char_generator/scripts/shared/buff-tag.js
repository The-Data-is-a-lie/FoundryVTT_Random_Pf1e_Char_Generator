/**
 * The (TAG) on a buff meant for OTHER creatures.
 *
 * The Multi-Buff Distributor and Aura Distributor macros hand a buff to allies by finding inactive
 * Temporary buffs named `<Buff Name> (TAG)` on the giver. TAG is uppercase letters only and says who
 * the buff comes from: the first five letters of the character's name, stopping at the first
 * non-letter, or UNAMED when the name has none.
 *
 * One function because two stages name such buffs (the sphere aura buffs and the blank sheet's
 * example team buff) and a tag spelled two ways is two different givers to the macro.
 */
export function deriveBuffTag(name) {
  const match = String(name || '').match(/[A-Za-z]{1,5}/);
  return match ? match[0].toUpperCase() : 'UNAMED';
}
