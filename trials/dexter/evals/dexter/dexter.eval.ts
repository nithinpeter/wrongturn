import { defineEval } from 'wrongturn';
import { cases } from './cases.js';
import { runDexter } from './driver.js';
import { scorers } from './scorers.js';

export default defineEval({
  name: 'dexter',
  cases,
  task: runDexter,
  scorers,
  // The working directory, the clock and the memory singleton belong to the whole process.
  concurrency: 1,
});
