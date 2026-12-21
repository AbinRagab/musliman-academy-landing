// Mirrors public.account_change_reason_is_meaningful() (migration 20261221100000): the
// database is the authority; this only lets the dashboard explain the rule before saving.
export const ACCOUNT_REASON_MIN_LENGTH = 10;

export function isMeaningfulAccountReason(reason: string | null | undefined) {
  const value = (reason ?? '').trim();
  const characters = [...value];
  const letters = value.match(/\p{L}/gu)?.length ?? 0;
  const distinct = new Set(characters.filter((character) => !/\s/u.test(character)).map((character) => character.toLowerCase())).size;
  return characters.length >= ACCOUNT_REASON_MIN_LENGTH && letters >= 3 && distinct >= 4;
}
