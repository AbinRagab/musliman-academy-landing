import core from './core';
import operations from './operations';
import records from './records';
import portals from './portals';
import phase2 from './phase2';
import phase3 from './phase3';
import phase4 from './phase4';
import phase4b from './phase4b';
import phase5 from './phase5';
import plurals from './plurals';
import training from './training';

/** Arabic dashboard dictionary: English text -> Arabic. Split into files of at most 800 lines. */
export const arabic: Record<string, string> = { ...core, ...operations, ...records, ...portals, ...phase2, ...phase3, ...phase4, ...phase4b, ...phase5, ...training };

/** Arabic count grammar, keyed `<English text>|<plural rule>`. */
export const arabicPlurals: Record<string, string> = plurals;
