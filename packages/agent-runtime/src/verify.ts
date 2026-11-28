import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { Postcondition, type VerificationResult } from "@t3tools/contracts";

import type { Judge, StepObservation } from "./types.ts";

export class PostconditionNotVerified extends Schema.TaggedError<PostconditionNotVerified>()(
  "PostconditionNotVerified",
  { condition: Postcondition },
) {
  override get message() {
    return `Postcondition not verified: ${this.condition._tag}`;
  }
}

const readPath = (value: unknown, path: string | null): unknown => {
  if (!path) return value;
  return path.split(".").reduce<unknown>((current, part) => {
    if (current === null || typeof current !== "object") return undefined;
    return (current as Readonly<Record<string, unknown>>)[part];
  }, value);
};

export function evaluatePostcondition(
  condition: Postcondition,
  observation: StepObservation,
): Option.Option<boolean> {
  switch (condition._tag) {
    case "UrlMatches": {
      if (!observation.url) return Option.none();
      try {
        return Option.some(new RegExp(condition.pattern).test(observation.url));
      } catch {
        return Option.some(false);
      }
    }
    case "ElementState":
      return Option.some(observation.elements?.[condition.locator]?.state === condition.state);
    case "ElementText": {
      const text = observation.elements?.[condition.locator]?.text;
      return Option.some(text !== null && text !== undefined && text.includes(condition.contains));
    }
    case "NetworkResponse": {
      const calls = observation.network?.filter(
        (call) => call.pathTemplate === condition.pathTemplate,
      );
      if (!calls) return Option.none();
      return Option.some(
        calls.some((call) => {
          if (condition.status !== null && call.status !== condition.status) return false;
          if (condition.field === null) return true;
          return readPath(call.body, condition.field) === condition.equals;
        }),
      );
    }
    case "KeystoneValue": {
      const value = observation.keystone?.[condition.tool];
      return Option.some(readPath(value, condition.field) === condition.equals);
    }
    case "FileExists":
      return Option.some((observation.files?.[condition.path] ?? -1) >= condition.minBytes);
    case "NativeValue":
      return Option.some(observation.native?.[condition.ref] === condition.equals);
    case "Judge":
      return Option.none();
    default:
      return Option.none();
  }
}

export async function verifyPostcondition(
  condition: Postcondition,
  observation: StepObservation,
  judge?: Judge,
): Promise<VerificationResult> {
  const pass = evaluatePostcondition(condition, observation);
  if (Option.isNone(pass)) {
    if (condition._tag !== "Judge" || !judge) return "unchecked";
    return (await judge.decide(condition, observation)) ? "passed" : "failed";
  }
  return pass.value ? "passed" : "failed";
}

export async function verifyAll(
  conditions: ReadonlyArray<Postcondition>,
  observation: StepObservation,
  judge?: Judge,
): Promise<VerificationResult> {
  const results: VerificationResult[] = [];
  for (const condition of conditions) {
    results.push(await verifyPostcondition(condition, observation, judge));
  }
  return results.every((result) => result === "passed")
    ? "passed"
    : results.some((result) => result === "failed")
      ? "failed"
      : "unchecked";
}

export function assertPostcondition(
  condition: Postcondition,
  verification: VerificationResult,
): void {
  if (verification !== "passed") throw new PostconditionNotVerified({ condition });
}
