import { it, expect } from 'vitest';
import { algorithmHistory, listeningTargets } from './listening-targets';
import { createFrom, BUILT_IN_ID, BUILT_IN_ALGORITHM } from './algorithms';

it('routes each imported source independently, leaving jPlay history intact',()=>{
  const rows=[{origin:'import:spotify'},{origin:'import:youtube-music'},{origin:'local'}];
  const cfg={algorithms:[createFrom(BUILT_IN_ALGORITHM,'Other','alt')],
    listening_targets:{spotify:['alt'],youtube:[BUILT_IN_ID]}};
  expect(algorithmHistory(rows,{})).toEqual(rows);
  expect(algorithmHistory(rows,cfg)).toEqual(rows.slice(1));
  expect(algorithmHistory(rows,{...cfg,active_algorithm:'alt'})).toEqual([rows[0],rows[2]]);
  expect(algorithmHistory(rows,{listening_targets:{spotify:[],youtube:[]}})).toEqual([rows[2]]);
  expect(listeningTargets({spotify:['alt','alt',{},'a:b'],secret:'no'})).toEqual({spotify:['alt']});
});
