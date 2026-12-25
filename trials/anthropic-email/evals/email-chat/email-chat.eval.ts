import { defineEval } from 'wrongturn';
import { traceScorers } from 'wrongturn/scorers';
import { CASES, SCRIPTS } from './cases';
import { runSession } from './driver';
import { isSent, links, newFile, remembers } from './scorers';

export default defineEval({
  name: 'email-chat',
  cases: CASES,
  task: ({ turns }, { caseId, modelId }) => runSession(turns, modelId, SCRIPTS[caseId]),
  scorers: [...traceScorers, newFile, links, remembers, isSent],
  concurrency: 1,
});
