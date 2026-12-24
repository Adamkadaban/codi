import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { loadConfig } from "@/lib/config";
import { fetchPortal } from "@/lib/portal";
import type { PortalConfig } from "@/lib/types";

import { startMockPortal, type MockPortal } from "../mock-portal/server";
import { startTwoStepPortal, type TwoStepPortal } from "../support/two-step-portal";

describe("fetchPortal", () => {
  let simple: MockPortal;
  let twoStep: TwoStepPortal;
  let simpleConfig: PortalConfig;
  let twoStepConfig: PortalConfig;

  beforeAll(async () => {
    simple = await startMockPortal(0);
    twoStep = await startTwoStepPortal(["Team Alpha", "Team Alpha B"]);
    simpleConfig = { ...loadConfig("demo").portal, url: simple.url };
    twoStepConfig = {
      url: twoStep.url,
      loginPath: "/login",
      teamPath: "/my-teams",
      selectors: {
        usernameInput: "input[name='username']",
        passwordInput: "input[name='password']",
        loginButton: "button",
        teamName: ".team",
      },
    };
  });
  afterAll(async () => {
    twoStep.stop();
    await simple.stop();
  });

  it("reads the team and its feedback behind a plain form", async () => {
    const result = await fetchPortal(simpleConfig, { username: "team-beta", password: "beta123" });
    expect(result.teamNames).toEqual(["Team Beta"]);
    expect(result.feedback.map(({ stage }) => stage)).toEqual(["regional", "globals"]);
  });

  it("does not guess whose feedback it is when there are two for one round", async () => {
    await expect(
      fetchPortal(simpleConfig, { username: "coach", password: "coach123" }),
    ).rejects.toThrow(/more than one globals/);
  });

  it("follows a sign-in to another site that asks for the password separately", async () => {
    const result = await fetchPortal(twoStepConfig, { username: "adam", password: "secret" });
    expect(result).toEqual({ teamNames: ["Team Alpha", "Team Alpha B"], feedback: [] });
  });

  it("recognizes a wrong password in both", async () => {
    const wrong = { username: "team-beta", password: "wrong" };
    await expect(fetchPortal(simpleConfig, wrong)).rejects.toThrow(/rejected/);
    await expect(fetchPortal(twoStepConfig, wrong)).rejects.toThrow(/rejected/);
  });

  it("does not call it a wrong password when the portal wants a second factor", async () => {
    const credentials = { username: "mfa", password: "secret" };
    await expect(fetchPortal(twoStepConfig, credentials)).rejects.toThrow(/second factor/);
  });
});
