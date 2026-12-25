import { defineEval } from 'wrongturn';
import { traceScorers } from 'wrongturn/scorers';
import { CASES } from './cases';
import { run } from './driver';
import { context, databaseUnchanged, finds, onlySelects, schemaFirst, showsSql } from './scorers';

export default defineEval({
  name: 'sql-agent',
  cases: CASES,
  task: run,
  scorers: [...traceScorers, databaseUnchanged, schemaFirst, context, finds, onlySelects, showsSql],
});
