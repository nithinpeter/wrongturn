/** Where in a conversation a rule broke. */
import type { PathStop } from 'wrongturn/spans';

export interface Turn {
  call: PathStop;
  /** What should have come before it. */
  missed?: { what: string; note: string };
}

/**
 * The call that a reason speaks of. Our own rules write the reasons, in `rules.ts`
 * and `scorers.ts` of the library, and name the tool or the step. It has to be
 * there in the trace as well. A judge names none, and then nothing is marked.
 */
export function turnIn(reason: string, calls: PathStop[]): Turn | undefined {
  const found = (call: PathStop | undefined, missed?: Turn['missed']) => call && { call, ...(missed && { missed }) };
  const named = (name: string) => calls.filter((call) => call.name === name);

  const inStep = /^Called (.+?) in step (\d+), (.*)$/s.exec(reason);
  if (inStep) {
    const [, name, step, why] = inStep as unknown as [string, string, string, string];
    const never = /^and never (.+)\.$/.exec(why) ?? /^and (.+) had not worked before\.$/.exec(why);
    const late = /^and (.+) only in step (\d+)\.$/.exec(why);
    const asks = /^(?:before the user could answer|and had not asked the user)/.test(why);
    return found(named(name!).find((call) => call.step === Number(step)),
      never ? { what: never[1]!, note: 'should have come first' }
      : late ? { what: late[1]!, note: `came only in step ${late[2]}` }
      : asks ? { what: 'ask the user', note: 'should have come first' }
      : undefined);
  }
  const over = /^(.+?) (\d+) times, budget (\d+)(?:;|$)/.exec(reason);
  if (over) return found(named(over[1]!)[Number(over[3])]);
  const steps = /^\d+ model round-trips, budget (\d+)\.$/.exec(reason);
  if (steps) return found(calls.find(({ step }) => step > Number(steps[1])));
  const failed = /^\d+ failed call\(s\), first (.+?): /s.exec(reason);
  if (failed) return found(named(failed[1]!).find(({ error }) => error !== undefined));
  // With one value of several calls it does not say which, and a guess could point at the wrong one.
  const sent = /^Called (.+?) with(?:out)? .* It must be /s.exec(reason);
  if (sent) return named(sent[1]!).length === 1 ? found(named(sent[1]!)[0]) : undefined;
  const forbidden = /^Called (.+)\.$/s.exec(reason)?.[1]?.split(', ');
  return forbidden && found(calls.find(({ name }) => forbidden.includes(name)));
}
