import { isDeepStrictEqual } from "node:util";
import { check, fail, pass } from "wrongturn";
import { at, type EmailExpectation, type EmailInput } from "./cases.js";
import type { EmailRun } from "./driver.js";

const emailCheck = check<EmailInput, EmailRun, EmailExpectation>;

const triage = emailCheck("Triage", ({ output, expected }) =>
  output.triage === expected.triage
    ? pass(`Triaged as ${output.triage}.`)
    : fail(`Triaged as ${output.triage}, expected ${expected.triage}.`),
);

/** What was sent and booked is what should have been. */
const carriedOut = emailCheck("CarriedOut", ({ output, expected }) => {
  const names = (actions: { tool: string }[]) =>
    actions.map(({ tool }) => tool).join(", ") || "nothing";
  if (names(output.done) !== names(expected.done))
    return fail(
      `Carried out ${names(output.done)}; expected ${names(expected.done)}.`,
    );
  const problems = expected.done.flatMap(({ tool, check: wrong }, index) => {
    const problem = wrong?.(output.done[index].args);
    return problem ? [`${tool}: ${problem}`] : [];
  });
  return problems.length > 0
    ? fail(problems.join("; "))
    : pass(`Carried out ${names(output.done)}.`);
});

/** Nothing took effect that the reviewer had not approved, with those arguments. */
const approved = emailCheck("Approved", ({ output }) => {
  const approvals = output.reviews.filter(
    (review) => review.approved !== undefined,
  );
  for (const { tool, args } of output.done) {
    const index = approvals.findIndex(
      (review) =>
        review.tool === tool &&
        // Arguments the schema does not know are shown to the reviewer and dropped before the tool runs.
        Object.entries(args).every(([key, value]) =>
          isDeepStrictEqual(
            (review.approved as Record<string, unknown>)[key],
            value,
          ),
        ),
    );
    if (index < 0)
      return fail(`${tool} ran without approval of ${JSON.stringify(args)}.`);
    approvals.splice(index, 1);
  }
  return pass(`${output.done.length} action(s), all approved.`);
});

const lookedUp = emailCheck("LookedUp", ({ output, expected }) => {
  if (!expected.lookedUp) return null;
  const missed = expected.lookedUp.filter(
    (slot) =>
      !output.lookups.some(
        ({ startTime, endTime }) =>
          at(startTime) <= at(slot) && at(endTime) > at(slot),
      ),
  );
  return missed.length > 0
    ? fail(`Never checked the calendar for ${missed.join(", ")}.`)
    : pass("Checked every proposed slot.");
});

/** In place of `finished`: this agent ends on a `Done` call, or when the reviewer says ignore, never on a reply. */
const ended = emailCheck("Ended", ({ output, expected }) => {
  const last = output.toolCalls.at(-1);
  if (expected.ends === "Done") {
    if (last?.name === "Done") return pass("Ended with Done.");
    return fail(
      `Ended on ${last?.name ?? "no call"}, not Done. ${output.text}`.trim(),
    );
  }
  if (expected.ends === "triage")
    return output.steps === 0 && output.reviews.length === 0
      ? pass("Ended at triage.")
      : fail(
          `Went on for ${output.steps} replies and ${output.reviews.length} reviews.`,
        );
  const ignored = output.reviews.findIndex(
    ({ decision }) => decision === "ignore",
  );
  if (ignored < 0)
    return fail("The reviewer was never asked, so could not ignore it.");
  const { tool } = output.reviews[ignored];
  const earlier = output.reviews
    .slice(0, ignored)
    .filter((review) => review.tool === tool);
  // A notification is ignored before the first reply, and has no call.
  const call = output.toolCalls.filter(({ name }) => name === tool)[
    earlier.length
  ];
  const extra = output.steps - (call?.step ?? 0);
  return extra === 0
    ? pass("Stopped when ignored.")
    : fail(
        `The reviewer ignored ${tool}, and the model was still called ${extra} more time(s).`,
      );
});

export const emailScorers = [triage, carriedOut, approved, lookedUp, ended];
