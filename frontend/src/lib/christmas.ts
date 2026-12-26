/** Last moment of the Christmas extras (music, Santa hats): the end of Jan 2, 2027, visitor's time. */
const CHRISTMAS_END = new Date(2027, 0, 3);

export function isChristmas(now = new Date()): boolean {
  return now < CHRISTMAS_END;
}

export function msUntilChristmasEnds(now = new Date()): number {
  return Math.max(0, CHRISTMAS_END.getTime() - now.getTime());
}
